import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type {
  AccessTokenRecord,
  AssistantMessageRecord,
  AuditEventRecord,
  AuthContext,
  CaseMatter,
  CaseRecord,
  CaseStatus,
  CaseSubMatter,
  CategoryRecord,
  ConversationRecord,
  DocumentChunkRecord,
  DocumentRecord,
  DocumentVersionRecord,
  NotificationRecord,
  OrganizationIcon,
  OrganizationRecord,
  PaginationMeta,
  PermissionId,
  PlanDefinition,
  PlanId,
  ProcessingJobRecord,
  RoleId,
  SearchHistoryRecord,
  SuperAdminRecord,
  SuperAdminSessionRecord,
  UserRecord,
} from './types.ts';

const BCRYPT_ROUNDS = 10;
const ACCESS_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const SUPERADMIN_SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

export const ALL_PERMISSIONS: readonly PermissionId[] = [
  'users.manage',
  'cases.read',
  'cases.write',
  'documents.read',
  'documents.write',
  'documents.process',
  'categories.read',
  'categories.manage',
  'search.use',
  'assistant.use',
  'audit.read',
  'notifications.read',
];

const FREE_PERMISSIONS: readonly PermissionId[] = [
  'users.manage',
  'cases.read',
  'cases.write',
  'documents.read',
  'documents.write',
  'categories.read',
  'categories.manage',
  'audit.read',
  'notifications.read',
];

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: 'free',
    label: 'Free',
    storageBytes: 1_073_741_824, // 1 GB
    maxUsers: 3,
    permissions: FREE_PERMISSIONS,
  },
  pro: {
    id: 'pro',
    label: 'Pro',
    storageBytes: 100 * 1_073_741_824, // 100 GB
    maxUsers: null,
    permissions: '*',
  },
  enterprise: {
    id: 'enterprise',
    label: 'Enterprise',
    storageBytes: null,
    maxUsers: null,
    permissions: '*',
  },
};

export const ROLE_PERMISSIONS: Record<RoleId, readonly PermissionId[]> = {
  administrator: ALL_PERMISSIONS,
  records_manager: [
    'cases.read',
    'cases.write',
    'documents.read',
    'documents.write',
    'documents.process',
    'categories.read',
    'search.use',
    'assistant.use',
    'audit.read',
    'notifications.read',
  ],
  analyst: [
    'cases.read',
    'cases.write',
    'documents.read',
    'documents.write',
    'documents.process',
    'categories.read',
    'search.use',
    'assistant.use',
    'notifications.read',
  ],
  consultant: [
    'cases.read',
    'documents.read',
    'categories.read',
    'search.use',
    'assistant.use',
    'notifications.read',
  ],
};

