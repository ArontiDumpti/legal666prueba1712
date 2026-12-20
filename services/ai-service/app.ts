import express from 'express';
import type { Response } from 'express';
import { extractDocumentText, needsVisualOcr, stripScannerWatermarks, wantsExternalLegalContext } from '../../server/documents.ts';
import {
  LlmProviderFailedError,
  ProviderNotConfiguredError,
  answerWithGemini,
  extractTextWithGeminiOcr,
  streamWithGemini,
  summarizeAuditWithGemini,
  type AuditAiEventInput,
} from '../../server/gemini.ts';
import { paginate, serializeConversation, serializeMessage } from '../../server/store.ts';
import type { AuditLogRecord, AuditObjectType, CaseRecord, CitationItem, RagSource, UserRecord } from '../../server/types.ts';
import {
  createConversationPg,
  createMessagePg,
  deleteConversationPg,
  getCasePg,
  getConversationPg,
  getDocumentVersionPg,
  listCasesPg,
  listConversationsPg,
  listCurrentVersionsForOrgPg,
  listDocumentsPg,
  listMessagesPg,
  listUsersByOrgPg,
  queryAuditLogPg,
  touchConversationPg,
  updateDocumentPg,
  updateDocumentVersionTextPg,
  updateMessagePg,
} from '../../src/db/repository.ts';
import {
  createAuditMiddleware,
  formatAuditActionLabel,
  formatAuditDetailSummary,
  formatAuditRoleLabel,
  requireAuditAccessPg,
  serializeAuditLogRecord,
  type AuditAuthedRequest,
} from '../shared/audit.ts';
import { requireAuthPg, requirePermissionPg, type AuthedRequest } from '../shared/auth.ts';
import { asyncHandler, buildRagSourcesStateless, serviceErrorHandler } from '../shared/helpers.ts';

function toCitations(sources: RagSource[]): CitationItem[] {
  return sources.map((source) => ({
    reference: source.reference,
    documentId: source.documentId,
    versionId: source.versionId,
    title: source.title,
    page: source.page,
    excerpt: source.excerpt,
    relevance: source.relevance,
  }));
}

