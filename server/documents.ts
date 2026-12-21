import mammoth from 'mammoth';
import WordExtractor from 'word-extractor';
import { extractText } from 'unpdf';
import { db, newId, serializeDocument } from './store.ts';
import type { DocumentChunkRecord, DocumentRecord, DocumentVersionRecord, RagSource } from './types.ts';

const CHUNK_WORDS = 240;
const CHUNK_OVERLAP = 40;
const MAX_SOURCE_CHARS = 100_000;
const MAX_EXCERPT_CHARS = 800;

const STOP_WORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a', 'en', 'con', 'por',
  'para', 'que', 'se', 'su', 'sus', 'y', 'o', 'u', 'e', 'es', 'son', 'fue', 'ser', 'como', 'mas',
  'pero', 'si', 'no', 'le', 'les', 'lo', 'me', 'te', 'nos', 'mi', 'tu', 'cual', 'cuales', 'quien',
  'quienes', 'donde', 'cuando', 'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas',
  'aquel', 'aquella', 'entre', 'sobre', 'sin', 'hasta', 'desde', 'hacia', 'ante', 'bajo', 'segun',
  'hay', 'tiene', 'tienen', 'puede', 'pueden', 'todo', 'toda', 'todos', 'todas', 'uno', 'dos',
]);

const EXTERNAL_LEGAL_PATTERN =
  /conocimiento\s+jur[ií]dico|doctrina|fuera\s+del\s+expediente|contexto\s+legal\s+general|en\s+t[eé]rminos\s+generales|complementa(?:r)?\s+con\s+(?:la\s+)?(?:norma|ley|doctrina)|informaci[oó]n\s+externa/iu;

export function wantsExternalLegalContext(question: string): boolean {
  return EXTERNAL_LEGAL_PATTERN.test(question);
}

export function normalizeText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeQuery(query: string): string[] {
  const normalized = normalizeText(query);
  if (!normalized) return [];
  const raw = normalized.split(' ').filter((token) => token.length >= 2);
  const meaningful = raw.filter((token) => !STOP_WORDS.has(token));
  const unique = Array.from(new Set(meaningful.length > 0 ? meaningful : raw));
  return unique.slice(0, 24);
}

function cleanPageText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function detectMimeFromBuffer(buffer: Buffer | null | undefined): string | null {
  if (!buffer || buffer.byteLength < 4) return null;
  // %PDF-
  if (
    buffer.byteLength >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  // PNG: 89 50 4E 47
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: 47 49 46 38
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.byteLength >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  // Legacy MS Word (.doc) OLE2 Compound File: D0 CF 11 E0 A1 B1 1A E1
  if (
    buffer.byteLength >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  ) {
    return 'application/msword';
  }
  // OOXML Word (.docx): ZIP header (PK\x03\x04) containing word/ entries
  if (
    buffer.byteLength >= 30 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04 &&
    (buffer.includes('word/document.xml') || buffer.includes('word/'))
  ) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return null;
}

const SCANNER_WATERMARK_PATTERN =
  /\b(?:scanned\s+with\s+camscanner|escaneado\s+con\s+camscanner|camscanner|adobe\s+scan|microsoft\s+lens|tapscanner|genius\s+scan|cs\s+camscanner|p[áa]gina\s+\d+\s*(?:de|\/)\s*\d+|page\s+\d+\s*(?:of|\/)\s*\d+)\b/giu;

export function stripScannerWatermarks(text: string): string {
  return text.replace(SCANNER_WATERMARK_PATTERN, ' ').replace(/\s+/g, ' ').trim();
}

export function needsVisualOcr(params: {
  extractedText: string;
  pages: string[];
  mimeType: string;
  fileName: string;
  buffer?: Buffer;
}): boolean {
  const lowerMime = (params.mimeType || '').toLowerCase();
  const lowerName = (params.fileName || '').toLowerCase();
  const detected = detectMimeFromBuffer(params.buffer);
  const isPdfOrImage =
    detected === 'application/pdf' ||
    Boolean(detected?.startsWith('image/')) ||
    lowerMime.includes('pdf') ||
    lowerName.endsWith('.pdf') ||
    lowerMime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(lowerName);

  if (!isPdfOrImage) return false;

  const cleaned = stripScannerWatermarks(params.extractedText || '');
  const meaningfulAlnum = cleaned.replace(/[^\p{L}\p{N}]+/gu, '').length;
  if (meaningfulAlnum < 40) return true;

  const pageCount = Math.max(1, params.pages.length);
  if (pageCount > 1 && meaningfulAlnum / pageCount < 35) {
    return true;
  }

  return false;
}

function decodeRtfToText(rawRtf: string): string {
  const cp1252Map: Record<number, string> = {
    0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x91: '‘',
    0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—',
  };
  let text = rawRtf
    .replace(/\{\\\*(?:[^{}]|\{[^{}]*\})*\}/g, ' ')
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict|header|footer)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, ' ')
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\line\b/g, '\n')
    .replace(/\\tab\b/g, '\t')
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return cp1252Map[code] ?? String.fromCharCode(code);
    })
    .replace(/\\u(-?\d+)\??/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return String.fromCharCode(code < 0 ? code + 65536 : code);
    })
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/[{}]/g, '');
  return cleanPageText(text);
}

