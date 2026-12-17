import 'dotenv/config';
import { createAuthServiceApp } from './app.ts';
import { bootstrapSuperAdminPg } from './superadmin.ts';

const PORT = Number(process.env.PORT ?? 4001);
const app = createAuthServiceApp();

bootstrapSuperAdminPg().catch((err) => {
  console.warn('[auth-service] Superadmin bootstrap skipped:', err instanceof Error ? err.message : err);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[auth-service] listening on http://0.0.0.0:${PORT}`);
});
