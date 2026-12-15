import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';

const source = { id: 'pane', name: 'Terminal', kind: 'terminal', interactive: true };

test('CLOSED-SELECT choosing a source that just closed keeps the client connected and usable', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const agent = await f.peer('agent', device.token);
    const client = await f.peer('client', f.account.token);
    // Consume the initial list so the withdrawal barrier cannot match that older empty snapshot.
    await client.next('sources', m => m.sources.length === 0);
    agent.send({ type: 'sources', sources: [source] });
    await client.next('sources', m => m.sources.length === 1);
    agent.send({ type: 'sources', sources: [] });
    await client.next('sources', m => m.sources.length === 0);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'pane' });
    await client.next('source.closed');
    assert.equal(client.messages.some(m => m.type === 'subscribed'), false);
    agent.send({ type: 'sources', sources: [source] });
    await client.next('sources', m => m.sources.length === 1);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'pane' });
    await client.next('subscribed');
    assert.equal(client.socket.readyState, 1);
  } finally { await f.close(); }
});

test('CLOSED-PRIVACY foreign and nonexistent sources receive identical answers', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const agent = await f.peer('agent', device.token);
    agent.send({ type: 'sources', sources: [source] });
    const stranger = await f.peer('client', f.foreign.token);
    const answers = [];
    for (const [deviceId, sourceId] of [[device.id, 'pane'], [device.id, 'missing'], ['missing', 'pane']]) {
      stranger.send({ type: 'subscribe', deviceId, sourceId });
      answers.push(await stranger.next('source.closed'));
    }
    assert.deepEqual(answers, [{ type: 'source.closed' }, { type: 'source.closed' }, { type: 'source.closed' }]);
  } finally { await f.close(); }
});

for (const message of [
  { type: 'input', text: 'answer', enter: true }, { type: 'key', key: 'Enter' },
  { type: 'pointer', frameId: 1, x: 0.5, y: 0.5, button: 'left' },
  { type: 'scroll', frameId: 1, x: 0.5, y: 0.5, deltaY: 1 },
  { type: 'drag', frameId: 1, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
]) {
  test(`CLOSED-INPUT ${message.type} without an available source is refused and never delivered later`, async () => {
    const f = await relayFixture();
    try {
      const device = await f.device();
      const agent = await f.peer('agent', device.token);
      const client = await f.peer('client', f.account.token);
      client.send({ ...message, requestId: 'early' });
      const result = await client.next('result');
      assert.deepEqual([result.requestId, result.ok], ['early', false]);
      agent.send({ type: 'sources', sources: [source] });
      await client.next('sources', m => m.sources.length === 1);
      assert.equal(agent.messages.some(m => m.type === message.type), false);
    } finally { await f.close(); }
  });
}

test('CLOSED-SWITCH a failed selection also ends the previous subscription', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const agent = await f.peer('agent', device.token);
    const client = await f.peer('client', f.account.token);
    agent.send({ type: 'sources', sources: [source] });
    await client.next('sources', m => m.sources.length === 1);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'pane' });
    await client.next('screen');
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'gone' });
    await client.next('source.closed');
    agent.send({ type: 'screen', sourceId: 'pane', text: 'no longer selected' });
    agent.send({ type: 'sources', sources: [{ ...source, name: 'barrier' }] });
    await client.next('sources', m => m.sources[0]?.name === 'barrier');
    assert.equal(client.messages.some(m => m.type === 'screen'), false);
  } finally { await f.close(); }
});
