import { Pool } from 'pg';
import { pool } from './index.ts';

function createMigrationPool(): { clientPool: Pool; owned: boolean } {
  const host = process.env['SQL_HOST'];
  const database = process.env['SQL_DB_NAME'];
  const adminUser = process.env['SQL_ADMIN_USER'];
  const adminPassword = process.env['SQL_ADMIN_PASSWORD'];

  if (host && database && adminUser && adminPassword) {
    return {
      clientPool: new Pool({
        host,
        database,
        user: adminUser,
        password: adminPassword,
        max: 2,
        connectionTimeoutMillis: 15000,
      }),
      owned: true,
    };
  }
  return { clientPool: pool, owned: false };
}

let bootstrapPromise: Promise<{ migrated: number; triggerActive: boolean }> | null = null;

/**
 * Ensures PostgreSQL append-only immutability triggers exist on `audit_log`
 * and idempotently migrates historical rows from `audit_events` into `audit_log`.
 */
export function ensureAuditLogImmutabilityAndMigratePg(): Promise<{ migrated: number; triggerActive: boolean }> {
  if (bootstrapPromise) return bootstrapPromise;
  bootstrapPromise = runAuditBootstrap().catch((err) => {
    bootstrapPromise = null;
    throw err;
  });
  return bootstrapPromise;
}

async function runAuditBootstrap(): Promise<{ migrated: number; triggerActive: boolean }> {
  const { clientPool, owned } = createMigrationPool();
  let triggerActive = false;
  let migrated = 0;

  try {
    try {
      await clientPool.query(`
        CREATE TABLE IF NOT EXISTS public.audit_log (
          id BIGSERIAL PRIMARY KEY,
          fecha_hora TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          usuario_id TEXT,
          usuario_nombre TEXT NOT NULL DEFAULT 'Sistema',
          rol TEXT NOT NULL DEFAULT 'anonymous',
          accion TEXT NOT NULL,
          tipo_objeto TEXT NOT NULL CHECK (tipo_objeto IN ('expediente', 'documento', 'usuario', 'consulta_ia', 'sesion')),
          objeto_id TEXT,
          objeto_nombre TEXT,
          detalle JSONB,
          ip TEXT,
          workspace_id TEXT NOT NULL REFERENCES public.organizations(id)
        );
        CREATE INDEX IF NOT EXISTS audit_log_workspace_fecha_idx
          ON public.audit_log (workspace_id, fecha_hora DESC);
        CREATE INDEX IF NOT EXISTS audit_log_workspace_tipo_fecha_idx
          ON public.audit_log (workspace_id, tipo_objeto, fecha_hora DESC);
        CREATE INDEX IF NOT EXISTS audit_log_workspace_usuario_fecha_idx
          ON public.audit_log (workspace_id, usuario_id, fecha_hora DESC);
        CREATE INDEX IF NOT EXISTS audit_log_workspace_accion_idx
          ON public.audit_log (workspace_id, accion);
      `);

      await clientPool.query(`
        CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
        RETURNS TRIGGER AS $$
        BEGIN
          RAISE EXCEPTION 'audit_log es inmutable (solo lectura): no se permite % sobre registros de auditoría.', TG_OP
            USING ERRCODE = '42501';
        END;
        $$ LANGUAGE plpgsql;
      `);

      await clientPool.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_audit_log_no_update'
              AND tgrelid = 'public.audit_log'::regclass
          ) THEN
            CREATE TRIGGER trg_audit_log_no_update
              BEFORE UPDATE ON public.audit_log
              FOR EACH ROW
              EXECUTE FUNCTION public.prevent_audit_log_mutation();
          END IF;

          IF NOT EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_audit_log_no_delete'
              AND tgrelid = 'public.audit_log'::regclass
          ) THEN
            CREATE TRIGGER trg_audit_log_no_delete
              BEFORE DELETE ON public.audit_log
              FOR EACH ROW
              EXECUTE FUNCTION public.prevent_audit_log_mutation();
          END IF;
        END $$;
      `);
      triggerActive = true;
    } catch (ddlErr) {
      const code = (ddlErr as { code?: string } | null)?.code;
      if (code === '42501') {
        console.info('[LegalCloud][Audit] App DB user lacks DDL privileges; immutability enforced at repository/API layer (run drizzle/0001_audit_log.sql as DB owner to install triggers).');
      } else {
        console.warn('[LegalCloud][Audit] Could not install DB triggers:', ddlErr instanceof Error ? ddlErr.message : ddlErr);
      }
    }

    const result = await clientPool.query(`
      INSERT INTO public.audit_log (
        fecha_hora,
        usuario_id,
        usuario_nombre,
        rol,
        accion,
        tipo_objeto,
        objeto_id,
        objeto_nombre,
        detalle,
        ip,
        workspace_id
      )
      SELECT
        ae.occurred_at,
        ae.actor_id,
        COALESCE(u.name, 'Sistema'),
        COALESCE(u.role, 'system'),
        ae.action,
        CASE
          WHEN ae.action LIKE 'auth.%' THEN 'sesion'
          WHEN ae.resource_type = 'case' THEN 'expediente'
          WHEN ae.resource_type IN ('document', 'category') THEN 'documento'
          WHEN ae.resource_type = 'conversation' THEN 'consulta_ia'
          ELSE 'usuario'
        END AS tipo_objeto,
        ae.resource_id,
        COALESCE(
          CASE WHEN c.id IS NOT NULL THEN c.reference || ' · ' || c.title ELSE NULL END,
          d.title,
          tu.name,
          ae.changes->>'title',
          ae.changes->>'name',
          ae.resource_id
        ) AS objeto_nombre,
        jsonb_strip_nulls(
          COALESCE(ae.changes, '{}'::jsonb) ||
          jsonb_build_object(
            'migratedFromAuditEventId', ae.id,
            'legacyResourceType', ae.resource_type
          )
        ) AS detalle,
        ae.ip_address,
        ae.organization_id
      FROM public.audit_events ae
      LEFT JOIN public.users u ON u.id = ae.actor_id
      LEFT JOIN public.cases c ON ae.resource_type = 'case' AND c.id = ae.resource_id
      LEFT JOIN public.documents d ON ae.resource_type = 'document' AND d.id = ae.resource_id
      LEFT JOIN public.users tu ON ae.resource_type = 'user' AND tu.id = ae.resource_id
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.audit_log al
        WHERE al.workspace_id = ae.organization_id
          AND al.detalle->>'migratedFromAuditEventId' = ae.id
      );
    `);

    migrated = result.rowCount ?? 0;
  } finally {
    if (owned) {
      await clientPool.end().catch(() => {});
    }
  }

  return { migrated, triggerActive };
}
