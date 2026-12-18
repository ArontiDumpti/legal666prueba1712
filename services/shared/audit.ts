import type { NextFunction, Request, Response } from 'express';
import type { AuditLogRecord, AuditObjectType, RoleId } from '../../server/types.ts';
import {
  createNotificationPg,
  hasNotificationOfTypeSincePg,
  insertAuditLogPg,
  listActiveOrganizationsPg,
  listAuditLogWindowPg,
  listUsersByOrgPg,
} from '../../src/db/repository.ts';
import type { AuthedRequest } from './auth.ts';

// ============================================================================
// RBAC & Object Type Scope
// ============================================================================

export const ALL_AUDIT_OBJECT_TYPES: readonly AuditObjectType[] = [
  'expediente',
  'documento',
  'usuario',
  'consulta_ia',
  'sesion',
];

export const RECORDS_MANAGER_AUDIT_OBJECT_TYPES: readonly AuditObjectType[] = [
  'expediente',
  'documento',
  'consulta_ia',
];

export function getAllowedAuditObjectTypes(role: string | undefined | null): AuditObjectType[] {
  if (role === 'administrator') return [...ALL_AUDIT_OBJECT_TYPES];
  if (role === 'records_manager') return [...RECORDS_MANAGER_AUDIT_OBJECT_TYPES];
  return [];
}

export function canAccessAuditModule(role: string | undefined | null): boolean {
  return getAllowedAuditObjectTypes(role).length > 0;
}

export interface AuditAuthedRequest extends AuthedRequest {
  allowedAuditTypes?: AuditObjectType[];
  recordAudit?: (payload: AuditMiddlewarePayload) => Promise<AuditLogRecord | null>;
}

export interface AuditMiddlewarePayload {
  accion: string;
  tipoObjeto: AuditObjectType;
  objetoId?: string | null;
  objetoNombre?: string | null;
  detalle?: Record<string, unknown> | null;
  workspaceId?: string;
  usuarioId?: string | null;
  usuarioNombre?: string;
  rol?: string;
}

// ============================================================================
// Action Labels & Human-Readable Formatting
// ============================================================================

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'sesion.inicio': 'Inicio de sesión',
  'sesion.inicio_google': 'Inicio de sesión con Google',
  'sesion.inicio_fallido': 'Intento fallido de inicio de sesión',
  'sesion.cierre': 'Cierre de sesión',
  'expediente.creado': 'Expediente creado',
  'expediente.editado': 'Expediente editado',
  'expediente.eliminado': 'Expediente eliminado',
  'expediente.estado_cambiado': 'Cambio de estado de expediente',
  'documento.creado': 'Documento subido',
  'documento.editado': 'Documento editado',
  'documento.eliminado': 'Documento eliminado / archivado',
  'documento.nueva_version': 'Nueva versión de documento',
  'documento.version_restaurada': 'Versión de documento restaurada',
  'documento.descargado': 'Documento descargado',
  'consulta_ia.realizada': 'Consulta al asistente IA',
  'usuario.creado': 'Usuario creado',
  'usuario.rol_cambiado': 'Cambio de rol / permisos',
  'usuario.suspendido': 'Usuario suspendido',
  'usuario.reactivado': 'Usuario reactivado',
  'usuario.perfil_actualizado': 'Perfil actualizado',
  'usuario.contrasena_cambiada': 'Contraseña actualizada',
  'organizacion.registrada': 'Espacio de trabajo registrado',
  'organizacion.actualizada': 'Configuración de espacio actualizada',
  'organizacion.desactivada': 'Espacio de trabajo suspendido',
  'organizacion.plan_actualizado': 'Plan comercial actualizado',
  'categoria.creada': 'Categoría creada',
  'categoria.editada': 'Categoría editada',
  'categoria.desactivada': 'Categoría desactivada',
  // Legacy migrated action codes
  'auth.login': 'Inicio de sesión',
  'auth.login_google': 'Inicio de sesión con Google',
  'case.created': 'Expediente creado',
  'case.updated': 'Expediente editado',
  'case.deleted': 'Expediente eliminado',
  'case.status_changed': 'Cambio de estado de expediente',
  'document.uploaded': 'Documento subido',
  'document.updated': 'Documento editado',
  'document.archived': 'Documento eliminado / archivado',
  'document.version_uploaded': 'Nueva versión de documento',
  'document.version_restored': 'Versión de documento restaurada',
  'assistant.query': 'Consulta al asistente IA',
  'user.created': 'Usuario creado',
  'user.role_updated': 'Cambio de rol / permisos',
  'user.suspended': 'Usuario suspendido',
  'user.reactivated': 'Usuario reactivado',
  'organization.registered': 'Espacio de trabajo registrado',
  'organization.updated': 'Configuración de espacio actualizada',
  'billing.checkout_completed': 'Plan comercial actualizado',
};

