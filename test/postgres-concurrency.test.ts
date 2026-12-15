import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, openTestStore, testDatabase } from './support/database.js';
import { relayFixture } from './support/relay.js';

const credentials = { email: 'owner@example.com', password: 'operational test password' };

test('PG-REGISTER competing registrations produce one account and a stable duplicate response', async () => {
  const app = createApp();
  try {
    const responses = await Promise.all(Array.from({ length: 4 }, () => app.inject({
      method: 'POST', url: '/v1/auth/register', payload: credentials,
    })));
    assert.deepEqual(responses.map(response => response.statusCode).sort(), [201, 409, 409, 409]);
    const session = responses.find(response => response.statusCode === 201)!.json();
    assert.equal((await app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${session.token}` } })).statusCode, 200);
  } finally { await app.close(); }
});

test('PG-REGISTER a failed session insert rolls back the new account and permits retry', async t => {
  t.mock.method(console, 'error', () => {});
  const options = testDatabase(t);
  const app = createApp(options);
  const db = await openTestStore(options);
  try {
    await db.query('ALTER TABLE sessions ADD CONSTRAINT refuse_session CHECK (false)');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/register', payload: credentials })).statusCode, 500);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM users')).rows[0].count, 0);
    await db.query('ALTER TABLE sessions DROP CONSTRAINT refuse_session');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/register', payload: credentials })).statusCode, 201);
  } finally { await app.close(); await db.close(); }
});

test('PG-RELAY pipelined authentication, publication and input retain their wire order', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const client = await f.peer('client', f.account.token);
    const agent = await f.peer();
    agent.send({ type: 'auth', role: 'agent', token: device.token });
    agent.send({ type: 'sources', sources: [{ id: 'terminal', name: 'Shell', kind: 'terminal', interactive: true }] });
    agent.send({ type: 'screen', sourceId: 'terminal', text: 'first screen' });
    await agent.next('ready');
    await client.next('sources', message => message.sources.length === 1);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'terminal' });
    await client.next('screen', message => message.text === 'first screen');
    for (let i = 0; i < 12; i++) client.send({ type: 'input', requestId: `input-${i}`, text: String(i), enter: false });
    const received = [];
    for (let i = 0; i < 12; i++) received.push((await agent.next('input')).text);
    assert.deepEqual(received, Array.from({ length: 12 }, (_, i) => String(i)));
  } finally { await f.close(); }
});
