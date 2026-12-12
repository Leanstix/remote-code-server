import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { openStore } from './store.js';
import { registerAuth } from './auth.js';
import { registerPairing } from './pairing.js';
import { registerRelay } from './relay.js';
import cors from '@fastify/cors';

export function createApp(options: { databasePath?: string; allowedOrigins?: string[];
  trustProxy?: false | string[] } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 32_768, trustProxy: options.trustProxy ?? false });
  const db = openStore(options.databasePath ?? ':memory:');
  app.addHook('onClose', async () => db.close());
  app.register(async scope => {
    await scope.register(rateLimit, { max: 60, timeWindow: '1 minute' });
    await scope.register(cors, { origin: options.allowedOrigins ?? [], methods: ['GET', 'POST', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'] });
    registerAuth(scope, db);
    registerPairing(scope, db);
    registerRelay(scope, db);
    scope.get('/health', async () => ({ status: 'ok', protocolVersion: 1 }));
  });
  return app;
}