function sendSse(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function normalizeForMatch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

interface ParsedQuestionFilters {
  from: Date | null;
  to: Date | null;
  dateLabel: string | null;
  matchedUser: UserRecord | null;
  matchedCase: CaseRecord | null;
  explicitCaseRef: string | null;
  actionFilterList: string[] | null;
  tipoObjetoHint: AuditObjectType | null;
  restrictedScopeMentioned: boolean;
}

export function parseAuditQuestionFilters(
  question: string,
  orgUsers: UserRecord[],
  orgCases: CaseRecord[],
  allowedTypes: readonly AuditObjectType[],
  now = new Date(),
): ParsedQuestionFilters {
  const norm = normalizeForMatch(question);
  let from: Date | null = null;
  let to: Date | null = null;
  let dateLabel: string | null = null;

  // Explicit ISO date (YYYY-MM-DD) or DD/MM/YYYY
  const isoMatch = question.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  const dmyMatch = question.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
  if (isoMatch) {
    const parsed = new Date(`${isoMatch[1]}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime())) {
      from = parsed;
      to = new Date(`${isoMatch[1]}T23:59:59.999Z`);
      dateLabel = isoMatch[1];
    }
  } else if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, '0');
    const mm = dmyMatch[2].padStart(2, '0');
    const yyyy = dmyMatch[3];
    const parsed = new Date(`${yyyy}-${mm}-${dd}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime())) {
      from = parsed;
      to = new Date(`${yyyy}-${mm}-${dd}T23:59:59.999Z`);
      dateLabel = `${dd}/${mm}/${yyyy}`;
    }
  } else if (/\bhoy\b/.test(norm)) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    from = start;
    to = now;
    dateLabel = 'Hoy';
  } else if (/\bayer\b/.test(norm)) {
    const start = new Date(now);
    start.setDate(start.getDate() - 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    from = start;
    to = end;
    dateLabel = 'Ayer';
  } else if (/\b(esta semana|ultima semana|ultimos 7 dias|7 dias)\b/.test(norm)) {
    from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    to = now;
    dateLabel = 'Últimos 7 días';
  } else if (/\b(este mes|ultimo mes|ultimos 30 dias|30 dias)\b/.test(norm)) {
    from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    to = now;
    dateLabel = 'Últimos 30 días';
  }

  // Case reference detection (e.g. EXP-2026-014) or case title match
  const expRefMatch = question.match(/\b(EXP-[A-Z0-9-]{2,32})\b/i);
  const explicitCaseRef = expRefMatch ? expRefMatch[1].toUpperCase() : null;
  let matchedCase: CaseRecord | null = null;
  if (explicitCaseRef) {
    matchedCase = orgCases.find((c) => c.reference.toUpperCase() === explicitCaseRef) ?? null;
  }
  if (!matchedCase) {
    matchedCase =
      orgCases.find((c) => {
        const refNorm = normalizeForMatch(c.reference);
        const titleNorm = normalizeForMatch(c.title);
        return (refNorm.length >= 4 && norm.includes(refNorm)) || (titleNorm.length >= 8 && norm.includes(titleNorm));
      }) ?? null;
  }

  // User name matching (full name or distinctive first/last name token >= 3 chars)
  let matchedUser: UserRecord | null = null;
  const stopWords = new Set(['admin', 'usuario', 'usuarios', 'esta', 'este', 'para', 'sobre', 'quien', 'actividad', 'resumen', 'expediente', 'documento', 'documentos', 'semana', 'ayer', 'hoy']);
  for (const u of orgUsers) {
    const fullNorm = normalizeForMatch(u.name);
    if (fullNorm.length >= 3 && norm.includes(fullNorm)) {
      matchedUser = u;
      break;
    }
    const emailPrefix = normalizeForMatch(u.email.split('@')[0] || '');
    if (emailPrefix.length >= 4 && norm.includes(emailPrefix)) {
      matchedUser = u;
      break;
    }
    const parts = fullNorm.split(/\s+/).filter((p) => p.length >= 3 && !stopWords.has(p));
    if (parts.some((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(norm))) {
      matchedUser = u;
      break;
    }
  }

  // Action & object-type hints
  let actionFilterList: string[] | null = null;
  let tipoObjetoHint: AuditObjectType | null = null;
  let restrictedScopeMentioned = false;

  if (/\b(elimino|eliminaron|borro|borraron|archivo|archivaron|eliminacion|eliminaciones)\b/.test(norm)) {
    actionFilterList = ['documento.eliminado', 'document.archived', 'expediente.eliminado', 'case.deleted'];
  } else if (/\b(descargo|descargaron|descarga|descargas)\b/.test(norm)) {
    actionFilterList = ['documento.descargado'];
  } else if (/\b(version|versiones|nueva version)\b/.test(norm)) {
    actionFilterList = ['documento.nueva_version', 'document.version_uploaded', 'documento.version_restaurada', 'document.version_restored'];
  } else if (/\b(subio|subieron|cargo|cargaron)\b/.test(norm)) {
    actionFilterList = ['documento.creado', 'document.uploaded', 'documento.nueva_version', 'document.version_uploaded'];
  } else if (/\b(fallido|fallidos|intento|intentos|sesion|sesiones|inicio de sesion|login|acceso|accesos)\b/.test(norm)) {
    tipoObjetoHint = 'sesion';
    if (!allowedTypes.includes('sesion')) restrictedScopeMentioned = true;
  } else if (/\b(rol|roles|permiso|permisos|suspendio|suspender|usuario nuevo|usuarios creados)\b/.test(norm)) {
    tipoObjetoHint = 'usuario';
    if (!allowedTypes.includes('usuario')) restrictedScopeMentioned = true;
  } else if (/\b(asistente|consulta ia|consultas ia|preguntas al asistente|rag)\b/.test(norm)) {
    tipoObjetoHint = 'consulta_ia';
  }

  return {
    from,
    to,
    dateLabel,
    matchedUser,
    matchedCase,
    explicitCaseRef,
    actionFilterList,
    tipoObjetoHint,
    restrictedScopeMentioned,
  };
}

function buildDeterministicAuditSummary(events: AuditAiEventInput[], question: string): string {
  const lines = [
    `Resumen basado únicamente en los ${events.length} registro${events.length === 1 ? '' : 's'} encontrados para tu consulta (“${question.trim()}”):`,
    '',
  ];
  for (const ev of events.slice(0, 20)) {
    const dt = new Date(ev.fechaHora).toLocaleString('es-PE', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
    const ctx = ev.contextoObjeto ? ` — Sobre: ${ev.contextoObjeto}` : '';
    lines.push(
      `- [#${ev.id}] **${ev.usuarioNombre}** (${ev.rol}) el ${dt}: **${ev.accionLabel}** sobre *${ev.objetoNombre || ev.objetoId || 'elemento'}* (${ev.detalleResumen})${ctx}.`,
    );
  }
  return lines.join('\n');
}

export function createAiServiceApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));
  app.use(createAuditMiddleware());

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'ai-service', database: 'postgresql' });
  });

  const api = express.Router();
  api.use(requireAuthPg);

  const listConversations = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const documentId = req.query.documentId ? String(req.query.documentId).trim() : null;
    const list = await listConversationsPg(auth.organization.id, auth.user.id, documentId);
    res.json(paginate(list.map(serializeConversation), req.query.page, req.query.perPage));
  });

  const createConversation = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const caseId = req.body?.caseId ? String(req.body.caseId).trim() : null;
    const documentId = req.body?.documentId ? String(req.body.documentId).trim() : null;
    if (caseId) {
      const c = await getCasePg(caseId);
      if (!c || c.organizationId !== auth.organization.id) {
        res.status(422).json({ message: 'El expediente indicado no pertenece a tu organización.' });
        return;
      }
    }
    const title = String(req.body?.title ?? 'Nueva consulta').trim().slice(0, 160) || 'Nueva consulta';
    const conv = await createConversationPg({
      organizationId: auth.organization.id,
      userId: auth.user.id,
      caseId,
      documentId,
      title,
    });
    res.status(201).json({ data: serializeConversation(conv) });
  });

  const getConversation = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const conv = await getConversationPg(String(req.params.id));
    if (!conv || conv.organizationId !== auth.organization.id || conv.userId !== auth.user.id) {
      res.status(404).json({ message: 'Conversación no encontrada.' });
      return;
    }
    const msgs = await listMessagesPg(conv.id);
    const serializedMessages =
      msgs.length > 0
        ? msgs.map(serializeMessage)
        : (conv.messagesJson ?? []).map((m) => ({
            id: m.id,
            conversationId: conv.id,
            role: m.role,
            content: m.content,
            status: m.status,
            citations: m.citations ?? [],
            createdAt: m.createdAt,
          }));
    res.json({
      data: {
        ...serializeConversation(conv),
        messages: serializedMessages,
      },
      messages: serializedMessages,
    });
  });

  const deleteConversation = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const conv = await getConversationPg(String(req.params.id));
    if (!conv || conv.organizationId !== auth.organization.id || conv.userId !== auth.user.id) {
      res.status(404).json({ message: 'Conversación no encontrada.' });
      return;
    }
    await deleteConversationPg(conv.id);
    res.status(204).end();
  });

  const prepareTurn = async (req: AuditAuthedRequest, res: Response) => {
    const auth = req.auth!;
    const conv = await getConversationPg(String(req.params.id));
    if (!conv || conv.organizationId !== auth.organization.id || conv.userId !== auth.user.id) {
      res.status(404).json({ message: 'Conversación no encontrada.' });
      return null;
    }
    const question = String(req.body?.content ?? req.body?.question ?? '').trim();
    if (!question) {
      res.status(422).json({ message: 'Escribe una pregunta para el asistente.' });
      return null;
    }
    const caseId = req.body?.caseId ? String(req.body.caseId).trim() : conv.caseId;
    const documentIds = Array.isArray(req.body?.documentIds)
      ? req.body.documentIds.map((v: unknown) => String(v)).filter((v: string) => v.trim().length > 0)
      : conv.documentId
        ? [conv.documentId]
        : [];
    const primaryDocumentId = documentIds[0] ?? conv.documentId ?? null;

    const history = await listMessagesPg(conv.id);
    const userMessage = await createMessagePg({
      organizationId: auth.organization.id,
      conversationId: conv.id,
      role: 'user',
      content: question,
      status: 'completed',
      citations: [],
    });

    const nextTitle = history.length === 0 ? question.slice(0, 72) : undefined;
    await touchConversationPg(conv.id, nextTitle, !conv.documentId ? primaryDocumentId : undefined);

    const [docs, versionsById, caseRecord] = await Promise.all([
      listDocumentsPg(auth.organization.id, false),
      listCurrentVersionsForOrgPg(auth.organization.id),
      caseId ? getCasePg(caseId) : Promise.resolve(null),
    ]);
    const validCase = caseRecord && caseRecord.organizationId === auth.organization.id ? caseRecord : null;

    // On-demand automatic OCR/text extraction for selected or active-case documents lacking text
    const targetDocs = (documentIds.length > 0
      ? docs.filter((d) => documentIds.includes(d.id) && (!caseId || d.caseId === caseId))
      : caseId
        ? docs.filter((d) => d.caseId === caseId)
        : []
    ).slice(0, 3);

    for (const doc of targetDocs) {
      if (!doc.currentVersionId) continue;
      const existingVer = versionsById.get(doc.currentVersionId);
      if (
        existingVer &&
        existingVer.extractedText.trim().length > 0 &&
        !needsVisualOcr({
          extractedText: existingVer.extractedText,
          pages: existingVer.pages || [],
          mimeType: existingVer.mimeType || doc.mimeType,
          fileName: existingVer.fileName || doc.title,
        })
      ) {
        continue;
      }

      try {
        const fullVer = await getDocumentVersionPg(doc.currentVersionId, true);
        if (!fullVer || !fullVer.content || fullVer.content.byteLength === 0) continue;

        let extractedText = '';
        let pages: string[] = [];
        try {
          const basic = await extractDocumentText(fullVer.content, fullVer.mimeType, fullVer.fileName);
          extractedText = basic.text;
          pages = basic.pages;
        } catch (err) {
          console.warn('[ai-service] On-demand basic extraction failed:', err);
        }

        if (
          needsVisualOcr({
            extractedText,
            pages,
            mimeType: fullVer.mimeType,
            fileName: fullVer.fileName,
            buffer: fullVer.content,
          })
        ) {
          try {
            const ocr = await extractTextWithGeminiOcr(fullVer.content, fullVer.mimeType, fullVer.fileName);
            const meaningfulBasicLen = stripScannerWatermarks(extractedText).length;
            if (ocr && ocr.text.trim().length > 0 && (meaningfulBasicLen < 40 || ocr.text.trim().length >= meaningfulBasicLen)) {
              extractedText = ocr.text;
              pages = ocr.pages;
            }
          } catch (ocrErr) {
            console.warn('[ai-service] On-demand Gemini OCR failed:', ocrErr instanceof Error ? ocrErr.message : ocrErr);
          }
        }

        if (extractedText.trim()) {
          const updatedVer = await updateDocumentVersionTextPg(fullVer.id, extractedText, pages);
          await updateDocumentPg(doc.id, { status: 'indexed' });
          versionsById.set(fullVer.id, updatedVer ?? { ...fullVer, extractedText, pages });
        }
      } catch (err) {
        console.warn('[ai-service] On-demand extraction error:', err);
      }
    }

    const sources = buildRagSourcesStateless({
      docs,
      versionsById,
      question,
      caseId,
      documentIds,
    });
    const allowExternalLegal = wantsExternalLegalContext(question);

    return { auth, conv, question, history, userMessage, sources, allowExternalLegal, validCase };
  };

  const handleAssistantMessage = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const ctx = await prepareTurn(req, res);
    if (!ctx) return;

    const citations = toCitations(ctx.sources);
    const usedDocs = Array.from(
      new Map(
        citations.map((c) => [c.documentId, { id: c.documentId, titulo: c.title, pagina: c.page }]),
      ).values(),
    );

    if (ctx.sources.length === 0 && !ctx.allowExternalLegal) {
      const noSourceMsg = await createMessagePg({
        organizationId: ctx.auth.organization.id,
        conversationId: ctx.conv.id,
        role: 'assistant',
        content: 'No encontré texto extraído en los documentos seleccionados para responder esta pregunta. Selecciona un documento indexado o procesa el PDF primero.',
        status: 'completed',
        citations: [],
      });
      res.locals.audit = {
        accion: 'consulta_ia.realizada',
        tipoObjeto: 'consulta_ia',
        objetoId: ctx.conv.id,
        objetoNombre: ctx.conv.title,
        detalle: {
          pregunta: ctx.question.slice(0, 500),
          expedienteId: ctx.validCase?.id ?? null,
          expedienteReferencia: ctx.validCase?.reference ?? null,
          expedienteNombre: ctx.validCase ? `${ctx.validCase.reference} · ${ctx.validCase.title}` : null,
          documentosUsados: [],
          totalFuentes: 0,
        },
      };
      res.json({ data: serializeMessage(noSourceMsg), userMessage: serializeMessage(ctx.userMessage) });
      return;
    }

    try {
      const answer = await answerWithGemini({
        question: ctx.question,
        sources: ctx.sources,
        history: ctx.history,
        allowExternalLegal: ctx.allowExternalLegal,
      });
      const assistantMessage = await createMessagePg({
        organizationId: ctx.auth.organization.id,
        conversationId: ctx.conv.id,
        role: 'assistant',
        content: answer,
        status: 'completed',
        citations,
      });
      res.locals.audit = {
        accion: 'consulta_ia.realizada',
        tipoObjeto: 'consulta_ia',
        objetoId: ctx.conv.id,
        objetoNombre: ctx.conv.title,
        detalle: {
          pregunta: ctx.question.slice(0, 500),
          expedienteId: ctx.validCase?.id ?? null,
          expedienteReferencia: ctx.validCase?.reference ?? null,
          expedienteNombre: ctx.validCase ? `${ctx.validCase.reference} · ${ctx.validCase.title}` : null,
          documentosUsados: usedDocs,
          totalFuentes: citations.length,
        },
      };
      res.json({ data: serializeMessage(assistantMessage), userMessage: serializeMessage(ctx.userMessage) });
    } catch (error) {
      const message =
        error instanceof ProviderNotConfiguredError || error instanceof LlmProviderFailedError
          ? error.message
          : 'No se pudo completar la consulta con el asistente.';
      await createMessagePg({
        organizationId: ctx.auth.organization.id,
        conversationId: ctx.conv.id,
        role: 'assistant',
        content: message,
        status: 'failed',
        citations: [],
      });
      res.status(error instanceof ProviderNotConfiguredError ? 503 : 502).json({ message });
    }
  });

  const handleAssistantStream = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const ctx = await prepareTurn(req, res);
    if (!ctx) return;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const citations = toCitations(ctx.sources);
    const usedDocs = Array.from(
      new Map(
        citations.map((c) => [c.documentId, { id: c.documentId, titulo: c.title, pagina: c.page }]),
      ).values(),
    );

    if (ctx.sources.length === 0 && !ctx.allowExternalLegal) {
      const fallback = 'No encontré texto extraído en los documentos seleccionados para responder esta pregunta. Selecciona un documento indexado o procesa el PDF primero.';
      const saved = await createMessagePg({
        organizationId: ctx.auth.organization.id,
        conversationId: ctx.conv.id,
        role: 'assistant',
        content: fallback,
        status: 'completed',
        citations: [],
      });
      await req.recordAudit?.({
        accion: 'consulta_ia.realizada',
        tipoObjeto: 'consulta_ia',
        objetoId: ctx.conv.id,
        objetoNombre: ctx.conv.title,
        detalle: {
          pregunta: ctx.question.slice(0, 500),
          expedienteId: ctx.validCase?.id ?? null,
          expedienteReferencia: ctx.validCase?.reference ?? null,
          expedienteNombre: ctx.validCase ? `${ctx.validCase.reference} · ${ctx.validCase.title}` : null,
          documentosUsados: [],
          totalFuentes: 0,
        },
      });
      sendSse(res, 'token', { text: fallback });
      sendSse(res, 'done', { message: serializeMessage(saved), citations: [] });
      res.end();
      return;
    }

    const pending = await createMessagePg({
      organizationId: ctx.auth.organization.id,
      conversationId: ctx.conv.id,
      role: 'assistant',
      content: '',
      status: 'streaming',
      citations,
    });

    let fullText = '';
    try {
      for await (const chunk of streamWithGemini({
        question: ctx.question,
        sources: ctx.sources,
        history: ctx.history,
        allowExternalLegal: ctx.allowExternalLegal,
      })) {
        fullText += chunk;
        sendSse(res, 'token', { text: chunk });
      }
      const updated = (await updateMessagePg(pending.id, {
        content: fullText.trim() || 'Sin respuesta generada.',
        status: 'completed',
        citations,
      })) ?? pending;

      await req.recordAudit?.({
        accion: 'consulta_ia.realizada',
        tipoObjeto: 'consulta_ia',
        objetoId: ctx.conv.id,
        objetoNombre: ctx.conv.title,
        detalle: {
          pregunta: ctx.question.slice(0, 500),
          expedienteId: ctx.validCase?.id ?? null,
          expedienteReferencia: ctx.validCase?.reference ?? null,
          expedienteNombre: ctx.validCase ? `${ctx.validCase.reference} · ${ctx.validCase.title}` : null,
          documentosUsados: usedDocs,
          totalFuentes: citations.length,
        },
      });

      sendSse(res, 'done', { message: serializeMessage(updated), citations });
      res.end();
    } catch (error) {
      const message =
        error instanceof ProviderNotConfiguredError || error instanceof LlmProviderFailedError
          ? error.message
          : 'No se pudo completar la consulta con el asistente.';
      await updateMessagePg(pending.id, { content: fullText || message, status: 'failed' });
      sendSse(res, 'error', { message });
      res.end();
    }
  });

  // ---- AI Audit Summary Q&A (Strictly RBAC-scoped & Grounded in audit_log) ----
  const handleAuditAiSummary = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const auth = req.auth!;
    const allowedTypes = req.allowedAuditTypes ?? [];
    const question = String(req.body?.question ?? req.body?.pregunta ?? '').trim();
    if (question.length < 3 || question.length > 600) {
      res.status(422).json({ message: 'Escribe una pregunta entre 3 y 600 caracteres.' });
      return;
    }

    const [orgUsers, orgCases] = await Promise.all([
      listUsersByOrgPg(auth.organization.id),
      listCasesPg(auth.organization.id),
    ]);

    const parsed = parseAuditQuestionFilters(question, orgUsers, orgCases, allowedTypes);

    if (parsed.restrictedScopeMentioned) {
      res.json({
        data: {
          answer: `Tu rol (**${formatAuditRoleLabel(auth.user.role)}**) solo permite consultar y resumir eventos de **expedientes**, **documentos** y **consultas IA**. Los eventos de inicios de sesión y gestión de usuarios o roles están restringidos al rol Administrador.`,
          roleScope: allowedTypes,
          filtersApplied: {
            rangoFechas: parsed.dateLabel,
            usuario: parsed.matchedUser?.name ?? null,
            expediente: parsed.matchedCase?.reference ?? parsed.explicitCaseRef ?? null,
            tipoObjeto: parsed.tipoObjetoHint,
          },
          totalMatched: 0,
          sourceEvents: [],
        },
      });
      return;
    }

    // Query audit_log strictly scoped to workspace_id + allowedTypes + parsed filters
    const queryResult = await queryAuditLogPg({
      workspaceId: auth.organization.id,
      allowedTypes,
      usuarioId: parsed.matchedUser?.id,
      expedienteId: parsed.matchedCase?.id,
      expedienteRef: !parsed.matchedCase && parsed.explicitCaseRef ? parsed.explicitCaseRef : undefined,
      tipoObjeto: parsed.tipoObjetoHint && allowedTypes.includes(parsed.tipoObjetoHint) ? parsed.tipoObjetoHint : '',
      from: parsed.from,
      to: parsed.to,
      page: 1,
      perPage: 120,
    });

    let matchedEvents: AuditLogRecord[] = queryResult.data;
    if (parsed.actionFilterList && parsed.actionFilterList.length > 0) {
      const actionSet = new Set(parsed.actionFilterList);
      matchedEvents = matchedEvents.filter((ev) => actionSet.has(ev.accion));
    }

    const sourceSlice = matchedEvents.slice(0, 50);

    if (sourceSlice.length === 0) {
      const criteriaBits: string[] = [];
      if (parsed.dateLabel) criteriaBits.push(`periodo: ${parsed.dateLabel}`);
      if (parsed.matchedUser) criteriaBits.push(`usuario: ${parsed.matchedUser.name}`);
      if (parsed.matchedCase) criteriaBits.push(`expediente: ${parsed.matchedCase.reference}`);
      else if (parsed.explicitCaseRef) criteriaBits.push(`expediente: ${parsed.explicitCaseRef}`);
      if (parsed.actionFilterList) criteriaBits.push('tipo de acción consultado');

      const detailScope = criteriaBits.length > 0 ? ` (${criteriaBits.join(', ')})` : '';
      res.json({
        data: {
          answer: `No se encontró información en el registro de auditoría de este espacio de trabajo para tu consulta${detailScope}. Verifica las fechas, el código de expediente o los permisos de tu rol.`,
          roleScope: allowedTypes,
          filtersApplied: {
            rangoFechas: parsed.dateLabel,
            usuario: parsed.matchedUser?.name ?? null,
            expediente: parsed.matchedCase?.reference ?? parsed.explicitCaseRef ?? null,
            tipoObjeto: parsed.tipoObjetoHint,
          },
          totalMatched: 0,
          sourceEvents: [],
        },
      });
      return;
    }

    // Enrich cases and documents referenced in matched events with real brief content summaries
    const [allDocs, versionsById] = await Promise.all([
      listDocumentsPg(auth.organization.id, true),
      listCurrentVersionsForOrgPg(auth.organization.id),
    ]);
    const casesById = new Map(orgCases.map((c) => [c.id, c]));
    const docsById = new Map(allDocs.map((d) => [d.id, d]));

    const aiInputs: AuditAiEventInput[] = sourceSlice.map((ev) => {
      let contextoObjeto: string | null = null;
      const expIdFromDetail =
        typeof ev.detalle?.expedienteId === 'string'
          ? ev.detalle.expedienteId
          : typeof ev.detalle?.caseId === 'string'
            ? ev.detalle.caseId
            : null;

      if (ev.tipoObjeto === 'expediente' && ev.objetoId) {
        const c = casesById.get(ev.objetoId);
        if (c) {
          const desc = c.description ? ` — ${c.description.slice(0, 220)}` : '';
          contextoObjeto = `Expediente ${c.reference}: ${c.title} (materia: ${c.matter}, estado: ${c.status})${desc}`;
        }
      } else if (ev.tipoObjeto === 'documento' && ev.objetoId) {
        const d = docsById.get(ev.objetoId);
        if (d) {
          const parentCase = casesById.get(d.caseId);
          const ver = d.currentVersionId ? versionsById.get(d.currentVersionId) : null;
          const excerpt = ver?.extractedText
            ? ver.extractedText.replace(/\s+/g, ' ').trim().slice(0, 220)
            : d.description?.slice(0, 220) || '';
          const expTag = parentCase ? ` [Expediente ${parentCase.reference}: ${parentCase.title}]` : '';
          contextoObjeto = `Documento “${d.title}”${expTag}${excerpt ? ` — Extracto: ${excerpt}` : ''}`;
        }
      } else if (ev.tipoObjeto === 'consulta_ia' && expIdFromDetail) {
        const c = casesById.get(expIdFromDetail);
        if (c) {
          contextoObjeto = `Expediente consultado ${c.reference}: ${c.title}${c.description ? ` — ${c.description.slice(0, 160)}` : ''}`;
        }
      }

      return {
        id: ev.id,
        fechaHora: ev.fechaHora,
        usuarioNombre: ev.usuarioNombre,
        rol: formatAuditRoleLabel(ev.rol),
        accion: ev.accion,
        accionLabel: formatAuditActionLabel(ev.accion),
        tipoObjeto: ev.tipoObjeto,
        objetoId: ev.objetoId,
        objetoNombre: ev.objetoNombre,
        detalleResumen: formatAuditDetailSummary(ev),
        detalle: ev.detalle,
        ip: ev.ip,
        contextoObjeto,
      };
    });

    let answer: string;
    try {
      answer = await summarizeAuditWithGemini({
        question,
        events: aiInputs,
        roleLabel: formatAuditRoleLabel(auth.user.role),
        allowedTypes: [...allowedTypes],
        workspaceName: auth.organization.name,
        nowIso: new Date().toISOString(),
      });
    } catch (error) {
      console.warn('[ai-service] Falling back to deterministic grounded audit summary:', error instanceof Error ? error.message : error);
      answer = buildDeterministicAuditSummary(aiInputs, question);
    }

    res.json({
      data: {
        answer,
        roleScope: allowedTypes,
        filtersApplied: {
          rangoFechas: parsed.dateLabel,
          usuario: parsed.matchedUser?.name ?? null,
          expediente: parsed.matchedCase?.reference ?? parsed.explicitCaseRef ?? null,
          tipoObjeto: parsed.tipoObjetoHint,
        },
        totalMatched: matchedEvents.length,
        sourceEvents: sourceSlice.map(serializeAuditLogRecord),
      },
    });
  });

  api.post('/auditoria/resumen-ia', requireAuditAccessPg, handleAuditAiSummary);
  api.post('/audit/ai-summary', requireAuditAccessPg, handleAuditAiSummary);

  for (const base of ['/conversaciones', '/conversations']) {
    api.get(base, requirePermissionPg('assistant.use'), listConversations);
    api.post(base, requirePermissionPg('assistant.use'), createConversation);
    api.get(`${base}/:id`, requirePermissionPg('assistant.use'), getConversation);
    api.delete(`${base}/:id`, requirePermissionPg('assistant.use'), deleteConversation);
    api.post(`${base}/:id/mensajes`, requirePermissionPg('assistant.use'), handleAssistantMessage);
    api.post(`${base}/:id/messages`, requirePermissionPg('assistant.use'), handleAssistantMessage);
    api.post(`${base}/:id/flujo`, requirePermissionPg('assistant.use'), handleAssistantStream);
    api.post(`${base}/:id/stream`, requirePermissionPg('assistant.use'), handleAssistantStream);
  }

  app.use('/api/v1', api);
  app.use(serviceErrorHandler('ai-service'));
  return app;
}