export const AUDIT_ROLE_LABELS: Record<string, string> = {
  administrator: 'Administrador',
  records_manager: 'Responsable documental',
  analyst: 'Analista',
  consultant: 'Consultor',
  anonymous: 'No autenticado',
  system: 'Sistema',
};

export const AUDIT_OBJECT_LABELS: Record<AuditObjectType, string> = {
  expediente: 'Expediente',
  documento: 'Documento',
  usuario: 'Usuario',
  consulta_ia: 'Consulta IA',
  sesion: 'Sesión',
};

export function formatAuditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] || action;
}

export function formatAuditRoleLabel(role: string): string {
  return AUDIT_ROLE_LABELS[role] || role;
}

export function formatAuditDetailSummary(event: Pick<AuditLogRecord, 'accion' | 'detalle' | 'objetoNombre'>): string {
  const d = event.detalle ?? {};
  if (typeof d.resumen === 'string' && d.resumen.trim()) {
    return d.resumen.trim();
  }
  if (event.accion === 'expediente.estado_cambiado' || event.accion === 'case.status_changed') {
    const from = String(d.estadoAnterior ?? d.from ?? '—');
    const to = String(d.estadoNuevo ?? d.to ?? '—');
    return `Estado: ${from} → ${to}`;
  }
  if (event.accion === 'usuario.rol_cambiado' || event.accion === 'user.role_updated') {
    const from = formatAuditRoleLabel(String(d.rolAnterior ?? d.from ?? '—'));
    const to = formatAuditRoleLabel(String(d.rolNuevo ?? d.to ?? '—'));
    return `Rol: ${from} → ${to}`;
  }
  if (event.accion === 'consulta_ia.realizada' || event.accion === 'assistant.query') {
    const q = typeof d.pregunta === 'string' ? `“${d.pregunta.slice(0, 120)}”` : 'Consulta realizada';
    const docs = Array.isArray(d.documentosUsados) ? d.documentosUsados : [];
    const count = docs.length || Number(d.sourcesCount ?? 0);
    return `${q} (${count} fuente${count === 1 ? '' : 's'})`;
  }
  if (event.accion === 'documento.nueva_version' || event.accion === 'document.version_uploaded') {
    const ver = d.versionNumber ?? d.version ?? '';
    const file = d.fileName ? ` · ${String(d.fileName)}` : '';
    return `Versión v${ver}${file}`;
  }
  if (event.accion === 'documento.descargado') {
    const file = d.fileName ? String(d.fileName) : event.objetoNombre || 'Archivo';
    const mode = d.disposicion === 'inline' ? 'Vista previa' : 'Descarga';
    return `${mode}: ${file}`;
  }
  if (event.accion === 'sesion.inicio_fallido') {
    const reason = typeof d.motivo === 'string' ? d.motivo : 'Credenciales inválidas';
    const email = typeof d.correo === 'string' ? ` (${d.correo})` : '';
    return `${reason}${email}`;
  }
  if (typeof d.fileName === 'string' && d.fileName) {
    const exp = typeof d.expedienteNombre === 'string' ? ` · Exp: ${d.expedienteNombre}` : '';
    return `Archivo: ${d.fileName}${exp}`;
  }
  const keys = Object.keys(d).filter((k) => k !== 'migratedFromAuditEventId' && k !== 'legacyResourceType');
  if (keys.length === 0) return '—';
  return keys
    .slice(0, 3)
    .map((k) => {
      const val = d[k];
      const text = typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean'
        ? String(val)
        : JSON.stringify(val);
      return `${k}: ${text.slice(0, 60)}`;
    })
    .join(' · ');
}

