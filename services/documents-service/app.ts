import crypto from 'node:crypto';
import express from 'express';
import type { Response } from 'express';
import multer from 'multer';
import { detectMimeFromBuffer, extractDocumentText, needsVisualOcr, stripScannerWatermarks } from '../../server/documents.ts';
import { extractTextWithGeminiOcr } from '../../server/gemini.ts';
import {
  PLANS,
  VALID_CASE_STATUSES,
  newId,
  normalizeCaseClassification,
  paginate,
  serializeCase,
  serializeCategory,
  serializeDocument,
  serializeNotification,
  serializeProcessingJob,
  serializeVersion,
} from '../../server/store.ts';
import type { CaseMatter, CaseStatus, CaseSubMatter } from '../../server/types.ts';
import {
  buildDashboardPg,
  countUnreadNotificationsPg,
  createCasePg,
  createCategoryPg,
  createDocumentPg,
  createDocumentVersionPg,
  createNotificationPg,
  createProcessingJobPg,
  deleteCasePg,
  getCasePg,
  getCategoryPg,
  getDocumentPg,
  getDocumentVersionPg,
  getOrgStorageBytesPg,
  insertSearchHistoryPg,
  listCasesPg,
  listCategoriesPg,
  listCurrentVersionsForOrgPg,
  listDocumentVersionsPg,
  listDocumentsPg,
  listNotificationsPg,
  listProcessingJobsPg,
  listSearchHistoryPg,
  markAllNotificationsReadPg,
  markNotificationReadPg,
  updateCasePg,
  updateCategoryPg,
  updateDocumentPg,
  updateDocumentVersionTextPg,
} from '../../src/db/repository.ts';
import { createAuditMiddleware } from '../shared/audit.ts';
import { requireAuthPg, requirePermissionPg, type AuthedRequest } from '../shared/auth.ts';
import { asyncHandler, searchDocumentsStateless, serviceErrorHandler } from '../shared/helpers.ts';

const ALLOWED_EXTENSIONS = /\.(pdf|txt|md|markdown|csv|docx|doc|png|jpe?g|webp|tiff?)$/i;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function sanitizeFileName(raw: string): string {
  const base = raw.replace(/[/\\]/g, '_').replace(/[\u0000-\u001f]/g, '').trim();
  return (base || 'documento.pdf').slice(0, 180);
}

function guessMimeType(fileName: string, reported: string, buffer?: Buffer): string {
  const detected = detectMimeFromBuffer(buffer);
  if (detected) return detected;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return reported || 'application/octet-stream';
}

function isAllowedUpload(fileName: string, mimeType: string): boolean {
  if (ALLOWED_EXTENSIONS.test(fileName)) return true;
  const lower = mimeType.toLowerCase();
  return (
    lower.includes('pdf') ||
    lower.startsWith('text/') ||
    lower.startsWith('image/') ||
    lower.includes('word') ||
    lower.includes('officedocument')
  );
}

async function runTextExtractionPg(params: {
  organizationId: string;
  userId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}) {
  let extractedText = '';
  let pages: string[] = [];
  let ocrError: string | null = null;

  try {
    const basic = await extractDocumentText(params.buffer, params.mimeType, params.fileName);
    extractedText = basic.text;
    pages = basic.pages;
  } catch (err) {
    console.warn('[documents-service] Basic text extraction failed:', err);
  }

  const shouldRunVisualOcr = needsVisualOcr({
    extractedText,
    pages,
    mimeType: params.mimeType,
    fileName: params.fileName,
    buffer: params.buffer,
  });

  if (shouldRunVisualOcr) {
    try {
      const geminiOcr = await extractTextWithGeminiOcr(params.buffer, params.mimeType, params.fileName);
      const meaningfulBasicLen = stripScannerWatermarks(extractedText).length;
      if (geminiOcr && geminiOcr.text.trim().length > 0 && (meaningfulBasicLen < 40 || geminiOcr.text.trim().length >= meaningfulBasicLen)) {
        extractedText = geminiOcr.text;
        pages = geminiOcr.pages;
      }
    } catch (err) {
      ocrError = err instanceof Error ? err.message : 'OCR no disponible';
      console.warn('[documents-service] Gemini OCR fallback failed:', ocrError);
    }
  }

  if (extractedText.trim()) {
    await updateDocumentVersionTextPg(params.versionId, extractedText, pages);
    await updateDocumentPg(params.documentId, { status: 'indexed' });
    const job = await createProcessingJobPg({
      organizationId: params.organizationId,
      documentId: params.documentId,
      versionId: params.versionId,
      status: 'completed',
      progress: 100,
      resultText: extractedText.slice(0, 500),
      message: `Texto extraído (${pages.length || 1} página${pages.length === 1 ? '' : 's'}).`,
      completedAt: new Date(),
    });
    await createNotificationPg({
      organizationId: params.organizationId,
      userId: params.userId,
      type: 'document.indexed',
      title: 'Documento indexado',
      body: `“${params.documentTitle}” ya tiene texto extraído y está listo para consultar.`,
      resourceType: 'document',
      resourceId: params.documentId,
    });
    return { extractedText, pages, job };
  }

  await updateDocumentPg(params.documentId, { status: 'stored' });
  const job = await createProcessingJobPg({
    organizationId: params.organizationId,
    documentId: params.documentId,
    versionId: params.versionId,
    status: 'failed',
    progress: 100,
    errorCode: 'NO_TEXT_EXTRACTED',
    message: ocrError || 'El archivo se guardó, pero no contiene texto legible.',
    completedAt: new Date(),
  });
  return { extractedText: '', pages: [], job };
}

