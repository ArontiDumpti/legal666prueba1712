import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  SUPERADMIN_COOKIE,
  VALID_PLANS,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  paginate,
  randomToken,
} from '../../server/store.ts';
import {
  createOrganizationPg,
  createSuperAdminSessionPg,
  createUserPg,
  getOrganizationByIdPg,
  isEmailTakenPg,
  listAllUsersPg,
  listCasesPg,
  listDocumentsPg,
  listOrganizationsPg,
  listUsersByOrgPg,
  recordAuditPg,
  resolveSuperAdminSessionPg,
  revokeAllOrgTokensPg,
  revokeSuperAdminSessionPg,
  updateOrganizationPg,
  updateSuperAdminFlashPg,
  upsertSuperAdminPg,
} from '../../src/db/repository.ts';
import type { OrganizationRecord, PlanId, SuperAdminRecord, SuperAdminSessionRecord } from '../../server/types.ts';
import { asyncHandler } from '../shared/helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.resolve(__dirname, '../../views/superadmin');
const SUPERADMIN_TTL_MS = 12 * 60 * 60 * 1000;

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

export async function issueSuperAdminSessionPg(
  superAdminId: string,
): Promise<{ rawToken: string; session: SuperAdminSessionRecord }> {
  const rawToken = randomToken(32);
  const session = await createSuperAdminSessionPg(superAdminId, rawToken, SUPERADMIN_TTL_MS);
  return { rawToken, session };
}

export async function bootstrapSuperAdminPg(): Promise<void> {
  const email = String(process.env.SUPERADMIN_EMAIL ?? '').trim();
  const password = String(process.env.SUPERADMIN_PASSWORD ?? '').trim();
  const name = String(process.env.SUPERADMIN_NAME ?? 'Superadministrador').trim() || 'Superadministrador';
  if (!email || !password) return;
  const passwordHash = await hashPassword(password);
  await upsertSuperAdminPg({ name, email, passwordHash });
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

const requireSuperAdmin = asyncHandler(async (req: SuperAdminRequest, res: Response, next: NextFunction) => {
  const raw = req.cookies?.[SUPERADMIN_COOKIE] as string | undefined;
  const resolved = await resolveSuperAdminSessionPg(raw);
  if (!resolved) {
    res.redirect('/');
    return;
  }
  req.superAdmin = resolved.superAdmin;
  req.superAdminSession = resolved.session;
  next();
});

async function consumeFlash(session?: SuperAdminSessionRecord): Promise<string> {
  if (!session?.flash) return '';
  const message = session.flash;
  await updateSuperAdminFlashPg(session.sessionHash, null);
  return message;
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
    flash: await consumeFlash(req.superAdminSession),
    error: options.error ?? '',
    body,
  });
  res.status(options.status ?? 200).type('html').send(html);
}

async function loadTenantDetailDataPg(tenant: OrganizationRecord) {
  const [users, orgCases, orgDocs] = await Promise.all([
    listUsersByOrgPg(tenant.id),
    listCasesPg(tenant.id),
    listDocumentsPg(tenant.id, false),
  ]);
  const sortedUsers = [...users].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    tenant,
    users: sortedUsers,
    counts: {
      users: sortedUsers.length,
      cases: orgCases.length,
      documents: orgDocs.length,
    },
  };
}

