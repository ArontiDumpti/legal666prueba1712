import { and, desc, eq, gt, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  accessTokens,
  assistantMessages,
  auditEvents,
  auditLog,
  cases,
  categories,
  conversations,
  documents,
  documentVersions,
  notifications,
  organizations,
  processingJobs,
  searchHistory,
  superAdmins,
  superAdminSessions,
  users,
} from './schema.ts';
import {
  CASE_SUBMATTERS_BY_MATTER,
  VALID_CASE_MATTERS,
  newId,
  normalizeCaseClassification,
  normalizeEmail,
  nowIso,
  sha256,
  slugify,
} from '../../server/store.ts';
import type {
  AccessTokenRecord,
  AssistantMessageRecord,
  AuditEventRecord,
  AuditLogRecord,
  AuditObjectType,
  AuthContext,
  CaseMatter,
  CaseRecord,
  CaseStatus,
  CaseSubMatter,
  CategoryRecord,
  CitationItem,
  ConversationRecord,
  DocumentRecord,
  DocumentStatus,
  DocumentVersionRecord,
  NotificationRecord,
  OrganizationIcon,
  OrganizationRecord,
  OrganizationStatus,
  PermissionId,
  PlanId,
  ProcessingJobRecord,
  ProcessingJobStatus,
  RoleId,
  SearchHistoryRecord,
  SuperAdminRecord,
  SuperAdminSessionRecord,
  UserRecord,
  UserStatus,
} from '../../server/types.ts';

function toIso(d: Date | string | null | undefined): string {
  if (!d) return nowIso();
  return d instanceof Date ? d.toISOString() : String(d);
}

function toIsoOrNull(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : String(d);
}

function dbError(op: string, error: unknown): Error {
  console.error(`[LegalCloud][DB] ${op} failed:`, error);
  return new Error('Error al consultar la base de datos. Inténtalo de nuevo más tarde.', { cause: error });
}

// ---- Mappers ----

function mapOrg(row: typeof organizations.$inferSelect): OrganizationRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status as OrganizationStatus,
    plan: row.plan as PlanId,
    icon: row.icon as OrganizationIcon,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapUser(row: typeof users.$inferSelect): UserRecord & { uid?: string | null } {
  return {
    id: row.id,
    uid: row.uid ?? null,
    organizationId: row.organizationId,
    name: row.name,
    email: row.email,
    passwordHash: row.passwordHash,
    role: row.role as RoleId,
    status: row.status as UserStatus,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapSuperAdmin(row: typeof superAdmins.$inferSelect): SuperAdminRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.passwordHash,
    status: row.status as 'active' | 'suspended',
    createdAt: toIso(row.createdAt),
  };
}

function mapCategory(row: typeof categories.$inferSelect): CategoryRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    description: row.description ?? null,
    color: row.color,
    active: row.active,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapCase(row: typeof cases.$inferSelect): CaseRecord {
  const norm = normalizeCaseClassification(row.matter, row.subMatter);
  return {
    id: row.id,
    organizationId: row.organizationId,
    reference: row.reference,
    title: row.title,
    description: row.description ?? null,
    status: row.status as CaseStatus,
    matter: norm ? norm.matter : 'civil',
    subMatter: norm ? norm.subMatter : null,
    categoryId: row.categoryId ?? null,
    ownerId: row.ownerId,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapDocument(row: typeof documents.$inferSelect): DocumentRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    caseId: row.caseId,
    categoryId: row.categoryId ?? null,
    title: row.title,
    description: row.description ?? null,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    status: row.status as DocumentStatus,
    currentVersionId: row.currentVersionId ?? null,
    archivedAt: toIsoOrNull(row.archivedAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapVersion(row: typeof documentVersions.$inferSelect, includeContent = false): DocumentVersionRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    documentId: row.documentId,
    versionNumber: row.versionNumber,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    checksum: row.checksum,
    changeNote: row.changeNote ?? null,
    uploadedBy: row.uploadedBy,
    content: includeContent && row.contentBase64 ? Buffer.from(row.contentBase64, 'base64') : Buffer.alloc(0),
    extractedText: row.extractedText ?? '',
    pages: Array.isArray(row.pages) ? row.pages : [],
    createdAt: toIso(row.createdAt),
  };
}

function mapJob(row: typeof processingJobs.$inferSelect): ProcessingJobRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    documentId: row.documentId,
    versionId: row.versionId,
    type: 'text_extraction',
    status: row.status as ProcessingJobStatus,
    progress: row.progress,
    resultText: row.resultText ?? null,
    errorCode: row.errorCode ?? null,
    message: row.message ?? null,
    createdAt: toIso(row.createdAt),
    completedAt: toIsoOrNull(row.completedAt),
  };
}

function mapConversation(row: typeof conversations.$inferSelect): ConversationRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    caseId: row.caseId ?? null,
    documentId: row.documentId ?? null,
    title: row.title,
    messagesJson: Array.isArray(row.messagesJson)
      ? (row.messagesJson as ConversationRecord['messagesJson'])
      : [],
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapMessage(row: typeof assistantMessages.$inferSelect): AssistantMessageRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    conversationId: row.conversationId,
    role: row.role as 'user' | 'assistant',
    content: row.content,
    status: row.status as AssistantMessageRecord['status'],
    citations: Array.isArray(row.citations) ? (row.citations as CitationItem[]) : [],
    createdAt: toIso(row.createdAt),
  };
}

function mapNotification(row: typeof notifications.$inferSelect): NotificationRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    type: row.type,
    title: row.title,
    body: row.body,
    resourceType: row.resourceType ?? null,
    resourceId: row.resourceId ?? null,
    readAt: toIsoOrNull(row.readAt),
    createdAt: toIso(row.createdAt),
  };
}

function mapAudit(row: typeof auditEvents.$inferSelect): AuditEventRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    actorId: row.actorId ?? null,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId ?? null,
    changes: (row.changes as Record<string, unknown> | null) ?? null,
    ipAddress: row.ipAddress ?? null,
    occurredAt: toIso(row.occurredAt),
  };
}

// ============================================================================
// Domain 1: Organizations, Users, Tokens, SuperAdmins, Audit
// ============================================================================

export async function generateUniqueSlugPg(name: string): Promise<string> {
  try {
    const base = slugify(name);
    let candidate = base;
    let i = 2;
    while (true) {
      const found = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, candidate)).limit(1);
      if (found.length === 0) return candidate;
      candidate = `${base}-${i}`;
      i += 1;
    }
  } catch (err) {
    throw dbError('generateUniqueSlugPg', err);
  }
}