export function createDocumentsServiceApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));
  app.use(createAuditMiddleware());

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'documents-service', database: 'postgresql' });
  });

  const api = express.Router();
  api.use(requireAuthPg);

  // ---- Dashboard ----
  api.get(
    '/dashboard',
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const payload = await buildDashboardPg(req.auth!);
      res.json(payload);
    }),
  );

  // ---- Categories ----
  const listCategories = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const includeInactive = String(req.query.includeInactive ?? '') === '1';
    const all = await listCategoriesPg(auth.organization.id);
    const items = all.filter((c) => includeInactive || c.active).map(serializeCategory);
    res.json({ data: items });
  });

  const createCategory = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const name = String(req.body?.name ?? '').trim();
    const description = req.body?.description ? String(req.body.description).trim().slice(0, 1000) : null;
    const color = String(req.body?.color ?? '#263A32').trim().slice(0, 32) || '#263A32';
    if (name.length < 1 || name.length > 120) {
      res.status(422).json({ message: 'El nombre de la categoría es obligatorio (máximo 120 caracteres).' });
      return;
    }
    const category = await createCategoryPg({ organizationId: auth.organization.id, name, description, color });
    res.locals.audit = {
      accion: 'categoria.creada',
      tipoObjeto: 'documento',
      objetoId: category.id,
      objetoNombre: category.name,
      detalle: { nombre: category.name, color: category.color },
    };
    res.status(201).json({ data: serializeCategory(category) });
  });

  const updateCategory = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const existing = await getCategoryPg(String(req.params.id));
    if (!existing || existing.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Categoría no encontrada.' });
      return;
    }
    const patch: Partial<{ name: string; description: string | null; color: string; active: boolean }> = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim();
      if (name.length < 1 || name.length > 120) {
        res.status(422).json({ message: 'Nombre de categoría inválido.' });
        return;
      }
      patch.name = name;
    }
    if (req.body?.description !== undefined) {
      patch.description = req.body.description ? String(req.body.description).trim().slice(0, 1000) : null;
    }
    if (req.body?.color !== undefined) {
      patch.color = String(req.body.color).trim().slice(0, 32) || existing.color;
    }
    if (typeof req.body?.active === 'boolean') {
      patch.active = req.body.active;
    }
    const updated = (await updateCategoryPg(existing.id, patch)) ?? existing;
    res.locals.audit = {
      accion: 'categoria.editada',
      tipoObjeto: 'documento',
      objetoId: existing.id,
      objetoNombre: updated.name,
      detalle: patch as Record<string, unknown>,
    };
    res.json({ data: serializeCategory(updated) });
  });

  const deactivateCategory = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const existing = await getCategoryPg(String(req.params.id));
    if (!existing || existing.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Categoría no encontrada.' });
      return;
    }
    const updated = (await updateCategoryPg(existing.id, { active: false })) ?? existing;
    res.locals.audit = {
      accion: 'categoria.desactivada',
      tipoObjeto: 'documento',
      objetoId: existing.id,
      objetoNombre: existing.name,
      detalle: { active: false },
    };
    res.json({ data: serializeCategory(updated) });
  });

  for (const base of ['/categorias', '/categories']) {
    api.get(base, requirePermissionPg('categories.read'), listCategories);
    api.post(base, requirePermissionPg('categories.manage'), createCategory);
    api.patch(`${base}/:id`, requirePermissionPg('categories.manage'), updateCategory);
    api.post(`${base}/:id/desactivar`, requirePermissionPg('categories.manage'), deactivateCategory);
    api.post(`${base}/:id/deactivate`, requirePermissionPg('categories.manage'), deactivateCategory);
    api.delete(`${base}/:id`, requirePermissionPg('categories.manage'), deactivateCategory);
  }

  // ---- Cases (Expedientes) ----
  const listCases = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const status = String(req.query.status ?? '').trim();
    const matter = String(req.query.matter ?? '').trim();
    const subMatter = String(req.query.subMatter ?? '').trim();
    const categoryId = String(req.query.categoryId ?? '').trim();
    const search = String(req.query.search ?? '').trim().toLowerCase();

    const [allCases, allDocs] = await Promise.all([
      listCasesPg(auth.organization.id),
      listDocumentsPg(auth.organization.id, false),
    ]);
    const docCounts = new Map<string, number>();
    for (const d of allDocs) {
      docCounts.set(d.caseId, (docCounts.get(d.caseId) ?? 0) + 1);
    }

    const filtered = allCases
      .filter((c) => {
        if (status && status !== 'all' && c.status !== status) return false;
        if (matter && matter !== 'all' && c.matter !== matter) return false;
        if (subMatter && subMatter !== 'all' && c.subMatter !== subMatter) return false;
        if (categoryId && categoryId !== 'all' && c.categoryId !== categoryId) return false;
        if (search) {
          const hay = `${c.title} ${c.reference} ${c.description ?? ''}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .map((c) => ({ ...serializeCase(c), documentCount: docCounts.get(c.id) ?? 0 }));

    res.json(paginate(filtered, req.query.page, req.query.perPage));
  });

  const createCase = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const title = String(req.body?.title ?? '').trim();
    const referenceInput = String(req.body?.reference ?? '').trim();
    const description = req.body?.description ? String(req.body.description).trim().slice(0, 4000) : null;
    const statusRaw = String(req.body?.status ?? 'open').trim() as CaseStatus;
    const matterRaw = req.body?.matter;
    const subMatterRaw = req.body?.subMatter;
    const categoryId = req.body?.categoryId ? String(req.body.categoryId).trim() : null;

    if (title.length < 2 || title.length > 200) {
      res.status(422).json({ message: 'El título del expediente debe tener entre 2 y 200 caracteres.' });
      return;
    }
    const status: CaseStatus = VALID_CASE_STATUSES.has(statusRaw) ? statusRaw : 'open';
    const normalized = normalizeCaseClassification(matterRaw, subMatterRaw);
    if (!normalized) {
      res.status(422).json({ message: 'La rama del derecho o subcategoría no es válida.' });
      return;
    }

    const reference = referenceInput || `EXP-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;
    const created = await createCasePg({
      organizationId: auth.organization.id,
      reference: reference.slice(0, 80),
      title,
      description,
      status,
      matter: normalized.matter,
      subMatter: normalized.subMatter,
      categoryId,
      ownerId: auth.user.id,
    });

    res.locals.audit = {
      accion: 'expediente.creado',
      tipoObjeto: 'expediente',
      objetoId: created.id,
      objetoNombre: `${created.reference} · ${created.title}`,
      detalle: {
        expedienteId: created.id,
        expedienteReferencia: created.reference,
        expedienteNombre: created.title,
        estado: created.status,
        materia: created.matter,
        subMateria: created.subMatter,
      },
    };

    res.status(201).json({ data: { ...serializeCase(created), documentCount: 0 } });
  });

  const getCase = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const item = await getCasePg(String(req.params.id));
    if (!item || item.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Expediente no encontrado.' });
      return;
    }
    const allDocs = await listDocumentsPg(auth.organization.id, false);
    const documentCount = allDocs.filter((d) => d.caseId === item.id).length;
    res.json({ data: { ...serializeCase(item), documentCount } });
  });

  const updateCase = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const item = await getCasePg(String(req.params.id));
    if (!item || item.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Expediente no encontrado.' });
      return;
    }

    const patch: Partial<{
      title: string;
      reference: string;
      description: string | null;
      status: CaseStatus;
      matter: CaseMatter;
      subMatter: CaseSubMatter | null;
      categoryId: string | null;
    }> = {};
    const changes: Record<string, unknown> = {};

    if (req.body?.title !== undefined) {
      const title = String(req.body.title).trim();
      if (title.length < 2 || title.length > 200) {
        res.status(422).json({ message: 'El título debe tener entre 2 y 200 caracteres.' });
        return;
      }
      patch.title = title;
      changes.title = title;
    }
    if (req.body?.reference !== undefined) {
      const ref = String(req.body.reference).trim().slice(0, 80);
      if (ref) {
        patch.reference = ref;
        changes.reference = ref;
      }
    }
    if (req.body?.description !== undefined) {
      patch.description = req.body.description ? String(req.body.description).trim().slice(0, 4000) : null;
    }
    if (req.body?.status !== undefined) {
      const nextStatus = String(req.body.status).trim() as CaseStatus;
      if (!VALID_CASE_STATUSES.has(nextStatus)) {
        res.status(422).json({ message: 'Estado de expediente no válido.' });
        return;
      }
      patch.status = nextStatus;
      changes.status = nextStatus;
    }
    if (req.body?.matter !== undefined || req.body?.subMatter !== undefined) {
      const nextMatter = req.body?.matter !== undefined ? req.body.matter : item.matter;
      const nextSub = req.body?.subMatter !== undefined ? req.body.subMatter : req.body?.matter !== undefined ? null : item.subMatter;
      const norm = normalizeCaseClassification(nextMatter, nextSub);
      if (!norm) {
        res.status(422).json({ message: 'La rama del derecho o subcategoría no es válida.' });
        return;
      }
      patch.matter = norm.matter;
      patch.subMatter = norm.subMatter;
      changes.matter = norm.matter;
      changes.subMatter = norm.subMatter;
    }
    if (req.body?.categoryId !== undefined) {
      patch.categoryId = req.body.categoryId ? String(req.body.categoryId).trim() : null;
    }

    const updated = (await updateCasePg(item.id, patch)) ?? item;
    const auditPayloads = [
      {
        accion: 'expediente.editado',
        tipoObjeto: 'expediente' as const,
        objetoId: item.id,
        objetoNombre: `${updated.reference} · ${updated.title}`,
        detalle: {
          expedienteId: item.id,
          expedienteReferencia: updated.reference,
          expedienteNombre: updated.title,
          cambios: changes,
        },
      },
    ];
    if (patch.status && patch.status !== item.status) {
      auditPayloads.push({
        accion: 'expediente.estado_cambiado',
        tipoObjeto: 'expediente' as const,
        objetoId: item.id,
        objetoNombre: `${updated.reference} · ${updated.title}`,
        detalle: {
          expedienteId: item.id,
          expedienteReferencia: updated.reference,
          expedienteNombre: updated.title,
          cambios: { estadoAnterior: item.status, estadoNuevo: patch.status },
        },
      });
    }
    res.locals.audit = auditPayloads;
    const allDocs = await listDocumentsPg(auth.organization.id, false);
    const documentCount = allDocs.filter((d) => d.caseId === item.id).length;
    res.json({ data: { ...serializeCase(updated), documentCount } });
  });

  const transitionCase = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const item = await getCasePg(String(req.params.id));
    if (!item || item.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Expediente no encontrado.' });
      return;
    }
    const nextStatus = String(req.body?.status ?? req.body?.to ?? '').trim() as CaseStatus;
    if (!VALID_CASE_STATUSES.has(nextStatus)) {
      res.status(422).json({ message: 'Estado de expediente no válido.' });
      return;
    }
    const updated = (await updateCasePg(item.id, { status: nextStatus })) ?? item;
    res.locals.audit = {
      accion: 'expediente.estado_cambiado',
      tipoObjeto: 'expediente',
      objetoId: item.id,
      objetoNombre: `${item.reference} · ${item.title}`,
      detalle: {
        expedienteId: item.id,
        expedienteReferencia: item.reference,
        expedienteNombre: item.title,
        estadoAnterior: item.status,
        estadoNuevo: nextStatus,
      },
    };
    res.json({ data: serializeCase(updated) });
  });

  const deleteCase = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const item = await getCasePg(String(req.params.id));
    if (!item || item.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Expediente no encontrado.' });
      return;
    }
    await deleteCasePg(item.id);
    res.locals.audit = {
      accion: 'expediente.eliminado',
      tipoObjeto: 'expediente',
      objetoId: item.id,
      objetoNombre: `${item.reference} · ${item.title}`,
      detalle: {
        expedienteId: item.id,
        expedienteReferencia: item.reference,
        expedienteNombre: item.title,
        materia: item.matter,
      },
    };
    res.status(204).end();
  });

  for (const base of ['/expedientes', '/cases']) {
    api.get(base, requirePermissionPg('cases.read'), listCases);
    api.post(base, requirePermissionPg('cases.write'), createCase);
    api.get(`${base}/:id`, requirePermissionPg('cases.read'), getCase);
    api.patch(`${base}/:id`, requirePermissionPg('cases.write'), updateCase);
    api.post(`${base}/:id/transiciones`, requirePermissionPg('cases.write'), transitionCase);
    api.post(`${base}/:id/transitions`, requirePermissionPg('cases.write'), transitionCase);
    api.delete(`${base}/:id`, requirePermissionPg('cases.write'), deleteCase);
  }

  // ---- Documents ----
  const listDocuments = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const caseId = String(req.query.caseId ?? '').trim();
    const categoryId = String(req.query.categoryId ?? '').trim();
    const status = String(req.query.status ?? '').trim();
    const search = String(req.query.search ?? '').trim().toLowerCase();

    const [allDocs, versionsById] = await Promise.all([
      listDocumentsPg(auth.organization.id, false),
      listCurrentVersionsForOrgPg(auth.organization.id),
    ]);
    const items = allDocs
      .filter((d) => {
        if (caseId && d.caseId !== caseId) return false;
        if (categoryId && categoryId !== 'all' && d.categoryId !== categoryId) return false;
        if (status && status !== 'all' && d.status !== status) return false;
        if (search && !`${d.title} ${d.description ?? ''}`.toLowerCase().includes(search)) return false;
        return true;
      })
      .map((d) => serializeDocument(d, d.currentVersionId ? versionsById.get(d.currentVersionId) ?? null : null));

    res.json(paginate(items, req.query.page, req.query.perPage));
  });

  const uploadDocument = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(422).json({ message: 'Debes adjuntar un archivo válido.' });
      return;
    }

    const fileName = sanitizeFileName(file.originalname || 'documento.pdf');
    const mimeType = guessMimeType(fileName, file.mimetype || '', file.buffer);
    if (!isAllowedUpload(fileName, mimeType)) {
      res.status(422).json({ message: 'Formato de archivo no admitido. Usa PDF, DOCX, TXT o imagen.' });
      return;
    }

    const caseId = String(req.params.caseId ?? req.body?.caseId ?? '').trim();
    const caseRecord = caseId ? await getCasePg(caseId) : null;
    if (!caseRecord || caseRecord.organizationId !== auth.organization.id) {
      res.status(422).json({ message: 'Selecciona un expediente válido de tu organización.' });
      return;
    }

    const plan = PLANS[auth.organization.plan];
    if (plan.storageBytes !== null) {
      const used = await getOrgStorageBytesPg(auth.organization.id);
      if (used + file.buffer.length > plan.storageBytes) {
        res.status(422).json({ message: `Has superado el límite de almacenamiento del plan ${plan.label}.` });
        return;
      }
    }

    const title = String(req.body?.title ?? '').trim() || fileName.replace(/\.[^.]+$/, '');
    const description = req.body?.description ? String(req.body.description).trim().slice(0, 2000) : null;
    const categoryId = req.body?.categoryId ? String(req.body.categoryId).trim() : null;
    const checksum = crypto.createHash('sha256').update(file.buffer).digest('hex');

    const docId = newId();
    const versionId = newId();

    const doc = await createDocumentPg({
      id: docId,
      organizationId: auth.organization.id,
      caseId: caseRecord.id,
      categoryId,
      title: title.slice(0, 200),
      description,
      mimeType,
      sizeBytes: file.buffer.length,
      status: 'stored',
      currentVersionId: null,
    });

    const version = await createDocumentVersionPg({
      id: versionId,
      organizationId: auth.organization.id,
      documentId: doc.id,
      versionNumber: 1,
      fileName,
      mimeType,
      sizeBytes: file.buffer.length,
      checksum,
      changeNote: 'Versión inicial',
      uploadedBy: auth.user.id,
      content: file.buffer,
      extractedText: '',
      pages: [],
    });

    await updateDocumentPg(doc.id, { currentVersionId: version.id });

    res.locals.audit = {
      accion: 'documento.creado',
      tipoObjeto: 'documento',
      objetoId: doc.id,
      objetoNombre: doc.title,
      detalle: {
        fileName,
        sizeBytes: file.buffer.length,
        mimeType,
        expedienteId: caseRecord.id,
        expedienteReferencia: caseRecord.reference,
        expedienteNombre: `${caseRecord.reference} · ${caseRecord.title}`,
      },
    };

    if (auth.permissions.includes('documents.process')) {
      await runTextExtractionPg({
        organizationId: auth.organization.id,
        userId: auth.user.id,
        documentId: doc.id,
        documentTitle: doc.title,
        versionId: version.id,
        buffer: file.buffer,
        mimeType,
        fileName,
      });
    }

    const freshDoc = (await getDocumentPg(doc.id)) ?? doc;
    const freshVer = freshDoc.currentVersionId ? await getDocumentVersionPg(freshDoc.currentVersionId, false) : version;
    res.status(201).json({ data: serializeDocument(freshDoc, freshVer) });
  });

  const getDocument = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    if (!doc || doc.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const ver = doc.currentVersionId ? await getDocumentVersionPg(doc.currentVersionId, false) : null;
    res.json({ data: serializeDocument(doc, ver) });
  });

  const updateDocument = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    if (!doc || doc.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const patch: Partial<{ title: string; description: string | null; categoryId: string | null }> = {};
    if (req.body?.title !== undefined) {
      const t = String(req.body.title).trim();
      if (t.length >= 1 && t.length <= 200) patch.title = t;
    }
    if (req.body?.description !== undefined) {
      patch.description = req.body.description ? String(req.body.description).trim().slice(0, 2000) : null;
    }
    if (req.body?.categoryId !== undefined) {
      patch.categoryId = req.body.categoryId ? String(req.body.categoryId).trim() : null;
    }
    const updated = (await updateDocumentPg(doc.id, patch)) ?? doc;
    const parentCase = await getCasePg(doc.caseId);
    res.locals.audit = {
      accion: 'documento.editado',
      tipoObjeto: 'documento',
      objetoId: doc.id,
      objetoNombre: updated.title,
      detalle: {
        cambios: patch,
        expedienteId: doc.caseId,
        expedienteReferencia: parentCase?.reference ?? null,
        expedienteNombre: parentCase ? `${parentCase.reference} · ${parentCase.title}` : null,
      },
    };
    const ver = updated.currentVersionId ? await getDocumentVersionPg(updated.currentVersionId, false) : null;
    res.json({ data: serializeDocument(updated, ver) });
  });

  const archiveDocument = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    if (!doc || doc.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const updated = (await updateDocumentPg(doc.id, { archivedAt: new Date() })) ?? doc;
    const parentCase = await getCasePg(doc.caseId);
    res.locals.audit = {
      accion: 'documento.eliminado',
      tipoObjeto: 'documento',
      objetoId: doc.id,
      objetoNombre: doc.title,
      detalle: {
        expedienteId: doc.caseId,
        expedienteReferencia: parentCase?.reference ?? null,
        expedienteNombre: parentCase ? `${parentCase.reference} · ${parentCase.title}` : null,
      },
    };
    const ver = updated.currentVersionId ? await getDocumentVersionPg(updated.currentVersionId, false) : null;
    res.json({ data: serializeDocument(updated, ver) });
  });

  const listVersions = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    if (!doc || doc.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const versions = await listDocumentVersionsPg(doc.id);
    res.json({ data: versions.map(serializeVersion) });
  });

  const uploadVersion = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    if (!doc || doc.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(422).json({ message: 'Debes adjuntar un archivo válido.' });
      return;
    }
    const fileName = sanitizeFileName(file.originalname || 'documento.pdf');
    const mimeType = guessMimeType(fileName, file.mimetype || '', file.buffer);
    if (!isAllowedUpload(fileName, mimeType)) {
      res.status(422).json({ message: 'Formato de archivo no admitido.' });
      return;
    }
    const plan = PLANS[auth.organization.plan];
    if (plan.storageBytes !== null) {
      const used = await getOrgStorageBytesPg(auth.organization.id);
      if (used + file.buffer.length > plan.storageBytes) {
        res.status(422).json({ message: `Has superado el límite de almacenamiento del plan ${plan.label}.` });
        return;
      }
    }

    const existingVersions = await listDocumentVersionsPg(doc.id);
    const nextNum = existingVersions.reduce((max, v) => Math.max(max, v.versionNumber), 0) + 1;
    const checksum = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const changeNote = req.body?.changeNote ? String(req.body.changeNote).trim().slice(0, 500) : `Versión ${nextNum}`;

    const version = await createDocumentVersionPg({
      organizationId: auth.organization.id,
      documentId: doc.id,
      versionNumber: nextNum,
      fileName,
      mimeType,
      sizeBytes: file.buffer.length,
      checksum,
      changeNote,
      uploadedBy: auth.user.id,
      content: file.buffer,
      extractedText: '',
      pages: [],
    });

    await updateDocumentPg(doc.id, {
      currentVersionId: version.id,
      mimeType,
      sizeBytes: file.buffer.length,
      status: 'stored',
    });

    if (auth.permissions.includes('documents.process')) {
      await runTextExtractionPg({
        organizationId: auth.organization.id,
        userId: auth.user.id,
        documentId: doc.id,
        documentTitle: doc.title,
        versionId: version.id,
        buffer: file.buffer,
        mimeType,
        fileName,
      });
    }

    const parentCase = await getCasePg(doc.caseId);
    res.locals.audit = {
      accion: 'documento.nueva_version',
      tipoObjeto: 'documento',
      objetoId: doc.id,
      objetoNombre: doc.title,
      detalle: {
        versionNumber: nextNum,
        fileName,
        changeNote,
        expedienteId: doc.caseId,
        expedienteReferencia: parentCase?.reference ?? null,
        expedienteNombre: parentCase ? `${parentCase.reference} · ${parentCase.title}` : null,
      },
    };

    const freshVersion = (await getDocumentVersionPg(version.id, false)) ?? version;
    res.status(201).json({ data: serializeVersion(freshVersion) });
  });

  const restoreVersion = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    const version = await getDocumentVersionPg(String(req.params.verId), false);
    if (!doc || !version || doc.organizationId !== auth.organization.id || version.documentId !== doc.id) {
      res.status(404).json({ message: 'Versión no encontrada.' });
      return;
    }
    const updated = (await updateDocumentPg(doc.id, {
      currentVersionId: version.id,
      mimeType: version.mimeType,
      sizeBytes: version.sizeBytes,
      status: version.extractedText.trim() ? 'indexed' : 'stored',
    })) ?? doc;

    const parentCase = await getCasePg(doc.caseId);
    res.locals.audit = {
      accion: 'documento.version_restaurada',
      tipoObjeto: 'documento',
      objetoId: doc.id,
      objetoNombre: doc.title,
      detalle: {
        versionId: version.id,
        versionNumber: version.versionNumber,
        fileName: version.fileName,
        expedienteId: doc.caseId,
        expedienteReferencia: parentCase?.reference ?? null,
        expedienteNombre: parentCase ? `${parentCase.reference} · ${parentCase.title}` : null,
      },
    };
    res.json({ data: serializeDocument(updated, version) });
  });

  const downloadVersion = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    const version = await getDocumentVersionPg(String(req.params.verId), true);
    if (!doc || !version || doc.organizationId !== auth.organization.id || version.documentId !== doc.id) {
      res.status(404).json({ message: 'Archivo no encontrado.' });
      return;
    }
    const inline = String(req.query.disposition ?? '').toLowerCase() === 'inline';
    const safeName = version.fileName.replace(/"/g, '');
    const parentCase = await getCasePg(doc.caseId);
    res.locals.audit = {
      accion: 'documento.descargado',
      tipoObjeto: 'documento',
      objetoId: doc.id,
      objetoNombre: doc.title,
      detalle: {
        versionId: version.id,
        versionNumber: version.versionNumber,
        fileName: version.fileName,
        disposicion: inline ? 'inline' : 'attachment',
        expedienteId: doc.caseId,
        expedienteReferencia: parentCase?.reference ?? null,
        expedienteNombre: parentCase ? `${parentCase.reference} · ${parentCase.title}` : null,
      },
    };
    res.setHeader('Content-Type', version.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.setHeader('Content-Length', String(version.content.length));
    res.send(version.content);
  });

  const getVersionText = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    const version = await getDocumentVersionPg(String(req.params.verId), false);
    if (!doc || !version || doc.organizationId !== auth.organization.id || version.documentId !== doc.id) {
      res.status(404).json({ message: 'Versión no encontrada.' });
      return;
    }
    res.json({
      documentId: doc.id,
      versionId: version.id,
      text: version.extractedText,
      pages: version.pages,
      data: {
        documentId: doc.id,
        versionId: version.id,
        text: version.extractedText,
        pages: version.pages,
      },
    });
  });

  const triggerProcessing = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    const version = await getDocumentVersionPg(String(req.params.verId), true);
    if (!doc || !version || doc.organizationId !== auth.organization.id || version.documentId !== doc.id) {
      res.status(404).json({ message: 'Versión no encontrada.' });
      return;
    }
    const result = await runTextExtractionPg({
      organizationId: auth.organization.id,
      userId: auth.user.id,
      documentId: doc.id,
      documentTitle: doc.title,
      versionId: version.id,
      buffer: version.content,
      mimeType: version.mimeType,
      fileName: version.fileName,
    });
    res.json({
      data: serializeProcessingJob(result.job),
      text: result.extractedText,
      pages: result.pages,
    });
  });

  const listVersionJobs = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const doc = await getDocumentPg(String(req.params.id));
    if (!doc || doc.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const jobs = await listProcessingJobsPg(auth.organization.id, String(req.params.verId));
    res.json({ data: jobs.map(serializeProcessingJob) });
  });

  api.post('/expedientes/:caseId/documentos/archivo', requirePermissionPg('documents.write'), upload.single('file'), uploadDocument);
  api.post('/cases/:caseId/documents', requirePermissionPg('documents.write'), upload.single('file'), uploadDocument);

  for (const base of ['/documentos', '/documents']) {
    api.get(base, requirePermissionPg('documents.read'), listDocuments);
    api.post(`${base}/archivo`, requirePermissionPg('documents.write'), upload.single('file'), uploadDocument);
    api.post(base, requirePermissionPg('documents.write'), upload.single('file'), uploadDocument);
    api.get(`${base}/:id`, requirePermissionPg('documents.read'), getDocument);
    api.patch(`${base}/:id`, requirePermissionPg('documents.write'), updateDocument);
    api.post(`${base}/:id/archivar`, requirePermissionPg('documents.write'), archiveDocument);
    api.post(`${base}/:id/archive`, requirePermissionPg('documents.write'), archiveDocument);
    api.delete(`${base}/:id`, requirePermissionPg('documents.write'), archiveDocument);

    for (const vSeg of ['versiones', 'versions']) {
      api.get(`${base}/:id/${vSeg}`, requirePermissionPg('documents.read'), listVersions);
      api.post(`${base}/:id/${vSeg}`, requirePermissionPg('documents.write'), upload.single('file'), uploadVersion);
      api.post(`${base}/:id/${vSeg}/:verId/restaurar`, requirePermissionPg('documents.write'), restoreVersion);
      api.post(`${base}/:id/${vSeg}/:verId/restore`, requirePermissionPg('documents.write'), restoreVersion);
      api.get(`${base}/:id/${vSeg}/:verId/descarga`, requirePermissionPg('documents.read'), downloadVersion);
      api.get(`${base}/:id/${vSeg}/:verId/download`, requirePermissionPg('documents.read'), downloadVersion);
      api.get(`${base}/:id/${vSeg}/:verId/texto`, requirePermissionPg('documents.read'), getVersionText);
      api.get(`${base}/:id/${vSeg}/:verId/text`, requirePermissionPg('documents.read'), getVersionText);
      api.post(`${base}/:id/${vSeg}/:verId/procesamiento`, requirePermissionPg('documents.process'), triggerProcessing);
      api.post(`${base}/:id/${vSeg}/:verId/processing`, requirePermissionPg('documents.process'), triggerProcessing);
      api.get(`${base}/:id/${vSeg}/:verId/procesamiento`, requirePermissionPg('documents.read'), listVersionJobs);
    }
  }

  for (const base of ['/procesamiento', '/processing-jobs']) {
    api.get(
      base,
      requirePermissionPg('documents.process'),
      asyncHandler(async (req: AuthedRequest, res: Response) => {
        const jobs = await listProcessingJobsPg(req.auth!.organization.id);
        res.json(paginate(jobs.map(serializeProcessingJob), req.query.page, req.query.perPage));
      }),
    );
  }

  // ---- Search ----
  const handleSearch = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const query = String(req.body?.query ?? req.query.query ?? '').trim();
    const mode = String(req.body?.mode ?? req.query.mode ?? 'hybrid').trim();
    const caseId = String(req.body?.caseId ?? req.query.caseId ?? '').trim() || undefined;
    const categoryId = String(req.body?.categoryId ?? req.query.categoryId ?? '').trim() || undefined;

    if (!query) {
      res.json({ data: [], meta: { currentPage: 1, perPage: 20, total: 0, lastPage: 1 } });
      return;
    }

    const [docs, versionsById] = await Promise.all([
      listDocumentsPg(auth.organization.id, false),
      listCurrentVersionsForOrgPg(auth.organization.id),
    ]);
    const hits = searchDocumentsStateless({ docs, versionsById, query, caseId, categoryId });
    await insertSearchHistoryPg({
      organizationId: auth.organization.id,
      userId: auth.user.id,
      query: query.slice(0, 300),
      mode,
      totalHits: hits.length,
    });
    res.json(paginate(hits, req.body?.page ?? req.query.page, req.body?.perPage ?? req.query.perPage));
  });
  api.post('/busqueda', requirePermissionPg('search.use'), handleSearch);
  api.post('/search', requirePermissionPg('search.use'), handleSearch);
  api.post('/queries', requirePermissionPg('search.use'), handleSearch);

  const listSearches = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const history = await listSearchHistoryPg(req.auth!.organization.id, 50);
    res.json({ data: history });
  });
  api.get('/busquedas', requirePermissionPg('search.use'), listSearches);
  api.get('/searches', requirePermissionPg('search.use'), listSearches);

  // ---- Notifications ----
  const listNotifications = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const unreadOnly = String(req.query.unreadOnly ?? '') === '1';
    const items = (await listNotificationsPg(auth.organization.id, auth.user.id, unreadOnly)).map(serializeNotification);
    res.json(paginate(items, req.query.page, req.query.perPage));
  });
  const unreadCount = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const count = await countUnreadNotificationsPg(auth.organization.id, auth.user.id);
    res.json({ count });
  });
  const markAllRead = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    await markAllNotificationsReadPg(auth.organization.id, auth.user.id);
    res.status(204).end();
  });
  const markOneRead = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const updated = await markNotificationReadPg(String(req.params.id), auth.organization.id, auth.user.id);
    if (!updated) {
      res.status(404).json({ message: 'Notificación no encontrada.' });
      return;
    }
    res.json({ data: serializeNotification(updated) });
  });
  for (const base of ['/notificaciones', '/notifications']) {
    api.get(base, requirePermissionPg('notifications.read'), listNotifications);
    api.get(`${base}/no-leidas/conteo`, requirePermissionPg('notifications.read'), unreadCount);
    api.get(`${base}/unread/count`, requirePermissionPg('notifications.read'), unreadCount);
    api.post(`${base}/lectura`, requirePermissionPg('notifications.read'), markAllRead);
    api.post(`${base}/read-all`, requirePermissionPg('notifications.read'), markAllRead);
    api.post(`${base}/:id/lectura`, requirePermissionPg('notifications.read'), markOneRead);
    api.post(`${base}/:id/read`, requirePermissionPg('notifications.read'), markOneRead);
  }

  app.use('/api/v1', api);
  app.use(serviceErrorHandler('documents-service'));
  return app;
}
