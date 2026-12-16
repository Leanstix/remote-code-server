import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';

for (const role of ['client', 'agent'] as const) {
  test(`HEARTBEAT ${role} pings are answered only to the sender`, async () => {
    const f = await relayFixture();
    try {
      const token = role === 'agent' ? (await f.device()).token : f.account.token;
      const peer = await f.peer(role, token);
      const bystander = await f.peer('client', f.account.token);
      for (let index = 0; index < 3; index++) { peer.send({ type: 'ping' }); assert.deepEqual(await peer.next('pong'), { type: 'pong' }); }
      assert.equal(bystander.messages.some(m => m.type === 'pong'), false);
    } finally { await f.close(); }
  });
}

test('HEARTBEAT support is advertised after authentication', async () => {
  const f = await relayFixture();
  try {
    const peer = await f.peer();
    peer.send({ type: 'auth', role: 'client', token: f.account.token });
    assert.deepEqual(await peer.next('ready'), { type: 'ready', protocolVersion: 1, heartbeat: true, inputInterval: 50, features: ['devices', 'preview', 'respond', 'compressed', 'changes'] });
  } finally { await f.close(); }
});

test('HEARTBEAT unauthenticated pings are rejected', async () => {
  const f = await relayFixture();
  try {
    const peer = await f.peer();
    peer.send({ type: 'ping' });
    assert.equal((await peer.closed)[0], 1008);
  } finally { await f.close(); }
});

test('HEARTBEAT a signed-out session is closed instead of answered', async () => {
  const f = await relayFixture();
  try {
    const peer = await f.peer('client', f.account.token);
    await f.post('auth/logout', {}, f.account.token);
    peer.send({ type: 'ping' });
    assert.equal((await peer.closed)[0], 1008);
    assert.equal(peer.messages.some(m => m.type === 'pong'), false);
  } finally { await f.close(); }
});

test('HEARTBEAT pings count toward the message limit', async () => {
  const f = await relayFixture();
  try {
    const peer = await f.peer('client', f.account.token);
    for (let index = 0; index < 400; index++) peer.send({ type: 'ping' });
    assert.equal((await peer.closed)[0], 1008);
  } finally { await f.close(); }
});