function splitWordPages(rawText: string): { text: string; pages: string[] } {
  const pages = rawText
    .split('\f')
    .map(cleanPageText)
    .filter((p) => p.length > 0);
  if (pages.length === 0) return { text: '', pages: [] };
  return { text: pages.join('\n\n').trim(), pages };
}

async function extractDocxText(buffer: Buffer): Promise<{ text: string; pages: string[] }> {
  const result = await mammoth.extractRawText({ buffer });
  return splitWordPages(String(result?.value ?? ''));
}

async function extractLegacyDocText(buffer: Buffer): Promise<{ text: string; pages: string[] }> {
  // Handle RTF files saved with .doc extension (common in MS Word)
  const head = buffer.subarray(0, 16).toString('latin1').trimStart();
  if (head.startsWith('{\\rtf')) {
    return splitWordPages(decodeRtfToText(buffer.toString('latin1')));
  }

  const extractor = new WordExtractor();
  const extracted = await extractor.extract(buffer);
  const sections: string[] = [];
  const pushUnique = (part: string | undefined | null) => {
    const cleaned = cleanPageText(String(part ?? ''));
    if (cleaned && !sections.includes(cleaned)) sections.push(cleaned);
  };

  pushUnique(extracted.getHeaders?.({ includeFooters: false }));
  pushUnique(extracted.getBody());
  pushUnique(extracted.getTextboxes?.({ includeHeadersAndFooters: false }));
  pushUnique(extracted.getFootnotes?.());
  pushUnique(extracted.getEndnotes?.());
  pushUnique(extracted.getFooters?.());

  return splitWordPages(sections.join('\n\n'));
}

export async function extractDocumentText(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
): Promise<{ text: string; pages: string[] }> {
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (fileName || '').toLowerCase();
  const detected = detectMimeFromBuffer(buffer);

  if (detected === 'application/pdf' || lowerMime.includes('pdf') || lowerName.endsWith('.pdf')) {
    // Copy into an isolated ArrayBuffer because unpdf/pdfjs transfers and detaches the backing buffer.
    const data = new Uint8Array(buffer.byteLength);
    data.set(buffer);
    const extracted = await extractText(data, { mergePages: false });
    const rawPages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? '')];
    const pages = rawPages.map((page) => cleanPageText(String(page ?? '')));
    const combined = pages.filter((p) => p.length > 0).join('\n\n').trim();
    return { text: combined, pages };
  }

  const isDocx =
    detected === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerMime.includes('wordprocessingml') ||
    lowerName.endsWith('.docx');
  const isDoc =
    detected === 'application/msword' ||
    lowerMime.includes('msword') ||
    lowerName.endsWith('.doc');

  if (isDocx) {
    try {
      const res = await extractDocxText(buffer);
      if (res.text) return res;
    } catch (err) {
      console.warn('[documents] mammoth .docx extraction failed, attempting .doc fallback:', err);
    }
    try {
      const fallback = await extractLegacyDocText(buffer);
      if (fallback.text) return fallback;
    } catch {
      /* ignore fallback error */
    }
    return { text: '', pages: [] };
  }

  if (isDoc) {
    try {
      const res = await extractLegacyDocText(buffer);
      if (res.text) return res;
    } catch (err) {
      console.warn('[documents] word-extractor .doc extraction failed, attempting .docx fallback:', err);
    }
    try {
      const fallback = await extractDocxText(buffer);
      if (fallback.text) return fallback;
    } catch {
      /* ignore fallback error */
    }
    return { text: '', pages: [] };
  }

  if (
    lowerMime.startsWith('text/') ||
    /\.(txt|md|markdown|csv|json|xml|log|rtf)$/i.test(lowerName)
  ) {
    const raw = buffer.toString('utf8');
    if (lowerName.endsWith('.rtf') || raw.trimStart().startsWith('{\\rtf')) {
      return splitWordPages(decodeRtfToText(buffer.toString('latin1')));
    }
    const pages = raw.split('\f').map(cleanPageText);
    const combined = pages.filter((p) => p.length > 0).join('\n\n').trim();
    return { text: combined, pages };
  }

  return { text: '', pages: [] };
}

