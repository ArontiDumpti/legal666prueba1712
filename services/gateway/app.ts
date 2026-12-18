import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');

export interface GatewayTargets {
  authServiceUrl: string;
  documentsServiceUrl: string;
  aiServiceUrl: string;
}

const ROUTE_VIEW_MAP: Record<string, string> = {
  '/': 'dashboard',
  '/dashboard': 'dashboard',
  '/expedientes': 'cases',
  '/documentos': 'documents',
  '/categorias': 'categories',
  '/ocr': 'ocr',
  '/busqueda': 'search',
  '/asistente': 'assistant',
  '/usuarios': 'users',
  '/notificaciones': 'notifications',
  '/auditoria': 'audit',
};

function resolveInitialView(pathname: string): { view: string; settingsSection: string } {
  if (pathname.startsWith('/settings/password')) return { view: 'settings', settingsSection: 'password' };
  if (pathname.startsWith('/settings/appearance')) return { view: 'settings', settingsSection: 'appearance' };
  if (pathname.startsWith('/settings')) return { view: 'settings', settingsSection: 'profile' };
  if (pathname.startsWith('/expedientes/')) return { view: 'cases', settingsSection: 'profile' };
  if (pathname.startsWith('/documentos/')) return { view: 'documents', settingsSection: 'profile' };
  return { view: ROUTE_VIEW_MAP[pathname] ?? 'dashboard', settingsSection: 'profile' };
}

function injectInitialView(html: string, pathname: string): string {
  const { view, settingsSection } = resolveInitialView(pathname);
  return html
    .replace(/data-initial-view="[^"]*"/, `data-initial-view="${view}"`)
    .replace(/data-initial-settings-section="[^"]*"/, `data-initial-settings-section="${settingsSection}"`);
}

