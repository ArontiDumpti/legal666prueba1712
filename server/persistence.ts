import fs from 'node:fs/promises';
import path from 'node:path';
import { indexVersionChunks } from './documents.ts';
import { db, normalizeCaseClassification } from './store.ts';
import type {
  AccessTokenRecord,
  AssistantMessageRecord,
  AuditEventRecord,
  CaseRecord,
  CategoryRecord,
  ConversationRecord,
  DocumentRecord,
  DocumentVersionRecord,
  NotificationRecord,
  OrganizationRecord,
  ProcessingJobRecord,
  SearchHistoryRecord,
  SuperAdminRecord,
  SuperAdminSessionRecord,
  UserRecord,
} from './types.ts';

const STATE_FILENAME = 'state.json';
const BLOBS_DIRNAME = 'blobs';
const PERSIST_DEBOUNCE_MS = 800;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

type SerializedDocumentVersion = Omit<DocumentVersionRecord, 'content'>;

interface PersistedSnapshot {
  schemaVersion: 1;
  savedAt: string;
  organizations: OrganizationRecord[];
  users: UserRecord[];
  superAdmins: SuperAdminRecord[];
  accessTokens: AccessTokenRecord[];
  superAdminSessions: SuperAdminSessionRecord[];
  categories: CategoryRecord[];
  cases: CaseRecord[];
  documents: DocumentRecord[];
  documentVersions: SerializedDocumentVersion[];
  processingJobs: ProcessingJobRecord[];
  conversations: ConversationRecord[];
  messages: AssistantMessageRecord[];
  notifications: NotificationRecord[];
  auditEvents: AuditEventRecord[];
  searchHistory: SearchHistoryRecord[];
}

let resolvedDataDir: string | null = null;
let persistenceReady = false;
let dirty = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let activeWrite: Promise<void> = Promise.resolve();
const writtenBlobIds = new Set<string>();

function resolveConfiguredDataDir(): string | null {
  const raw = String(process.env.LEGALCLOUD_DATA_DIR ?? '').trim();
  if (!raw) return null;
  const cleaned =
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
      ? raw.slice(1, -1).trim()
      : raw;
  return cleaned ? path.resolve(cleaned) : null;
}

function blobPathForVersion(dataDir: string, versionId: string): string | null {
  if (!SAFE_ID_RE.test(versionId)) return null;
  return path.join(dataDir, BLOBS_DIRNAME, `${versionId}.bin`);
}

export function isPersistenceEnabled(): boolean {
  return Boolean(resolvedDataDir && persistenceReady);
}

export function getPersistenceDataDir(): string | null {
  return resolvedDataDir;
}

export async function loadPersistedStore(): Promise<void> {
  resolvedDataDir = resolveConfiguredDataDir();
  persistenceReady = false;
  writtenBlobIds.clear();

  if (!resolvedDataDir) {
    return;
  }

  const blobsDir = path.join(resolvedDataDir, BLOBS_DIRNAME);
  try {
    await fs.mkdir(blobsDir, { recursive: true });
    persistenceReady = true;
  } catch (err) {
    console.error(`[LegalCloud] Failed to initialize LEGALCLOUD_DATA_DIR (${resolvedDataDir}):`, err);
    return;
  }

  const stateFile = path.join(resolvedDataDir, STATE_FILENAME);
  let rawJson: string;
  try {
    rawJson = await fs.readFile(stateFile, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      console.log(`[LegalCloud] Persistent storage initialized at ${resolvedDataDir} (fresh state).`);
      return;
    }
    console.error(`[LegalCloud] Failed to read ${stateFile}:`, err);
    return;
  }

  let snapshot: Partial<PersistedSnapshot>;
  try {
    snapshot = JSON.parse(rawJson) as Partial<PersistedSnapshot>;
  } catch (err) {
    console.error(`[LegalCloud] Corrupted snapshot in ${stateFile}; starting with empty memory state:`, err);
    return;
  }

  const now = Date.now();

  db.organizations.clear();
  for (const item of snapshot.organizations ?? []) {
    if (item?.id) db.organizations.set(item.id, item);
  }

  db.users.clear();
  for (const item of snapshot.users ?? []) {
    if (item?.id) db.users.set(item.id, item);
  }

  db.superAdmins.clear();
  for (const item of snapshot.superAdmins ?? []) {
    if (item?.id) db.superAdmins.set(item.id, item);
  }

  db.accessTokens.clear();
  for (const item of snapshot.accessTokens ?? []) {
    if (item?.tokenHash && Date.parse(item.expiresAt) > now) {
      db.accessTokens.set(item.tokenHash, item);
    }
  }

  db.superAdminSessions.clear();
  for (const item of snapshot.superAdminSessions ?? []) {
    if (item?.sessionHash && Date.parse(item.expiresAt) > now) {
      db.superAdminSessions.set(item.sessionHash, item);
    }
  }

  db.categories.clear();
  for (const item of snapshot.categories ?? []) {
    if (item?.id) db.categories.set(item.id, item);
  }

  db.cases.clear();
  for (const item of snapshot.cases ?? []) {
    if (!item?.id) continue;
    const normalized = normalizeCaseClassification(item.matter, item.subMatter);
    db.cases.set(item.id, {
      ...item,
      matter: normalized ? normalized.matter : 'civil',
      subMatter: normalized ? normalized.subMatter : null,
    });
  }

  db.documents.clear();
  for (const item of snapshot.documents ?? []) {
    if (item?.id) db.documents.set(item.id, item);
  }

  db.documentVersions.clear();
  db.documentChunks.clear();
  for (const meta of snapshot.documentVersions ?? []) {
    if (!meta?.id) continue;
    let content: Buffer = Buffer.alloc(0);
    const blobFile = blobPathForVersion(resolvedDataDir, meta.id);
    if (blobFile) {
      try {
        content = await fs.readFile(blobFile);
        writtenBlobIds.add(meta.id);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') {
          console.warn(`[LegalCloud] Could not load blob for version ${meta.id}:`, err);
        }
      }
    }
    const version: DocumentVersionRecord = {
      ...meta,
      content,
      extractedText: typeof meta.extractedText === 'string' ? meta.extractedText : '',
      pages: Array.isArray(meta.pages) ? meta.pages : [],
    };
    db.documentVersions.set(version.id, version);
    if (version.extractedText.trim()) {
      indexVersionChunks(version);
    }
  }

  db.processingJobs.clear();
  for (const item of snapshot.processingJobs ?? []) {
    if (item?.id) db.processingJobs.set(item.id, item);
  }

  db.conversations.clear();
  for (const item of snapshot.conversations ?? []) {
    if (item?.id) db.conversations.set(item.id, item);
  }

  db.messages.clear();
  for (const item of snapshot.messages ?? []) {
    if (item?.id) db.messages.set(item.id, item);
  }

  db.notifications.clear();
  for (const item of snapshot.notifications ?? []) {
    if (item?.id) db.notifications.set(item.id, item);
  }

  db.auditEvents.length = 0;
  for (const item of (snapshot.auditEvents ?? []).slice(0, 5000)) {
    if (item?.id) db.auditEvents.push(item);
  }

  db.searchHistory.length = 0;
  for (const item of (snapshot.searchHistory ?? []).slice(0, 1000)) {
    if (item?.id) db.searchHistory.push(item);
  }

  console.log(
    `[LegalCloud] Loaded persisted state from ${resolvedDataDir} (${db.organizations.size} orgs, ${db.cases.size} cases, ${db.documents.size} docs).`,
  );
}

