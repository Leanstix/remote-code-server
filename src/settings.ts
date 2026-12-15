import { isIP } from 'node:net';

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
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required; configure a PostgreSQL database');
  try {
    const url = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) throw new Error();
  } catch { throw new Error('DATABASE_URL must be a PostgreSQL connection URL with a database name'); }
  const databaseSchema = env.DATABASE_SCHEMA?.trim() || 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(databaseSchema)) throw new Error('DATABASE_SCHEMA must be a lowercase PostgreSQL identifier');
  const databasePoolMax = env.DATABASE_POOL_MAX?.trim() ? Number(env.DATABASE_POOL_MAX) : 5;
  if (!Number.isInteger(databasePoolMax) || databasePoolMax < 1 || databasePoolMax > 50) throw new Error('DATABASE_POOL_MAX must be an integer from 1 to 50');
  return { host: env.HOST?.trim() || '127.0.0.1', port,
    databaseUrl, databaseSchema, databasePoolMax, allowedOrigins: list(env.ALLOWED_ORIGINS),
    trustProxy: trustedProxy(env.TRUST_PROXY) };
}

