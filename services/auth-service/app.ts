import cookieParser from 'cookie-parser';
import express from 'express';
import type { Request, Response } from 'express';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import {
  countActiveOrgUsersPg,
  createAccessTokenPg,
  createOrganizationPg,
  createUserPg,
  getSuperAdminByEmailPg,
  getUserByEmailPg,
  getUserByIdPg,
  isEmailTakenPg,
  listCasesPg,
  listUsersByOrgPg,
  queryAuditLogPg,
  revokeAllOrgTokensPg,
  revokeAllUserTokensPg,
  revokeTokenPg,
  updateOrganizationPg,
  updateUserPg,
  upsertFirebaseUserPg,
} from '../../src/db/repository.ts';
import { ensureAuditLogImmutabilityAndMigratePg } from '../../src/db/audit-migration.ts';
import {
  PLANS,
  VALID_ORG_ICONS,
  VALID_ROLES,
  computePermissions,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  paginate,
  randomToken,
  serializeOrganization,
  serializeUser,
  verifyPassword,
} from '../../server/store.ts';
import type { AuditObjectType, OrganizationIcon, RoleId } from '../../server/types.ts';
import {
  AUDIT_ACTION_LABELS,
  createAuditMiddleware,
  generatePeriodicSummaryForWorkspacePg,
  rejectAuditMutation,
  requireAuditAccessPg,
  serializeAuditLogRecord,
  startPeriodicAuditSummaryScheduler,
  type AuditAuthedRequest,
  type PeriodicSummaryPeriod,
} from '../shared/audit.ts';
import { buildAuditExcelXlsx, buildAuditReportPdf } from '../shared/audit-export.ts';
import {
  extractBearerToken,
  requireAuthPg,
  requirePermissionPg,
  resolveAuthFromTokenPg,
  type AuthedRequest,
} from '../shared/auth.ts';
import { asyncHandler, parseFilterDate, serviceErrorHandler } from '../shared/helpers.ts';
import {
  clearSuperAdminCookie,
  createSuperAdminRouterPg,
  issueSuperAdminSessionPg,
  setSuperAdminCookie,
} from './superadmin.ts';

