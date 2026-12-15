import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPostgresStore, StorageError } from '../src/postgres.js';
import { testDatabase } from './support/postgres.js';

test('PG-MIGRATE simultaneous startup applies migrations once and retains data', async t => {
  const options = testDatabase(t);
  const first = openPostgresStore(options.databaseUrl, { schema: options.databaseSchema });
  const second = openPostgresStore(options.databaseUrl, { schema: options.databaseSchema });
  try {
    await Promise.all([first.migrate(), second.migrate()]);
    await first.query('INSERT INTO users (id,email,password) VALUES ($1,$2,$3)', ['owner', 'owner@example.com', 'hash']);
    await first.migrate();
    assert.equal((await second.query('SELECT count(*)::int AS count FROM users')).rows[0].count, 1);
    assert.deepEqual((await second.query('SELECT version FROM schema_migrations')).rows, [{ version: 1 }]);
  } finally { await Promise.all([first.close(), second.close()]); }
});

test('PG-TRANSACTION rolls back every write and releases failed transactions for reuse', async t => {
  const options = testDatabase(t);
  const db = openPostgresStore(options.databaseUrl, { schema: options.databaseSchema, max: 1 });
  try {
    await db.migrate();
    await assert.rejects(db.transaction(async connection => {
      await connection.query('INSERT INTO users VALUES ($1,$2,$3)', ['owner', 'owner@example.com', 'hash']);
      await connection.query('INSERT INTO sessions VALUES ($1,$2,$3)', ['session', 'missing-user', Date.now()]);
    }), error => error instanceof StorageError && error.code === '23503');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM users')).rows[0].count, 0);
    await db.transaction(async connection => {
      await connection.query('INSERT INTO users VALUES ($1,$2,$3)', ['owner', 'owner@example.com', 'hash']);
    });
    assert.equal((await db.query('SELECT id FROM users')).rows[0].id, 'owner');
  } finally { await db.close(); }
});

test('PG-QUERY bound values cannot alter SQL and PostgreSQL failures retain their classification', async t => {
  const options = testDatabase(t);
  const db = openPostgresStore(options.databaseUrl, { schema: options.databaseSchema });
  try {
    await db.migrate();
    const value = "x'); DROP TABLE users; --";
    await db.query('INSERT INTO users VALUES ($1,$2,$3)', ['owner', value, 'hash']);
    assert.equal((await db.query('SELECT email FROM users')).rows[0].email, value);
    await assert.rejects(db.query('SELECT * FROM missing_table'), error => error instanceof StorageError && error.code === '42P01');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM users')).rows[0].count, 1);
  } finally { await db.close(); }
});