async function writeSnapshotToDisk(): Promise<void> {
  if (!resolvedDataDir || !persistenceReady) return;

  const dataDir = resolvedDataDir;
  const blobsDir = path.join(dataDir, BLOBS_DIRNAME);
  await fs.mkdir(blobsDir, { recursive: true });

  // 1. Write any newly uploaded binary document blobs
  const activeVersionIds = new Set<string>();
  const serializedVersions: SerializedDocumentVersion[] = [];

  for (const version of db.documentVersions.values()) {
    activeVersionIds.add(version.id);
    if (!writtenBlobIds.has(version.id) && version.content && version.content.length > 0) {
      const blobFile = blobPathForVersion(dataDir, version.id);
      if (blobFile) {
        await fs.writeFile(blobFile, version.content);
        writtenBlobIds.add(version.id);
      }
    }
    const { content: _omitContent, ...meta } = version;
    serializedVersions.push(meta);
  }

  // 2. Remove blobs for deleted versions so GCS bucket stays lean
  for (const cachedId of Array.from(writtenBlobIds)) {
    if (!activeVersionIds.has(cachedId)) {
      const blobFile = blobPathForVersion(dataDir, cachedId);
      if (blobFile) {
        await fs.unlink(blobFile).catch(() => {});
      }
      writtenBlobIds.delete(cachedId);
    }
  }

  // 3. Serialize JSON state (pruning expired tokens/sessions)
  const now = Date.now();
  const snapshot: PersistedSnapshot = {
    schemaVersion: 1,
    savedAt: new Date(now).toISOString(),
    organizations: Array.from(db.organizations.values()),
    users: Array.from(db.users.values()),
    superAdmins: Array.from(db.superAdmins.values()),
    accessTokens: Array.from(db.accessTokens.values()).filter((t) => Date.parse(t.expiresAt) > now),
    superAdminSessions: Array.from(db.superAdminSessions.values()).filter((s) => Date.parse(s.expiresAt) > now),
    categories: Array.from(db.categories.values()),
    cases: Array.from(db.cases.values()),
    documents: Array.from(db.documents.values()),
    documentVersions: serializedVersions,
    processingJobs: Array.from(db.processingJobs.values()),
    conversations: Array.from(db.conversations.values()),
    messages: Array.from(db.messages.values()),
    notifications: Array.from(db.notifications.values()),
    auditEvents: db.auditEvents.slice(0, 5000),
    searchHistory: db.searchHistory.slice(0, 1000),
  };

  const payload = JSON.stringify(snapshot);
  const stateFile = path.join(dataDir, STATE_FILENAME);
  const tempFile = path.join(dataDir, `${STATE_FILENAME}.tmp`);

  try {
    await fs.writeFile(tempFile, payload, 'utf8');
    await fs.rename(tempFile, stateFile);
  } catch {
    // Fallback for FUSE filesystems (e.g. Cloud Storage FUSE) where rename-over-existing may fail
    await fs.writeFile(stateFile, payload, 'utf8');
    await fs.unlink(tempFile).catch(() => {});
  }
}

function enqueueWrite(): Promise<void> {
  activeWrite = activeWrite
    .then(async () => {
      if (!dirty) return;
      dirty = false;
      await writeSnapshotToDisk();
    })
    .catch((err) => {
      console.error('[LegalCloud] Persistence write error:', err);
    });
  return activeWrite;
}

export function schedulePersist(): void {
  if (!resolvedDataDir || !persistenceReady) return;
  dirty = true;
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void enqueueWrite();
  }, PERSIST_DEBOUNCE_MS);
  debounceTimer.unref();
}

export async function flushPersistNow(): Promise<void> {
  if (!resolvedDataDir || !persistenceReady) return;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (dirty) {
    await enqueueWrite();
  } else {
    await activeWrite;
  }
}
