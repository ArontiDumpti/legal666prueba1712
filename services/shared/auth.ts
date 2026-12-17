import type { NextFunction, Request, Response } from 'express';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { findAccessTokenPg, upsertFirebaseUserPg } from '../../src/db/repository.ts';
import { computePermissions, sha256 } from '../../server/store.ts';
import type { AuthContext, PermissionId } from '../../server/types.ts';

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.get('authorization');
  if (header && header.toLowerCase().startsWith('bearer ')) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  return queryToken || null;
}

export async function resolveAuthFromTokenPg(rawToken: string): Promise<AuthContext | null> {
  // 1. Check PostgreSQL session token (fast indexed lookup)
  const session = await findAccessTokenPg(rawToken);
  if (session) {
    if (session.user.status !== 'active' || session.organization.status !== 'active') {
      return null;
    }
    return {
      tokenHash: session.token.tokenHash,
      user: session.user,
      organization: session.organization,
      permissions: computePermissions(session.user.role, session.organization.plan),
    };
  }

  // 2. Verify Firebase ID Token cryptographically (Google Sign-In)
  if (rawToken.includes('.')) {
    try {
      const decoded = await adminAuth.verifyIdToken(rawToken);
      const email = decoded.email;
      if (!email) return null;
      const { user, organization } = await upsertFirebaseUserPg({
        uid: decoded.uid,
        email,
        name: decoded.name || email.split('@')[0] || 'Usuario',
      });
      if (user.status !== 'active' || organization.status !== 'active') {
        return null;
      }
      return {
        tokenHash: sha256(rawToken),
        user,
        organization,
        permissions: computePermissions(user.role, organization.plan),
      };
    } catch {
      return null;
    }
  }

  return null;
}

export async function requireAuthPg(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    res.status(401).json({ message: 'No autenticado.' });
    return;
  }
  try {
    const auth = await resolveAuthFromTokenPg(rawToken);
    if (!auth) {
      res.status(401).json({ message: 'Sesión inválida o expirada.' });
      return;
    }
    req.auth = auth;
    next();
  } catch (error) {
    console.error('[LegalCloud][Auth] Verification failed:', error);
    res.status(500).json({ message: 'No se pudo validar la sesión en este momento.' });
  }
}

export function requirePermissionPg(permission: PermissionId) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const auth = req.auth;
    if (!auth) {
      res.status(401).json({ message: 'No autenticado.' });
      return;
    }
    if (!auth.permissions.includes(permission)) {
      res.status(403).json({
        message: 'Tu rol o plan actual no permite realizar esta acción.',
        requiredPermission: permission,
      });
      return;
    }
    next();
  };
}
