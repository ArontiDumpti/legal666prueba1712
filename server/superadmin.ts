import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  SUPERADMIN_COOKIE,
  VALID_PLANS,
  db,
  hashPassword,
  isEmailTaken,
  isValidEmail,
  newId,
  normalizeEmail,
  nowIso,
  paginate,
  recordAudit,
  resolveSuperAdminSession,
  revokeAllOrgTokens,
  revokeSuperAdminSession,
  slugify,
} from './store.ts';
import type { OrganizationRecord, PlanId, SuperAdminRecord, SuperAdminSessionRecord, UserRecord } from './types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.resolve(__dirname, '../views/superadmin');

interface SuperAdminRequest extends Request {
  superAdmin?: SuperAdminRecord;
  superAdminSession?: SuperAdminSessionRecord;
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.get('x-forwarded-proto') ?? '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function setSuperAdminCookie(req: Request, res: Response, rawToken: string, expiresAt: string): void {
  const https = isHttpsRequest(req);
  res.cookie(SUPERADMIN_COOKIE, rawToken, {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    partitioned: https,
    path: '/',
    expires: new Date(expiresAt),
  });
}

export function clearSuperAdminCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  res.clearCookie(SUPERADMIN_COOKIE, {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    partitioned: https,
    path: '/',
  });
}

function verifySameOrigin(req: Request, res: Response, next: NextFunction): void {
  const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
  const origin = req.get('origin');
  const referer = req.get('referer');

  if (origin && expectedHost) {
    try {
      if (new URL(origin).host.toLowerCase() !== expectedHost) {
        res.status(403).send('Origen no autorizado.');
        return;
      }
    } catch {
      res.status(403).send('Origen inválido.');
      return;
    }
  } else if (referer && expectedHost) {
    try {
      if (new URL(referer).host.toLowerCase() !== expectedHost) {
        res.status(403).send('Origen no autorizado.');
        return;
      }
    } catch {
      res.status(403).send('Origen inválido.');
      return;
    }
  }

  next();
}

function requireSuperAdmin(req: SuperAdminRequest, res: Response, next: NextFunction): void {
  const raw = req.cookies?.[SUPERADMIN_COOKIE] as string | undefined;
  const resolved = resolveSuperAdminSession(raw);
  if (!resolved) {
    res.redirect('/');
    return;
  }
  req.superAdmin = resolved.superAdmin;
  req.superAdminSession = resolved.session;
  next();
}

function consumeFlash(session?: SuperAdminSessionRecord): string {
  if (!session?.flash) return '';
  const message = session.flash;
  delete session.flash;
  return message;
}

function countOrgUsers(orgId: string): number {
  let count = 0;
  for (const user of db.users.values()) {
    if (user.organizationId === orgId) count += 1;
  }
  return count;
}

async function renderPage(
  req: SuperAdminRequest,
  res: Response,
  template: string,
  options: {
    title: string;
    activeNav: 'dashboard' | 'tenants' | 'create';
    data?: Record<string, unknown>;
    error?: string;
    status?: number;
  },
): Promise<void> {
  const body = await ejs.renderFile(path.join(VIEWS_DIR, template), options.data ?? {});
  const html = await ejs.renderFile(path.join(VIEWS_DIR, 'layout.ejs'), {
    title: options.title,
    activeNav: options.activeNav,
    superAdmin: req.superAdmin,
    flash: consumeFlash(req.superAdminSession),
    error: options.error ?? '',
    body,
  });
  res.status(options.status ?? 200).type('html').send(html);
}