export async function createOrganizationPg(input: {
  id?: string;
  name: string;
  slug?: string;
  status?: OrganizationStatus;
  plan?: PlanId;
  icon?: OrganizationIcon;
}): Promise<OrganizationRecord> {
  try {
    const now = new Date();
    const id = input.id ?? newId();
    const slug = input.slug ?? (await generateUniqueSlugPg(input.name));
    const [row] = await db
      .insert(organizations)
      .values({
        id,
        name: input.name,
        slug,
        status: input.status ?? 'active',
        plan: input.plan ?? 'free',
        icon: input.icon ?? 'building',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return mapOrg(row);
  } catch (err) {
    throw dbError('createOrganizationPg', err);
  }
}

export async function getOrganizationByIdPg(id: string): Promise<OrganizationRecord | null> {
  try {
    const [row] = await db.select().from(organizations).where(eq(organizations.id, id)).limit(1);
    return row ? mapOrg(row) : null;
  } catch (err) {
    throw dbError('getOrganizationByIdPg', err);
  }
}

export async function listOrganizationsPg(): Promise<OrganizationRecord[]> {
  try {
    const rows = await db.select().from(organizations).orderBy(desc(organizations.createdAt));
    return rows.map(mapOrg);
  } catch (err) {
    throw dbError('listOrganizationsPg', err);
  }
}

export async function updateOrganizationPg(
  id: string,
  patch: Partial<{ name: string; status: OrganizationStatus; plan: PlanId; icon: OrganizationIcon }>,
): Promise<OrganizationRecord | null> {
  try {
    const [row] = await db
      .update(organizations)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(organizations.id, id))
      .returning();
    return row ? mapOrg(row) : null;
  } catch (err) {
    throw dbError('updateOrganizationPg', err);
  }
}

export async function getUserByIdPg(id: string): Promise<(UserRecord & { uid?: string | null }) | null> {
  try {
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ? mapUser(row) : null;
  } catch (err) {
    throw dbError('getUserByIdPg', err);
  }
}

export async function getUserByEmailPg(email: string): Promise<(UserRecord & { uid?: string | null }) | null> {
  try {
    const normalized = normalizeEmail(email);
    const [row] = await db.select().from(users).where(eq(users.email, normalized)).limit(1);
    return row ? mapUser(row) : null;
  } catch (err) {
    throw dbError('getUserByEmailPg', err);
  }
}

export async function getUserByUidPg(uid: string): Promise<(UserRecord & { uid?: string | null }) | null> {
  try {
    const [row] = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return row ? mapUser(row) : null;
  } catch (err) {
    throw dbError('getUserByUidPg', err);
  }
}

export async function isEmailTakenPg(email: string, excludeUserId?: string): Promise<boolean> {
  try {
    const normalized = normalizeEmail(email);
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, normalized)).limit(1);
    if (u && u.id !== excludeUserId) return true;
    const [sa] = await db.select({ id: superAdmins.id }).from(superAdmins).where(eq(superAdmins.email, normalized)).limit(1);
    return Boolean(sa);
  } catch (err) {
    throw dbError('isEmailTakenPg', err);
  }
}

export async function createUserPg(input: {
  id?: string;
  uid?: string | null;
  organizationId: string;
  name: string;
  email: string;
  passwordHash: string;
  role: RoleId;
  status?: UserStatus;
}): Promise<UserRecord & { uid?: string | null }> {
  try {
    const now = new Date();
    const [row] = await db
      .insert(users)
      .values({
        id: input.id ?? newId(),
        uid: input.uid ?? null,
        organizationId: input.organizationId,
        name: input.name,
        email: normalizeEmail(input.email),
        passwordHash: input.passwordHash,
        role: input.role,
        status: input.status ?? 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return mapUser(row);
  } catch (err) {
    throw dbError('createUserPg', err);
  }
}

export async function upsertFirebaseUserPg(input: {
  uid: string;
  email: string;
  name: string;
  organizationName?: string;
}): Promise<{ user: UserRecord & { uid?: string | null }; organization: OrganizationRecord; isNew: boolean }> {
  try {
    const normalizedEmail = normalizeEmail(input.email);
    const displayName = input.name.trim() || normalizedEmail.split('@')[0] || 'Usuario';

    // 1. Check existing by uid
    const existingByUid = await getUserByUidPg(input.uid);
    if (existingByUid) {
      const [updated] = await db
        .update(users)
        .set({ name: existingByUid.name || displayName, updatedAt: new Date() })
        .where(eq(users.id, existingByUid.id))
        .returning();
      const org = await getOrganizationByIdPg(updated.organizationId);
      if (!org) throw new Error('Organización no encontrada.');
      return { user: mapUser(updated), organization: org, isNew: false };
    }

    // 2. Link existing email account to Firebase UID atomically
    const existingByEmail = await getUserByEmailPg(normalizedEmail);
    if (existingByEmail) {
      const [linked] = await db
        .update(users)
        .set({ uid: input.uid, updatedAt: new Date() })
        .where(eq(users.id, existingByEmail.id))
        .returning();
      const org = await getOrganizationByIdPg(linked.organizationId);
      if (!org) throw new Error('Organización no encontrada.');
      return { user: mapUser(linked), organization: org, isNew: false };
    }

    // 3. First-time Google user: provision new organization + admin user with atomic onConflictDoUpdate
    const orgName = (input.organizationName || `Estudio de ${displayName}`).trim().slice(0, 180);
    const org = await createOrganizationPg({ name: orgName, plan: 'free', icon: 'building' });
    const now = new Date();
    const [upserted] = await db
      .insert(users)
      .values({
        id: newId(),
        uid: input.uid,
        organizationId: org.id,
        name: displayName,
        email: normalizedEmail,
        passwordHash: '',
        role: 'administrator',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: normalizedEmail, updatedAt: now },
      })
      .returning();

    const resolvedOrg = (await getOrganizationByIdPg(upserted.organizationId)) ?? org;
    return { user: mapUser(upserted), organization: resolvedOrg, isNew: true };
  } catch (err) {
    throw dbError('upsertFirebaseUserPg', err);
  }
}

export async function updateUserPg(
  id: string,
  patch: Partial<{ name: string; email: string; passwordHash: string; role: RoleId; status: UserStatus; uid: string | null }>,
): Promise<(UserRecord & { uid?: string | null }) | null> {
  try {
    const cleanPatch = {
      ...patch,
      ...(patch.email ? { email: normalizeEmail(patch.email) } : {}),
      updatedAt: new Date(),
    };
    const [row] = await db.update(users).set(cleanPatch).where(eq(users.id, id)).returning();
    return row ? mapUser(row) : null;
  } catch (err) {
    throw dbError('updateUserPg', err);
  }
}

export async function listUsersByOrgPg(orgId: string): Promise<UserRecord[]> {
  try {
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.organizationId, orgId))
      .orderBy(desc(users.createdAt));
    return rows.map(mapUser);
  } catch (err) {
    throw dbError('listUsersByOrgPg', err);
  }
}

