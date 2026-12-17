import type { NextFunction, Request, Response } from 'express';
import { buildChunksForVersion, normalizeText, tokenizeQuery } from '../../server/documents.ts';
import type { DocumentChunkRecord, DocumentRecord, DocumentVersionRecord, RagSource } from '../../server/types.ts';
import { serializeDocument } from '../../server/store.ts';

const MAX_SOURCE_CHARS = 100_000;
const MAX_EXCERPT_CHARS = 800;

export function parseFilterDate(input: unknown): number | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const isoLike = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const parsed = Date.parse(isoLike);
  return Number.isNaN(parsed) ? null : parsed;
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function serviceErrorHandler(serviceName: string) {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    const status = (err as { status?: number })?.status;
    if (status === 413 || (err as { code?: string })?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ message: 'El archivo supera el tamaño máximo permitido (25 MB).' });
      return;
    }
    console.error(`[LegalCloud][${serviceName}] Unhandled error:`, err);
    if (res.headersSent) return;
    res.status(500).json({ message: 'Ocurrió un error interno en el servicio. Inténtalo nuevamente.' });
  };
}

function scoreNormalized(haystack: string, needlePhrase: string, tokens: string[]): {
  score: number;
  matchedTokens: string[];
} {
  if (!haystack || (tokens.length === 0 && !needlePhrase)) {
    return { score: 0, matchedTokens: [] };
  }
  let score = 0;
  const matchedTokens: string[] = [];

  if (needlePhrase.length >= 3 && haystack.includes(needlePhrase)) {
    score += 8;
  }

  for (const token of tokens) {
    let idx = haystack.indexOf(token);
    if (idx === -1) continue;
    matchedTokens.push(token);
    let occurrences = 0;
    while (idx !== -1 && occurrences < 6) {
      occurrences += 1;
      idx = haystack.indexOf(token, idx + token.length);
    }
    score += 2 + Math.min(occurrences, 4) * 0.6;
  }

  if (tokens.length > 0 && matchedTokens.length === tokens.length) {
    score += 4;
  }

  return { score, matchedTokens };
}

function buildExcerpt(text: string, tokens: string[], maxChars = MAX_EXCERPT_CHARS): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const lower = clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let bestPos = -1;
  for (const token of tokens) {
    const pos = lower.indexOf(token);
    if (pos !== -1 && (bestPos === -1 || pos < bestPos)) bestPos = pos;
  }
  if (bestPos === -1) return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
  const start = Math.max(0, bestPos - Math.floor(maxChars * 0.28));
  const end = Math.min(clean.length, start + maxChars);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

export function searchDocumentsStateless(params: {
  docs: DocumentRecord[];
  versionsById: Map<string, DocumentVersionRecord>;
  query: string;
  caseId?: string;
  categoryId?: string;
}) {
  const phrase = normalizeText(params.query);
  const tokens = tokenizeQuery(params.query);
  if (!phrase && tokens.length === 0) return [];

  const hits: Array<{
    document: ReturnType<typeof serializeDocument>;
    score: number;
    excerpt: string;
    page: number | null;
    match: 'exact';
    highlights: string[];
  }> = [];

  for (const doc of params.docs) {
    if (doc.archivedAt) continue;
    if (params.caseId && doc.caseId !== params.caseId) continue;
    if (params.categoryId && doc.categoryId !== params.categoryId) continue;

    const titleNorm = normalizeText(`${doc.title} ${doc.description ?? ''}`);
    const titleMatch = scoreNormalized(titleNorm, phrase, tokens);

    let bestChunk: DocumentChunkRecord | null = null;
    let bestChunkScore = 0;
    let bestChunkTokens: string[] = [];

    if (doc.currentVersionId) {
      const version = params.versionsById.get(doc.currentVersionId);
      if (version && version.extractedText.trim()) {
        const chunks = buildChunksForVersion(version);
        for (const chunk of chunks) {
          const res = scoreNormalized(chunk.normalized, phrase, tokens);
          if (res.score > bestChunkScore) {
            bestChunkScore = res.score;
            bestChunk = chunk;
            bestChunkTokens = res.matchedTokens;
          }
        }
      }
    }

    const totalScore = titleMatch.score * 1.35 + bestChunkScore;
    if (totalScore <= 0) continue;

    const highlights = Array.from(new Set([...titleMatch.matchedTokens, ...bestChunkTokens]));
    const excerpt = bestChunk
      ? buildExcerpt(bestChunk.text, tokens, 360)
      : doc.description?.trim() || doc.title;

    const currentVer = doc.currentVersionId ? params.versionsById.get(doc.currentVersionId) ?? null : null;
    hits.push({
      document: serializeDocument(doc, currentVer),
      score: Math.round(totalScore * 100) / 100,
      excerpt,
      page: bestChunk ? bestChunk.page : null,
      match: 'exact',
      highlights,
    });
  }

  return hits.sort((a, b) => b.score - a.score);
}