function loadTenantDetailData(tenant: OrganizationRecord) {
  const users = Array.from(db.users.values())
    .filter((u) => u.organizationId === tenant.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let caseCount = 0;
  for (const item of db.cases.values()) {
    if (item.organizationId === tenant.id) caseCount += 1;
  }
  let docCount = 0;
  for (const doc of db.documents.values()) {
    if (doc.organizationId === tenant.id && !doc.archivedAt) docCount += 1;
  }
  return {
    tenant,
    users,
    counts: {
      users: users.length,
      cases: caseCount,
      documents: docCount,
    },
  };
}

export function createSuperAdminRouter(): express.Router {
  const router = express.Router();

  router.get('/login', (req: Request, res: Response) => {
    const raw = req.cookies?.[SUPERADMIN_COOKIE] as string | undefined;
    if (resolveSuperAdminSession(raw)) {
      res.redirect('/superadmin');
      return;
    }
    res.redirect('/');
  });

  router.post('/logout', verifySameOrigin, (req: Request, res: Response) => {
    const raw = req.cookies?.[SUPERADMIN_COOKIE] as string | undefined;
    revokeSuperAdminSession(raw);
    clearSuperAdminCookie(req, res);
    res.redirect('/');
  });

  router.use(requireSuperAdmin);

  router.get('/', async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
    try {
      const allOrgs = Array.from(db.organizations.values()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
      const stats = {
        tenants: allOrgs.length,
        active: allOrgs.filter((o) => o.status === 'active').length,
        suspended: allOrgs.filter((o) => o.status === 'suspended').length,
        users: db.users.size,
      };
      const recentTenants = allOrgs.slice(0, 8).map((org) => ({
        ...org,
        userCount: countOrgUsers(org.id),
      }));
      await renderPage(req, res, 'dashboard.ejs', {
        title: 'Resumen',
        activeNav: 'dashboard',
        data: { stats, recentTenants },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/tenants', async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
    try {
      const allOrgs = Array.from(db.organizations.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((org) => ({ ...org, userCount: countOrgUsers(org.id) }));
      const paged = paginate(allOrgs, req.query.page, 15, 50);
      await renderPage(req, res, 'tenants/index.ejs', {
        title: 'Organizaciones',
        activeNav: 'tenants',
        data: { tenants: paged.data, meta: paged.meta },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/tenants/create', async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
    try {
      await renderPage(req, res, 'tenants/create.ejs', {
        title: 'Nueva organización',
        activeNav: 'create',
        data: { form: {} },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tenants', verifySameOrigin, async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
    try {
      const orgName = String(req.body.organization ?? '').trim();
      const rawPlan = String(req.body.plan ?? 'free').trim().toLowerCase() as PlanId;
      const rawStatus = String(req.body.status ?? 'active').trim().toLowerCase();
      const adminName = String(req.body.admin_name ?? '').trim();
      const adminEmail = normalizeEmail(req.body.admin_email);
      const adminPassword = String(req.body.admin_password ?? '');
      const adminPasswordConfirmation = String(req.body.admin_password_confirmation ?? '');

      const form = {
        organization: orgName,
        plan: rawPlan,
        status: rawStatus,
        admin_name: adminName,
        admin_email: adminEmail,
      };

      let error = '';
      if (orgName.length < 2 || orgName.length > 180) {
        error = 'El nombre de la organización debe tener entre 2 y 180 caracteres.';
      } else if (!VALID_PLANS.has(rawPlan)) {
        error = 'El plan seleccionado no es válido.';
      } else if (rawStatus !== 'active' && rawStatus !== 'suspended') {
        error = 'El estado seleccionado no es válido.';
      } else if (adminName.length < 2 || adminName.length > 160) {
        error = 'El nombre del administrador debe tener entre 2 y 160 caracteres.';
      } else if (!isValidEmail(adminEmail)) {
        error = 'Ingresa un correo electrónico válido.';
      } else if (isEmailTaken(adminEmail)) {
        error = 'Ese correo electrónico ya está registrado.';
      } else if (adminPassword.length < 12) {
        error = 'La contraseña debe tener al menos 12 caracteres.';
      } else if (adminPassword !== adminPasswordConfirmation) {
        error = 'Las contraseñas no coinciden.';
      }

      if (error) {
        await renderPage(req, res, 'tenants/create.ejs', {
          title: 'Nueva organización',
          activeNav: 'create',
          data: { form },
          error,
          status: 422,
        });
        return;
      }

      const status: 'active' | 'suspended' = rawStatus === 'suspended' ? 'suspended' : 'active';
      const now = nowIso();
      const org: OrganizationRecord = {
        id: newId(),
        name: orgName,
        slug: slugify(orgName),
        status,
        plan: rawPlan,
        icon: 'building',
        createdAt: now,
        updatedAt: now,
      };
      db.organizations.set(org.id, org);

      const adminUser: UserRecord = {
        id: newId(),
        organizationId: org.id,
        name: adminName,
        email: adminEmail,
        passwordHash: await hashPassword(adminPassword),
        role: 'administrator',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      db.users.set(adminUser.id, adminUser);

      recordAudit({
        organizationId: org.id,
        actorId: null,
        action: 'organization.created',
        resourceType: 'organization',
        resourceId: org.id,
        changes: { plan: org.plan, status: org.status },
        ipAddress: req.ip ?? null,
      });

      if (req.superAdminSession) {
        req.superAdminSession.flash = `Organización "${org.name}" creada correctamente.`;
      }
      res.redirect(`/superadmin/tenants/${org.id}`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/tenants/:id', async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
    try {
      const tenant = db.organizations.get(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      await renderPage(req, res, 'tenants/show.ejs', {
        title: tenant.name,
        activeNav: 'tenants',
        data: loadTenantDetailData(tenant),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tenants/:id/plan', verifySameOrigin, (req: SuperAdminRequest, res: Response) => {
    const tenant = db.organizations.get(String(req.params.id));
    if (!tenant) {
      res.status(404).send('Organización no encontrada.');
      return;
    }
    const nextPlan = String(req.body.plan ?? '').trim().toLowerCase() as PlanId;
    if (!VALID_PLANS.has(nextPlan)) {
      if (req.superAdminSession) req.superAdminSession.flash = 'Plan no válido.';
      res.redirect(`/superadmin/tenants/${tenant.id}`);
      return;
    }
    const previous = tenant.plan;
    tenant.plan = nextPlan;
    tenant.updatedAt = nowIso();
    recordAudit({
      organizationId: tenant.id,
      actorId: null,
      action: 'organization.plan_updated',
      resourceType: 'organization',
      resourceId: tenant.id,
      changes: { from: previous, to: nextPlan },
      ipAddress: req.ip ?? null,
    });
    if (req.superAdminSession) {
      req.superAdminSession.flash = `Plan actualizado a ${nextPlan}.`;
    }
    res.redirect(`/superadmin/tenants/${tenant.id}`);
  });

  router.post('/tenants/:id/suspend', verifySameOrigin, (req: SuperAdminRequest, res: Response) => {
    const tenant = db.organizations.get(String(req.params.id));
    if (!tenant) {
      res.status(404).send('Organización no encontrada.');
      return;
    }
    tenant.status = 'suspended';
    tenant.updatedAt = nowIso();
    revokeAllOrgTokens(tenant.id);
    recordAudit({
      organizationId: tenant.id,
      actorId: null,
      action: 'organization.suspended',
      resourceType: 'organization',
      resourceId: tenant.id,
      ipAddress: req.ip ?? null,
    });
    if (req.superAdminSession) {
      req.superAdminSession.flash = 'Organización suspendida y sesiones revocadas.';
    }
    res.redirect(`/superadmin/tenants/${tenant.id}`);
  });

  router.post('/tenants/:id/activate', verifySameOrigin, (req: SuperAdminRequest, res: Response) => {
    const tenant = db.organizations.get(String(req.params.id));
    if (!tenant) {
      res.status(404).send('Organización no encontrada.');
      return;
    }
    tenant.status = 'active';
    tenant.updatedAt = nowIso();
    recordAudit({
      organizationId: tenant.id,
      actorId: null,
      action: 'organization.activated',
      resourceType: 'organization',
      resourceId: tenant.id,
      ipAddress: req.ip ?? null,
    });
    if (req.superAdminSession) {
      req.superAdminSession.flash = 'Organización reactivada.';
    }
    res.redirect(`/superadmin/tenants/${tenant.id}`);
  });

  router.post('/tenants/:id/admins', verifySameOrigin, async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
    try {
      const tenant = db.organizations.get(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      const name = String(req.body.name ?? '').trim();
      const email = normalizeEmail(req.body.email);
      const password = String(req.body.password ?? '');
      const confirmation = String(req.body.password_confirmation ?? '');

      let error = '';
      if (name.length < 2 || name.length > 160) {
        error = 'El nombre debe tener entre 2 y 160 caracteres.';
      } else if (!isValidEmail(email)) {
        error = 'Ingresa un correo electrónico válido.';
      } else if (isEmailTaken(email)) {
        error = 'Ese correo ya está registrado.';
      } else if (password.length < 12) {
        error = 'La contraseña debe tener al menos 12 caracteres.';
      } else if (password !== confirmation) {
        error = 'Las contraseñas no coinciden.';
      }

      if (error) {
        await renderPage(req, res, 'tenants/show.ejs', {
          title: tenant.name,
          activeNav: 'tenants',
          data: loadTenantDetailData(tenant),
          error,
          status: 422,
        });
        return;
      }

      const now = nowIso();
      const user: UserRecord = {
        id: newId(),
        organizationId: tenant.id,
        name,
        email,
        passwordHash: await hashPassword(password),
        role: 'administrator',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      db.users.set(user.id, user);

      recordAudit({
        organizationId: tenant.id,
        actorId: null,
        action: 'user.created',
        resourceType: 'user',
        resourceId: user.id,
        changes: { role: 'administrator' },
        ipAddress: req.ip ?? null,
      });

      if (req.superAdminSession) {
        req.superAdminSession.flash = `Administrador ${user.email} agregado.`;
      }
      res.redirect(`/superadmin/tenants/${tenant.id}`);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
