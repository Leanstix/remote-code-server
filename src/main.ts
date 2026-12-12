import { createApp } from './app.js';
import { prepareDatabaseDirectory, readSettings } from './settings.js';

try {
  const { host, port, ...options } = readSettings(process.env);
  prepareDatabaseDirectory(options.databasePath);
  const app = createApp(options);
  await app.listen({ host, port });
  console.log(`Remote Code server listening at ${app.listeningOrigin}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void app.close());
  }
} catch (error) {
  console.error(`Remote Code server could not start. ${(error as Error).message}`);
  process.exitCode = 1;
}