function formatVersionContentForRag(version: DocumentVersionRecord): string {
  const nonEmptyPages = version.pages
    .map((text, idx) => ({ page: idx + 1, text: text.trim() }))
    .filter((entry) => entry.text.length > 0);

  let combined: string;
  if (nonEmptyPages.length > 1) {
    combined = nonEmptyPages.map((entry) => `[Página ${entry.page}]\n${entry.text}`).join('\n\n');
  } else if (nonEmptyPages.length === 1) {
    combined = nonEmptyPages[0].text;
  } else {
    combined = version.extractedText.trim();
  }
  if (combined.length > MAX_SOURCE_CHARS) {
    return `${combined.slice(0, MAX_SOURCE_CHARS)}\n\n[Texto truncado por longitud máxima]`;
  }
  return combined;
}

export function buildRagSourcesStateless(params: {
  docs: DocumentRecord[];
  versionsById: Map<string, DocumentVersionRecord>;
  question: string;
  caseId?: string | null;
  documentIds?: string[];
}): RagSource[] {
  const phrase = normalizeText(params.question);
  const tokens = tokenizeQuery(params.question);
  const requestedIds = (params.documentIds ?? []).filter((id) => typeof id === 'string' && id.trim().length > 0);
  const docsById = new Map(params.docs.map((d) => [d.id, d]));

  if (requestedIds.length > 0) {
    const sources: RagSource[] = [];
    for (const docId of requestedIds) {
      const doc = docsById.get(docId);
      if (!doc || doc.archivedAt) continue;
      if (params.caseId && doc.caseId !== params.caseId) continue;
      if (!doc.currentVersionId) continue;
      const version = params.versionsById.get(doc.currentVersionId);
      if (!version || version.extractedText.trim().length === 0) continue;

      const chunks = buildChunksForVersion(version);
      let bestChunk: DocumentChunkRecord | null = null;
      let bestScore = -1;
      for (const chunk of chunks) {
        const res = scoreNormalized(chunk.normalized, phrase, tokens);
        if (res.score > bestScore) {
          bestScore = res.score;
          bestChunk = chunk;
        }
      }
      const fallbackChunk = bestChunk ?? chunks[0] ?? null;
      const excerpt = fallbackChunk
        ? buildExcerpt(fallbackChunk.text, tokens, MAX_EXCERPT_CHARS)
        : buildExcerpt(version.extractedText, tokens, MAX_EXCERPT_CHARS);

      sources.push({
        reference: sources.length + 1,
        documentId: doc.id,
        versionId: version.id,
        title: doc.title,
        page: fallbackChunk ? fallbackChunk.page : version.pages.length > 0 ? 1 : null,
        excerpt,
        content: formatVersionContentForRag(version),
        relevance: bestScore > 0 ? Math.min(1, Math.round((bestScore / 20) * 100) / 100) : 0.75,
      });
    }
    return sources;
  }

  const scored: Array<{ doc: DocumentRecord; version: DocumentVersionRecord; chunk: DocumentChunkRecord; score: number }> = [];
  for (const doc of params.docs) {
    if (doc.archivedAt) continue;
    if (params.caseId && doc.caseId !== params.caseId) continue;
    if (!doc.currentVersionId) continue;
    const version = params.versionsById.get(doc.currentVersionId);
    if (!version || version.extractedText.trim().length === 0) continue;
    const chunks = buildChunksForVersion(version);
    for (const chunk of chunks) {
      const res = scoreNormalized(chunk.normalized, phrase, tokens);
      if (res.score > 0) scored.push({ doc, version, chunk, score: res.score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 6).map((item, idx) => ({
    reference: idx + 1,
    documentId: item.doc.id,
    versionId: item.version.id,
    title: item.doc.title,
    page: item.chunk.page,
    excerpt: buildExcerpt(item.chunk.text, tokens, MAX_EXCERPT_CHARS),
    content: item.chunk.text,
    relevance: Math.min(1, Math.round((item.score / 20) * 100) / 100),
  }));
}
