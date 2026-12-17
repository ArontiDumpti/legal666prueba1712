import 'dotenv/config';
import { createDocumentsServiceApp } from './app.ts';

const PORT = Number(process.env.PORT ?? 4002);
const app = createDocumentsServiceApp();

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[documents-service] listening on http://0.0.0.0:${PORT}`);
});
