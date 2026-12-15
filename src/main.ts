import { createApp } from './app.js';
import { readSettings } from './settings.js';

let app: ReturnType<typeof createApp> | undefined;
try {
  const { host, port, ...options } = readSettings(process.env);
  app = createApp(options);
  await app.listen({ host, port });
  console.log(`Remote Code server listening at ${app.listeningOrigin}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void app!.close());
  }
} catch (error) {
  await app?.close();
  console.error(`Remote Code server could not start. ${(error as Error).message}`);
  process.exitCode = 1;
}
