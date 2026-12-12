import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { openStore } from '../src/store.js';

test('HTTP-ERROR storage failures are logged without exposing database details or request secrets', async t => {
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...values: unknown[]) => { logged.push(values); });
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-errors-'));
  const databasePath = join(directory, 'state.sqlite');
  const app = createApp({ databasePath });
  try {
    await app.ready();
    const db = openStore(databasePath);
    db.exec('DROP TABLE sessions');
    db.close();
    const response = await app.inject({ url: '/v1/me?private=query-value', headers: { authorization: 'Bearer private-token' } });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.json(), { statusCode: 500, error: 'Internal Server Error', message: 'The server could not complete the request. Try again.' });
    assert.equal(logged.length, 1);
    assert.equal(logged[0][0], 'GET /v1/me failed:');
    assert.match(String(logged[0][1]), /sessions/);
    assert.doesNotMatch(logged.flat().map(String).join(' '), /private-token|query-value/);
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('HTTP-ERROR client mistakes keep their specific status and message', async () => {
  const app = createApp();
  try {
    const malformed = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: '{broken' });
    assert.equal(malformed.statusCode, 400);
    const unsupported = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'text/xml' }, payload: '<a/>' });
    assert.equal(unsupported.statusCode, 415);
    const signedOut = await app.inject('/v1/me');
    assert.equal(signedOut.statusCode, 401);
    assert.equal(signedOut.json().message, 'Sign in to continue');
    assert.equal((await app.inject('/v1/missing')).statusCode, 404);
  } finally { await app.close(); }
});
