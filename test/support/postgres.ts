import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { Pool } from 'pg';

export function databaseOptions() {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL database before running tests');
  return { databaseUrl, databaseSchema: 'rc_test_' + randomUUID().replaceAll('-', '') };
}

export async function dropDatabase(options: ReturnType<typeof databaseOptions>) {
  const pool = new Pool({ connectionString: options.databaseUrl, max: 1, connectionTimeoutMillis: 5000 });
  try { await pool.query(`DROP SCHEMA IF EXISTS "${options.databaseSchema}" CASCADE`); }
  finally { await pool.end(); }
}

export function testDatabase(t: TestContext) {
  const options = databaseOptions();
  t.after(() => dropDatabase(options));
  return options;
}
