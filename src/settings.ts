import { mkdirSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname } from 'node:path';

type Environment = Record<string, string | undefined>;
const list = (value?: string) => value?.split(',').map(item => item.trim()).filter(Boolean) ?? [];

// Forwarded addresses are believed only from named proxies. Trusting every sender
// would let a client choose its own rate-limit identity.
function trustedProxy(value?: string): false | string[] {
  const entries = list(value);
  if (!entries.length) return false;
  for (const entry of entries) {
    const [address, prefix, ...extra] = entry.split('/');
    const bits = isIP(address) === 4 ? 32 : 128;
    const named = ['loopback', 'linklocal', 'uniquelocal'].includes(entry);
    if (!named && (!isIP(address) || extra.length || (prefix !== undefined && !(/^\d+$/.test(prefix) && Number(prefix) <= bits)))) {
      throw new Error('TRUST_PROXY must be loopback or proxy addresses such as 10.0.0.0/8');
    }
  }
  return entries;
}

export function readSettings(env: Environment) {
  const port = env.PORT?.trim() ? Number(env.PORT) : 3001;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('PORT must be a number from 0 to 65535');
  return { host: env.HOST?.trim() || '127.0.0.1', port,
    databasePath: env.DATABASE_PATH?.trim() || 'data/remote-code.sqlite', allowedOrigins: list(env.ALLOWED_ORIGINS),
    trustProxy: trustedProxy(env.TRUST_PROXY) };
}

export function prepareDatabaseDirectory(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}