export async function listAllUsersPg(): Promise<UserRecord[]> {
  try {
    const rows = await db.select().from(users).orderBy(desc(users.createdAt));
    return rows.map(mapUser);
  } catch (err) {
    throw dbError('listAllUsersPg', err);
  }
}

export async function countActiveOrgUsersPg(orgId: string): Promise<number> {
  try {
    const rows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.organizationId, orgId), sql`${users.status} <> 'suspended'`));
    return rows[0]?.count ?? 0;
  } catch (err) {
    throw dbError('countActiveOrgUsersPg', err);
  }
}

export async function createAccessTokenPg(user: UserRecord, rawToken: string, ttlMs: number): Promise<AccessTokenRecord> {
  try {
    const tokenHash = sha256(rawToken);
    const created = new Date();
    const expires = new Date(created.getTime() + ttlMs);
    await db.insert(accessTokens).values({
      tokenHash,
      userId: user.id,
      organizationId: user.organizationId,
      createdAt: created,
      expiresAt: expires,
    });
    return {
      tokenHash,
      userId: user.id,
      organizationId: user.organizationId,
      createdAt: created.toISOString(),
      expiresAt: expires.toISOString(),
    };
  } catch (err) {
    throw dbError('createAccessTokenPg', err);
  }
}

export async function findAccessTokenPg(rawToken: string): Promise<{
  token: AccessTokenRecord;
  user: UserRecord;
  organization: OrganizationRecord;
} | null> {
  try {
    const tokenHash = sha256(rawToken);
    const rows = await db
      .select({
        token: accessTokens,
        user: users,
        organization: organizations,
      })
      .from(accessTokens)
      .innerJoin(users, eq(accessTokens.userId, users.id))
      .innerJoin(organizations, eq(accessTokens.organizationId, organizations.id))
      .where(and(eq(accessTokens.tokenHash, tokenHash), gt(accessTokens.expiresAt, new Date())))
      .limit(1);

    if (rows.length === 0) return null;
    const { token, user, organization } = rows[0];
    return {
      token: {
        tokenHash: token.tokenHash,
        userId: token.userId,
        organizationId: token.organizationId,
        createdAt: toIso(token.createdAt),
        expiresAt: toIso(token.expiresAt),
      },
      user: mapUser(user),
      organization: mapOrg(organization),
    };
  } catch (err) {
    throw dbError('findAccessTokenPg', err);
  }
}

export async function revokeTokenPg(tokenHash: string): Promise<void> {
  try {
    await db.delete(accessTokens).where(eq(accessTokens.tokenHash, tokenHash));
  } catch (err) {
    throw dbError('revokeTokenPg', err);
  }
}

export async function revokeAllUserTokensPg(userId: string): Promise<void> {
  try {
    await db.delete(accessTokens).where(eq(accessTokens.userId, userId));
  } catch (err) {
    throw dbError('revokeAllUserTokensPg', err);
  }
}

export async function revokeAllOrgTokensPg(orgId: string): Promise<void> {
  try {
    await db.delete(accessTokens).where(eq(accessTokens.organizationId, orgId));
  } catch (err) {
    throw dbError('revokeAllOrgTokensPg', err);
  }
}

export async function getSuperAdminByEmailPg(email: string): Promise<SuperAdminRecord | null> {
  try {
    const [row] = await db.select().from(superAdmins).where(eq(superAdmins.email, normalizeEmail(email))).limit(1);
    return row ? mapSuperAdmin(row) : null;
  } catch (err) {
    throw dbError('getSuperAdminByEmailPg', err);
  }
}

export async function upsertSuperAdminPg(input: { name: string; email: string; passwordHash: string }): Promise<SuperAdminRecord> {
  try {
    const normalized = normalizeEmail(input.email);
    const [row] = await db
      .insert(superAdmins)
      .values({
        id: newId(),
        name: input.name,
        email: normalized,
        passwordHash: input.passwordHash,
        status: 'active',
        createdAt: new Date(),
      })
      .onConflictDoUpdate({
        target: superAdmins.email,
        set: { name: input.name, passwordHash: input.passwordHash, status: 'active' },
      })
      .returning();
    return mapSuperAdmin(row);
  } catch (err) {
    throw dbError('upsertSuperAdminPg', err);
  }
}

export async function createSuperAdminSessionPg(
  superAdminId: string,
  rawToken: string,
  ttlMs: number,
): Promise<SuperAdminSessionRecord> {
  try {
    const sessionHash = sha256(rawToken);
    const now = new Date();
    const expires = new Date(now.getTime() + ttlMs);
    await db.insert(superAdminSessions).values({
      sessionHash,
      superAdminId,
      createdAt: now,
      expiresAt: expires,
    });
    return {
      sessionHash,
      superAdminId,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
    };
  } catch (err) {
    throw dbError('createSuperAdminSessionPg', err);
  }
}

export async function resolveSuperAdminSessionPg(
  rawToken: string | undefined,
): Promise<{ superAdmin: SuperAdminRecord; session: SuperAdminSessionRecord } | null> {
  if (!rawToken) return null;
  try {
    const sessionHash = sha256(rawToken);
    const rows = await db
      .select({ session: superAdminSessions, superAdmin: superAdmins })
      .from(superAdminSessions)
      .innerJoin(superAdmins, eq(superAdminSessions.superAdminId, superAdmins.id))
      .where(and(eq(superAdminSessions.sessionHash, sessionHash), gt(superAdminSessions.expiresAt, new Date())))
      .limit(1);
    if (rows.length === 0) return null;
    const { session, superAdmin } = rows[0];
    if (superAdmin.status !== 'active') return null;
    return {
      superAdmin: mapSuperAdmin(superAdmin),
      session: {
        sessionHash: session.sessionHash,
        superAdminId: session.superAdminId,
        createdAt: toIso(session.createdAt),
        expiresAt: toIso(session.expiresAt),
        flash: session.flash ?? undefined,
      },
    };
  } catch (err) {
    throw dbError('resolveSuperAdminSessionPg', err);
  }
}

