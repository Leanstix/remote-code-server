import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readSettings } from '../src/settings.js';
import { openTestStore, testDatabase } from './support/database.js';

const example = 'postgresql://test@127.0.0.1/remote_code';
const settings = (env: Record<string, string | undefined> = {}) => readSettings({ DATABASE_URL: example, ...env });

test('SETTINGS requires PostgreSQL and defaults to a loopback listener and a bounded pool', () => {
  for (const env of [{}, { HOST: '', PORT: ' ', DATABASE_SCHEMA: '', DATABASE_POOL_MAX: '', ALLOWED_ORIGINS: '' }]) {
    assert.deepEqual(settings(env), { host: '127.0.0.1', port: 3001,
      databaseUrl: example, databaseSchema: 'public', databasePoolMax: 5, allowedOrigins: [], trustProxy: false });
  }
  for (const DATABASE_URL of [undefined, '', '  ']) assert.throws(() => readSettings({ DATABASE_URL }), /DATABASE_URL is required/);
  for (const DATABASE_URL of ['file.db', 'sqlite:local', 'https://secret-password@host/db', 'postgresql://host/']) {
    assert.throws(() => readSettings({ DATABASE_URL }), error => {
      assert.match((error as Error).message, /DATABASE_URL must be/);
      assert.doesNotMatch((error as Error).message, /secret-password/);
      return true;
    });
  }
});

test('SETTINGS reads explicit PostgreSQL values and ignores blank origins', () => {
  assert.deepEqual(settings({ HOST: '0.0.0.0', PORT: '8080', DATABASE_SCHEMA: 'remote_code', DATABASE_POOL_MAX: '3',
    ALLOWED_ORIGINS: ' https://a.example, ,https://b.example ' }), { host: '0.0.0.0', port: 8080,
    databaseUrl: example, databaseSchema: 'remote_code', databasePoolMax: 3,
    allowedOrigins: ['https://a.example', 'https://b.example'], trustProxy: false });
});
for (const DATABASE_POOL_MAX of ['0', '-1', '51', '1.5', 'abc']) test(`SETTINGS rejects pool size ${DATABASE_POOL_MAX}`, () => {
  assert.throws(() => settings({ DATABASE_POOL_MAX }), /DATABASE_POOL_MAX must be/);
});
for (const DATABASE_SCHEMA of ['Public', 'public; DROP TABLE users', 'a'.repeat(64)]) test(`SETTINGS rejects schema ${DATABASE_SCHEMA}`, () => {
  assert.throws(() => settings({ DATABASE_SCHEMA }), /DATABASE_SCHEMA must be/);
});
for (const port of ['abc', '-1', '65536', '80.5', 'NaN']) test(`SETTINGS rejects port ${port}`, () => {
  assert.throws(() => settings({ PORT: port }), /PORT must be/);
});
for (const port of ['0', '65535']) test(`SETTINGS accepts boundary port ${port}`, () => {
  assert.equal(settings({ PORT: port }).port, Number(port));
});
for (const [value, expected] of [['loopback', ['loopback']], ['10.0.0.0/8, ::1', ['10.0.0.0/8', '::1']]] as const) test(`SETTINGS accepts trusted proxy ${value}`, () => {
  assert.deepEqual(settings({ TRUST_PROXY: value }).trustProxy, expected);
});
for (const value of ['true', '1', 'proxy.example', '10.0.0.0/33', '10.0.0.0/8/1', '::1/129', '-1']) test(`SETTINGS rejects ambiguous trusted proxy ${value}`, () => {
  assert.throws(() => settings({ TRUST_PROXY: value }), /TRUST_PROXY must be/);
});

async function start(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const exited = once(child, 'exit');
  const listening = new Promise<string>(resolve => child.stdout.on('data', chunk => {
    output += chunk;
    const origin = output.match(/listening at (\S+)/)?.[1];
    if (origin) resolve(origin);
  }));
  child.stderr.on('data', chunk => { output += chunk; });
  return { child, exited, listening, get output() { return output; } };
}

test('STARTUP migrates PostgreSQL, serves requests, and closes the pool on SIGTERM', { timeout: 20_000 }, async t => {
  const options = testDatabase(t);
  const server = await start({ DATABASE_SCHEMA: options.databaseSchema, PORT: '0', HOST: '127.0.0.1' });
  try {
    const origin = await Promise.race([server.listening, server.exited.then(() => { throw new Error(server.output); })]);
    assert.equal((await fetch(origin + '/health')).status, 200);
    const db = await openTestStore(options);
    try { assert.deepEqual((await db.query('SELECT version FROM schema_migrations')).rows, [{ version: 1 }]); }
    finally { await db.close(); }
    server.child.kill('SIGTERM');
    const [code, signal] = await server.exited;
    if (process.platform !== 'win32') assert.deepEqual([code, signal], [0, null]);
  } finally { server.child.kill('SIGKILL'); }
});

test('STARTUP reports invalid configuration without a stack trace', { timeout: 20_000 }, async () => {
  const server = await start({ PORT: 'invalid' });
  assert.equal((await server.exited)[0], 1);
  assert.match(server.output, /could not start\. PORT must be/);
  assert.doesNotMatch(server.output, /at .*\.ts:/);
});

test('STARTUP a port already in use releases its database pool and exits', { timeout: 20_000 }, async t => {
  const options = testDatabase(t);
  const first = await start({ DATABASE_SCHEMA: options.databaseSchema, PORT: '0', HOST: '127.0.0.1' });
  try {
    const origin = await Promise.race([first.listening, first.exited.then(() => { throw new Error(first.output); })]);
    const second = await start({ DATABASE_SCHEMA: options.databaseSchema, PORT: new URL(origin).port, HOST: '127.0.0.1' });
    assert.equal((await second.exited)[0], 1);
    assert.match(second.output, /could not start\..*(EADDRINUSE|in use)/);
  } finally { first.child.kill('SIGTERM'); await first.exited; }
});

test('STARTUP an unreachable PostgreSQL server exits without exposing credentials', { timeout: 20_000 }, async () => {
  const server = await start({ DATABASE_URL: 'postgresql://postgres:private-password@127.0.0.1:1/missing', PORT: '0' });
  assert.equal((await server.exited)[0], 1);
  assert.match(server.output, /could not start\./);
  assert.doesNotMatch(server.output, /private-password|at .*\.ts:/);
});