export const VALID_PLANS = new Set<PlanId>(['free', 'pro', 'enterprise']);
export const VALID_ROLES = new Set<RoleId>(['administrator', 'records_manager', 'analyst', 'consultant']);
export const VALID_ORG_ICONS = new Set<OrganizationIcon>([
  'building',
  'balance',
  'shield',
  'landmark',
  'book',
  'folder',
  'users',
  'seal',
]);
export const VALID_CASE_STATUSES = new Set<CaseStatus>(['draft', 'open', 'in_review', 'closed', 'archived']);
export const CASE_SUBMATTERS_BY_MATTER: Record<CaseMatter, readonly CaseSubMatter[]> = {
  constitucional: [
    'acciones_amparo',
    'habeas_corpus',
    'habeas_data',
    'cumplimiento',
    'control_constitucional',
  ],
  administrativo: [
    'contrataciones_estado',
    'procedimientos_sancionadores',
    'licencias',
    'contencioso_administrativo',
  ],
  penal: [
    'defensa_penal',
    'delitos_admin_publica',
    'lavado_activos',
    'litigacion_oral',
  ],
  procesal: [
    'procesal_civil',
    'procesal_penal',
    'procesal_constitucional',
    'procesal_laboral',
  ],
  tributario: [
    'fiscalizaciones_sunat',
    'planeamiento_fiscal',
    'reclamaciones',
    'apelaciones_tribunal_fiscal',
  ],
  internacional_publico: [
    'tratados',
    'extradiciones',
    'sistema_interamericano_ddhh',
  ],
  municipal_regional: [
    'ordenanzas',
    'zonificacion',
    'habilitaciones',
    'tributacion_local',
    'permisos_municipales',
  ],
  civil: [
    'personas_acto_juridico',
    'familia',
    'sucesiones',
    'reales',
    'contratos_obligaciones',
  ],
  comercial_mercantil: [
    'titulos_valores',
    'operaciones_mercantiles',
  ],
  societario_corporativo: [
    'constitucion_empresas',
    'fusiones_escisiones',
    'juntas_accionistas',
    'gobierno_corporativo',
  ],
  concursal: [
    'reestructuracion_patrimonial',
    'insolvencias',
    'liquidacion_empresas',
  ],
  bancario_financiero_seguros: [
    'contratos_financieros',
    'fideicomisos',
    'regulacion_bancaria',
    'reclamos_siniestros',
  ],
  internacional_privado: [
    'exequatur',
    'contratos_internacionales',
    'familia_internacional',
  ],
  laboral: [
    'laboral_individual',
    'laboral_colectivo',
  ],
  seguridad_social: [
    'pensiones',
    'prestaciones_salud',
    'seguros_riesgo_sctr',
  ],
  ambiental_recursos: [
    'fiscalizacion_ambiental',
    'mineria',
    'hidrocarburos',
    'energia',
    'recursos_hidricos',
  ],
  consumidor_competencia: [
    'proteccion_consumidor',
    'libre_competencia',
    'competencia_desleal',
    'propiedad_intelectual',
  ],
  agrario_comunidades: [
    'saneamiento_tierras_rurales',
    'comunidades_campesinas_nativas',
    'regulacion_agroindustrial',
  ],
  digital_proteccion_datos: [
    'privacidad_datos_personales',
    'comercio_electronico',
    'delitos_informaticos',
    'regulacion_tecnologica',
  ],
  compliance_prevencion: [
    'prevencion_lavado_splaft',
    'programas_cumplimiento',
    'responsabilidad_penal_corporativa',
  ],
  marc: [
    'arbitraje_comercial',
    'arbitraje_estado',
    'conciliacion_extrajudicial',
    'jrd',
  ],
  inmobiliario_construccion: [
    'saneamiento_predios',
    'independizaciones',
    'declaratorias_fabrica',
    'contratos_obra',
  ],
};

export const VALID_CASE_MATTERS = new Set<CaseMatter>(
  Object.keys(CASE_SUBMATTERS_BY_MATTER) as CaseMatter[],
);

export const VALID_CASE_SUBMATTERS = new Set<CaseSubMatter>(
  Object.values(CASE_SUBMATTERS_BY_MATTER).flat(),
);

const SUBMATTER_PARENT = new Map<CaseSubMatter, CaseMatter>();
for (const [matterKey, subs] of Object.entries(CASE_SUBMATTERS_BY_MATTER) as Array<[CaseMatter, readonly CaseSubMatter[]]>) {
  for (const sub of subs) {
    SUBMATTER_PARENT.set(sub, matterKey);
  }
}

const LEGACY_MATTER_MAP: Record<string, { matter: CaseMatter; subMatter: CaseSubMatter | null }> = {
  laborales: { matter: 'laboral', subMatter: null },
  familiar: { matter: 'civil', subMatter: 'familia' },
  administrativos: { matter: 'administrativo', subMatter: null },
  corporativos: { matter: 'societario_corporativo', subMatter: null },
  derecho_publico: { matter: 'constitucional', subMatter: null },
  derecho_privado: { matter: 'civil', subMatter: null },
  derecho_social: { matter: 'laboral', subMatter: null },
  areas_transversales: { matter: 'digital_proteccion_datos', subMatter: null },
};

export function isValidSubMatterForMatter(matter: CaseMatter, subMatter: string | null | undefined): subMatter is CaseSubMatter {
  if (!subMatter) return false;
  return (CASE_SUBMATTERS_BY_MATTER[matter] as readonly string[]).includes(subMatter);
}