export function createSuperAdminRouterPg(): express.Router {
  const router = express.Router();

  router.get(
    '/login',
    asyncHandler(async (req: Request, res: Response) => {
      const raw = req.cookies?.[SUPERADMIN_COOKIE] as string | undefined;
      if (await resolveSuperAdminSessionPg(raw)) {
        res.redirect('/superadmin');
        return;
      }
      res.redirect('/');
    }),
  );

  const handleLogout = asyncHandler(async (req: Request, res: Response) => {
    const raw = req.cookies?.[SUPERADMIN_COOKIE] as string | undefined;
    await revokeSuperAdminSessionPg(raw);
    clearSuperAdminCookie(req, res);
    res.redirect('/');
  });
  router.post('/logout', verifySameOrigin, handleLogout);
  router.post('/salir', verifySameOrigin, handleLogout);

  router.use(requireSuperAdmin);

  router.get(
    '/',
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const [allOrgs, allUsers] = await Promise.all([listOrganizationsPg(), listAllUsersPg()]);
      const userCounts = new Map<string, number>();
      for (const u of allUsers) {
        userCounts.set(u.organizationId, (userCounts.get(u.organizationId) ?? 0) + 1);
      }
      const sortedOrgs = [...allOrgs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const stats = {
        tenants: sortedOrgs.length,
        active: sortedOrgs.filter((o) => o.status === 'active').length,
        suspended: sortedOrgs.filter((o) => o.status === 'suspended').length,
        users: allUsers.length,
      };
      const recentTenants = sortedOrgs.slice(0, 8).map((org) => ({
        ...org,
        userCount: userCounts.get(org.id) ?? 0,
      }));
      await renderPage(req, res, 'dashboard.ejs', {
        title: 'Resumen',
        activeNav: 'dashboard',
        data: { stats, recentTenants },
      });
    }),
  );

  router.get('/organizaciones', (_req, res) => res.redirect('/superadmin/tenants'));

  router.get(
    '/tenants',
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const [allOrgs, allUsers] = await Promise.all([listOrganizationsPg(), listAllUsersPg()]);
      const userCounts = new Map<string, number>();
      for (const u of allUsers) {
        userCounts.set(u.organizationId, (userCounts.get(u.organizationId) ?? 0) + 1);
      }
      const enriched = [...allOrgs]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((org) => ({ ...org, userCount: userCounts.get(org.id) ?? 0 }));
      const paged = paginate(enriched, req.query.page, 15, 50);
      await renderPage(req, res, 'tenants/index.ejs', {
        title: 'Organizaciones',
        activeNav: 'tenants',
        data: { tenants: paged.data, meta: paged.meta },
      });
    }),
  );

  router.get(
    '/tenants/create',
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      await renderPage(req, res, 'tenants/create.ejs', {
        title: 'Nueva organización',
        activeNav: 'create',
        data: { form: {} },
      });
    }),
  );

  router.post(
    '/tenants',
    verifySameOrigin,
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const orgName = String(req.body?.organization ?? '').trim();
      const rawPlan = String(req.body?.plan ?? 'free').trim().toLowerCase() as PlanId;
      const rawStatus = String(req.body?.status ?? 'active').trim().toLowerCase();
      const adminName = String(req.body?.admin_name ?? '').trim();
      const adminEmail = normalizeEmail(String(req.body?.admin_email ?? ''));
      const adminPassword = String(req.body?.admin_password ?? '');
      const adminPasswordConfirmation = String(req.body?.admin_password_confirmation ?? '');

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
      } else if (await isEmailTakenPg(adminEmail)) {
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
      const org = await createOrganizationPg({
        name: orgName,
        status,
        plan: rawPlan,
        icon: 'building',
      });

      const passwordHash = await hashPassword(adminPassword);
      await createUserPg({
        organizationId: org.id,
        name: adminName,
        email: adminEmail,
        passwordHash,
        role: 'administrator',
        status: 'active',
      });

      await recordAuditPg({
        organizationId: org.id,
        actorId: null,
        action: 'organization.created',
        resourceType: 'organization',
        resourceId: org.id,
        changes: { plan: org.plan, status: org.status },
        ipAddress: req.ip ?? null,
      });

      if (req.superAdminSession) {
        await updateSuperAdminFlashPg(
          req.superAdminSession.sessionHash,
          `Organización "${org.name}" creada correctamente.`,
        );
      }
      res.redirect(`/superadmin/tenants/${org.id}`);
    }),
  );

  router.get(
    '/tenants/:id',
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const tenant = await getOrganizationByIdPg(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      await renderPage(req, res, 'tenants/show.ejs', {
        title: tenant.name,
        activeNav: 'tenants',
        data: await loadTenantDetailDataPg(tenant),
      });
    }),
  );

  router.post(
    '/tenants/:id/plan',
    verifySameOrigin,
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const tenant = await getOrganizationByIdPg(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      const nextPlan = String(req.body?.plan ?? '').trim().toLowerCase() as PlanId;
      if (!VALID_PLANS.has(nextPlan)) {
        if (req.superAdminSession) {
          await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, 'Plan no válido.');
        }
        res.redirect(`/superadmin/tenants/${tenant.id}`);
        return;
      }
      const previous = tenant.plan;
      await updateOrganizationPg(tenant.id, { plan: nextPlan });
      await recordAuditPg({
        organizationId: tenant.id,
        actorId: null,
        action: 'organization.plan_updated',
        resourceType: 'organization',
        resourceId: tenant.id,
        changes: { from: previous, to: nextPlan },
        ipAddress: req.ip ?? null,
      });
      if (req.superAdminSession) {
        await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, `Plan actualizado a ${nextPlan}.`);
      }
      res.redirect(`/superadmin/tenants/${tenant.id}`);
    }),
  );

  router.post(
    '/tenants/:id/suspend',
    verifySameOrigin,
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const tenant = await getOrganizationByIdPg(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      await updateOrganizationPg(tenant.id, { status: 'suspended' });
      await revokeAllOrgTokensPg(tenant.id);
      await recordAuditPg({
        organizationId: tenant.id,
        actorId: null,
        action: 'organization.suspended',
        resourceType: 'organization',
        resourceId: tenant.id,
        ipAddress: req.ip ?? null,
      });
      if (req.superAdminSession) {
        await updateSuperAdminFlashPg(
          req.superAdminSession.sessionHash,
          'Organización suspendida y sesiones revocadas.',
        );
      }
      res.redirect(`/superadmin/tenants/${tenant.id}`);
    }),
  );

  router.post(
    '/tenants/:id/activate',
    verifySameOrigin,
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const tenant = await getOrganizationByIdPg(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      await updateOrganizationPg(tenant.id, { status: 'active' });
      await recordAuditPg({
        organizationId: tenant.id,
        actorId: null,
        action: 'organization.activated',
        resourceType: 'organization',
        resourceId: tenant.id,
        ipAddress: req.ip ?? null,
      });
      if (req.superAdminSession) {
        await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, 'Organización reactivada.');
      }
      res.redirect(`/superadmin/tenants/${tenant.id}`);
    }),
  );

  router.post(
    '/tenants/:id/admins',
    verifySameOrigin,
    asyncHandler(async (req: SuperAdminRequest, res: Response) => {
      const tenant = await getOrganizationByIdPg(String(req.params.id));
      if (!tenant) {
        res.status(404).send('Organización no encontrada.');
        return;
      }
      const name = String(req.body?.name ?? '').trim();
      const email = normalizeEmail(String(req.body?.email ?? ''));
      const password = String(req.body?.password ?? '');
      const confirmation = String(req.body?.password_confirmation ?? '');

      let error = '';
      if (name.length < 2 || name.length > 160) {
        error = 'El nombre debe tener entre 2 y 160 caracteres.';
      } else if (!isValidEmail(email)) {
        error = 'Ingresa un correo electrónico válido.';
      } else if (await isEmailTakenPg(email)) {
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
          data: await loadTenantDetailDataPg(tenant),
          error,
          status: 422,
        });
        return;
      }

      const user = await createUserPg({
        organizationId: tenant.id,
        name,
        email,
        passwordHash: await hashPassword(password),
        role: 'administrator',
        status: 'active',
      });

      await recordAuditPg({
        organizationId: tenant.id,
        actorId: null,
        action: 'user.created',
        resourceType: 'user',
        resourceId: user.id,
        changes: { role: 'administrator' },
        ipAddress: req.ip ?? null,
      });

      if (req.superAdminSession) {
        await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, `Administrador ${user.email} agregado.`);
      }
      res.redirect(`/superadmin/tenants/${tenant.id}`);
    }),
  );

  return router;
}
