import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { relayFixture } from './support/relay.js';

type Fixture = Awaited<ReturnType<typeof relayFixture>>;
async function using(run: (f: Fixture) => Promise<void>) {
  const f = await relayFixture();
  try { await run(f); } finally { await f.close(); }
}
async function share(f: Fixture) {
  const device = await f.device();
  const agent = await f.peer('agent', device.token);
  agent.send({ type: 'sources', sources: [{ id: 'pane', name: 'Assistant', kind: 'terminal', interactive: true }] });
  return { device, agent };
}

test('LIMIT-TYPING live typing well past 100 messages is delivered without disconnecting either side', () => using(async f => {
  const { device, agent } = await share(f);
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 1);
  client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'pane' });
  await client.next('subscribed');
  for (let index = 0; index < 190; index++) {
    client.send({ type: 'input', requestId: `r${index}`, text: 'x', enter: false });
    const input = await agent.next('input');
    agent.send({ type: 'result', requestId: input.requestId, ok: true });
    assert.equal((await client.next('result', m => m.requestId === `r${index}`)).ok, true);
  }
  assert.deepEqual([agent.socket.readyState, client.socket.readyState], [1, 1]);
}));

for (const [name, message, allowed] of [['pictures and screens', { type: 'screen', sourceId: 'pane', text: 'x' }, 98], ['messages', { type: 'ping' }, 398]] as const) {
  test(`LIMIT-FLOOD more ${name} than allowed close the connection`, () => using(async f => {
    const { agent } = await share(f);
    for (let index = 0; index < allowed; index++) agent.send(message);
    await setTimeout(200);
    assert.equal(agent.socket.readyState, 1);
    agent.send(message);
    assert.equal((await agent.closed)[0], 1008);
  }));
}
