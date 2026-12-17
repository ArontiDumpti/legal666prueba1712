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
  getUserByIdPg,
  isEmailTakenPg,
  listAllUsersPg,
  listOrganizationsPg,
  listUsersByOrgPg,
  recordAuditPg,
  resolveSuperAdminSessionPg,
  revokeAllOrgTokensPg,
  revokeSuperAdminSessionPg,
  updateOrganizationPg,
  updateSuperAdminFlashPg,
  updateUserPg,
  upsertSuperAdminPg,
} from '../../src/db/repository.ts';
import type { PlanId, SuperAdminRecord, SuperAdminSessionRecord } from '../../server/types.ts';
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

export async function issueSuperAdminSessionPg(superAdminId: string): Promise<{ rawToken: string; session: SuperAdminSessionRecord }> {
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
  title: string,
  section: string,
  locals: Record<string, unknown>,
  statusCode = 200,
): Promise<void> {
  const body = await ejs.renderFile(path.join(VIEWS_DIR, `${template}.ejs`), locals);
  const html = await ejs.renderFile(path.join(VIEWS_DIR, 'layout.ejs'), {
    title,
    section,
    superAdmin: req.superAdmin,
    flash: await consumeFlash(req.superAdminSession),
    body,
  });
  res.status(statusCode).type('html').send(html);
}