export function serializeAuditLogRecord(row: AuditLogRecord) {
  return {
    id: row.id,
    fechaHora: row.fechaHora,
    usuarioId: row.usuarioId,
    usuarioNombre: row.usuarioNombre,
    rol: row.rol,
    rolLabel: formatAuditRoleLabel(row.rol),
    accion: row.accion,
    accionLabel: formatAuditActionLabel(row.accion),
    tipoObjeto: row.tipoObjeto,
    tipoObjetoLabel: AUDIT_OBJECT_LABELS[row.tipoObjeto] ?? row.tipoObjeto,
    objetoId: row.objetoId,
    objetoNombre: row.objetoNombre,
    detalle: row.detalle ?? {},
    detalleResumen: formatAuditDetailSummary(row),
    ip: row.ip,
    workspaceId: row.workspaceId,
  };
}

// ============================================================================
// Central Audit Layer & Express Middleware
// ============================================================================

export function extractClientIp(req: Request): string | null {
  const forwarded = req.get('x-forwarded-for');
  const raw = (forwarded ? forwarded.split(',')[0] : req.ip) || '';
  const cleaned = raw.trim().replace(/^::ffff:/, '');
  return cleaned || null;
}

export async function logAuditEvent(input: {
  workspaceId: string;
  usuarioId?: string | null;
  usuarioNombre?: string | null;
  rol?: string | null;
  accion: string;
  tipoObjeto: AuditObjectType;
  objetoId?: string | null;
  objetoNombre?: string | null;
  detalle?: Record<string, unknown> | null;
  ip?: string | null;
  req?: Request;
}): Promise<AuditLogRecord | null> {
  try {
    const ip = input.ip !== undefined ? input.ip : input.req ? extractClientIp(input.req) : null;
    return await insertAuditLogPg({
      workspaceId: input.workspaceId,
      usuarioId: input.usuarioId ?? null,
      usuarioNombre: input.usuarioNombre || 'Sistema',
      rol: input.rol || 'anonymous',
      accion: input.accion,
      tipoObjeto: input.tipoObjeto,
      objetoId: input.objetoId ?? null,
      objetoNombre: input.objetoNombre ?? null,
      detalle: input.detalle ?? null,
      ip,
    });
  } catch (error) {
    console.error('[LegalCloud][Audit] Failed to write audit_log entry:', error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Central Express audit middleware mounted across microservices.
 * - Exposes `req.recordAudit(payload)` for explicit or failure-path logging.
 * - Automatically flushes `res.locals.audit` upon successful (2xx) responses
 *   so route handlers never duplicate actor, workspace, role, or IP boilerplate.
 */
export function createAuditMiddleware() {
  return (req: AuditAuthedRequest, res: Response, next: NextFunction): void => {
    req.recordAudit = async (payload: AuditMiddlewarePayload) => {
      const workspaceId = payload.workspaceId || req.auth?.organization.id;
      if (!workspaceId) return null;
      return logAuditEvent({
        workspaceId,
        usuarioId: payload.usuarioId !== undefined ? payload.usuarioId : (req.auth?.user.id ?? null),
        usuarioNombre: payload.usuarioNombre || req.auth?.user.name || 'Sistema',
        rol: payload.rol || req.auth?.user.role || 'anonymous',
        accion: payload.accion,
        tipoObjeto: payload.tipoObjeto,
        objetoId: payload.objetoId ?? null,
        objetoNombre: payload.objetoNombre ?? null,
        detalle: payload.detalle ?? null,
        req,
      });
    };

    res.on('finish', () => {
      const pending = res.locals?.audit as AuditMiddlewarePayload | AuditMiddlewarePayload[] | undefined;
      if (!pending) return;
      if (res.statusCode < 200 || res.statusCode >= 300) return;

      const items = Array.isArray(pending) ? pending : [pending];
      for (const item of items) {
        void req.recordAudit?.(item);
      }
    });

    next();
  };
}

/**
 * RBAC guard for all Audit read / export / AI summary routes.
 * Only `administrator` (all types) and `records_manager` (expediente, documento, consulta_ia) are allowed.
 */
export function requireAuditAccessPg(req: AuditAuthedRequest, res: Response, next: NextFunction): void {
  const auth = req.auth;
  if (!auth) {
    res.status(401).json({ message: 'No autenticado.' });
    return;
  }
  const allowed = getAllowedAuditObjectTypes(auth.user.role as RoleId);
  if (allowed.length === 0) {
    res.status(403).json({
      message: 'Solo administradores y responsables documentales pueden acceder al módulo de auditoría.',
    });
    return;
  }
  req.allowedAuditTypes = allowed;
  next();
}

/**
 * Enforces read-only immutability at the HTTP API layer.
 */
export function rejectAuditMutation(_req: Request, res: Response): void {
  res.status(405).json({
    message: 'El registro de auditoría es de solo lectura e inmutable. Ningún usuario puede editar ni eliminar eventos.',
  });
}

// ============================================================================
// Periodic Summary & Anomaly Detection Engine (Daily / Weekly)
// ============================================================================

export type PeriodicSummaryPeriod = 'daily' | 'weekly';

export interface AuditAnomalyItem {
  tipo: 'eliminaciones_masivas' | 'accesos_fallidos' | 'descargas_masivas';
  severidad: 'alta' | 'media';
  descripcion: string;
  cantidad: number;
  usuarioNombre?: string;
}

export interface PeriodicAuditSummary {
  periodo: PeriodicSummaryPeriod;
  desde: string;
  hasta: string;
  totalAcciones: number;
  usuariosMasActivos: Array<{ usuarioId: string | null; usuarioNombre: string; rol: string; total: number }>;
  documentosSubidos: number;
  documentosEliminados: number;
  documentosDescargados: number;
  consultasIa: number;
  accesosFallidos: number;
  eventosInusuales: AuditAnomalyItem[];
  tituloNotificacion: string;
  cuerpoNotificacion: string;
}

export function computePeriodicAuditSummary(params: {
  events: AuditLogRecord[];
  periodo: PeriodicSummaryPeriod;
  desde: Date;
  hasta: Date;
}): PeriodicAuditSummary {
  const { events, periodo, desde, hasta } = params;
  const userCounts = new Map<string, { usuarioId: string | null; usuarioNombre: string; rol: string; total: number }>();
  const deletionsByUser = new Map<string, { nombre: string; count: number }>();
  const downloadsByUser = new Map<string, { nombre: string; count: number }>();
  const failedLoginsByKey = new Map<string, { label: string; count: number }>();

  let documentosSubidos = 0;
  let documentosEliminados = 0;
  let documentosDescargados = 0;
  let consultasIa = 0;
  let accesosFallidos = 0;

  for (const ev of events) {
    const userKey = ev.usuarioId || ev.usuarioNombre || 'anon';
    if (ev.usuarioNombre && ev.usuarioNombre !== 'Sistema' && ev.rol !== 'anonymous') {
      const existing = userCounts.get(userKey) ?? {
        usuarioId: ev.usuarioId,
        usuarioNombre: ev.usuarioNombre,
        rol: ev.rol,
        total: 0,
      };
      existing.total += 1;
      userCounts.set(userKey, existing);
    }

    if (
      ev.accion === 'documento.creado' ||
      ev.accion === 'documento.nueva_version' ||
      ev.accion === 'document.uploaded' ||
      ev.accion === 'document.version_uploaded'
    ) {
      documentosSubidos += 1;
    }

    if (
      ev.accion === 'documento.eliminado' ||
      ev.accion === 'document.archived' ||
      ev.accion === 'expediente.eliminado' ||
      ev.accion === 'case.deleted'
    ) {
      documentosEliminados += 1;
      const cur = deletionsByUser.get(userKey) ?? { nombre: ev.usuarioNombre, count: 0 };
      cur.count += 1;
      deletionsByUser.set(userKey, cur);
    }

    if (ev.accion === 'documento.descargado') {
      documentosDescargados += 1;
      const cur = downloadsByUser.get(userKey) ?? { nombre: ev.usuarioNombre, count: 0 };
      cur.count += 1;
      downloadsByUser.set(userKey, cur);
    }

    if (ev.accion === 'consulta_ia.realizada' || ev.accion === 'assistant.query') {
      consultasIa += 1;
    }

    if (ev.accion === 'sesion.inicio_fallido') {
      accesosFallidos += 1;
      const correo = typeof ev.detalle?.correo === 'string' ? ev.detalle.correo : ev.ip || ev.usuarioNombre;
      const cur = failedLoginsByKey.get(correo) ?? { label: correo, count: 0 };
      cur.count += 1;
      failedLoginsByKey.set(correo, cur);
    }
  }

  const usuariosMasActivos = Array.from(userCounts.values())
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  const eventosInusuales: AuditAnomalyItem[] = [];
  const deletionThreshold = periodo === 'daily' ? 3 : 8;
  const failedLoginThreshold = periodo === 'daily' ? 3 : 6;
  const downloadThreshold = periodo === 'daily' ? 8 : 25;

  for (const item of deletionsByUser.values()) {
    if (item.count >= deletionThreshold) {
      eventosInusuales.push({
        tipo: 'eliminaciones_masivas',
        severidad: item.count >= deletionThreshold * 2 ? 'alta' : 'media',
        descripcion: `${item.nombre} eliminó o archivó ${item.count} elementos en el periodo.`,
        cantidad: item.count,
        usuarioNombre: item.nombre,
      });
    }
  }
  if (eventosInusuales.filter((a) => a.tipo === 'eliminaciones_masivas').length === 0 && documentosEliminados >= deletionThreshold + 2) {
    eventosInusuales.push({
      tipo: 'eliminaciones_masivas',
      severidad: 'media',
      descripcion: `Se registraron ${documentosEliminados} eliminaciones/archivados en total en el espacio de trabajo.`,
      cantidad: documentosEliminados,
    });
  }

  if (accesosFallidos >= failedLoginThreshold) {
    const worst = Array.from(failedLoginsByKey.values()).sort((a, b) => b.count - a.count)[0];
    eventosInusuales.push({
      tipo: 'accesos_fallidos',
      severidad: accesosFallidos >= failedLoginThreshold * 2 ? 'alta' : 'media',
      descripcion: worst
        ? `${accesosFallidos} intentos de acceso fallidos (principal origen: ${worst.label} con ${worst.count}).`
        : `${accesosFallidos} intentos de acceso fallidos detectados.`,
      cantidad: accesosFallidos,
    });
  }

  for (const item of downloadsByUser.values()) {
    if (item.count >= downloadThreshold) {
      eventosInusuales.push({
        tipo: 'descargas_masivas',
        severidad: item.count >= downloadThreshold * 2 ? 'alta' : 'media',
        descripcion: `Descarga masiva: ${item.nombre} descargó ${item.count} documentos.`,
        cantidad: item.count,
        usuarioNombre: item.nombre,
      });
    }
  }

  const labelPeriodo = periodo === 'daily' ? 'diario' : 'semanal';
  const tituloNotificacion =
    eventosInusuales.length > 0
      ? `Resumen ${labelPeriodo} de auditoría (${eventosInusuales.length} alerta${eventosInusuales.length === 1 ? '' : 's'})`
      : `Resumen ${labelPeriodo} de actividad del espacio`;

  const topText =
    usuariosMasActivos.length > 0
      ? usuariosMasActivos.map((u) => `${u.usuarioNombre} (${u.total})`).join(', ')
      : 'Sin actividad de usuarios';

  const anomalyText =
    eventosInusuales.length > 0
      ? `Alertas inusuales: ${eventosInusuales.map((a) => a.descripcion).join(' | ')}`
      : 'Sin eventos inusuales detectados.';

  const cuerpoNotificacion = [
    `Total de acciones: ${events.length}.`,
    `Documentos subidos/versionados: ${documentosSubidos} · Eliminados/archivados: ${documentosEliminados} · Descargados: ${documentosDescargados} · Consultas IA: ${consultasIa}.`,
    `Usuarios más activos: ${topText}.`,
    anomalyText,
  ].join(' ');

  return {
    periodo,
    desde: desde.toISOString(),
    hasta: hasta.toISOString(),
    totalAcciones: events.length,
    usuariosMasActivos,
    documentosSubidos,
    documentosEliminados,
    documentosDescargados,
    consultasIa,
    accesosFallidos,
    eventosInusuales,
    tituloNotificacion,
    cuerpoNotificacion,
  };
}

export async function generatePeriodicSummaryForWorkspacePg(params: {
  workspaceId: string;
  periodo: PeriodicSummaryPeriod;
  skipIfAlreadySent?: boolean;
}): Promise<{ summary: PeriodicAuditSummary; notifiedAdmins: number; skipped: boolean }> {
  const now = new Date();
  const windowMs = params.periodo === 'daily' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
  const desde = new Date(now.getTime() - windowMs);
  const notificationType = params.periodo === 'daily' ? 'audit.summary.daily' : 'audit.summary.weekly';

  if (params.skipIfAlreadySent) {
    // Prevent duplicates within 22h (daily) or 6.5d (weekly)
    const dedupeSince = new Date(now.getTime() - (params.periodo === 'daily' ? 22 : 156) * 60 * 60 * 1000);
    const already = await hasNotificationOfTypeSincePg(params.workspaceId, notificationType, dedupeSince);
    if (already) {
      return {
        summary: computePeriodicAuditSummary({ events: [], periodo: params.periodo, desde, hasta: now }),
        notifiedAdmins: 0,
        skipped: true,
      };
    }
  }

  const events = await listAuditLogWindowPg({
    workspaceId: params.workspaceId,
    from: desde,
    to: now,
    limit: 2000,
  });

  const summary = computePeriodicAuditSummary({
    events,
    periodo: params.periodo,
    desde,
    hasta: now,
  });

  const orgUsers = await listUsersByOrgPg(params.workspaceId);
  const admins = orgUsers.filter((u) => u.role === 'administrator' && u.status === 'active');

  for (const admin of admins) {
    await createNotificationPg({
      organizationId: params.workspaceId,
      userId: admin.id,
      type: notificationType,
      title: summary.tituloNotificacion,
      body: summary.cuerpoNotificacion,
      resourceType: 'audit',
      resourceId: null,
    });
  }

  return { summary, notifiedAdmins: admins.length, skipped: false };
}

let schedulerTimer: NodeJS.Timeout | null = null;

/**
 * Starts a lightweight idempotent background job that delivers daily and weekly
 * workspace activity summaries as in-app notifications for administrators.
 */
export function startPeriodicAuditSummaryScheduler(): void {
  if (schedulerTimer) return;

  const runCycle = async () => {
    try {
      const orgs = await listActiveOrganizationsPg();
      for (const org of orgs) {
        await generatePeriodicSummaryForWorkspacePg({
          workspaceId: org.id,
          periodo: 'daily',
          skipIfAlreadySent: true,
        }).catch(() => {});

        await generatePeriodicSummaryForWorkspacePg({
          workspaceId: org.id,
          periodo: 'weekly',
          skipIfAlreadySent: true,
        }).catch(() => {});
      }
    } catch (err) {
      console.warn('[LegalCloud][AuditScheduler] Cycle skipped:', err instanceof Error ? err.message : err);
    }
  };

  // Run once 30s after startup, then check hourly (deduped in DB per 22h / 6.5d)
  const initialTimer = setTimeout(() => {
    void runCycle();
  }, 30_000);
  initialTimer.unref();

  schedulerTimer = setInterval(() => {
    void runCycle();
  }, 60 * 60 * 1000);
  schedulerTimer.unref();
}