export async function updateSuperAdminFlashPg(sessionHash: string, flash: string | null): Promise<void> {
  try {
    await db.update(superAdminSessions).set({ flash }).where(eq(superAdminSessions.sessionHash, sessionHash));
  } catch (err) {
    throw dbError('updateSuperAdminFlashPg', err);
  }
}

export async function revokeSuperAdminSessionPg(rawToken: string | undefined): Promise<void> {
  if (!rawToken) return;
  try {
    await db.delete(superAdminSessions).where(eq(superAdminSessions.sessionHash, sha256(rawToken)));
  } catch (err) {
    throw dbError('revokeSuperAdminSessionPg', err);
  }
}

function mapAuditLogRow(row: typeof auditLog.$inferSelect): AuditLogRecord {
  return {
    id: Number(row.id),
    fechaHora: toIso(row.fechaHora),
    usuarioId: row.usuarioId ?? null,
    usuarioNombre: row.usuarioNombre || 'Sistema',
    rol: row.rol || 'anonymous',
    accion: row.accion,
    tipoObjeto: (row.tipoObjeto as AuditObjectType) || 'usuario',
    objetoId: row.objetoId ?? null,
    objetoNombre: row.objetoNombre ?? null,
    detalle: (row.detalle as Record<string, unknown> | null) ?? null,
    ip: row.ip ?? null,
    workspaceId: row.workspaceId,
  };
}

/**
 * Strictly append-only insert into `audit_log`.
 * No update or delete operations exist for `audit_log`.
 */
export async function insertAuditLogPg(input: {
  workspaceId: string;
  usuarioId: string | null;
  usuarioNombre: string;
  rol: string;
  accion: string;
  tipoObjeto: AuditObjectType;
  objetoId?: string | null;
  objetoNombre?: string | null;
  detalle?: Record<string, unknown> | null;
  ip?: string | null;
  fechaHora?: Date;
}): Promise<AuditLogRecord> {
  try {
    const [row] = await db
      .insert(auditLog)
      .values({
        fechaHora: input.fechaHora ?? new Date(),
        usuarioId: input.usuarioId ?? null,
        usuarioNombre: (input.usuarioNombre || 'Sistema').slice(0, 180),
        rol: (input.rol || 'anonymous').slice(0, 64),
        accion: input.accion.slice(0, 120),
        tipoObjeto: input.tipoObjeto,
        objetoId: input.objetoId ?? null,
        objetoNombre: input.objetoNombre ? input.objetoNombre.slice(0, 260) : null,
        detalle: input.detalle ?? null,
        ip: input.ip ? input.ip.slice(0, 120) : null,
        workspaceId: input.workspaceId,
      })
      .returning();
    return mapAuditLogRow(row);
  } catch (err) {
    throw dbError('insertAuditLogPg', err);
  }
}

export interface AuditLogQueryFilters {
  workspaceId: string;
  allowedTypes?: readonly AuditObjectType[];
  usuarioId?: string;
  usuarioQuery?: string;
  accion?: string;
  tipoObjeto?: AuditObjectType | '';
  expedienteId?: string;
  expedienteRef?: string;
  from?: Date | null;
  to?: Date | null;
  search?: string;
  page?: number;
  perPage?: number;
}

export async function queryAuditLogPg(filters: AuditLogQueryFilters): Promise<{
  data: AuditLogRecord[];
  total: number;
  page: number;
  perPage: number;
  lastPage: number;
}> {
  try {
    const allowed = filters.allowedTypes;
    if (allowed && allowed.length === 0) {
      return { data: [], total: 0, page: 1, perPage: filters.perPage ?? 20, lastPage: 1 };
    }

    const conditions = [eq(auditLog.workspaceId, filters.workspaceId)];

    if (allowed && allowed.length > 0) {
      conditions.push(inArray(auditLog.tipoObjeto, [...allowed]));
    }
    if (filters.tipoObjeto) {
      if (allowed && !allowed.includes(filters.tipoObjeto)) {
        return { data: [], total: 0, page: 1, perPage: filters.perPage ?? 20, lastPage: 1 };
      }
      conditions.push(eq(auditLog.tipoObjeto, filters.tipoObjeto));
    }
    if (filters.usuarioId) {
      conditions.push(eq(auditLog.usuarioId, filters.usuarioId));
    }
    if (filters.usuarioQuery) {
      conditions.push(ilike(auditLog.usuarioNombre, `%${filters.usuarioQuery}%`));
    }
    if (filters.accion) {
      conditions.push(eq(auditLog.accion, filters.accion));
    }
    if (filters.from) {
      conditions.push(gte(auditLog.fechaHora, filters.from));
    }
    if (filters.to) {
      conditions.push(lte(auditLog.fechaHora, filters.to));
    }
    if (filters.expedienteId) {
      const expId = filters.expedienteId;
      conditions.push(
        or(
          and(eq(auditLog.tipoObjeto, 'expediente'), eq(auditLog.objetoId, expId)),
          sql`${auditLog.detalle}->>'expedienteId' = ${expId}`,
          sql`${auditLog.detalle}->>'caseId' = ${expId}`,
        )!,
      );
    }
    if (filters.expedienteRef) {
      const pattern = `%${filters.expedienteRef}%`;
      conditions.push(
        or(
          ilike(auditLog.objetoNombre, pattern),
          sql`COALESCE(${auditLog.detalle}->>'expedienteReferencia', '') ILIKE ${pattern}`,
          sql`COALESCE(${auditLog.detalle}->>'expedienteNombre', '') ILIKE ${pattern}`,
        )!,
      );
    }
    if (filters.search) {
      const pattern = `%${filters.search}%`;
      conditions.push(
        or(
          ilike(auditLog.usuarioNombre, pattern),
          ilike(auditLog.accion, pattern),
          ilike(auditLog.objetoNombre, pattern),
          sql`CAST(${auditLog.detalle} AS TEXT) ILIKE ${pattern}`,
        )!,
      );
    }

    const whereClause = and(...conditions);
    const perPage = Math.min(200, Math.max(1, Math.floor(filters.perPage ?? 20)));
    const page = Math.max(1, Math.floor(filters.page ?? 1));
    const offset = (page - 1) * perPage;

    const [countRows, rows] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(auditLog).where(whereClause),
      db
        .select()
        .from(auditLog)
        .where(whereClause)
        .orderBy(desc(auditLog.fechaHora), desc(auditLog.id))
        .limit(perPage)
        .offset(offset),
    ]);

    const total = Number(countRows[0]?.count ?? 0);
    const lastPage = Math.max(1, Math.ceil(total / perPage));
    return {
      data: rows.map(mapAuditLogRow),
      total,
      page: Math.min(page, lastPage),
      perPage,
      lastPage,
    };
  } catch (err) {
    throw dbError('queryAuditLogPg', err);
  }
}