export function createSuperAdminRouterPg(): express.Router {
  const router = express.Router();

  router.use(requireSuperAdmin);
  router.use((req, res, next) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE') {
      verifySameOrigin(req, res, next);
      return;
    }
    next();
  });

  router.get('/', (_req, res) => res.redirect('/superadmin/organizaciones'));

  router.get(
    '/organizaciones',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const search = String(req.query.search ?? '').trim();
      const status = String(req.query.status ?? '').trim();
      const plan = String(req.query.plan ?? '').trim();
      const lower = search.toLowerCase();

      const [orgs, allUsers] = await Promise.all([listOrganizationsPg(), listAllUsersPg()]);
      const userCounts = new Map<string, number>();
      for (const u of allUsers) {
        userCounts.set(u.organizationId, (userCounts.get(u.organizationId) ?? 0) + 1);
      }

      const filtered = orgs
        .filter((org) => {
          if (status && org.status !== status) return false;
          if (plan && org.plan !== plan) return false;
          if (lower && !org.name.toLowerCase().includes(lower) && !org.slug.toLowerCase().includes(lower)) return false;
          return true;
        })
        .map((org) => ({ ...org, usersCount: userCounts.get(org.id) ?? 0 }));

      const paged = paginate(filtered, req.query.page, 20);
      await renderPage(req, res, 'organizations', 'Organizaciones', 'organizations', {
        organizations: paged.data,
        meta: paged.meta,
        filters: { search, status, plan },
      });
    }),
  );

  router.get(
    '/organizaciones/nueva',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      await renderPage(req, res, 'organization-new', 'Nueva organización', 'organizations', {
        errors: {},
        values: { organizationName: '', plan: 'free', adminName: '', adminEmail: '' },
      });
    }),
  );

  router.post(
    '/organizaciones',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const organizationName = String(req.body?.organizationName ?? '').trim();
      const planRaw = String(req.body?.plan ?? 'free').trim().toLowerCase() as PlanId;
      const adminName = String(req.body?.adminName ?? '').trim();
      const adminEmail = normalizeEmail(String(req.body?.adminEmail ?? ''));
      const adminPassword = String(req.body?.adminPassword ?? '');

      const errors: Record<string, string> = {};
      if (organizationName.length < 2 || organizationName.length > 180) {
        errors.organizationName = 'El nombre de la organización debe tener entre 2 y 180 caracteres.';
      }
      if (!VALID_PLANS.has(planRaw)) errors.plan = 'Selecciona un plan válido.';
      if (adminName.length < 2 || adminName.length > 160) errors.adminName = 'El nombre del administrador es obligatorio.';
      if (!isValidEmail(adminEmail)) errors.adminEmail = 'Ingresa un correo electrónico válido.';
      else if (await isEmailTakenPg(adminEmail)) errors.adminEmail = 'Ese correo ya está registrado.';
      if (adminPassword.length < 12) errors.adminPassword = 'La contraseña inicial debe tener al menos 12 caracteres.';

      if (Object.keys(errors).length > 0) {
        await renderPage(
          req,
          res,
          'organization-new',
          'Nueva organización',
          'organizations',
          { errors, values: { organizationName, plan: planRaw, adminName, adminEmail } },
          422,
        );
        return;
      }

      const org = await createOrganizationPg({ name: organizationName, plan: planRaw, icon: 'building' });
      const passwordHash = await hashPassword(adminPassword);
      const adminUser = await createUserPg({
        organizationId: org.id,
        name: adminName,
        email: adminEmail,
        passwordHash,
        role: 'administrator',
        status: 'active',
      });
      await recordAuditPg({
        organizationId: org.id,
        actorId: req.superAdmin!.id,
        action: 'superadmin.organization_created',
        resourceType: 'organization',
        resourceId: org.id,
        changes: { plan: org.plan, adminUserId: adminUser.id },
        ipAddress: req.ip ?? null,
      });

      if (req.superAdminSession) {
        await updateSuperAdminFlashPg(
          req.superAdminSession.sessionHash,
          `Organización “${org.name}” creada con plan ${org.plan.toUpperCase()}.`,
        );
      }
      res.redirect(`/superadmin/organizaciones/${org.id}`);
    }),
  );

  router.get(
    '/organizaciones/:id',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const org = await getOrganizationByIdPg(String(req.params.id));
      if (!org) {
        res.redirect('/superadmin/organizaciones');
        return;
      }
      const members = await listUsersByOrgPg(org.id);
      await renderPage(req, res, 'organization-detail', org.name, 'organizations', {
        organization: org,
        members,
      });
    }),
  );

  router.post(
    '/organizaciones/:id/plan',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const org = await getOrganizationByIdPg(String(req.params.id));
      if (!org) {
        res.redirect('/superadmin/organizaciones');
        return;
      }
      const nextPlan = String(req.body?.plan ?? '').trim().toLowerCase() as PlanId;
      if (VALID_PLANS.has(nextPlan) && nextPlan !== org.plan) {
        const previous = org.plan;
        await updateOrganizationPg(org.id, { plan: nextPlan });
        await recordAuditPg({
          organizationId: org.id,
          actorId: req.superAdmin!.id,
          action: 'superadmin.plan_updated',
          resourceType: 'organization',
          resourceId: org.id,
          changes: { from: previous, to: nextPlan },
          ipAddress: req.ip ?? null,
        });
        if (req.superAdminSession) {
          await updateSuperAdminFlashPg(
            req.superAdminSession.sessionHash,
            `Plan de “${org.name}” actualizado a ${nextPlan.toUpperCase()}.`,
          );
        }
      }
      res.redirect(`/superadmin/organizaciones/${org.id}`);
    }),
  );

  router.post(
    '/organizaciones/:id/suspender',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const org = await getOrganizationByIdPg(String(req.params.id));
      if (org) {
        await updateOrganizationPg(org.id, { status: 'suspended' });
        await revokeAllOrgTokensPg(org.id);
        await recordAuditPg({
          organizationId: org.id,
          actorId: req.superAdmin!.id,
          action: 'superadmin.organization_suspended',
          resourceType: 'organization',
          resourceId: org.id,
          ipAddress: req.ip ?? null,
        });
        if (req.superAdminSession) {
          await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, `Organización “${org.name}” suspendida.`);
        }
      }
      res.redirect(org ? `/superadmin/organizaciones/${org.id}` : '/superadmin/organizaciones');
    }),
  );

  router.post(
    '/organizaciones/:id/activar',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const org = await getOrganizationByIdPg(String(req.params.id));
      if (org) {
        await updateOrganizationPg(org.id, { status: 'active' });
        await recordAuditPg({
          organizationId: org.id,
          actorId: req.superAdmin!.id,
          action: 'superadmin.organization_activated',
          resourceType: 'organization',
          resourceId: org.id,
          ipAddress: req.ip ?? null,
        });
        if (req.superAdminSession) {
          await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, `Organización “${org.name}” activada.`);
        }
      }
      res.redirect(org ? `/superadmin/organizaciones/${org.id}` : '/superadmin/organizaciones');
    }),
  );

  router.get(
    '/usuarios',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const search = String(req.query.search ?? '').trim();
      const status = String(req.query.status ?? '').trim();
      const lower = search.toLowerCase();
      const [allUsers, orgs] = await Promise.all([listAllUsersPg(), listOrganizationsPg()]);
      const orgMap = new Map(orgs.map((o) => [o.id, o]));

      const list = allUsers
        .filter((u) => {
          if (status && u.status !== status) return false;
          const orgName = orgMap.get(u.organizationId)?.name ?? '';
          if (lower && !u.name.toLowerCase().includes(lower) && !u.email.toLowerCase().includes(lower) && !orgName.toLowerCase().includes(lower)) {
            return false;
          }
          return true;
        })
        .map((u) => ({ ...u, organizationName: orgMap.get(u.organizationId)?.name ?? 'Sin organización' }));

      const paged = paginate(list, req.query.page, 20);
      await renderPage(req, res, 'users', 'Usuarios', 'users', {
        users: paged.data,
        meta: paged.meta,
        filters: { search, status },
      });
    }),
  );

  router.post(
    '/usuarios/:id/suspender',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const user = await getUserByIdPg(String(req.params.id));
      if (user) {
        await updateUserPg(user.id, { status: 'suspended' });
        if (req.superAdminSession) {
          await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, `Usuario ${user.email} suspendido.`);
        }
      }
      res.redirect('/superadmin/usuarios');
    }),
  );

  router.post(
    '/usuarios/:id/reactivar',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      const user = await getUserByIdPg(String(req.params.id));
      if (user) {
        await updateUserPg(user.id, { status: 'active' });
        if (req.superAdminSession) {
          await updateSuperAdminFlashPg(req.superAdminSession.sessionHash, `Usuario ${user.email} reactivado.`);
        }
      }
      res.redirect('/superadmin/usuarios');
    }),
  );

  router.post(
    '/salir',
    asyncHandler(async (req: SuperAdminRequest, res) => {
      await revokeSuperAdminSessionPg(req.cookies?.[SUPERADMIN_COOKIE] as string | undefined);
      clearSuperAdminCookie(req, res);
      res.redirect('/');
    }),
  );

  return router;
}
