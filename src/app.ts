import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { openStore } from './store.js';
import { registerAuth } from './auth.js';
import { registerPairing } from './pairing.js';
import { registerRelay } from './relay.js';
import cors from '@fastify/cors';

export function createApp(options: { databasePath?: string; allowedOrigins?: string[] } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 32_768 });
  const db = openStore(options.databasePath ?? ':memory:');
  app.register(rateLimit, { max: 60, timeWindow: '1 minute' });
  app.register(cors, { origin: options.allowedOrigins ?? [], methods: ['GET', 'POST', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'] });
  app.addHook('onClose', async () => db.close());
  registerAuth(app, db);
  registerPairing(app, db);
  registerRelay(app, db);
  app.get('/health', async () => ({ status: 'ok', protocolVersion: 1 }));
  return app;
}
