import 'dotenv/config';
import { createAiServiceApp } from './app.ts';

const PORT = Number(process.env.PORT ?? 4003);
const app = createAiServiceApp();

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[ai-service] listening on http://0.0.0.0:${PORT}`);
});