const ACCESS_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createAuthServiceApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cookieParser());
  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(createAuditMiddleware());

  if (process.env.NODE_ENV !== 'test') {
    ensureAuditLogImmutabilityAndMigratePg().catch((err) => {
      console.warn('[auth-service] Audit migration skipped:', err instanceof Error ? err.message : err);
    });
    startPeriodicAuditSummaryScheduler();
  }

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'auth-service', database: 'postgresql' });
  });

  app.use('/superadmin', createSuperAdminRouterPg());

  const api = express.Router();

  // ---- Public Auth: Register ----
  const handleRegister = asyncHandler(async (req: Request, res: Response) => {
    const body = req.body ?? {};
    if (body.plan !== undefined && body.plan !== null && String(body.plan).trim() !== '') {
      res.status(422).json({ message: 'El campo plan no está permitido en el registro público.' });
      return;
    }

    const organizationName = String(body.organization ?? body.organizationName ?? '').trim();
    const name = String(body.name ?? '').trim();
    const email = normalizeEmail(String(body.email ?? ''));
    const password = String(body.password ?? '');

    if (organizationName.length < 2 || organizationName.length > 180) {
      res.status(422).json({ message: 'El nombre del espacio debe tener entre 2 y 180 caracteres.' });
      return;
    }
    if (name.length < 2 || name.length > 160) {
      res.status(422).json({ message: 'Tu nombre debe tener entre 2 y 160 caracteres.' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(422).json({ message: 'Ingresa un correo electrónico válido.' });
      return;
    }
    if (password.length < 12) {
      res.status(422).json({ message: 'La contraseña debe tener al menos 12 caracteres.' });
      return;
    }
    if (await isEmailTakenPg(email)) {
      res.status(422).json({ message: 'Ese correo electrónico ya está registrado.' });
      return;
    }

    const org = await createOrganizationPg({ name: organizationName, plan: 'free', icon: 'building' });
    const passwordHash = await hashPassword(password);
    const user = await createUserPg({
      organizationId: org.id,
      name,
      email,
      passwordHash,
      role: 'administrator',
      status: 'active',
    });

    await (req as AuditAuthedRequest).recordAudit?.({
      workspaceId: org.id,
      usuarioId: user.id,
      usuarioNombre: user.name,
      rol: user.role,
      accion: 'organizacion.registrada',
      tipoObjeto: 'usuario',
      objetoId: org.id,
      objetoNombre: org.name,
      detalle: { plan: org.plan, email: user.email },
    });

    res.status(201).json({ data: serializeUser(user, org) });
  });
  api.post('/auth/registrar', handleRegister);
  api.post('/auth/register', handleRegister);

  // ---- Billing / Checkout (Pro & Enterprise, server-authoritative pricing) ----
  const CHECKOUT_PRICING = {
    pro: {
      label: 'Pro',
      monthlyUsd: 50,
      annualUsd: 480,
      description: 'OCR automático, búsqueda inteligente, asistente IA, hasta 10 cuentas y 100 GB.',
    },
    enterprise: {
      label: 'Enterprise',
      monthlyUsd: 350,
      annualUsd: 3360,
      description: 'Cuentas ilimitadas, almacenamiento ilimitado, personalización regional y soporte prioritario.',
    },
  } as const;

  const ALLOWED_PAYMENT_METHODS = new Set(['card', 'yape', 'transfer']);

  const handleCheckout = asyncHandler(async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const planKey = String(body.plan ?? '').trim().toLowerCase();
    if (planKey !== 'pro' && planKey !== 'enterprise') {
      res.status(422).json({ message: 'Selecciona el plan Pro o Enterprise para continuar.' });
      return;
    }

    const billingCycle = String(body.billingCycle ?? 'monthly').trim().toLowerCase() === 'annual' ? 'annual' : 'monthly';
    const paymentMethod = String(body.paymentMethod ?? 'card').trim().toLowerCase();
    if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
      res.status(422).json({ message: 'Método de pago no válido.' });
      return;
    }

    const pricing = CHECKOUT_PRICING[planKey];
    const amountUsd = billingCycle === 'annual' ? pricing.annualUsd : pricing.monthlyUsd;

    const cardBrand = String(body.cardBrand ?? 'Tarjeta').trim().slice(0, 32) || 'Tarjeta';
    const cardLast4Raw = String(body.cardLast4 ?? '').replace(/\D/g, '');
    const cardHolder = String(body.cardHolder ?? '').trim().slice(0, 120);
    const payerPhone = String(body.payerPhone ?? '').replace(/[^\d+\s-]/g, '').trim().slice(0, 24);
    const taxId = String(body.taxId ?? '').replace(/[^A-Za-z0-9-]/g, '').trim().slice(0, 32);

    if (paymentMethod === 'card') {
      if (cardLast4Raw.length !== 4) {
        res.status(422).json({ message: 'Ingresa los datos completos de tu tarjeta.' });
        return;
      }
      if (cardHolder.length < 3) {
        res.status(422).json({ message: 'Ingresa el nombre del titular de la tarjeta.' });
        return;
      }
    } else if (paymentMethod === 'yape') {
      if (payerPhone.replace(/\D/g, '').length < 9) {
        res.status(422).json({ message: 'Ingresa un número de celular válido para Yape / Plin.' });
        return;
      }
    }

    const paymentSummary =
      paymentMethod === 'card'
        ? `${cardBrand} •••• ${cardLast4Raw}`
        : paymentMethod === 'yape'
          ? `Yape / Plin (${payerPhone})`
          : 'Transferencia / Factura corporativa';

    // Optional live Stripe Checkout when STRIPE_SECRET_KEY is configured server-side
    const stripeKey = String(process.env.STRIPE_SECRET_KEY ?? '').trim();
    if (stripeKey && paymentMethod === 'card') {
      const originHeader = String(req.get('origin') || process.env.APP_URL || '').trim();
      let safeOrigin = 'http://localhost:3000';
      try {
        const parsedOrigin = new URL(originHeader);
        if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
          safeOrigin = parsedOrigin.origin;
        }
      } catch {
        // Keep default fallback origin
      }

      const params = new URLSearchParams();
      params.set('mode', 'subscription');
      params.set('success_url', `${safeOrigin}/?checkout=success&plan=${planKey}`);
      params.set('cancel_url', `${safeOrigin}/?checkout=cancel#planes`);
      params.set('line_items[0][quantity]', '1');
      params.set('line_items[0][price_data][currency]', 'usd');
      params.set('line_items[0][price_data][unit_amount]', String(amountUsd * 100));
      params.set('line_items[0][price_data][recurring][interval]', billingCycle === 'annual' ? 'year' : 'month');
      params.set('line_items[0][price_data][product_data][name]', `LegalCloud AI — Plan ${pricing.label}`);
      params.set('line_items[0][price_data][product_data][description]', pricing.description);
      const customerEmail = normalizeEmail(String(body.email ?? ''));
      if (isValidEmail(customerEmail)) {
        params.set('customer_email', customerEmail);
      }

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });
      const stripePayload = (await stripeRes.json().catch(() => ({}))) as { url?: string; id?: string; error?: { message?: string } };
      if (!stripeRes.ok || !stripePayload.url) {
        res.status(502).json({
          message: stripePayload.error?.message || 'No se pudo iniciar la sesión de pago en Stripe.',
        });
        return;
      }
      res.status(200).json({
        mode: 'stripe',
        checkoutUrl: stripePayload.url,
        sessionId: stripePayload.id,
      });
      return;
    }

    // Built-in / Sandbox checkout: either upgrade existing authenticated admin workspace OR provision new workspace
    const rawBearer = extractBearerToken(req);
    const existingAuth = rawBearer ? await resolveAuthFromTokenPg(rawBearer) : null;
    const transactionRef = `LC-${Date.now().toString(36).toUpperCase()}-${randomToken(3).toUpperCase()}`;
    const nextBillingDate = new Date(
      Date.now() + (billingCycle === 'annual' ? 365 : 30) * 24 * 60 * 60 * 1000,
    ).toISOString();

    if (existingAuth) {
      if (existingAuth.user.role !== 'administrator') {
        res.status(403).json({ message: 'Solo un administrador de la organización puede cambiar el plan.' });
        return;
      }
      const previousPlan = existingAuth.organization.plan;
      const updatedOrg = await updateOrganizationPg(existingAuth.organization.id, { plan: planKey });
      await (req as AuditAuthedRequest).recordAudit?.({
        workspaceId: existingAuth.organization.id,
        usuarioId: existingAuth.user.id,
        usuarioNombre: existingAuth.user.name,
        rol: existingAuth.user.role,
        accion: 'organizacion.plan_actualizado',
        tipoObjeto: 'usuario',
        objetoId: existingAuth.organization.id,
        objetoNombre: existingAuth.organization.name,
        detalle: {
          planAnterior: previousPlan,
          planNuevo: planKey,
          billingCycle,
          amountUsd,
          paymentMethod: paymentSummary,
          transactionRef,
          taxId: taxId || null,
        },
      });

      const finalOrg = updatedOrg ?? { ...existingAuth.organization, plan: planKey };
      res.status(200).json({
        mode: 'sandbox',
        upgraded: true,
        receipt: {
          transactionRef,
          plan: planKey,
          planLabel: pricing.label,
          billingCycle,
          amountUsd,
          currency: 'USD',
          paymentSummary,
          taxId: taxId || null,
          paidAt: new Date().toISOString(),
          nextBillingDate,
        },
        user: serializeUser(existingAuth.user, finalOrg),
        organization: serializeOrganization(finalOrg),
        home: '/dashboard',
      });
      return;
    }

    // New customer signup + plan activation
    const organizationName = String(body.organization ?? '').trim();
    const name = String(body.name ?? '').trim();
    const email = normalizeEmail(String(body.email ?? ''));
    const password = String(body.password ?? '');

    if (organizationName.length < 2 || organizationName.length > 180) {
      res.status(422).json({ message: 'El nombre del estudio u organización debe tener entre 2 y 180 caracteres.' });
      return;
    }
    if (name.length < 2 || name.length > 160) {
      res.status(422).json({ message: 'Tu nombre debe tener entre 2 y 160 caracteres.' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(422).json({ message: 'Ingresa un correo electrónico válido.' });
      return;
    }
    if (password.length < 12) {
      res.status(422).json({ message: 'La contraseña debe tener al menos 12 caracteres.' });
      return;
    }
    if (await isEmailTakenPg(email)) {
      res.status(422).json({ message: 'Ese correo ya tiene una cuenta. Inicia sesión primero para mejorar tu plan.' });
      return;
    }

    const org = await createOrganizationPg({ name: organizationName, plan: planKey, icon: 'building' });
    const passwordHash = await hashPassword(password);
    const user = await createUserPg({
      organizationId: org.id,
      name,
      email,
      passwordHash,
      role: 'administrator',
      status: 'active',
    });

    const rawToken = randomToken(32);
    await createAccessTokenPg(user, rawToken, ACCESS_TOKEN_TTL_MS);

    await (req as AuditAuthedRequest).recordAudit?.({
      workspaceId: org.id,
      usuarioId: user.id,
      usuarioNombre: user.name,
      rol: user.role,
      accion: 'organizacion.plan_actualizado',
      tipoObjeto: 'usuario',
      objetoId: org.id,
      objetoNombre: org.name,
      detalle: {
        plan: org.plan,
        billingCycle,
        amountUsd,
        paymentMethod: paymentSummary,
        transactionRef,
        taxId: taxId || null,
      },
    });

    res.status(201).json({
      mode: 'sandbox',
      upgraded: false,
      accessToken: rawToken,
      receipt: {
        transactionRef,
        plan: planKey,
        planLabel: pricing.label,
        billingCycle,
        amountUsd,
        currency: 'USD',
        paymentSummary,
        taxId: taxId || null,
        paidAt: new Date().toISOString(),
        nextBillingDate,
      },
      user: serializeUser(user, org),
      organization: serializeOrganization(org),
      home: '/dashboard',
    });
  });

  api.post('/billing/checkout', handleCheckout);
  api.post('/pagos/checkout', handleCheckout);

  // ---- Public Auth: Password Login ----
  const handleLogin = asyncHandler(async (req: Request, res: Response) => {
    const email = normalizeEmail(String(req.body?.email ?? ''));
    const password = String(req.body?.password ?? '');
    if (!email || !password) {
      res.status(422).json({ message: 'Ingresa correo y contraseña.' });
      return;
    }

    const superAdmin = await getSuperAdminByEmailPg(email);
    if (superAdmin) {
      if (superAdmin.status !== 'active') {
        res.status(403).json({ message: 'Esta cuenta se encuentra suspendida.' });
        return;
      }
      const ok = await verifyPassword(password, superAdmin.passwordHash);
      if (!ok) {
        res.status(401).json({ message: 'Correo o contraseña incorrectos.' });
        return;
      }
      const { rawToken, session } = await issueSuperAdminSessionPg(superAdmin.id);
      setSuperAdminCookie(req, res, rawToken, session.expiresAt);
      res.json({
        platform: true,
        redirect: '/superadmin',
        accountType: 'superadmin',
        home: '/superadmin',
        user: { id: superAdmin.id, name: superAdmin.name, email: superAdmin.email },
      });
      return;
    }

    const user = await getUserByEmailPg(email);
    if (!user || !user.passwordHash) {
      if (user) {
        await (req as AuditAuthedRequest).recordAudit?.({
          workspaceId: user.organizationId,
          usuarioId: user.id,
          usuarioNombre: user.name,
          rol: user.role,
          accion: 'sesion.inicio_fallido',
          tipoObjeto: 'sesion',
          objetoId: user.id,
          objetoNombre: user.email,
          detalle: { correo: email, motivo: 'Cuenta sin acceso por contraseña' },
        });
      }
      res.status(401).json({ message: 'Correo o contraseña incorrectos.' });
      return;
    }
    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      await (req as AuditAuthedRequest).recordAudit?.({
        workspaceId: user.organizationId,
        usuarioId: user.id,
        usuarioNombre: user.name,
        rol: user.role,
        accion: 'sesion.inicio_fallido',
        tipoObjeto: 'sesion',
        objetoId: user.id,
        objetoNombre: user.email,
        detalle: { correo: email, motivo: 'Contraseña incorrecta' },
      });
      res.status(401).json({ message: 'Correo o contraseña incorrectos.' });
      return;
    }
    if (user.status !== 'active') {
      await (req as AuditAuthedRequest).recordAudit?.({
        workspaceId: user.organizationId,
        usuarioId: user.id,
        usuarioNombre: user.name,
        rol: user.role,
        accion: 'sesion.inicio_fallido',
        tipoObjeto: 'sesion',
        objetoId: user.id,
        objetoNombre: user.email,
        detalle: { correo: email, motivo: 'Cuenta suspendida' },
      });
      res.status(403).json({ message: 'Tu cuenta se encuentra suspendida. Contacta al administrador.' });
      return;
    }

    const { getOrganizationByIdPg } = await import('../../src/db/repository.ts');
    const org = await getOrganizationByIdPg(user.organizationId);
    if (!org || org.status !== 'active') {
      if (org) {
        await (req as AuditAuthedRequest).recordAudit?.({
          workspaceId: org.id,
          usuarioId: user.id,
          usuarioNombre: user.name,
          rol: user.role,
          accion: 'sesion.inicio_fallido',
          tipoObjeto: 'sesion',
          objetoId: user.id,
          objetoNombre: user.email,
          detalle: { correo: email, motivo: 'Espacio de trabajo suspendido' },
        });
      }
      res.status(403).json({ message: 'El espacio de trabajo se encuentra suspendido.' });
      return;
    }

    const rawToken = randomToken(32);
    const tokenRecord = await createAccessTokenPg(user, rawToken, ACCESS_TOKEN_TTL_MS);

    await (req as AuditAuthedRequest).recordAudit?.({
      workspaceId: org.id,
      usuarioId: user.id,
      usuarioNombre: user.name,
      rol: user.role,
      accion: 'sesion.inicio',
      tipoObjeto: 'sesion',
      objetoId: user.id,
      objetoNombre: user.email,
      detalle: { metodo: 'password', correo: user.email },
    });

    res.json({
      token: rawToken,
      accessToken: rawToken,
      expiresAt: tokenRecord.expiresAt,
      home: '/dashboard',
      user: serializeUser(user, org),
      organization: serializeOrganization(org),
    });
  });
  api.post('/auth/iniciar-sesion', handleLogin);
  api.post('/auth/login', handleLogin);

  // ---- Public Auth: Firebase Google Sign-In ----
  const handleGoogleAuth = asyncHandler(async (req: Request, res: Response) => {
    const authHeader = req.get('authorization') || '';
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    const idToken = String(req.body?.idToken ?? bearer).trim();
    if (!idToken) {
      res.status(401).json({ message: 'Falta el token de Google.' });
      return;
    }

    let decoded;
    try {
      decoded = await adminAuth.verifyIdToken(idToken);
    } catch (error) {
      console.error('[LegalCloud][Auth] Firebase ID token verification failed:', error);
      res.status(401).json({ message: 'No se pudo validar tu sesión de Google.' });
      return;
    }

    if (!decoded.email) {
      res.status(422).json({ message: 'La cuenta de Google no devolvió un correo electrónico.' });
      return;
    }

    const organizationName = String(req.body?.organization ?? '').trim() || undefined;
    const { user, organization, isNew } = await upsertFirebaseUserPg({
      uid: decoded.uid,
      email: decoded.email,
      name: decoded.name || decoded.email.split('@')[0] || 'Usuario',
      organizationName,
    });

    if (user.status !== 'active') {
      await (req as AuditAuthedRequest).recordAudit?.({
        workspaceId: organization.id,
        usuarioId: user.id,
        usuarioNombre: user.name,
        rol: user.role,
        accion: 'sesion.inicio_fallido',
        tipoObjeto: 'sesion',
        objetoId: user.id,
        objetoNombre: user.email,
        detalle: { metodo: 'google', correo: user.email, motivo: 'Cuenta suspendida' },
      });
      res.status(403).json({ message: 'Tu cuenta se encuentra suspendida. Contacta al administrador.' });
      return;
    }
    if (organization.status !== 'active') {
      await (req as AuditAuthedRequest).recordAudit?.({
        workspaceId: organization.id,
        usuarioId: user.id,
        usuarioNombre: user.name,
        rol: user.role,
        accion: 'sesion.inicio_fallido',
        tipoObjeto: 'sesion',
        objetoId: user.id,
        objetoNombre: user.email,
        detalle: { metodo: 'google', correo: user.email, motivo: 'Espacio suspendido' },
      });
      res.status(403).json({ message: 'El espacio de trabajo se encuentra suspendido.' });
      return;
    }

    const rawToken = randomToken(32);
    const tokenRecord = await createAccessTokenPg(user, rawToken, ACCESS_TOKEN_TTL_MS);

    await (req as AuditAuthedRequest).recordAudit?.({
      workspaceId: organization.id,
      usuarioId: user.id,
      usuarioNombre: user.name,
      rol: user.role,
      accion: 'sesion.inicio_google',
      tipoObjeto: 'sesion',
      objetoId: user.id,
      objetoNombre: user.email,
      detalle: { metodo: 'google', cuentaNueva: isNew },
    });

    res.json({
      token: rawToken,
      accessToken: rawToken,
      expiresAt: tokenRecord.expiresAt,
      home: '/dashboard',
      user: serializeUser(user, organization),
      organization: serializeOrganization(organization),
    });
  });
  api.post('/auth/google', handleGoogleAuth);

  // ---- Authenticated API Routes ----
  api.use(requireAuthPg);

  const handleMe = (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    res.json({
      home: '/dashboard',
      user: serializeUser(auth.user, auth.organization),
      organization: serializeOrganization(auth.organization),
    });
  };
  api.get('/auth/yo', handleMe);
  api.get('/auth/me', handleMe);

  const handleLogout = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const auth = req.auth!;
    await revokeTokenPg(auth.tokenHash);
    clearSuperAdminCookie(req, res);
    await req.recordAudit?.({
      accion: 'sesion.cierre',
      tipoObjeto: 'sesion',
      objetoId: auth.user.id,
      objetoNombre: auth.user.email,
      detalle: { correo: auth.user.email },
    });
    res.status(204).end();
  });
  api.post('/auth/cerrar-sesion', handleLogout);
  api.post('/auth/logout', handleLogout);

  // ---- Organization ----
  const getOrg = (req: AuthedRequest, res: Response) => {
    res.json({ data: serializeOrganization(req.auth!.organization, true) });
  };
  const patchOrg = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const org = auth.organization;
    const patch: Partial<{ name: string; icon: OrganizationIcon }> = {};
    const changes: Record<string, unknown> = {};

    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim();
      if (name.length < 2 || name.length > 180) {
        res.status(422).json({ message: 'El nombre debe tener entre 2 y 180 caracteres.' });
        return;
      }
      patch.name = name;
      changes.name = name;
    }
    if (req.body?.icon !== undefined) {
      const icon = String(req.body.icon).trim() as OrganizationIcon;
      if (!VALID_ORG_ICONS.has(icon)) {
        res.status(422).json({ message: 'Ícono no válido.' });
        return;
      }
      patch.icon = icon;
      changes.icon = icon;
    }

    const updated = (await updateOrganizationPg(org.id, patch)) ?? org;
    res.locals.audit = {
      accion: 'organizacion.actualizada',
      tipoObjeto: 'usuario',
      objetoId: org.id,
      objetoNombre: updated.name,
      detalle: changes,
    };
    res.json({ data: serializeOrganization(updated, true) });
  });
  const deactivateOrg = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const updated = (await updateOrganizationPg(auth.organization.id, { status: 'suspended' })) ?? auth.organization;
    await revokeAllOrgTokensPg(auth.organization.id);
    res.locals.audit = {
      accion: 'organizacion.desactivada',
      tipoObjeto: 'usuario',
      objetoId: auth.organization.id,
      objetoNombre: auth.organization.name,
      detalle: { status: 'suspended' },
    };
    res.json({ data: serializeOrganization(updated, true) });
  });
  api.get('/organizacion', getOrg);
  api.get('/organization', getOrg);
  api.patch('/organizacion', requirePermissionPg('users.manage'), patchOrg);
  api.patch('/organization', requirePermissionPg('users.manage'), patchOrg);
  api.post('/organizacion/desactivar', requirePermissionPg('users.manage'), deactivateOrg);

  // ---- Users (Admin-only) ----
  const listUsers = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const items = (await listUsersByOrgPg(auth.organization.id)).map((u) => serializeUser(u, auth.organization));
    res.json(paginate(items, req.query.page, req.query.perPage));
  });

  const createUser = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const plan = PLANS[auth.organization.plan];
    const activeCount = await countActiveOrgUsersPg(auth.organization.id);
    if (plan.maxUsers !== null && activeCount >= plan.maxUsers) {
      res.status(422).json({
        message: `El plan ${plan.label} permite hasta ${plan.maxUsers} cuentas activas. Actualiza el plan para agregar más usuarios.`,
      });
      return;
    }

    const name = String(req.body?.name ?? '').trim();
    const email = normalizeEmail(String(req.body?.email ?? ''));
    const password = String(req.body?.password ?? '');
    const roleRaw = String(req.body?.role ?? 'consultant').trim() as RoleId;

    if (name.length < 2 || name.length > 160) {
      res.status(422).json({ message: 'El nombre debe tener entre 2 y 160 caracteres.' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(422).json({ message: 'Ingresa un correo electrónico válido.' });
      return;
    }
    if (await isEmailTakenPg(email)) {
      res.status(422).json({ message: 'Ese correo ya pertenece a otra cuenta.' });
      return;
    }
    if (password.length < 12) {
      res.status(422).json({ message: 'La contraseña inicial debe tener al menos 12 caracteres.' });
      return;
    }
    if (!VALID_ROLES.has(roleRaw)) {
      res.status(422).json({ message: 'Rol no válido.' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const user = await createUserPg({
      organizationId: auth.organization.id,
      name,
      email,
      passwordHash,
      role: roleRaw,
      status: 'active',
    });

    res.locals.audit = {
      accion: 'usuario.creado',
      tipoObjeto: 'usuario',
      objetoId: user.id,
      objetoNombre: `${user.name} (${user.email})`,
      detalle: { rol: user.role, email: user.email },
    };

    res.status(201).json({ data: serializeUser(user, auth.organization) });
  });

  const updateUserRole = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const target = await getUserByIdPg(String(req.params.id));
    if (!target || target.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Usuario no encontrado.' });
      return;
    }
    if (target.id === auth.user.id) {
      res.status(422).json({ message: 'No puedes cambiar tu propio rol.' });
      return;
    }
    const rawRole = Array.isArray(req.body?.roles) ? req.body.roles[0] : req.body?.role;
    const nextRole = String(rawRole ?? '').trim() as RoleId;
    if (!VALID_ROLES.has(nextRole)) {
      res.status(422).json({ message: 'Rol no válido.' });
      return;
    }
    const previous = target.role;
    const updated = (await updateUserPg(target.id, { role: nextRole })) ?? target;

    res.locals.audit = {
      accion: 'usuario.rol_cambiado',
      tipoObjeto: 'usuario',
      objetoId: target.id,
      objetoNombre: `${target.name} (${target.email})`,
      detalle: { rolAnterior: previous, rolNuevo: nextRole, email: target.email },
    };

    res.json({ data: serializeUser(updated, auth.organization) });
  });

  const suspendUser = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const target = await getUserByIdPg(String(req.params.id));
    if (!target || target.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Usuario no encontrado.' });
      return;
    }
    if (target.id === auth.user.id) {
      res.status(422).json({ message: 'Usa tu perfil para suspender tu propia cuenta.' });
      return;
    }
    const updated = (await updateUserPg(target.id, { status: 'suspended' })) ?? target;
    await revokeAllUserTokensPg(target.id);
    res.locals.audit = {
      accion: 'usuario.suspendido',
      tipoObjeto: 'usuario',
      objetoId: target.id,
      objetoNombre: `${target.name} (${target.email})`,
      detalle: { email: target.email, rol: target.role },
    };
    res.json({ data: serializeUser(updated, auth.organization) });
  });

  const reactivateUser = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const target = await getUserByIdPg(String(req.params.id));
    if (!target || target.organizationId !== auth.organization.id) {
      res.status(404).json({ message: 'Usuario no encontrado.' });
      return;
    }
    const plan = PLANS[auth.organization.plan];
    const activeCount = await countActiveOrgUsersPg(auth.organization.id);
    if (target.status === 'suspended' && plan.maxUsers !== null && activeCount >= plan.maxUsers) {
      res.status(422).json({ message: `El plan ${plan.label} ya alcanzó el máximo de ${plan.maxUsers} usuarios activos.` });
      return;
    }
    const updated = (await updateUserPg(target.id, { status: 'active' })) ?? target;
    res.locals.audit = {
      accion: 'usuario.reactivado',
      tipoObjeto: 'usuario',
      objetoId: target.id,
      objetoNombre: `${target.name} (${target.email})`,
      detalle: { email: target.email, rol: target.role },
    };
    res.json({ data: serializeUser(updated, auth.organization) });
  });

  for (const base of ['/usuarios', '/users']) {
    api.get(base, requirePermissionPg('users.manage'), listUsers);
    api.post(base, requirePermissionPg('users.manage'), createUser);
    api.put(`${base}/:id/roles`, requirePermissionPg('users.manage'), updateUserRole);
    api.patch(`${base}/:id`, requirePermissionPg('users.manage'), updateUserRole);
    api.post(`${base}/:id/suspender`, requirePermissionPg('users.manage'), suspendUser);
    api.post(`${base}/:id/suspend`, requirePermissionPg('users.manage'), suspendUser);
    api.post(`${base}/:id/reactivar`, requirePermissionPg('users.manage'), reactivateUser);
    api.post(`${base}/:id/reactivate`, requirePermissionPg('users.manage'), reactivateUser);
    api.delete(`${base}/:id`, requirePermissionPg('users.manage'), suspendUser);
  }

  // ---- Audit (Read-only, Workspace-isolated, Admin + Records Manager scoped) ----
  const parseAuditQueryParams = (req: AuditAuthedRequest) => {
    const usuarioId = String(req.query.usuarioId ?? req.query.actorId ?? '').trim();
    const accion = String(req.query.accion ?? req.query.action ?? '').trim();
    const rawTipo = String(req.query.tipoObjeto ?? req.query.resourceType ?? '').trim();
    const validTipos = new Set<AuditObjectType>(['expediente', 'documento', 'usuario', 'consulta_ia', 'sesion']);
    const tipoObjeto: AuditObjectType | '' = validTipos.has(rawTipo as AuditObjectType)
      ? (rawTipo as AuditObjectType)
      : '';
    const expedienteId = String(req.query.expedienteId ?? req.query.caseId ?? '').trim();
    const search = String(req.query.search ?? '').trim();
    const fromTs = parseFilterDate(req.query.from ?? req.query.desde);
    const toRaw = String(req.query.to ?? req.query.hasta ?? '').trim();
    let toDate: Date | null = null;
    if (toRaw) {
      const parsed = parseFilterDate(toRaw);
      if (parsed !== null) {
        // Include full end day when user sends YYYY-MM-DD
        toDate = /^\d{4}-\d{2}-\d{2}$/.test(toRaw)
          ? new Date(parsed + 24 * 60 * 60 * 1000 - 1)
          : new Date(parsed);
      }
    }
    const page = Number.parseInt(String(req.query.page ?? '1'), 10) || 1;
    const perPage = Number.parseInt(String(req.query.perPage ?? '20'), 10) || 20;

    return {
      usuarioId: usuarioId || undefined,
      accion: accion || undefined,
      tipoObjeto,
      expedienteId: expedienteId || undefined,
      search: search || undefined,
      from: fromTs !== null ? new Date(fromTs) : null,
      to: toDate,
      page,
      perPage,
    };
  };

  const listAudit = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const auth = req.auth!;
    const allowedTypes = req.allowedAuditTypes ?? [];
    const filters = parseAuditQueryParams(req);

    const [result, orgUsers, orgCases] = await Promise.all([
      queryAuditLogPg({
        workspaceId: auth.organization.id,
        allowedTypes,
        ...filters,
      }),
      listUsersByOrgPg(auth.organization.id),
      listCasesPg(auth.organization.id),
    ]);

    const allowedActionOptions = Object.entries(AUDIT_ACTION_LABELS)
      .filter(([code]) => {
        if (code.includes('_') && !code.startsWith('sesion.') && !code.startsWith('expediente.') && !code.startsWith('documento.') && !code.startsWith('consulta_ia.') && !code.startsWith('usuario.') && !code.startsWith('organizacion.') && !code.startsWith('categoria.')) {
          return false; // Hide legacy alias duplicates from dropdown
        }
        if (code.startsWith('auth.') || code.startsWith('case.') || code.startsWith('document.') || code.startsWith('assistant.') || code.startsWith('user.') || code.startsWith('organization.') || code.startsWith('billing.')) {
          return false;
        }
        if (code.startsWith('sesion.') && !allowedTypes.includes('sesion')) return false;
        if ((code.startsWith('usuario.') || code.startsWith('organizacion.')) && !allowedTypes.includes('usuario')) return false;
        return true;
      })
      .map(([value, label]) => ({ value, label }));

    res.json({
      data: result.data.map(serializeAuditLogRecord),
      meta: {
        currentPage: result.page,
        perPage: result.perPage,
        total: result.total,
        lastPage: result.lastPage,
      },
      scope: {
        role: auth.user.role,
        allowedTypes,
      },
      filtersMeta: {
        users: orgUsers.map((u) => ({ id: u.id, name: u.name, role: u.role })),
        cases: orgCases.map((c) => ({ id: c.id, reference: c.reference, title: c.title })),
        actions: allowedActionOptions,
      },
    });
  });

  const exportAudit = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const auth = req.auth!;
    const allowedTypes = req.allowedAuditTypes ?? [];
    const format = String(req.query.format ?? 'xlsx').trim().toLowerCase();
    const filters = parseAuditQueryParams(req);

    const result = await queryAuditLogPg({
      workspaceId: auth.organization.id,
      allowedTypes,
      ...filters,
      page: 1,
      perPage: 200,
    });

    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'pdf') {
      const filterBits: string[] = [];
      if (filters.from) filterBits.push(`Desde ${filters.from.toISOString().slice(0, 10)}`);
      if (filters.to) filterBits.push(`Hasta ${filters.to.toISOString().slice(0, 10)}`);
      if (filters.accion) filterBits.push(`Acción: ${AUDIT_ACTION_LABELS[filters.accion] || filters.accion}`);
      if (filters.tipoObjeto) filterBits.push(`Tipo: ${filters.tipoObjeto}`);
      if (filters.expedienteId) filterBits.push(`Expediente filtrado`);

      const pdfBuffer = buildAuditReportPdf({
        workspaceName: auth.organization.name,
        generatedBy: auth.user.name,
        filterSummary: filterBits.join(' | ') || 'Todos los eventos permitidos',
        events: result.data,
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="auditoria-legalcloud-${dateStamp}.pdf"`);
      res.setHeader('Content-Length', String(pdfBuffer.length));
      res.send(pdfBuffer);
      return;
    }

    const xlsxBuffer = buildAuditExcelXlsx({
      workspaceName: auth.organization.name,
      events: result.data,
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="auditoria-legalcloud-${dateStamp}.xlsx"`);
    res.setHeader('Content-Length', String(xlsxBuffer.length));
    res.send(xlsxBuffer);
  });

  const triggerPeriodicSummary = asyncHandler(async (req: AuditAuthedRequest, res: Response) => {
    const auth = req.auth!;
    if (auth.user.role !== 'administrator') {
      res.status(403).json({ message: 'Solo los administradores pueden generar resúmenes periódicos del espacio.' });
      return;
    }
    const rawPeriod = String(req.body?.periodo ?? req.body?.period ?? 'daily').trim().toLowerCase();
    const periodo: PeriodicSummaryPeriod = rawPeriod === 'weekly' || rawPeriod === 'semanal' ? 'weekly' : 'daily';

    const { summary, notifiedAdmins } = await generatePeriodicSummaryForWorkspacePg({
      workspaceId: auth.organization.id,
      periodo,
      skipIfAlreadySent: false,
    });

    res.status(201).json({
      data: summary,
      notifiedAdmins,
    });
  });

  api.get('/audit-events', requireAuditAccessPg, listAudit);
  api.get('/auditoria', requireAuditAccessPg, listAudit);
  api.get('/auditoria/exportar', requireAuditAccessPg, exportAudit);
  api.get('/audit/export', requireAuditAccessPg, exportAudit);
  api.post('/auditoria/resumen-periodico', requireAuditAccessPg, triggerPeriodicSummary);
  api.post('/audit/periodic-summary', requireAuditAccessPg, triggerPeriodicSummary);

  // Explicit read-only immutability enforcement at API layer
  for (const auditPath of ['/auditoria', '/auditoria/:id', '/audit-events', '/audit-events/:id']) {
    api.put(auditPath, rejectAuditMutation);
    api.patch(auditPath, rejectAuditMutation);
    api.delete(auditPath, rejectAuditMutation);
  }

  app.use('/api/v1', api);

  // ---- Settings Profile & Password (used by webRequest) ----
  app.patch(
    '/settings/profile',
    requireAuthPg,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const auth = req.auth!;
      const name = String(req.body?.name ?? '').trim();
      const email = normalizeEmail(String(req.body?.email ?? ''));
      if (name.length < 2 || name.length > 160) {
        res.status(422).json({ message: 'El nombre debe tener entre 2 y 160 caracteres.' });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(422).json({ message: 'Ingresa un correo electrónico válido.' });
        return;
      }
      if (await isEmailTakenPg(email, auth.user.id)) {
        res.status(422).json({ message: 'Ese correo ya está en uso.' });
        return;
      }
      const updated = (await updateUserPg(auth.user.id, { name, email })) ?? auth.user;
      res.locals.audit = {
        accion: 'usuario.perfil_actualizado',
        tipoObjeto: 'usuario',
        objetoId: auth.user.id,
        objetoNombre: updated.name,
        detalle: { emailAnterior: auth.user.email, emailNuevo: updated.email },
      };
      const serialized = {
        ...serializeUser(updated, auth.organization),
        permissions: computePermissions(updated.role, auth.organization.plan),
      };
      res.json({ data: serialized, user: serialized });
    }),
  );

  app.delete(
    '/settings/profile',
    requireAuthPg,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const auth = req.auth!;
      await updateUserPg(auth.user.id, { status: 'suspended' });
      await revokeAllUserTokensPg(auth.user.id);
      res.locals.audit = {
        accion: 'usuario.suspendido',
        tipoObjeto: 'usuario',
        objetoId: auth.user.id,
        objetoNombre: `${auth.user.name} (${auth.user.email})`,
        detalle: { autosuspension: true },
      };
      res.status(204).end();
    }),
  );

  app.put(
    '/settings/password',
    requireAuthPg,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const auth = req.auth!;
      const currentPassword = String(req.body?.currentPassword ?? '');
      const nextPassword = String(req.body?.password ?? '');
      const confirmation = String(req.body?.password_confirmation ?? '');

      if (auth.user.passwordHash) {
        const ok = await verifyPassword(currentPassword, auth.user.passwordHash);
        if (!ok) {
          res.status(422).json({ message: 'La contraseña actual no coincide.' });
          return;
        }
      }
      if (nextPassword.length < 12) {
        res.status(422).json({ message: 'La nueva contraseña debe tener al menos 12 caracteres.' });
        return;
      }
      if (confirmation && nextPassword !== confirmation) {
        res.status(422).json({ message: 'La confirmación de contraseña no coincide.' });
        return;
      }

      const passwordHash = await hashPassword(nextPassword);
      await updateUserPg(auth.user.id, { passwordHash });
      res.locals.audit = {
        accion: 'usuario.contrasena_cambiada',
        tipoObjeto: 'usuario',
        objetoId: auth.user.id,
        objetoNombre: `${auth.user.name} (${auth.user.email})`,
        detalle: { cambioContrasena: true },
      };
      res.json({ ok: true });
    }),
  );

  app.use(serviceErrorHandler('auth-service'));
  return app;
}
