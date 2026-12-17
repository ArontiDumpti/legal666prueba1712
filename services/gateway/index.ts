import 'dotenv/config';
import { createGatewayApp } from './app.ts';

async function main(): Promise<void> {
  const authServiceUrl = process.env.AUTH_SERVICE_URL || 'http://127.0.0.1:4001';
  const documentsServiceUrl = process.env.DOCUMENTS_SERVICE_URL || 'http://127.0.0.1:4002';
  const aiServiceUrl = process.env.AI_SERVICE_URL || 'http://127.0.0.1:4003';
  const port = Number.parseInt(String(process.env.PORT ?? '3000'), 10) || 3000;

  const app = await createGatewayApp({ authServiceUrl, documentsServiceUrl, aiServiceUrl });
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[gateway] listening on http://0.0.0.0:${port}`);
    console.log(`[gateway] auth=${authServiceUrl} documents=${documentsServiceUrl} ai=${aiServiceUrl}`);
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}

main().catch((err) => {
  console.error('[gateway] Failed to start:', err);
  process.exit(1);
});
