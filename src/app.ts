import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { openStore } from './store.js';
import { registerAuth } from './auth.js';
import { registerPairing } from './pairing.js';
import { registerRelay } from './relay.js';
import cors from '@fastify/cors';

export function createApp(options: { databaseUrl?: string; databaseSchema?: string; databasePoolMax?: number; allowedOrigins?: string[];
  trustProxy?: false | string[] } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 32_768, trustProxy: options.trustProxy ?? false });
  const db = openStore(options.databaseUrl ?? process.env.DATABASE_URL ?? '',
    { schema: options.databaseSchema, max: options.databasePoolMax });
  app.addHook('onClose', async () => db.close());
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error.statusCode && error.statusCode < 500) return reply.send(error);
    // Storage and runtime details belong in the server log, not the response.
    console.error(`${request.method} ${request.routeOptions.url ?? 'unknown route'} failed:`, error);
    return reply.code(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'The server could not complete the request. Try again.' });
  });
  app.register(async scope => {
    await db.migrate();
    await scope.register(rateLimit, { max: 60, timeWindow: '1 minute' });
    await scope.register(cors, { origin: options.allowedOrigins ?? [], methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'] });
    registerAuth(scope, db);
    registerPairing(scope, db);
    registerRelay(scope, db);
    scope.get('/health', async () => ({ status: 'ok', protocolVersion: 1 }));
  });
  return app;
}
