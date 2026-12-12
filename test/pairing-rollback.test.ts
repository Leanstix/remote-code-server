import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { openStore } from '../src/store.js';

test('PAIR-ROLLBACK a failed approval leaves the code usable once storage recovers', async t => {
  t.mock.method(console, 'error', () => {});
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-rollback-'));
  const databasePath = join(directory, 'state.sqlite');
  const app = createApp({ databasePath });
  const post = (path: string, payload: object, token?: string) => app.inject({ method: 'POST', url: '/v1/' + path, payload,
    headers: token ? { authorization: `Bearer ${token}` } : {} });
  try {
    const { token } = (await post('auth/register', { email: 'owner@example.com', password: 'operational test password' })).json();
    const pairing = (await post('pairings', { name: 'Office' })).json();
    const db = openStore(databasePath);
    db.exec("CREATE TRIGGER refuse BEFORE INSERT ON devices BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const failed = await post('pairings/approve', { code: pairing.code }, token);
    assert.equal(failed.statusCode, 500);
    assert.doesNotMatch(failed.body, /disk full/);
    assert.equal((await post('pairings/status', { pairingToken: pairing.pairingToken })).json().status, 'pending');
    db.exec('DROP TRIGGER refuse');
    db.close();
    assert.equal((await post('pairings/approve', { code: pairing.code }, token)).statusCode, 200);
    assert.equal((await post('pairings/status', { pairingToken: pairing.pairingToken })).json().status, 'approved');
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});