export async function listAuditLogWindowPg(params: {
  workspaceId: string;
  from?: Date | null;
  to?: Date | null;
  allowedTypes?: readonly AuditObjectType[];
  limit?: number;
}): Promise<AuditLogRecord[]> {
  try {
    if (params.allowedTypes && params.allowedTypes.length === 0) return [];
    const conditions = [eq(auditLog.workspaceId, params.workspaceId)];
    if (params.allowedTypes && params.allowedTypes.length > 0) {
      conditions.push(inArray(auditLog.tipoObjeto, [...params.allowedTypes]));
    }
    if (params.from) conditions.push(gte(auditLog.fechaHora, params.from));
    if (params.to) conditions.push(lte(auditLog.fechaHora, params.to));

    const rows = await db
      .select()
      .from(auditLog)
      .where(and(...conditions))
      .orderBy(desc(auditLog.fechaHora), desc(auditLog.id))
      .limit(Math.min(2000, Math.max(1, params.limit ?? 500)));

    return rows.map(mapAuditLogRow);
  } catch (err) {
    throw dbError('listAuditLogWindowPg', err);
  }
}

export async function hasNotificationOfTypeSincePg(
  orgId: string,
  type: string,
  since: Date,
): Promise<boolean> {
  try {
    const rows = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.organizationId, orgId),
          eq(notifications.type, type),
          gte(notifications.createdAt, since),
        ),
      )
      .limit(1);
    return rows.length > 0;
  } catch (err) {
    throw dbError('hasNotificationOfTypeSincePg', err);
  }
}

export async function listActiveOrganizationsPg(): Promise<OrganizationRecord[]> {
  try {
    const rows = await db
      .select()
      .from(organizations)
      .where(eq(organizations.status, 'active'));
    return rows.map(mapOrg);
  } catch (err) {
    throw dbError('listActiveOrganizationsPg', err);
  }
}

export async function recordAuditPg(input: {
  organizationId: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  changes?: Record<string, unknown> | null;
  ipAddress?: string | null;
}): Promise<AuditEventRecord> {
  try {
    const [row] = await db
      .insert(auditEvents)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        actorId: input.actorId,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        changes: input.changes ?? null,
        ipAddress: input.ipAddress ?? null,
        occurredAt: new Date(),
      })
      .returning();
    return mapAudit(row);
  } catch (err) {
    throw dbError('recordAuditPg', err);
  }
}

export async function listAuditEventsPg(orgId: string, limit = 500): Promise<AuditEventRecord[]> {
  try {
    const rows = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, orgId))
      .orderBy(desc(auditEvents.occurredAt))
      .limit(limit);
    return rows.map(mapAudit);
  } catch (err) {
    throw dbError('listAuditEventsPg', err);
  }
}

// ============================================================================
// Domain 2: Categories, Cases, Documents, Versions, Jobs, Notifications, Search
// ============================================================================

export async function listCategoriesPg(orgId: string): Promise<CategoryRecord[]> {
  try {
    const rows = await db
      .select()
      .from(categories)
      .where(eq(categories.organizationId, orgId))
      .orderBy(categories.name);
    return rows.map(mapCategory);
  } catch (err) {
    throw dbError('listCategoriesPg', err);
  }
}

export async function getCategoryPg(id: string): Promise<CategoryRecord | null> {
  try {
    const [row] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    return row ? mapCategory(row) : null;
  } catch (err) {
    throw dbError('getCategoryPg', err);
  }
}

export async function createCategoryPg(input: {
  organizationId: string;
  name: string;
  description: string | null;
  color: string;
}): Promise<CategoryRecord> {
  try {
    const now = new Date();
    const [row] = await db
      .insert(categories)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        name: input.name,
        description: input.description,
        color: input.color,
        active: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return mapCategory(row);
  } catch (err) {
    throw dbError('createCategoryPg', err);
  }
}

export async function updateCategoryPg(
  id: string,
  patch: Partial<{ name: string; description: string | null; color: string; active: boolean }>,
): Promise<CategoryRecord | null> {
  try {
    const [row] = await db
      .update(categories)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(categories.id, id))
      .returning();
    return row ? mapCategory(row) : null;
  } catch (err) {
    throw dbError('updateCategoryPg', err);
  }
}

export async function listCasesPg(orgId: string): Promise<CaseRecord[]> {
  try {
    const rows = await db
      .select()
      .from(cases)
      .where(eq(cases.organizationId, orgId))
      .orderBy(desc(cases.updatedAt));
    return rows.map(mapCase);
  } catch (err) {
    throw dbError('listCasesPg', err);
  }
}

export async function getCasePg(id: string): Promise<CaseRecord | null> {
  try {
    const [row] = await db.select().from(cases).where(eq(cases.id, id)).limit(1);
    return row ? mapCase(row) : null;
  } catch (err) {
    throw dbError('getCasePg', err);
  }
}

export async function createCasePg(input: {
  organizationId: string;
  reference: string;
  title: string;
  description: string | null;
  status: CaseStatus;
  matter: CaseMatter;
  subMatter: CaseSubMatter | null;
  categoryId: string | null;
  ownerId: string;
}): Promise<CaseRecord> {
  try {
    const now = new Date();
    const [row] = await db
      .insert(cases)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        reference: input.reference,
        title: input.title,
        description: input.description,
        status: input.status,
        matter: input.matter,
        subMatter: input.subMatter,
        categoryId: input.categoryId,
        ownerId: input.ownerId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return mapCase(row);
  } catch (err) {
    throw dbError('createCasePg', err);
  }
}