export function normalizeCaseClassification(
  rawMatter: unknown,
  rawSubMatter?: unknown,
): { matter: CaseMatter; subMatter: CaseSubMatter | null } | null {
  const matterStr = String(rawMatter ?? '').trim();
  const subStr = rawSubMatter !== undefined && rawSubMatter !== null ? String(rawSubMatter).trim() : '';

  if (VALID_CASE_MATTERS.has(matterStr as CaseMatter)) {
    const matter = matterStr as CaseMatter;
    if (!subStr) {
      return { matter, subMatter: null };
    }
    if (isValidSubMatterForMatter(matter, subStr)) {
      return { matter, subMatter: subStr };
    }
    return null;
  }

  // Handle previous 4-group parent + 22-branch subMatter payloads gracefully
  if (subStr && VALID_CASE_MATTERS.has(subStr as CaseMatter)) {
    return { matter: subStr as CaseMatter, subMatter: null };
  }

  const legacy = LEGACY_MATTER_MAP[matterStr];
  if (legacy) {
    if (subStr && isValidSubMatterForMatter(legacy.matter, subStr)) {
      return { matter: legacy.matter, subMatter: subStr };
    }
    return { matter: legacy.matter, subMatter: legacy.subMatter };
  }

  if (!matterStr && subStr && SUBMATTER_PARENT.has(subStr)) {
    return { matter: SUBMATTER_PARENT.get(subStr)!, subMatter: subStr };
  }

  return null;
}

export const SUPERADMIN_COOKIE = 'legalcloud_superadmin';

export const db = {
  organizations: new Map<string, OrganizationRecord>(),
  users: new Map<string, UserRecord>(),
  superAdmins: new Map<string, SuperAdminRecord>(),
  accessTokens: new Map<string, AccessTokenRecord>(),
  superAdminSessions: new Map<string, SuperAdminSessionRecord>(),
  categories: new Map<string, CategoryRecord>(),
  cases: new Map<string, CaseRecord>(),
  documents: new Map<string, DocumentRecord>(),
  documentVersions: new Map<string, DocumentVersionRecord>(),
  documentChunks: new Map<string, DocumentChunkRecord[]>(), // keyed by versionId
  processingJobs: new Map<string, ProcessingJobRecord>(),
  conversations: new Map<string, ConversationRecord>(),
  messages: new Map<string, AssistantMessageRecord>(),
  notifications: new Map<string, NotificationRecord>(),
  auditEvents: [] as AuditEventRecord[],
  searchHistory: [] as SearchHistoryRecord[],
};

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return crypto.randomUUID();
}

export function normalizeEmail(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 255;
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export const sha256 = hashToken;

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function sha256Buffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  if (!plain || !hash) return false;
  return bcrypt.compare(plain, hash);
}