export function buildChunksForVersion(version: DocumentVersionRecord): DocumentChunkRecord[] {
  const chunks: DocumentChunkRecord[] = [];
  const step = Math.max(1, CHUNK_WORDS - CHUNK_OVERLAP);
  let chunkIndex = 0;

  const pages = version.pages.length > 0 ? version.pages : version.extractedText ? [version.extractedText] : [];

  for (let i = 0; i < pages.length; i += 1) {
    const pageNumber = i + 1;
    const pageText = pages[i].trim();
    if (!pageText) continue;

    const words = pageText.split(/\s+/);
    if (words.length <= CHUNK_WORDS) {
      chunks.push({
        id: newId(),
        organizationId: version.organizationId,
        documentId: version.documentId,
        versionId: version.id,
        chunkIndex,
        page: pageNumber,
        text: pageText,
        normalized: normalizeText(pageText),
      });
      chunkIndex += 1;
      continue;
    }

    for (let start = 0; start < words.length; start += step) {
      const slice = words.slice(start, start + CHUNK_WORDS).join(' ').trim();
      if (!slice) break;
      chunks.push({
        id: newId(),
        organizationId: version.organizationId,
        documentId: version.documentId,
        versionId: version.id,
        chunkIndex,
        page: pageNumber,
        text: slice,
        normalized: normalizeText(slice),
      });
      chunkIndex += 1;
      if (start + CHUNK_WORDS >= words.length) break;
    }
  }

  return chunks;
}

export function indexVersionChunks(version: DocumentVersionRecord): DocumentChunkRecord[] {
  const chunks = buildChunksForVersion(version);
  db.documentChunks.set(version.id, chunks);
  return chunks;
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
    if (pos !== -1 && (bestPos === -1 || pos < bestPos)) {
      bestPos = pos;
    }
  }

  if (bestPos === -1) {
    return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
  }

  const start = Math.max(0, bestPos - Math.floor(maxChars * 0.28));
  const end = Math.min(clean.length, start + maxChars);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export interface SearchHit {
  document: ReturnType<typeof serializeDocument>;
  score: number;
  excerpt: string;
  page: number | null;
  match: 'exact';
  highlights: string[];
}

export function searchOrganizationDocuments(params: {
  organizationId: string;
  query: string;
  caseId?: string;
  categoryId?: string;
}): SearchHit[] {
  const phrase = normalizeText(params.query);
  const tokens = tokenizeQuery(params.query);
  if (!phrase && tokens.length === 0) return [];

  const hits: SearchHit[] = [];

  for (const doc of db.documents.values()) {
    if (doc.organizationId !== params.organizationId || doc.archivedAt) continue;
    if (params.caseId && doc.caseId !== params.caseId) continue;
    if (params.categoryId && doc.categoryId !== params.categoryId) continue;

    const titleNorm = normalizeText(`${doc.title} ${doc.description ?? ''}`);
    const titleMatch = scoreNormalized(titleNorm, phrase, tokens);

    let bestChunk: DocumentChunkRecord | null = null;
    let bestChunkScore = 0;
    let bestChunkTokens: string[] = [];

    if (doc.currentVersionId) {
      const chunks = db.documentChunks.get(doc.currentVersionId) ?? [];
      for (const chunk of chunks) {
        const res = scoreNormalized(chunk.normalized, phrase, tokens);
        if (res.score > bestChunkScore) {
          bestChunkScore = res.score;
          bestChunk = chunk;
          bestChunkTokens = res.matchedTokens;
        }
      }
    }

    const totalScore = titleMatch.score * 1.35 + bestChunkScore;
    if (totalScore <= 0) continue;

    const highlights = Array.from(new Set([...titleMatch.matchedTokens, ...bestChunkTokens]));
    const excerpt = bestChunk
      ? buildExcerpt(bestChunk.text, tokens, 360)
      : (doc.description?.trim() || doc.title);

    hits.push({
      document: serializeDocument(doc),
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

export function buildRagSources(params: {
  organizationId: string;
  question: string;
  caseId?: string | null;
  documentIds?: string[];
}): RagSource[] {
  const phrase = normalizeText(params.question);
  const tokens = tokenizeQuery(params.question);
  const requestedIds = (params.documentIds ?? []).filter((id) => typeof id === 'string' && id.trim().length > 0);

  if (requestedIds.length > 0) {
    const sources: RagSource[] = [];
    for (const docId of requestedIds) {
      const doc = db.documents.get(docId);
      if (!doc || doc.organizationId !== params.organizationId || doc.archivedAt) continue;
      if (params.caseId && doc.caseId !== params.caseId) continue;
      if (!doc.currentVersionId) continue;
      const version = db.documentVersions.get(doc.currentVersionId);
      if (!version || version.extractedText.trim().length === 0) continue;

      let chunks = db.documentChunks.get(version.id) ?? [];
      if (chunks.length === 0) {
        chunks = indexVersionChunks(version);
      }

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
  for (const doc of db.documents.values()) {
    if (doc.organizationId !== params.organizationId || doc.archivedAt) continue;
    if (params.caseId && doc.caseId !== params.caseId) continue;
    if (!doc.currentVersionId) continue;
    const version = db.documentVersions.get(doc.currentVersionId);
    if (!version || version.extractedText.trim().length === 0) continue;
    const chunks = db.documentChunks.get(version.id) ?? [];
    for (const chunk of chunks) {
      const res = scoreNormalized(chunk.normalized, phrase, tokens);
      if (res.score > 0) {
        scored.push({ doc, version, chunk, score: res.score });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 6);
  return top.map((item, idx) => ({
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