export async function updateCasePg(
  id: string,
  patch: Partial<{
    reference: string;
    title: string;
    description: string | null;
    status: CaseStatus;
    matter: CaseMatter;
    subMatter: CaseSubMatter | null;
    categoryId: string | null;
  }>,
): Promise<CaseRecord | null> {
  try {
    const [row] = await db
      .update(cases)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(cases.id, id))
      .returning();
    return row ? mapCase(row) : null;
  } catch (err) {
    throw dbError('updateCasePg', err);
  }
}

export async function deleteCasePg(id: string): Promise<void> {
  try {
    await db.delete(cases).where(eq(cases.id, id));
  } catch (err) {
    throw dbError('deleteCasePg', err);
  }
}

export async function listDocumentsPg(orgId: string, includeArchived = false): Promise<DocumentRecord[]> {
  try {
    const whereClause = includeArchived
      ? eq(documents.organizationId, orgId)
      : and(eq(documents.organizationId, orgId), isNull(documents.archivedAt));
    const rows = await db.select().from(documents).where(whereClause).orderBy(desc(documents.createdAt));
    return rows.map(mapDocument);
  } catch (err) {
    throw dbError('listDocumentsPg', err);
  }
}

export async function getDocumentPg(id: string): Promise<DocumentRecord | null> {
  try {
    const [row] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
    return row ? mapDocument(row) : null;
  } catch (err) {
    throw dbError('getDocumentPg', err);
  }
}

export async function createDocumentPg(input: {
  id?: string;
  organizationId: string;
  caseId: string;
  categoryId: string | null;
  title: string;
  description: string | null;
  mimeType: string;
  sizeBytes: number;
  status: DocumentStatus;
  currentVersionId: string | null;
}): Promise<DocumentRecord> {
  try {
    const now = new Date();
    const [row] = await db
      .insert(documents)
      .values({
        id: input.id ?? newId(),
        organizationId: input.organizationId,
        caseId: input.caseId,
        categoryId: input.categoryId,
        title: input.title,
        description: input.description,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        status: input.status,
        currentVersionId: input.currentVersionId,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return mapDocument(row);
  } catch (err) {
    throw dbError('createDocumentPg', err);
  }
}

export async function updateDocumentPg(
  id: string,
  patch: Partial<{
    title: string;
    description: string | null;
    categoryId: string | null;
    mimeType: string;
    sizeBytes: number;
    status: DocumentStatus;
    currentVersionId: string | null;
    archivedAt: Date | null;
  }>,
): Promise<DocumentRecord | null> {
  try {
    const [row] = await db
      .update(documents)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(documents.id, id))
      .returning();
    return row ? mapDocument(row) : null;
  } catch (err) {
    throw dbError('updateDocumentPg', err);
  }
}

export async function createDocumentVersionPg(input: {
  id?: string;
  organizationId: string;
  documentId: string;
  versionNumber: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  changeNote: string | null;
  uploadedBy: string;
  content: Buffer;
  extractedText: string;
  pages: string[];
}): Promise<DocumentVersionRecord> {
  try {
    const [row] = await db
      .insert(documentVersions)
      .values({
        id: input.id ?? newId(),
        organizationId: input.organizationId,
        documentId: input.documentId,
        versionNumber: input.versionNumber,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        checksum: input.checksum,
        changeNote: input.changeNote,
        uploadedBy: input.uploadedBy,
        contentBase64: input.content.toString('base64'),
        extractedText: input.extractedText,
        pages: input.pages,
        createdAt: new Date(),
      })
      .returning();
    return mapVersion(row, false);
  } catch (err) {
    throw dbError('createDocumentVersionPg', err);
  }
}

export async function listDocumentVersionsPg(documentId: string): Promise<DocumentVersionRecord[]> {
  try {
    const rows = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId))
      .orderBy(desc(documentVersions.versionNumber));
    return rows.map((r) => mapVersion(r, false));
  } catch (err) {
    throw dbError('listDocumentVersionsPg', err);
  }
}

export async function getDocumentVersionPg(id: string, includeContent = false): Promise<DocumentVersionRecord | null> {
  try {
    const [row] = await db.select().from(documentVersions).where(eq(documentVersions.id, id)).limit(1);
    return row ? mapVersion(row, includeContent) : null;
  } catch (err) {
    throw dbError('getDocumentVersionPg', err);
  }
}

export async function updateDocumentVersionTextPg(
  id: string,
  extractedText: string,
  pages: string[],
): Promise<DocumentVersionRecord | null> {
  try {
    const [row] = await db
      .update(documentVersions)
      .set({ extractedText, pages })
      .where(eq(documentVersions.id, id))
      .returning();
    return row ? mapVersion(row, false) : null;
  } catch (err) {
    throw dbError('updateDocumentVersionTextPg', err);
  }
}

export async function getOrgStorageBytesPg(orgId: string): Promise<number> {
  try {
    const rows = await db
      .select({ total: sql<number>`coalesce(sum(${documentVersions.sizeBytes}), 0)::int` })
      .from(documentVersions)
      .innerJoin(documents, eq(documentVersions.documentId, documents.id))
      .where(and(eq(documentVersions.organizationId, orgId), isNull(documents.archivedAt)));
    return rows[0]?.total ?? 0;
  } catch (err) {
    throw dbError('getOrgStorageBytesPg', err);
  }
}

export async function createProcessingJobPg(input: {
  organizationId: string;
  documentId: string;
  versionId: string;
  status: ProcessingJobStatus;
  progress: number;
  resultText?: string | null;
  errorCode?: string | null;
  message?: string | null;
  completedAt?: Date | null;
}): Promise<ProcessingJobRecord> {
  try {
    const [row] = await db
      .insert(processingJobs)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        documentId: input.documentId,
        versionId: input.versionId,
        type: 'text_extraction',
        status: input.status,
        progress: input.progress,
        resultText: input.resultText ?? null,
        errorCode: input.errorCode ?? null,
        message: input.message ?? null,
        createdAt: new Date(),
        completedAt: input.completedAt ?? null,
      })
      .returning();
    return mapJob(row);
  } catch (err) {
    throw dbError('createProcessingJobPg', err);
  }
}

export async function listProcessingJobsPg(orgId: string, versionId?: string): Promise<ProcessingJobRecord[]> {
  try {
    const whereClause = versionId
      ? and(eq(processingJobs.organizationId, orgId), eq(processingJobs.versionId, versionId))
      : eq(processingJobs.organizationId, orgId);
    const rows = await db.select().from(processingJobs).where(whereClause).orderBy(desc(processingJobs.createdAt));
    return rows.map(mapJob);
  } catch (err) {
    throw dbError('listProcessingJobsPg', err);
  }
}

