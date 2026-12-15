import { Pool, type PoolClient, type QueryResultRow } from 'pg';

export class StorageError extends Error {
  readonly code?: string;
  constructor(cause: unknown) {
    super('Database request failed', { cause });
    this.name = 'StorageError';
    this.code = (cause as { code?: string })?.code;
  }
}

export interface Queries {
  query<Row extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]):
    Promise<{ rows: Row[]; rowCount: number }>;
}

const migrations = [{ version: 1, sql: `
  CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL
  );
  CREATE TABLE sessions (
    hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires BIGINT NOT NULL
  );
  CREATE TABLE devices (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, last_seen BIGINT
  );
  CREATE TABLE pairings (
    hash TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, device_id TEXT NOT NULL,
    name TEXT NOT NULL, expires BIGINT NOT NULL
  );
  CREATE INDEX sessions_user_id ON sessions(user_id);
  CREATE INDEX sessions_expires ON sessions(expires);
  CREATE INDEX devices_user_id ON devices(user_id);
  CREATE INDEX pairings_expires ON pairings(expires);
` }];

function queries(client: Pick<Pool, 'query'> | PoolClient): Queries {
  return {
    async query<Row extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]) {
      try {
        const result = await client.query<Row>(sql, values);
        const last = Array.isArray(result) ? result.at(-1) : result;
        return { rows: last?.rows ?? [], rowCount: last?.rowCount ?? 0 };
      } catch (error) { throw new StorageError(error); }
    },
  };
}

export function openPostgresStore(databaseUrl: string, options: { schema?: string; max?: number } = {}) {
  let url: URL;
  try { url = new URL(databaseUrl); } catch { throw new Error('DATABASE_URL must be a PostgreSQL connection URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL must be a PostgreSQL connection URL');
  const schema = options.schema ?? 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('DATABASE_SCHEMA must be a lowercase PostgreSQL identifier');
  const max = options.max ?? 5;
  if (!Number.isInteger(max) || max < 1 || max > 50) throw new Error('DATABASE_POOL_MAX must be an integer from 1 to 50');
  // Use a named schema without relying on a connection event handler racing its first query.
  if (url.searchParams.has('options')) throw new Error('Use DATABASE_SCHEMA instead of connection URL options');
  if (schema !== 'public') url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new Pool({ connectionString: url.toString(), max,
    connectionTimeoutMillis: 5000, idleTimeoutMillis: 30_000,
    query_timeout: 10_000, statement_timeout: 10_000, application_name: 'remote-code' });
  pool.on('error', () => console.error('An idle PostgreSQL connection failed; the pool will replace it.'));
  const query = queries(pool).query;
  let closing: Promise<void> | undefined;

  async function transaction<T>(work: (db: Queries) => Promise<T>): Promise<T> {
    let client: PoolClient;
    try { client = await pool.connect(); } catch (error) { throw new StorageError(error); }
    const db = queries(client);
    let discard = false;
    try {
      await db.query('BEGIN');
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      try { await db.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally { client.release(discard); }
  }

  async function migrate() {
    await transaction(async db => {
      // Starting two server processes together must not apply the same migration twice.
      await db.query("SELECT pg_advisory_xact_lock(hashtext('remote-code-migrations'), hashtext($1))", [schema]);
      if (schema !== 'public') await db.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)');
      const { rows } = await db.query<{ version: number }>('SELECT version FROM schema_migrations');
      if (rows.some(row => row.version > migrations.at(-1)!.version)) throw new Error('The database schema is newer than this server');
      for (const migration of migrations) {
        if (rows.some(row => row.version === migration.version)) continue;
        await db.query(migration.sql);
        await db.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
      }
    });
  }

  return { query, transaction, migrate, close: () => closing ??= pool.end() };
}

export type PostgresStore = ReturnType<typeof openPostgresStore>;