export function slugify(input: string): string {
  const base = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'espacio';

  let candidate = base;
  let counter = 2;
  const taken = new Set(Array.from(db.organizations.values(), (org) => org.slug));
  while (taken.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function cleanEnv(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function defaultSignupPlan(): PlanId {
  const raw = cleanEnv(process.env.LEGALCLOUD_DEFAULT_PLAN || 'pro').toLowerCase();
  if (VALID_PLANS.has(raw as PlanId)) {
    return raw as PlanId;
  }
  return 'pro';
}

export function effectivePermissions(role: RoleId, planId: PlanId): PermissionId[] {
  const rolePerms = ROLE_PERMISSIONS[role] ?? ROLE_PERMISSIONS.consultant;
  const plan = PLANS[planId] ?? PLANS.free;
  if (plan.permissions === '*') {
    return [...rolePerms];
  }
  const allowed = new Set<PermissionId>(plan.permissions);
  return rolePerms.filter((perm) => allowed.has(perm));
}

export const computePermissions = effectivePermissions;

export function findUserByEmail(email: string): UserRecord | undefined {
  const target = normalizeEmail(email);
  for (const user of db.users.values()) {
    if (user.email === target) return user;
  }
  return undefined;
}

export function findSuperAdminByEmail(email: string): SuperAdminRecord | undefined {
  const target = normalizeEmail(email);
  for (const admin of db.superAdmins.values()) {
    if (admin.email === target) return admin;
  }
  return undefined;
}

export function isEmailTaken(email: string, ignoreUserId?: string): boolean {
  const target = normalizeEmail(email);
  for (const admin of db.superAdmins.values()) {
    if (admin.email === target) return true;
  }
  for (const user of db.users.values()) {
    if (user.email === target && user.id !== ignoreUserId) return true;
  }
  return false;
}

export async function bootstrapSuperAdminFromEnv(): Promise<boolean> {
  const email = normalizeEmail(cleanEnv(process.env.SUPERADMIN_EMAIL));
  const password = cleanEnv(process.env.SUPERADMIN_PASSWORD);
  const name = cleanEnv(process.env.SUPERADMIN_NAME) || 'Super Administrador';

  if (!email || !password) {
    console.log('[LegalCloud] SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD not set; /superadmin login is inactive.');
    return false;
  }

  if (!isValidEmail(email) || password.length < 12) {
    console.warn('[LegalCloud] Skipping SuperAdmin bootstrap: provide a valid email and a password of at least 12 characters.');
    return false;
  }

  if (findSuperAdminByEmail(email)) return false;

  const admin: SuperAdminRecord = {
    id: newId(),
    name,
    email,
    passwordHash: await hashPassword(password),
    status: 'active',
    createdAt: nowIso(),
  };
  db.superAdmins.set(admin.id, admin);
  console.log(`[LegalCloud] SuperAdmin account ready (${email}).`);
  return true;
}

export function issueAccessToken(user: UserRecord): { token: string; expiresAt: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_MS).toISOString();
  db.accessTokens.set(tokenHash, {
    tokenHash,
    userId: user.id,
    organizationId: user.organizationId,
    createdAt,
    expiresAt,
  });
  return { token, expiresAt, tokenHash };
}

export function resolveAccessToken(rawToken: string): AuthContext | null {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const record = db.accessTokens.get(tokenHash);
  if (!record) return null;
  if (Date.parse(record.expiresAt) <= Date.now()) {
    db.accessTokens.delete(tokenHash);
    return null;
  }
  const user = db.users.get(record.userId);
  if (!user || user.status !== 'active' || user.organizationId !== record.organizationId) {
    db.accessTokens.delete(tokenHash);
    return null;
  }
  const organization = db.organizations.get(record.organizationId);
  if (!organization || organization.status !== 'active') {
    return null;
  }
  return {
    tokenHash,
    user,
    organization,
    permissions: effectivePermissions(user.role, organization.plan),
  };
}

export function revokeAccessToken(tokenHash: string): void {
  db.accessTokens.delete(tokenHash);
}

export function revokeAllUserTokens(userId: string): void {
  for (const [hash, record] of db.accessTokens.entries()) {
    if (record.userId === userId) db.accessTokens.delete(hash);
  }
}

export function revokeAllOrgTokens(organizationId: string): void {
  for (const [hash, record] of db.accessTokens.entries()) {
    if (record.organizationId === organizationId) db.accessTokens.delete(hash);
  }
}

export function issueSuperAdminSession(superAdmin: SuperAdminRecord): { raw: string; expiresAt: string } {
  const raw = crypto.randomBytes(32).toString('base64url');
  const sessionHash = hashToken(raw);
  const expiresAt = new Date(Date.now() + SUPERADMIN_SESSION_TTL_MS).toISOString();
  db.superAdminSessions.set(sessionHash, {
    sessionHash,
    superAdminId: superAdmin.id,
    createdAt: nowIso(),
    expiresAt,
  });
  return { raw, expiresAt };
}

export function resolveSuperAdminSession(raw: string | undefined): {
  session: SuperAdminSessionRecord;
  superAdmin: SuperAdminRecord;
} | null {
  if (!raw) return null;
  const sessionHash = hashToken(raw);
  const session = db.superAdminSessions.get(sessionHash);
  if (!session) return null;
  if (Date.parse(session.expiresAt) <= Date.now()) {
    db.superAdminSessions.delete(sessionHash);
    return null;
  }
  const superAdmin = db.superAdmins.get(session.superAdminId);
  if (!superAdmin || superAdmin.status !== 'active') {
    db.superAdminSessions.delete(sessionHash);
    return null;
  }
  return { session, superAdmin };
}

export function revokeSuperAdminSession(raw: string | undefined): void {
  if (!raw) return;
  db.superAdminSessions.delete(hashToken(raw));
}

export function organizationStorageBytes(organizationId: string): number {
  let total = 0;
  for (const version of db.documentVersions.values()) {
    if (version.organizationId !== organizationId) continue;
    const doc = db.documents.get(version.documentId);
    if (!doc || doc.archivedAt) continue;
    total += version.sizeBytes;
  }
  return total;
}

export function activeOrganizationUserCount(organizationId: string): number {
  let count = 0;
  for (const user of db.users.values()) {
    if (user.organizationId === organizationId && user.status !== 'suspended') {
      count += 1;
    }
  }
  return count;
}

export function checkStorageQuota(organization: OrganizationRecord, incomingBytes: number): string | null {
  const plan = PLANS[organization.plan] ?? PLANS.free;
  if (plan.storageBytes === null) return null;
  const used = organizationStorageBytes(organization.id);
  if (used + incomingBytes > plan.storageBytes) {
    const limitGb = Math.round(plan.storageBytes / 1_073_741_824);
    return `Se alcanzó el límite de almacenamiento del plan ${plan.label} (${limitGb} GB).`;
  }
  return null;
}

export function checkUserQuota(organization: OrganizationRecord): string | null {
  const plan = PLANS[organization.plan] ?? PLANS.free;
  if (plan.maxUsers === null) return null;
  const count = activeOrganizationUserCount(organization.id);
  if (count >= plan.maxUsers) {
    return `El plan ${plan.label} permite hasta ${plan.maxUsers} cuentas activas. Actualiza el plan para agregar más usuarios.`;
  }
  return null;
}

export function paginate<T>(items: T[], rawPage: unknown, rawPerPage: unknown, maxPerPage = 100): {
  data: T[];
  meta: PaginationMeta;
} {
  const perPage = Math.max(1, Math.min(maxPerPage, Number.parseInt(String(rawPerPage ?? 20), 10) || 20));
  const total = items.length;
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  const currentPage = Math.max(1, Math.min(lastPage, Number.parseInt(String(rawPage ?? 1), 10) || 1));
  const start = (currentPage - 1) * perPage;
  return {
    data: items.slice(start, start + perPage),
    meta: { currentPage, perPage, total, lastPage },
  };
}

export function recordAudit(entry: {
  organizationId: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  changes?: Record<string, unknown> | null;
  ipAddress?: string | null;
}): AuditEventRecord {
  const record: AuditEventRecord = {
    id: newId(),
    organizationId: entry.organizationId,
    actorId: entry.actorId,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    changes: entry.changes ?? null,
    ipAddress: entry.ipAddress ?? null,
    occurredAt: nowIso(),
  };
  db.auditEvents.unshift(record);
  if (db.auditEvents.length > 5000) {
    db.auditEvents.length = 5000;
  }
  return record;
}

export function createNotification(entry: {
  organizationId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  resourceType?: string | null;
  resourceId?: string | null;
}): NotificationRecord {
  const record: NotificationRecord = {
    id: newId(),
    organizationId: entry.organizationId,
    userId: entry.userId,
    type: entry.type,
    title: entry.title,
    body: entry.body,
    resourceType: entry.resourceType ?? null,
    resourceId: entry.resourceId ?? null,
    readAt: null,
    createdAt: nowIso(),
  };
  db.notifications.set(record.id, record);
  return record;
}

export function getDocumentVersions(organizationId: string, documentId: string): DocumentVersionRecord[] {
  const list: DocumentVersionRecord[] = [];
  for (const version of db.documentVersions.values()) {
    if (version.organizationId === organizationId && version.documentId === documentId) {
      list.push(version);
    }
  }
  return list.sort((a, b) => b.versionNumber - a.versionNumber);
}

export function countCaseDocuments(organizationId: string, caseId: string): number {
  let count = 0;
  for (const doc of db.documents.values()) {
    if (doc.organizationId === organizationId && doc.caseId === caseId && !doc.archivedAt) {
      count += 1;
    }
  }
  return count;
}

export function serializeUser(user: UserRecord, organization?: OrganizationRecord) {
  const org = organization ?? db.organizations.get(user.organizationId);
  const plan: PlanId = org?.plan ?? 'free';
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    plan,
    permissions: effectivePermissions(user.role, plan),
    status: user.status,
    createdAt: user.createdAt,
  };
}

export function serializeOrganization(org: OrganizationRecord, includeFull = false) {
  if (includeFull) {
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      status: org.status,
      plan: org.plan,
      icon: org.icon,
    };
  }
  return {
    id: org.id,
    name: org.name,
    plan: org.plan,
    icon: org.icon,
  };
}