export async function createNotificationPg(input: {
  organizationId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  resourceType?: string | null;
  resourceId?: string | null;
}): Promise<NotificationRecord> {
  try {
    const [row] = await db
      .insert(notifications)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        resourceType: input.resourceType ?? null,
        resourceId: input.resourceId ?? null,
        readAt: null,
        createdAt: new Date(),
      })
      .returning();
    return mapNotification(row);
  } catch (err) {
    throw dbError('createNotificationPg', err);
  }
}

export async function listNotificationsPg(orgId: string, userId: string, unreadOnly = false): Promise<NotificationRecord[]> {
  try {
    const whereClause = unreadOnly
      ? and(eq(notifications.organizationId, orgId), eq(notifications.userId, userId), isNull(notifications.readAt))
      : and(eq(notifications.organizationId, orgId), eq(notifications.userId, userId));
    const rows = await db.select().from(notifications).where(whereClause).orderBy(desc(notifications.createdAt));
    return rows.map(mapNotification);
  } catch (err) {
    throw dbError('listNotificationsPg', err);
  }
}

export async function countUnreadNotificationsPg(orgId: string, userId: string): Promise<number> {
  try {
    const rows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.organizationId, orgId), eq(notifications.userId, userId), isNull(notifications.readAt)));
    return rows[0]?.count ?? 0;
  } catch (err) {
    throw dbError('countUnreadNotificationsPg', err);
  }
}

export async function markAllNotificationsReadPg(orgId: string, userId: string): Promise<void> {
  try {
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.organizationId, orgId), eq(notifications.userId, userId), isNull(notifications.readAt)));
  } catch (err) {
    throw dbError('markAllNotificationsReadPg', err);
  }
}

export async function markNotificationReadPg(id: string, orgId: string, userId: string): Promise<NotificationRecord | null> {
  try {
    const [row] = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.organizationId, orgId), eq(notifications.userId, userId)))
      .returning();
    return row ? mapNotification(row) : null;
  } catch (err) {
    throw dbError('markNotificationReadPg', err);
  }
}

export async function insertSearchHistoryPg(input: {
  organizationId: string;
  userId: string;
  query: string;
  mode: string;
  totalHits: number;
}): Promise<SearchHistoryRecord> {
  try {
    const [row] = await db
      .insert(searchHistory)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        userId: input.userId,
        query: input.query,
        mode: input.mode,
        totalHits: input.totalHits,
        createdAt: new Date(),
      })
      .returning();
    return {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      query: row.query,
      mode: row.mode,
      totalHits: row.totalHits,
      createdAt: toIso(row.createdAt),
    };
  } catch (err) {
    throw dbError('insertSearchHistoryPg', err);
  }
}

export async function listSearchHistoryPg(orgId: string, limit = 50): Promise<SearchHistoryRecord[]> {
  try {
    const rows = await db
      .select()
      .from(searchHistory)
      .where(eq(searchHistory.organizationId, orgId))
      .orderBy(desc(searchHistory.createdAt))
      .limit(limit);
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      query: row.query,
      mode: row.mode,
      totalHits: row.totalHits,
      createdAt: toIso(row.createdAt),
    }));
  } catch (err) {
    throw dbError('listSearchHistoryPg', err);
  }
}

export async function listCurrentVersionsForOrgPg(orgId: string): Promise<Map<string, DocumentVersionRecord>> {
  try {
    const rows = await db
      .select({ version: documentVersions })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.currentVersionId, documentVersions.id))
      .where(and(eq(documents.organizationId, orgId), isNull(documents.archivedAt)));
    const map = new Map<string, DocumentVersionRecord>();
    for (const r of rows) {
      map.set(r.version.id, mapVersion(r.version, false));
    }
    return map;
  } catch (err) {
    throw dbError('listCurrentVersionsForOrgPg', err);
  }
}

export async function buildDashboardPg(auth: AuthContext): Promise<Record<string, unknown>> {
  try {
    const orgId = auth.organization.id;
    const perms = new Set<PermissionId>(auth.permissions);
    const result: Record<string, unknown> = {};

    const allowedAuditTypes: AuditObjectType[] =
      auth.user.role === 'administrator'
        ? ['expediente', 'documento', 'usuario', 'consulta_ia', 'sesion']
        : auth.user.role === 'records_manager'
          ? ['expediente', 'documento', 'consulta_ia']
          : [];

    const [orgCases, orgDocs, orgJobs, orgAudit] = await Promise.all([
      perms.has('cases.read') ? listCasesPg(orgId) : Promise.resolve([]),
      listDocumentsPg(orgId, false),
      listProcessingJobsPg(orgId),
      perms.has('audit.read') && allowedAuditTypes.length > 0
        ? listAuditLogWindowPg({ workspaceId: orgId, allowedTypes: allowedAuditTypes, limit: 8 })
        : Promise.resolve([]),
    ]);

    if (perms.has('cases.read')) {
      const matterMap = new Map<CaseMatter, { matter: CaseMatter; total: number; active: number }>();
      for (const matter of VALID_CASE_MATTERS) {
        matterMap.set(matter, { matter, total: 0, active: 0 });
      }
      const subMatterMap = new Map<CaseSubMatter, { matter: CaseMatter; subMatter: CaseSubMatter; total: number; active: number }>();
      for (const [matterKey, subs] of Object.entries(CASE_SUBMATTERS_BY_MATTER) as Array<[CaseMatter, readonly CaseSubMatter[]]>) {
        for (const sub of subs) {
          subMatterMap.set(sub, { matter: matterKey, subMatter: sub, total: 0, active: 0 });
        }
      }
      let open = 0;
      let inReview = 0;
      let active = 0;
      for (const item of orgCases) {
        if (item.status === 'open') open += 1;
        if (item.status === 'in_review') inReview += 1;
        const isActive = item.status === 'open' || item.status === 'in_review' || item.status === 'draft';
        if (isActive) active += 1;
        const bucket = matterMap.get(item.matter);
        if (bucket) {
          bucket.total += 1;
          if (isActive) bucket.active += 1;
        }
        if (item.subMatter) {
          const subBucket = subMatterMap.get(item.subMatter);
          if (subBucket) {
            subBucket.total += 1;
            if (isActive) subBucket.active += 1;
          }
        }
      }
      result.cases = {
        total: orgCases.length,
        open,
        inReview,
        active,
        matters: Array.from(matterMap.values()),
        subMatters: Array.from(subMatterMap.values()),
      };
    }

    if (perms.has('documents.read')) {
      const indexed = orgDocs.filter((d) => d.status === 'indexed').length;
      const pendingOcr = orgDocs.filter((d) => d.status === 'processing').length;
      result.documents = { total: orgDocs.length, indexed, pendingOcr };
    }

    if (perms.has('documents.process')) {
      result.processing = {
        queued: orgJobs.filter((j) => j.status === 'queued' || j.status === 'running').length,
        failed: orgJobs.filter((j) => j.status === 'failed').length,
      };
    }

    const dayLabels = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const activity: Array<{ date: string; label: string; documents: number; processing: number }> = [];
    const today = new Date();
    for (let offset = 6; offset >= 0; offset -= 1) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - offset));
      const dateKey = d.toISOString().slice(0, 10);
      activity.push({
        date: dateKey,
        label: dayLabels[d.getUTCDay()],
        documents: orgDocs.filter((doc) => doc.createdAt.slice(0, 10) === dateKey).length,
        processing: orgJobs.filter((job) => job.createdAt.slice(0, 10) === dateKey).length,
      });
    }
    result.activity = activity;
    result.recentActivity = perms.has('audit.read')
      ? orgAudit.map((event) => ({
          id: String(event.id),
          actorId: event.usuarioId,
          usuarioNombre: event.usuarioNombre,
          rol: event.rol,
          action: event.accion,
          resourceType: event.tipoObjeto,
          resourceId: event.objetoId,
          objetoNombre: event.objetoNombre,
          changes: event.detalle,
          ipAddress: event.ip,
          occurredAt: event.fechaHora,
        }))
      : [];

    return result;
  } catch (err) {
    throw dbError('buildDashboardPg', err);
  }
}

