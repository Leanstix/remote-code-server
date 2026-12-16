import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';

type Fixture = Awaited<ReturnType<typeof relayFixture>>;
const source = (id: string, interactive = true) => ({ id, name: `Session ${id}`, kind: 'terminal', interactive });
async function share(f: Fixture, token: string, instance: string | undefined, ...ids: string[]) {
  const agent = await f.peer();
  agent.send({ type: 'auth', role: 'agent', token, instance });
  await agent.next('ready');
  agent.send({ type: 'sources', sources: ids.map(id => source(id)) });
  return agent;
}
async function using(run: (f: Fixture) => Promise<void>) {
  const f = await relayFixture();
  try { await run(f); } finally { await f.close(); }
}

test('MULTI-SHARE two sessions from one workstation stay connected and are listed together', () => using(async f => {
  const device = await f.device();
  const first = await share(f, device.token, 'process-a', 'one');
  const second = await share(f, device.token, 'process-b', 'two');
  const client = await f.peer('client', f.account.token);
  const { sources } = await client.next('sources', m => m.sources.length === 2);
  assert.deepEqual(sources.map((item: any) => [item.deviceId, item.id]).sort(), [[device.id, 'one'], [device.id, 'two']]);
  assert.equal(first.socket.readyState, 1);
  assert.equal(second.socket.readyState, 1);
}));

test('MULTI-SHARE screens and input reach only the selected session', () => using(async f => {
  const device = await f.device();
  const first = await share(f, device.token, 'process-a', 'one');
  const second = await share(f, device.token, 'process-b', 'two');
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 2);
  first.send({ type: 'screen', sourceId: 'one', text: 'first output' });
  second.send({ type: 'screen', sourceId: 'two', text: 'second output' });
  for (const [agent, other, id, text] of [[second, first, 'two', 'second output'], [first, second, 'one', 'first output']] as const) {
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: id });
    await client.next('subscribed', m => m.sourceId === id);
    await client.next('screen', m => m.sourceId === id && m.text === text);
    client.send({ type: 'input', requestId: `to-${id}`, text: 'continue', enter: true });
    const input = await agent.next('input');
    assert.equal(input.sourceId, id);
    agent.send({ type: 'result', requestId: input.requestId, ok: true });
    assert.equal((await client.next('result')).requestId, `to-${id}`);
    assert.equal(other.messages.some(m => m.type === 'input'), false);
  }
}));

test('MULTI-SHARE stopping one session leaves the watched session live', () => using(async f => {
  const device = await f.device();
  const first = await share(f, device.token, 'process-a', 'one');
  const second = await share(f, device.token, 'process-b', 'two');
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 2);
  client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'two' });
  await client.next('subscribed');
  // The first list may have held one session only, while the second was still on its way.
  client.messages.length = 0;
  first.socket.close();
  assert.deepEqual((await client.next('sources', m => m.sources.length === 1)).sources[0].id, 'two');
  second.send({ type: 'screen', sourceId: 'two', text: 'still here' });
  await client.next('screen', m => m.text === 'still here');
  assert.equal(client.messages.some(m => m.type === 'source.closed'), false);
}));

test('MULTI-SHARE a reconnecting process replaces only its own stale connection', () => using(async f => {
  const device = await f.device();
  const stale = await share(f, device.token, 'process-a', 'one');
  const other = await share(f, device.token, 'process-b', 'two');
  const fresh = await share(f, device.token, 'process-a', 'one');
  const [code, reason] = await stale.closed;
  assert.equal(code, 1008); assert.equal(String(reason), 'Workstation reconnected');
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 2);
  assert.equal(other.socket.readyState, 1);
  assert.equal(fresh.socket.readyState, 1);
}));

test('MULTI-SHARE agents without an instance keep the previous replacement behavior', () => using(async f => {
  const device = await f.device();
  const legacy = await share(f, device.token, undefined, 'one');
  const current = await share(f, device.token, 'process-b', 'two');
  await share(f, device.token, undefined, 'three');
  assert.equal((await legacy.closed)[0], 1008);
  assert.equal(current.socket.readyState, 1);
}));

test('MULTI-SHARE a session cannot take over an ID another process already shares', () => using(async f => {
  const device = await f.device();
  const owner = await share(f, device.token, 'process-a', 'one');
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 1);
  const duplicate = await share(f, device.token, 'process-b', 'one');
  assert.equal((await duplicate.closed)[0], 1008);
  assert.equal(owner.socket.readyState, 1);
}));

test('MULTI-SHARE different workstations may use the same source ID', () => using(async f => {
  const [a, b] = [await f.device(), await f.device()];
  await share(f, a.token, 'process', 'same');
  await share(f, b.token, 'process', 'same');
  const client = await f.peer('client', f.account.token);
  const { sources } = await client.next('sources', m => m.sources.length === 2);
  assert.deepEqual(new Set(sources.map((item: any) => item.deviceId)), new Set([a.id, b.id]));
}));

test('MULTI-SHARE sharing processes are capped and an existing process can still reconnect', () => using(async f => {
  const device = await f.device();
  const agents = [];
  for (let index = 0; index < 16; index++) agents.push(await share(f, device.token, `process-${index}`, `source-${index}`));
  const extra = await f.peer();
  extra.send({ type: 'auth', role: 'agent', token: device.token, instance: 'process-16' });
  const [code, reason] = await extra.closed;
  assert.equal(code, 1008); assert.match(String(reason), /Too many/);
  const again = await share(f, device.token, 'process-3', 'source-3');
  await agents[3].closed;
  assert.equal(again.socket.readyState, 1);
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 16);
}));

test('MULTI-SHARE revoking the workstation disconnects every session it shares', () => using(async f => {
  const device = await f.device();
  const agents = [await share(f, device.token, 'a', 'one'), await share(f, device.token, 'b', 'two')];
  const client = await f.peer('client', f.account.token);
  await client.next('sources', m => m.sources.length === 2);
  await f.app.inject({ method: 'DELETE', url: `/v1/devices/${device.id}`, headers: { authorization: `Bearer ${f.account.token}` } });
  for (const agent of agents) assert.equal((await agent.closed)[0], 1008);
  await client.next('sources', m => m.sources.length === 0);
}));

for (const instance of ['', 'x'.repeat(101), 7]) {
  test(`MULTI-SHARE rejects malformed instance ${JSON.stringify(instance).slice(0, 12)}`, () => using(async f => {
    const device = await f.device();
    const agent = await f.peer();
    agent.send({ type: 'auth', role: 'agent', token: device.token, instance });
    assert.equal((await agent.closed)[0], 1008);
  }));
}
