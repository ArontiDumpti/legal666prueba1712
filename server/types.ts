export type PlanId = 'free' | 'pro' | 'enterprise';

export type RoleId = 'administrator' | 'records_manager' | 'analyst' | 'consultant';

export type PermissionId =
  | 'users.manage'
  | 'cases.read'
  | 'cases.write'
  | 'documents.read'
  | 'documents.write'
  | 'documents.process'
  | 'categories.read'
  | 'categories.manage'
  | 'search.use'
  | 'assistant.use'
  | 'audit.read'
  | 'notifications.read';

export type OrganizationStatus = 'active' | 'suspended';

export type OrganizationIcon =
  | 'building'
  | 'balance'
  | 'shield'
  | 'landmark'
  | 'book'
  | 'folder'
  | 'users'
  | 'seal';

export type UserStatus = 'active' | 'invited' | 'suspended';

export type CaseStatus = 'draft' | 'open' | 'in_review' | 'closed' | 'archived';

export type CaseMatter =
  | 'constitucional'
  | 'administrativo'
  | 'penal'
  | 'procesal'
  | 'tributario'
  | 'internacional_publico'
  | 'municipal_regional'
  | 'civil'
  | 'comercial_mercantil'
  | 'societario_corporativo'
  | 'concursal'
  | 'bancario_financiero_seguros'
  | 'internacional_privado'
  | 'laboral'
  | 'seguridad_social'
  | 'ambiental_recursos'
  | 'consumidor_competencia'
  | 'agrario_comunidades'
  | 'digital_proteccion_datos'
  | 'compliance_prevencion'
  | 'marc'
  | 'inmobiliario_construccion';

export type CaseSubMatter = string;

export type DocumentStatus = 'stored' | 'processing' | 'indexed' | 'uploaded';

export type ProcessingJobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface OrganizationRecord {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  plan: PlanId;
  icon: OrganizationIcon;
  createdAt: string;
  updatedAt: string;
}

export interface UserRecord {
  id: string;
  organizationId: string;
  name: string;
  email: string;
  passwordHash: string;
  role: RoleId;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SuperAdminRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  status: 'active' | 'suspended';
  createdAt: string;
}

export interface AccessTokenRecord {
  tokenHash: string;
  userId: string;
  organizationId: string;
  createdAt: string;
  expiresAt: string;
}

export interface SuperAdminSessionRecord {
  sessionHash: string;
  superAdminId: string;
  createdAt: string;
  expiresAt: string;
  flash?: string;
}

export interface CategoryRecord {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  color: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CaseRecord {
  id: string;
  organizationId: string;
  reference: string;
  title: string;
  description: string | null;
  status: CaseStatus;
  matter: CaseMatter;
  subMatter: CaseSubMatter | null;
  categoryId: string | null;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersionRecord {
  id: string;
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
  createdAt: string;
}

export interface DocumentChunkRecord {
  id: string;
  organizationId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  page: number;
  text: string;
  normalized: string;
}

export interface DocumentRecord {
  id: string;
  organizationId: string;
  caseId: string;
  categoryId: string | null;
  title: string;
  description: string | null;
  mimeType: string;
  sizeBytes: number;
  status: DocumentStatus;
  currentVersionId: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessingJobRecord {
  id: string;
  organizationId: string;
  documentId: string;
  versionId: string;
  type: 'text_extraction';
  status: ProcessingJobStatus;
  progress: number;
  resultText: string | null;
  errorCode: string | null;
  message: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface CitationItem {
  reference: number;
  documentId: string;
  versionId: string;
  title: string;
  page: number | null;
  excerpt: string;
  relevance: number;
}

export interface StoredConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'completed' | 'failed' | 'processing' | 'streaming';
  citations: CitationItem[];
  createdAt: string;
}

export interface ConversationRecord {
  id: string;
  organizationId: string;
  userId: string;
  caseId: string | null;
  documentId: string | null;
  title: string;
  messagesJson: StoredConversationMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AssistantMessageRecord {
  id: string;
  organizationId: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'completed' | 'failed' | 'processing' | 'streaming';
  citations: CitationItem[];
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  organizationId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  resourceType: string | null;
  resourceId: string | null;
  readAt: string | null;
  createdAt: string;
}

export type AuditObjectType = 'expediente' | 'documento' | 'usuario' | 'consulta_ia' | 'sesion';

export interface AuditEventRecord {
  id: string;
  organizationId: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  changes: Record<string, unknown> | null;
  ipAddress: string | null;
  occurredAt: string;
}

export interface AuditLogRecord {
  id: number;
  fechaHora: string;
  usuarioId: string | null;
  usuarioNombre: string;
  rol: string;
  accion: string;
  tipoObjeto: AuditObjectType;
  objetoId: string | null;
  objetoNombre: string | null;
  detalle: Record<string, unknown> | null;
  ip: string | null;
  workspaceId: string;
}

export interface SearchHistoryRecord {
  id: string;
  organizationId: string;
  userId: string;
  query: string;
  mode: string;
  totalHits: number;
  createdAt: string;
}

export interface PaginationMeta {
  currentPage: number;
  perPage: number;
  total: number;
  lastPage: number;
}

export interface AuthContext {
  tokenHash: string;
  user: UserRecord;
  organization: OrganizationRecord;
  permissions: PermissionId[];
}

export interface RagSource {
  reference: number;
  documentId: string;
  versionId: string;
  title: string;
  page: number | null;
  excerpt: string;
  content: string;
  relevance: number;
}

export interface PlanDefinition {
  id: PlanId;
  label: string;
  storageBytes: number | null;
  maxUsers: number | null;
  permissions: '*' | readonly PermissionId[];
}
