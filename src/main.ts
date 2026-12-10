import { createApp } from './app.js';
import { mkdirSync } from 'node:fs';

mkdirSync('data', { recursive: true, mode: 0o700 });
const app = createApp({ databasePath: process.env.DATABASE_PATH ?? 'data/remote-code.sqlite',
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean) });
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 3001) });
console.log(`Remote Code server listening at ${app.listeningOrigin}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
