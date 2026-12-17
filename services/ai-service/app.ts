import express from 'express';
import type { Response } from 'express';
import { wantsExternalLegalContext } from '../../server/documents.ts';
import {
  LlmProviderFailedError,
  ProviderNotConfiguredError,
  answerWithGemini,
  streamWithGemini,
} from '../../server/gemini.ts';
import { paginate, serializeConversation, serializeMessage } from '../../server/store.ts';
import type { CitationItem, RagSource } from '../../server/types.ts';
import {
  createConversationPg,
  createMessagePg,
  deleteConversationPg,
  getCasePg,
  getConversationPg,
  listConversationsPg,
  listCurrentVersionsForOrgPg,
  listDocumentsPg,
  listMessagesPg,
  recordAuditPg,
  touchConversationPg,
  updateMessagePg,
} from '../../src/db/repository.ts';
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

export function createAiServiceApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'ai-service', database: 'postgresql' });
  });

  const api = express.Router();
  api.use(requireAuthPg);

  const listConversations = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const list = await listConversationsPg(auth.organization.id, auth.user.id);
    res.json(paginate(list.map(serializeConversation), req.query.page, req.query.perPage));
  });

  const createConversation = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const caseId = req.body?.caseId ? String(req.body.caseId).trim() : null;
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
    res.json({
      data: {
        ...serializeConversation(conv),
        messages: msgs.map(serializeMessage),
      },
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

  const prepareTurn = async (req: AuthedRequest, res: Response) => {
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
      ? req.body.documentIds.map((v: unknown) => String(v))
      : [];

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
    await touchConversationPg(conv.id, nextTitle);

    const [docs, versionsById] = await Promise.all([
      listDocumentsPg(auth.organization.id, false),
      listCurrentVersionsForOrgPg(auth.organization.id),
    ]);
    const sources = buildRagSourcesStateless({
      docs,
      versionsById,
      question,
      caseId,
      documentIds,
    });
    const allowExternalLegal = wantsExternalLegalContext(question);

    return { auth, conv, question, history, userMessage, sources, allowExternalLegal };
  };

  const handleAssistantMessage = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const ctx = await prepareTurn(req, res);
    if (!ctx) return;

    const citations = toCitations(ctx.sources);
    if (ctx.sources.length === 0 && !ctx.allowExternalLegal) {
      const noSourceMsg = await createMessagePg({
        organizationId: ctx.auth.organization.id,
        conversationId: ctx.conv.id,
        role: 'assistant',
        content: 'No encontré texto extraído en los documentos seleccionados para responder esta pregunta. Selecciona un documento indexado o procesa el PDF primero.',
        status: 'completed',
        citations: [],
      });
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
      await recordAuditPg({
        organizationId: ctx.auth.organization.id,
        actorId: ctx.auth.user.id,
        action: 'assistant.query',
        resourceType: 'conversation',
        resourceId: ctx.conv.id,
        changes: { sourcesCount: citations.length },
        ipAddress: req.ip ?? null,
      });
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

  const handleAssistantStream = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const ctx = await prepareTurn(req, res);
    if (!ctx) return;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const citations = toCitations(ctx.sources);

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

      await recordAuditPg({
        organizationId: ctx.auth.organization.id,
        actorId: ctx.auth.user.id,
        action: 'assistant.query',
        resourceType: 'conversation',
        resourceId: ctx.conv.id,
        changes: { sourcesCount: citations.length },
        ipAddress: req.ip ?? null,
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
