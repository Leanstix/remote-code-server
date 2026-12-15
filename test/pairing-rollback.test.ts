import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';
import { openTestStore, testDatabase } from './support/database.js';

test('PAIR-ROLLBACK a failed approval leaves the code usable once storage recovers', async t => {
  t.mock.method(console, 'error', () => {});
  const options = testDatabase(t);
  const app = createApp(options);
  const post = (path: string, payload: object, token?: string) => app.inject({ method: 'POST', url: '/v1/' + path, payload,
    headers: token ? { authorization: `Bearer ${token}` } : {} });
  try {
    const { token } = (await post('auth/register', { email: 'owner@example.com', password: 'operational test password' })).json();
    const pairing = (await post('pairings', { name: 'Office' })).json();
    const db = await openTestStore(options);
    await db.query("CREATE FUNCTION refuse_device() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$; CREATE TRIGGER refuse BEFORE INSERT ON devices FOR EACH ROW EXECUTE FUNCTION refuse_device()");
    const failed = await post('pairings/approve', { code: pairing.code }, token);
    assert.equal(failed.statusCode, 500);
    assert.doesNotMatch(failed.body, /disk full/);
    assert.equal((await post('pairings/status', { pairingToken: pairing.pairingToken })).json().status, 'pending');
    await db.query('DROP TRIGGER refuse ON devices');
    await db.close();
    assert.equal((await post('pairings/approve', { code: pairing.code }, token)).statusCode, 200);
    assert.equal((await post('pairings/status', { pairingToken: pairing.pairingToken })).json().status, 'approved');
  } finally { await app.close(); }
});
