import 'dotenv/config';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAiServiceApp } from './services/ai-service/app.ts';
import { createAuthServiceApp } from './services/auth-service/app.ts';
import { bootstrapSuperAdminPg } from './services/auth-service/superadmin.ts';
import { createDocumentsServiceApp } from './services/documents-service/app.ts';
import { createGatewayApp } from './services/gateway/app.ts';

function startLoopbackService(name: string, app: ReturnType<typeof createAuthServiceApp>): Promise<{ server: Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        reject(new Error(`Could not determine listening port for ${name}`));
        return;
      }
      const url = `http://127.0.0.1:${addr.port}`;
      console.log(`[LegalCloud][${name}] running on ${url}`);
      resolve({ server, url });
    });
    server.on('error', reject);
  });
}

function parseValidServiceUrl(raw: string | undefined): string {
  const trimmed = String(raw ?? '').trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Ignore non-URL placeholder values and boot local loopback microservice instead.
  }
  return '';
}

async function startPlatform(): Promise<void> {
  const internalServers: Server[] = [];

  let authServiceUrl = parseValidServiceUrl(process.env.AUTH_SERVICE_URL);
  let documentsServiceUrl = parseValidServiceUrl(process.env.DOCUMENTS_SERVICE_URL);
  let aiServiceUrl = parseValidServiceUrl(process.env.AI_SERVICE_URL);

  // In single-container preview/dev mode, boot each independent microservice on its own loopback HTTP server.
  // In Cloud Run / Kubernetes / Docker Compose, set AUTH_SERVICE_URL, DOCUMENTS_SERVICE_URL, AI_SERVICE_URL.
  if (!authServiceUrl) {
    const started = await startLoopbackService('auth-service', createAuthServiceApp());
    internalServers.push(started.server);
    authServiceUrl = started.url;
    bootstrapSuperAdminPg().catch((err) => {
      console.warn('[auth-service] Superadmin bootstrap skipped:', err instanceof Error ? err.message : err);
    });
  }
  if (!documentsServiceUrl) {
    const started = await startLoopbackService('documents-service', createDocumentsServiceApp());
    internalServers.push(started.server);
    documentsServiceUrl = started.url;
  }
  if (!aiServiceUrl) {
    const started = await startLoopbackService('ai-service', createAiServiceApp());
    internalServers.push(started.server);
    aiServiceUrl = started.url;
  }

  const gatewayApp = await createGatewayApp({ authServiceUrl, documentsServiceUrl, aiServiceUrl });
  const isDev = process.env.npm_lifecycle_event === 'dev' || process.env.NODE_ENV !== 'production';
  const port = isDev ? 3000 : Number.parseInt(String(process.env.PORT ?? '8080'), 10) || 8080;
  const gatewayServer = gatewayApp.listen(port, '0.0.0.0', () => {
    console.log(`[LegalCloud][gateway] listening on http://0.0.0.0:${port}`);
  });
  gatewayServer.keepAliveTimeout = 65_000;
  gatewayServer.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[LegalCloud] Received ${signal}, shutting down gateway and microservices...`);
    const timer = setTimeout(() => process.exit(0), 6000);
    timer.unref();
    gatewayServer.close(() => {
      let remaining = internalServers.length;
      if (remaining === 0) process.exit(0);
      for (const srv of internalServers) {
        srv.close(() => {
          remaining -= 1;
          if (remaining === 0) process.exit(0);
        });
      }
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startPlatform().catch((err) => {
  console.error('[LegalCloud] Failed to start platform:', err);
  process.exit(1);
});