// ============================================================================
// Domain 3: AI Assistant Conversations & Messages
// ============================================================================

export async function listConversationsPg(
  orgId: string,
  userId: string,
  documentId?: string | null,
): Promise<ConversationRecord[]> {
  try {
    const conditions = [eq(conversations.organizationId, orgId), eq(conversations.userId, userId)];
    if (documentId) {
      conditions.push(eq(conversations.documentId, documentId));
    }
    const rows = await db
      .select()
      .from(conversations)
      .where(and(...conditions))
      .orderBy(desc(conversations.updatedAt));
    return rows.map(mapConversation);
  } catch (err) {
    throw dbError('listConversationsPg', err);
  }
}

export async function getConversationPg(id: string): Promise<ConversationRecord | null> {
  try {
    const [row] = await db.select().from(conversations).where(eq(conversations.id, id)).limit(1);
    return row ? mapConversation(row) : null;
  } catch (err) {
    throw dbError('getConversationPg', err);
  }
}

export async function createConversationPg(input: {
  organizationId: string;
  userId: string;
  caseId: string | null;
  documentId?: string | null;
  title: string;
}): Promise<ConversationRecord> {
  try {
    const now = new Date();
    const [row] = await db
      .insert(conversations)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        userId: input.userId,
        caseId: input.caseId,
        documentId: input.documentId ?? null,
        title: input.title,
        messagesJson: [],
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return mapConversation(row);
  } catch (err) {
    throw dbError('createConversationPg', err);
  }
}

export async function touchConversationPg(
  id: string,
  title?: string,
  documentId?: string | null,
): Promise<void> {
  try {
    await db
      .update(conversations)
      .set({
        ...(title ? { title } : {}),
        ...(documentId ? { documentId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, id));
  } catch (err) {
    throw dbError('touchConversationPg', err);
  }
}

export async function syncConversationMessagesJsonPg(conversationId: string): Promise<void> {
  try {
    const rows = await db
      .select()
      .from(assistantMessages)
      .where(eq(assistantMessages.conversationId, conversationId))
      .orderBy(assistantMessages.createdAt);

    const snapshot = rows.map((row) => ({
      id: row.id,
      role: row.role as 'user' | 'assistant',
      content: row.content,
      status: row.status,
      citations: Array.isArray(row.citations) ? (row.citations as CitationItem[]) : [],
      createdAt: toIso(row.createdAt),
    }));

    await db
      .update(conversations)
      .set({
        messagesJson: snapshot,
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, conversationId));
  } catch (err) {
    console.warn('[LegalCloud][DB] Failed to sync messages_json:', err instanceof Error ? err.message : err);
  }
}

export async function deleteConversationPg(id: string): Promise<void> {
  try {
    await db.delete(conversations).where(eq(conversations.id, id));
  } catch (err) {
    throw dbError('deleteConversationPg', err);
  }
}

export async function listMessagesPg(conversationId: string): Promise<AssistantMessageRecord[]> {
  try {
    const rows = await db
      .select()
      .from(assistantMessages)
      .where(eq(assistantMessages.conversationId, conversationId))
      .orderBy(assistantMessages.createdAt);
    return rows.map(mapMessage);
  } catch (err) {
    throw dbError('listMessagesPg', err);
  }
}

export async function createMessagePg(input: {
  organizationId: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  status: AssistantMessageRecord['status'];
  citations?: CitationItem[];
}): Promise<AssistantMessageRecord> {
  try {
    const [row] = await db
      .insert(assistantMessages)
      .values({
        id: newId(),
        organizationId: input.organizationId,
        conversationId: input.conversationId,
        role: input.role,
        content: input.content,
        status: input.status,
        citations: input.citations ?? [],
        createdAt: new Date(),
      })
      .returning();
    await syncConversationMessagesJsonPg(input.conversationId);
    return mapMessage(row);
  } catch (err) {
    throw dbError('createMessagePg', err);
  }
}

export async function updateMessagePg(
  id: string,
  patch: Partial<{ content: string; status: AssistantMessageRecord['status']; citations: CitationItem[] }>,
): Promise<AssistantMessageRecord | null> {
  try {
    const [row] = await db.update(assistantMessages).set(patch).where(eq(assistantMessages.id, id)).returning();
    if (row) {
      await syncConversationMessagesJsonPg(row.conversationId);
      return mapMessage(row);
    }
    return null;
  } catch (err) {
    throw dbError('updateMessagePg', err);
  }
}
