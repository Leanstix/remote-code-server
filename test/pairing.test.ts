import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';

test('pairing needs account approval and exposes devices only to their owner', async () => {
  const app = createApp();
  try {
    const register = async (email: string) => (await app.inject({ method: 'POST', url: '/v1/auth/register',
      payload: { email, password: 'a secure test password' } })).json();
    const alice = await register('alice@example.com');
    const bob = await register('bob@example.com');
    const headers = { authorization: `Bearer ${alice.token}` };
    const pairing = (await app.inject({ method: 'POST', url: '/v1/pairings', payload: { name: 'Office' } })).json();
    const status = () => app.inject({ method: 'POST', url: '/v1/pairings/status',
      payload: { pairingToken: pairing.pairingToken } });
    assert.equal((await status()).json().status, 'pending');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/pairings/approve',
      payload: { code: pairing.code } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/pairings/approve', headers,
      payload: { code: pairing.code } })).statusCode, 200);
    assert.equal((await status()).json().status, 'approved');
    assert.equal((await app.inject({ url: '/v1/devices', headers })).json().devices.length, 1);
    assert.deepEqual((await app.inject({ url: '/v1/devices',
      headers: { authorization: `Bearer ${bob.token}` } })).json().devices, []);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/pairings/approve', headers,
      payload: { code: pairing.code } })).statusCode, 404);
  } finally { await app.close(); }
});
