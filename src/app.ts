import Fastify from 'fastify';

export function createApp() {
  const app = Fastify({ logger: false, bodyLimit: 32_768 });
  app.get('/health', async () => ({ status: 'ok', protocolVersion: 1 }));
  return app;
}
