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
  listAuditEventsPg,
  listUsersByOrgPg,
  recordAuditPg,
  revokeAllOrgTokensPg,
  revokeAllUserTokensPg,
  revokeTokenPg,
  updateOrganizationPg,
  updateUserPg,
  upsertFirebaseUserPg,
} from '../../src/db/repository.ts';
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
  serializeAuditEvent,
  serializeOrganization,
  serializeUser,
  verifyPassword,
} from '../../server/store.ts';
import type { OrganizationIcon, RoleId } from '../../server/types.ts';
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

    await recordAuditPg({
      organizationId: org.id,
      actorId: user.id,
      action: 'organization.registered',
      resourceType: 'organization',
      resourceId: org.id,
      changes: { plan: org.plan },
      ipAddress: req.ip ?? null,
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
      await recordAuditPg({
        organizationId: existingAuth.organization.id,
        actorId: existingAuth.user.id,
        action: 'billing.checkout_completed',
        resourceType: 'organization',
        resourceId: existingAuth.organization.id,
        changes: {
          from: previousPlan,
          to: planKey,
          billingCycle,
          amountUsd,
          paymentMethod: paymentSummary,
          transactionRef,
          taxId: taxId || null,
        },
        ipAddress: req.ip ?? null,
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

    await recordAuditPg({
      organizationId: org.id,
      actorId: user.id,
      action: 'billing.checkout_completed',
      resourceType: 'organization',
      resourceId: org.id,
      changes: {
        plan: org.plan,
        billingCycle,
        amountUsd,
        paymentMethod: paymentSummary,
        transactionRef,
        taxId: taxId || null,
      },
      ipAddress: req.ip ?? null,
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
      res.status(401).json({ message: 'Correo o contraseña incorrectos.' });
      return;
    }
    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      res.status(401).json({ message: 'Correo o contraseña incorrectos.' });
      return;
    }
    if (user.status !== 'active') {
      res.status(403).json({ message: 'Tu cuenta se encuentra suspendida. Contacta al administrador.' });
      return;
    }

    const { getOrganizationByIdPg } = await import('../../src/db/repository.ts');
    const org = await getOrganizationByIdPg(user.organizationId);
    if (!org || org.status !== 'active') {
      res.status(403).json({ message: 'El espacio de trabajo se encuentra suspendido.' });
      return;
    }

    const rawToken = randomToken(32);
    const tokenRecord = await createAccessTokenPg(user, rawToken, ACCESS_TOKEN_TTL_MS);

    await recordAuditPg({
      organizationId: org.id,
      actorId: user.id,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress: req.ip ?? null,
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
      res.status(403).json({ message: 'Tu cuenta se encuentra suspendida. Contacta al administrador.' });
      return;
    }
    if (organization.status !== 'active') {
      res.status(403).json({ message: 'El espacio de trabajo se encuentra suspendido.' });
      return;
    }

    const rawToken = randomToken(32);
    const tokenRecord = await createAccessTokenPg(user, rawToken, ACCESS_TOKEN_TTL_MS);

    await recordAuditPg({
      organizationId: organization.id,
      actorId: user.id,
      action: isNew ? 'organization.registered_google' : 'auth.login_google',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress: req.ip ?? null,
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

  const handleLogout = asyncHandler(async (req: AuthedRequest, res: Response) => {
    await revokeTokenPg(req.auth!.tokenHash);
    clearSuperAdminCookie(req, res);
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
    await recordAuditPg({
      organizationId: org.id,
      actorId: auth.user.id,
      action: 'organization.updated',
      resourceType: 'organization',
      resourceId: org.id,
      changes,
      ipAddress: req.ip ?? null,
    });
    res.json({ data: serializeOrganization(updated, true) });
  });
  const deactivateOrg = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const updated = (await updateOrganizationPg(auth.organization.id, { status: 'suspended' })) ?? auth.organization;
    await revokeAllOrgTokensPg(auth.organization.id);
    await recordAuditPg({
      organizationId: auth.organization.id,
      actorId: auth.user.id,
      action: 'organization.deactivated',
      resourceType: 'organization',
      resourceId: auth.organization.id,
      ipAddress: req.ip ?? null,
    });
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

    await recordAuditPg({
      organizationId: auth.organization.id,
      actorId: auth.user.id,
      action: 'user.created',
      resourceType: 'user',
      resourceId: user.id,
      changes: { role: user.role, email: user.email },
      ipAddress: req.ip ?? null,
    });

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

    await recordAuditPg({
      organizationId: auth.organization.id,
      actorId: auth.user.id,
      action: 'user.role_updated',
      resourceType: 'user',
      resourceId: target.id,
      changes: { from: previous, to: nextRole },
      ipAddress: req.ip ?? null,
    });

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
    await recordAuditPg({
      organizationId: auth.organization.id,
      actorId: auth.user.id,
      action: 'user.suspended',
      resourceType: 'user',
      resourceId: target.id,
      ipAddress: req.ip ?? null,
    });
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
    await recordAuditPg({
      organizationId: auth.organization.id,
      actorId: auth.user.id,
      action: 'user.reactivated',
      resourceType: 'user',
      resourceId: target.id,
      ipAddress: req.ip ?? null,
    });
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

  // ---- Audit (Admin-only) ----
  const listAudit = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const auth = req.auth!;
    const actorId = String(req.query.actorId ?? '').trim();
    const resourceType = String(req.query.resourceType ?? '').trim();
    const action = String(req.query.action ?? '').trim();
    const fromTs = parseFilterDate(req.query.from);
    const toTs = parseFilterDate(req.query.to);

    const events = await listAuditEventsPg(auth.organization.id, 1000);
    const items = events
      .filter((event) => {
        if (actorId && event.actorId !== actorId) return false;
        if (resourceType && event.resourceType !== resourceType) return false;
        if (action && event.action !== action) return false;
        if (fromTs !== null || toTs !== null) {
          const ts = Date.parse(event.occurredAt);
          if (fromTs !== null && ts < fromTs) return false;
          if (toTs !== null && ts > toTs) return false;
        }
        return true;
      })
      .map(serializeAuditEvent);

    res.json(paginate(items, req.query.page, req.query.perPage));
  });
  api.get('/audit-events', requirePermissionPg('audit.read'), listAudit);
  api.get('/auditoria', requirePermissionPg('audit.read'), listAudit);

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
      await recordAuditPg({
        organizationId: auth.organization.id,
        actorId: auth.user.id,
        action: 'profile.updated',
        resourceType: 'user',
        resourceId: auth.user.id,
        ipAddress: req.ip ?? null,
      });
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
      await recordAuditPg({
        organizationId: auth.organization.id,
        actorId: auth.user.id,
        action: 'profile.suspended',
        resourceType: 'user',
        resourceId: auth.user.id,
        ipAddress: req.ip ?? null,
      });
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
      await recordAuditPg({
        organizationId: auth.organization.id,
        actorId: auth.user.id,
        action: 'profile.password_changed',
        resourceType: 'user',
        resourceId: auth.user.id,
        ipAddress: req.ip ?? null,
      });
      res.json({ ok: true });
    }),
  );

  app.use(serviceErrorHandler('auth-service'));
  return app;
}
