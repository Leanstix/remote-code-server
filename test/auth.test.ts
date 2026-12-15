import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';

test('register, reject duplicate and wrong password, sign in, revoke session', async () => {
  const app = createApp();
  const payload = { email: 'Dev@example.com', password: 'a long example password' };
  try {
    const registered = await app.inject({ method: 'POST', url: '/v1/auth/register', payload });
    assert.equal(registered.statusCode, 201, registered.body);
    const headers = { authorization: `Bearer ${registered.json().token}` };
    assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/register', payload })).statusCode, 409);
    assert.equal((await app.inject('/v1/me')).statusCode, 401);
    assert.equal((await app.inject({ url: '/v1/me', headers })).json().user.email, 'dev@example.com');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/login',
      payload: { ...payload, password: 'incorrect password' } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/login', payload })).statusCode, 200);
    await app.inject({ method: 'POST', url: '/v1/auth/logout', headers });
    assert.equal((await app.inject({ url: '/v1/me', headers })).statusCode, 401);
  } finally {
    await app.close();
  }
});