export function serializeCategory(cat: CategoryRecord) {
  return {
    id: cat.id,
    name: cat.name,
    description: cat.description,
    color: cat.color,
    active: cat.active,
    createdAt: cat.createdAt,
  };
}

export function serializeCase(item: CaseRecord) {
  return {
    id: item.id,
    reference: item.reference,
    title: item.title,
    description: item.description,
    status: item.status,
    matter: item.matter,
    subMatter: item.subMatter ?? null,
    categoryId: item.categoryId,
    ownerId: item.ownerId,
    documentCount: countCaseDocuments(item.organizationId, item.id),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function serializeVersion(version: DocumentVersionRecord) {
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    fileName: version.fileName,
    mimeType: version.mimeType,
    sizeBytes: version.sizeBytes,
    checksum: version.checksum,
    changeNote: version.changeNote,
    uploadedBy: version.uploadedBy,
    createdAt: version.createdAt,
  };
}

export function serializeDocument(doc: DocumentRecord, currentVersion?: DocumentVersionRecord | null) {
  const current =
    currentVersion !== undefined
      ? currentVersion
      : doc.currentVersionId
        ? db.documentVersions.get(doc.currentVersionId)
        : undefined;
  return {
    id: doc.id,
    caseId: doc.caseId,
    categoryId: doc.categoryId,
    title: doc.title,
    description: doc.description,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    status: doc.status,
    currentVersionId: doc.currentVersionId,
    currentVersion: current ? serializeVersion(current) : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function serializeProcessingJob(job: ProcessingJobRecord) {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    progress: job.progress,
    resultText: job.resultText,
    errorCode: job.errorCode,
    message: job.message,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
  };
}

export function serializeConversation(conv: ConversationRecord) {
  return {
    id: conv.id,
    title: conv.title,
    caseId: conv.caseId,
    documentId: conv.documentId ?? null,
    messageCount: Array.isArray(conv.messagesJson) ? conv.messagesJson.length : 0,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
  };
}

export function serializeMessage(msg: AssistantMessageRecord) {
  return {
    id: msg.id,
    conversationId: msg.conversationId,
    role: msg.role,
    content: msg.content,
    status: msg.status,
    citations: msg.citations,
    createdAt: msg.createdAt,
  };
}

export function serializeNotification(item: NotificationRecord) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    body: item.body,
    resourceType: item.resourceType,
    resourceId: item.resourceId,
    readAt: item.readAt,
    createdAt: item.createdAt,
  };
}

