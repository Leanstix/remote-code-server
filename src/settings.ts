import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

type Environment = Record<string, string | undefined>;
const list = (value?: string) => value?.split(',').map(item => item.trim()).filter(Boolean) ?? [];

export function readSettings(env: Environment) {
  const port = env.PORT?.trim() ? Number(env.PORT) : 3001;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('PORT must be a number from 0 to 65535');
  return { host: env.HOST?.trim() || '127.0.0.1', port,
    databasePath: env.DATABASE_PATH?.trim() || 'data/remote-code.sqlite', allowedOrigins: list(env.ALLOWED_ORIGINS) };
}

export function prepareDatabaseDirectory(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}
