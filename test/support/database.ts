import { createApp as createServer } from '../../src/app.js';
import { openStore } from '../../src/store.js';
import { databaseOptions, dropDatabase } from './postgres.js';

export { databaseOptions, testDatabase, dropDatabase } from './postgres.js';

export function createApp(options: Parameters<typeof createServer>[0] = {}) {
  const settings = { ...databaseOptions(), databasePoolMax: 2, ...options };
  const app = createServer(settings);
  // Caller-supplied schemas are retained for restart/failure tests and explicitly cleaned up by those tests.
  if (!options.databaseSchema) app.addHook('onClose', () => dropDatabase(settings));
  return app;
}

export async function openTestStore(options: ReturnType<typeof databaseOptions>) {
  const db = openStore(options.databaseUrl, { schema: options.databaseSchema, max: 2 });
  await db.migrate();
  return db;
}