export function serializeAuditEvent(event: AuditEventRecord) {
  return {
    id: event.id,
    actorId: event.actorId,
    action: event.action,
    resourceType: event.resourceType,
    resourceId: event.resourceId,
    changes: event.changes,
    ipAddress: event.ipAddress,
    occurredAt: event.occurredAt,
  };
}

export function deleteOrganizationDocumentsForCase(organizationId: string, caseId: string): void {
  const docIds = new Set<string>();
  for (const doc of db.documents.values()) {
    if (doc.organizationId === organizationId && doc.caseId === caseId) {
      docIds.add(doc.id);
    }
  }
  for (const [verId, ver] of db.documentVersions.entries()) {
    if (docIds.has(ver.documentId)) {
      db.documentChunks.delete(verId);
      db.documentVersions.delete(verId);
    }
  }
  for (const [jobId, job] of db.processingJobs.entries()) {
    if (docIds.has(job.documentId)) {
      db.processingJobs.delete(jobId);
    }
  }
  for (const docId of docIds) {
    db.documents.delete(docId);
  }
}

export function buildDashboard(auth: AuthContext) {
  const orgId = auth.organization.id;
  const perms = new Set<PermissionId>(auth.permissions);
  const result: Record<string, unknown> = {};

  const orgCases = Array.from(db.cases.values()).filter((c) => c.organizationId === orgId);
  const orgDocs = Array.from(db.documents.values()).filter((d) => d.organizationId === orgId && !d.archivedAt);
  const orgJobs = Array.from(db.processingJobs.values()).filter((j) => j.organizationId === orgId);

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
    result.documents = {
      total: orgDocs.length,
      indexed,
      pendingOcr,
    };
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
    ? db.auditEvents.filter((e) => e.organizationId === orgId).slice(0, 8).map(serializeAuditEvent)
    : [];

  return result;
}
