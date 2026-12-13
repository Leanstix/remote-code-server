import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';

const shared = { id: 'window', name: 'Editor', kind: 'window', interactive: true, keepUnlocked: false };
async function using(source: object, run: (f: { agent: any; client: any; other: any }) => Promise<void>) {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const agent = await f.peer('agent', device.token), client = await f.peer('client', f.account.token), other = await f.peer('client', f.foreign.token);
    agent.send({ type: 'sources', sources: [source] });
    await client.next('sources', message => message.sources.length === 1);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'window' }); await client.next('subscribed');
    await run({ agent, client, other });
  } finally { await f.close(); }
}

test('UNLOCKED the choice reaches the workstation and its new state reaches the owner only', () => using(shared, async ({ agent, client, other }) => {
  client.send({ type: 'keepUnlocked', requestId: 'switch', on: true });
  const request = await agent.next('keepUnlocked');
  assert.deepEqual([request.on, request.sourceId], [true, 'window']);
  agent.send({ type: 'sources', sources: [{ ...shared, keepUnlocked: true }] });
  agent.send({ type: 'result', requestId: request.requestId, ok: true });
  const { sources } = await client.next('sources', (message: any) => message.sources[0]?.keepUnlocked === true);
  assert.equal(sources.length, 1);
  assert.deepEqual(await client.next('result'), { type: 'result', requestId: 'switch', ok: true });
  assert.equal(other.messages.some((message: any) => message.sources?.length), false);
  client.send({ type: 'key', requestId: 'key', key: 'Enter' });
  await agent.next('key');
}));

for (const [name, source, message] of [
  ['a view-only window', { ...shared, interactive: false }, { on: true }],
  ['a window that does not offer it', { ...shared, keepUnlocked: undefined }, { on: true }],
  ['a value that is not a choice', shared, { on: 'yes' }],
  ['a missing value', shared, {}],
] as const) {
  test(`UNLOCKED is refused for ${name}`, () => using(source, async ({ agent, client }) => {
    client.send({ type: 'keepUnlocked', requestId: 'switch', ...message });
    assert.equal((await client.closed)[0], 1008);
    assert.equal(agent.messages.some((received: any) => received.type === 'keepUnlocked'), false);
  }));
}
