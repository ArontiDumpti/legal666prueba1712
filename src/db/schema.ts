import { relations } from 'drizzle-orm';
import { bigserial, boolean, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

// ============================================================================
// Domain 1: Identity, Organizations, RBAC, Superadmin & Audit (auth-service)
// ============================================================================

export const organizations = pgTable('organizations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  status: text('status').notNull().default('active'),
  plan: text('plan').notNull().default('free'),
  icon: text('icon').notNull().default('building'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    uid: text('uid').unique(), // Firebase Auth UID (Google Sign-In)
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull().default(''),
    role: text('role').notNull().default('consultant'),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('users_org_idx').on(table.organizationId)],
);

export const superAdmins = pgTable('super_admins', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  status: text('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const accessTokens = pgTable(
  'access_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('access_tokens_user_idx').on(table.userId)],
);

export const superAdminSessions = pgTable('super_admin_sessions', {
  sessionHash: text('session_hash').primaryKey(),
  superAdminId: text('super_admin_id')
    .notNull()
    .references(() => superAdmins.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  flash: text('flash'),
});

export const auditEvents = pgTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    changes: jsonb('changes').$type<Record<string, unknown> | null>(),
    ipAddress: text('ip_address'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('audit_events_org_time_idx').on(table.organizationId, table.occurredAt)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    fechaHora: timestamp('fecha_hora', { withTimezone: true }).defaultNow().notNull(),
    usuarioId: text('usuario_id'),
    usuarioNombre: text('usuario_nombre').notNull().default('Sistema'),
    rol: text('rol').notNull().default('anonymous'),
    accion: text('accion').notNull(),
    tipoObjeto: text('tipo_objeto').notNull(), // expediente | documento | usuario | consulta_ia | sesion
    objetoId: text('objeto_id'),
    objetoNombre: text('objeto_nombre'),
    detalle: jsonb('detalle').$type<Record<string, unknown> | null>(),
    ip: text('ip'),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => organizations.id),
  },
  (table) => [
    index('audit_log_workspace_fecha_idx').on(table.workspaceId, table.fechaHora),
    index('audit_log_workspace_tipo_fecha_idx').on(table.workspaceId, table.tipoObjeto, table.fechaHora),
    index('audit_log_workspace_usuario_fecha_idx').on(table.workspaceId, table.usuarioId, table.fechaHora),
    index('audit_log_workspace_accion_idx').on(table.workspaceId, table.accion),
  ],
);

// ============================================================================
// Domain 2: Cases, Categories, Documents, Processing & Notifications (documents-service)
// ============================================================================

export const categories = pgTable(
  'categories',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color').notNull().default('#263A32'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('categories_org_idx').on(table.organizationId)],
);

export const cases = pgTable(
  'cases',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    reference: text('reference').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').notNull().default('draft'),
    matter: text('matter').notNull().default('civil'),
    subMatter: text('sub_matter'),
    categoryId: text('category_id'),
    ownerId: text('owner_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('cases_org_idx').on(table.organizationId)],
);

export const documents = pgTable(
  'documents',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    caseId: text('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    categoryId: text('category_id'),
    title: text('title').notNull(),
    description: text('description'),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    status: text('status').notNull().default('stored'),
    currentVersionId: text('current_version_id'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('documents_org_idx').on(table.organizationId),
    index('documents_case_idx').on(table.caseId),
  ],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull().default(1),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    checksum: text('checksum').notNull(),
    changeNote: text('change_note'),
    uploadedBy: text('uploaded_by').notNull(),
    contentBase64: text('content_base64').notNull().default(''),
    extractedText: text('extracted_text').notNull().default(''),
    pages: jsonb('pages').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('document_versions_doc_idx').on(table.documentId)],
);

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionId: text('version_id')
      .notNull()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    type: text('type').notNull().default('text_extraction'),
    status: text('status').notNull().default('queued'),
    progress: integer('progress').notNull().default(0),
    resultText: text('result_text'),
    errorCode: text('error_code'),
    message: text('message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [index('processing_jobs_org_idx').on(table.organizationId)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('notifications_user_idx').on(table.organizationId, table.userId)],
);

export const searchHistory = pgTable(
  'search_history',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    query: text('query').notNull(),
    mode: text('mode').notNull().default('hybrid'),
    totalHits: integer('total_hits').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('search_history_org_idx').on(table.organizationId)],
);

// ============================================================================
// Domain 3: AI Assistant Conversations & Messages (ai-service)
// ============================================================================

export const conversations = pgTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    caseId: text('case_id'),
    documentId: text('document_id'),
    title: text('title').notNull(),
    messagesJson: jsonb('messages_json').$type<Array<{
      id: string;
      role: 'user' | 'assistant';
      content: string;
      status: string;
      citations: Array<{
        reference: number;
        documentId: string;
        versionId: string;
        title: string;
        page: number | null;
        excerpt: string;
        relevance: number;
      }>;
      createdAt: string;
    }>>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('conversations_org_user_idx').on(table.organizationId, table.userId),
    index('conversations_org_doc_idx').on(table.organizationId, table.documentId),
  ],
);

export const assistantMessages = pgTable(
  'assistant_messages',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    status: text('status').notNull().default('completed'),
    citations: jsonb('citations').$type<Array<{
      reference: number;
      documentId: string;
      versionId: string;
      title: string;
      page: number | null;
      excerpt: string;
      relevance: number;
    }>>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('assistant_messages_conv_idx').on(table.conversationId)],
);

// ============================================================================
// Drizzle Relations
// ============================================================================

export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  categories: many(categories),
  cases: many(cases),
  documents: many(documents),
  conversations: many(conversations),
  auditEvents: many(auditEvents),
  auditLogs: many(auditLog),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [users.organizationId],
    references: [organizations.id],
  }),
  notifications: many(notifications),
  conversations: many(conversations),
}));

export const casesRelations = relations(cases, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [cases.organizationId],
    references: [organizations.id],
  }),
  documents: many(documents),
}));

export const documentsRelations = relations(documents, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [documents.organizationId],
    references: [organizations.id],
  }),
  caseRecord: one(cases, {
    fields: [documents.caseId],
    references: [cases.id],
  }),
  versions: many(documentVersions),
  jobs: many(processingJobs),
}));

export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [conversations.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [conversations.userId],
    references: [users.id],
  }),
  messages: many(assistantMessages),
}));