function validateServiceBaseUrl(raw: string, name: string): URL {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid protocol for ${name}: ${parsed.protocol}`);
  }
  return parsed;
}

function proxyHttpRequest(req: Request, res: Response, targetBase: URL, serviceName: string): void {
  const upstreamUrl = new URL(req.originalUrl, targetBase);
  const client = upstreamUrl.protocol === 'https:' ? https : http;

  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  headers.host = upstreamUrl.host;
  headers['x-forwarded-host'] = req.get('x-forwarded-host') || req.get('host') || '';
  headers['x-forwarded-proto'] = req.get('x-forwarded-proto') || req.protocol || 'http';
  headers['x-forwarded-for'] = req.get('x-forwarded-for') || req.ip || '';
  delete headers['connection'];

  const proxyReq = client.request(
    {
      protocol: upstreamUrl.protocol,
      hostname: upstreamUrl.hostname,
      port: upstreamUrl.port || (upstreamUrl.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
      headers,
      timeout: 120_000,
    },
    (proxyRes) => {
      const status = proxyRes.statusCode ?? 502;
      const outHeaders: http.OutgoingHttpHeaders = { ...proxyRes.headers };
      delete outHeaders['transfer-encoding'];
      res.writeHead(status, outHeaders);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('timeout', () => {
    proxyReq.destroy(new Error('Upstream timeout'));
  });

  proxyReq.on('error', (err) => {
    console.error(`[gateway] Error proxying ${req.method} ${req.originalUrl} -> ${serviceName}:`, err.message);
    if (!res.headersSent) {
      res.status(502).json({ message: `El servicio ${serviceName} no está disponible temporalmente.` });
    } else {
      res.end();
    }
  });

  req.on('aborted', () => {
    proxyReq.destroy();
  });

  req.pipe(proxyReq);
}

function selectTarget(req: Request, targets: { auth: URL; documents: URL; ai: URL }): { url: URL; name: string } | null {
  const p = req.path;

  if (p.startsWith('/superadmin')) {
    return { url: targets.auth, name: 'auth-service' };
  }

  if (
    (p === '/settings/profile' || p === '/settings/password') &&
    req.method !== 'GET' &&
    req.method !== 'HEAD'
  ) {
    return { url: targets.auth, name: 'auth-service' };
  }

  if (p.startsWith('/api/v1/')) {
    const sub = p.slice('/api/v1'.length);
    if (
      sub.startsWith('/auditoria/resumen-ia') ||
      sub.startsWith('/audit/ai-summary') ||
      sub.startsWith('/conversaciones') ||
      sub.startsWith('/conversations')
    ) {
      return { url: targets.ai, name: 'ai-service' };
    }
    if (
      sub.startsWith('/auth') ||
      sub.startsWith('/billing') ||
      sub.startsWith('/pagos') ||
      sub.startsWith('/organizacion') ||
      sub.startsWith('/organization') ||
      sub.startsWith('/usuarios') ||
      sub.startsWith('/users') ||
      sub.startsWith('/auditoria') ||
      sub.startsWith('/audit-events')
    ) {
      return { url: targets.auth, name: 'auth-service' };
    }
    return { url: targets.documents, name: 'documents-service' };
  }

  return null;
}

export async function createGatewayApp(rawTargets: GatewayTargets): Promise<express.Express> {
  const targets = {
    auth: validateServiceBaseUrl(rawTargets.authServiceUrl, 'AUTH_SERVICE_URL'),
    documents: validateServiceBaseUrl(rawTargets.documentsServiceUrl, 'DOCUMENTS_SERVICE_URL'),
    ai: validateServiceBaseUrl(rawTargets.aiServiceUrl, 'AI_SERVICE_URL'),
  };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/up', (_req, res) => res.json({ ok: true }));
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      architecture: 'microservices',
      services: ['gateway', 'auth-service', 'documents-service', 'ai-service'],
    });
  });

  app.get('/api/v1/openapi.yaml', (_req, res) => {
    const specPath = path.resolve(ROOT_DIR, 'docs/openapi.yaml');
    if (fs.existsSync(specPath)) {
      res.type('application/yaml').sendFile(specPath);
      return;
    }
    res.status(404).json({ message: 'OpenAPI spec no disponible.' });
  });

  // Reverse-proxy to independent microservices BEFORE any body parsing or SPA fallback
  app.use((req, res, next) => {
    const match = selectTarget(req, targets);
    if (!match) {
      next();
      return;
    }
    proxyHttpRequest(req, res, match.url, match.name);
  });

  // Static public assets
  const publicDir = path.resolve(ROOT_DIR, 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir, { index: false }));
  }

  // PDF.js legacy worker & font/cmap/wasm assets
  app.get('/pdf.worker.mjs', (_req, res) => {
    const workerPath = path.resolve(ROOT_DIR, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs');
    if (!fs.existsSync(workerPath)) {
      res.status(404).end();
      return;
    }
    res.sendFile(workerPath, {
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  });
  for (const assetSubdir of ['cmaps', 'standard_fonts', 'wasm'] as const) {
    const fullDir = path.resolve(ROOT_DIR, 'node_modules/pdfjs-dist', assetSubdir);
    if (fs.existsSync(fullDir)) {
      app.use(`/pdfjs/${assetSubdir}`, express.static(fullDir, { maxAge: '1d' }));
    }
  }

  // Frontend (Vite middleware in dev, dist/ in prod)
  const distDir = path.resolve(ROOT_DIR, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.npm_lifecycle_event !== 'dev' && fs.existsSync(distIndex));

  if (isProd) {
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use('/assets', express.static(assetsDir, { immutable: true, maxAge: '1y' }));
    }
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
    }
    const cachedIndexHtml = fs.existsSync(distIndex) ? fs.readFileSync(distIndex, 'utf8') : null;
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ message: 'Ruta no encontrada.' });
        return;
      }
      if (!cachedIndexHtml) {
        res.status(503).send('La aplicación aún no ha sido compilada.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.status(200).type('html').send(injectInitialView(cachedIndexHtml, req.path));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);
    app.get('*', async (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ message: 'Ruta no encontrada.' });
        return;
      }
      try {
        const indexPath = path.resolve(ROOT_DIR, 'index.html');
        const template = injectInitialView(fs.readFileSync(indexPath, 'utf8'), req.path);
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).type('html').send(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  }

  return app;
}
