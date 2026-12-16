import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { apply, changes } from '../src/changes.js';
import { relayFixture } from './support/relay.js';

const chat = { id: 'chat', name: 'Claude Code · task', kind: 'chat', interactive: true, dictation: 100 };
const talk = (from: number, to: number) => ({ type: 'screen', sourceId: 'chat', text: '', messages: Array.from({ length: to - from }, (_, at) => ({ who: 'assistant', text: `Message ${from + at}. ` + 'It has “quotes”, \n lines and 🙂. '.repeat(10) })) });

test('CHANGES rebuild the next text exactly and stay small when a long one moves on', () => {
  const before = JSON.stringify(talk(0, 200)), after = JSON.stringify(talk(1, 201)), steps = changes(before, after);
  assert.equal(apply(before, JSON.parse(JSON.stringify(steps))), after); assert.ok(JSON.stringify(steps).length < after.length / 50, String(JSON.stringify(steps).length));
  const words = 'alpha beta gamma 🙂 delta '.split(''); let text = 'x'.repeat(100);
  for (let i = 0; i < 300; i++) {
    const at = Math.floor(Math.random() * text.length), next = text.slice(0, at) + words.slice(i % 9).join('').repeat(i % 5) + text.slice(at + i % 40);
    assert.equal(apply(text, JSON.parse(JSON.stringify(changes(text, next)))), next); text = next;
  }
  assert.deepEqual(changes('', 'new'), ['new']); assert.equal(apply('a'.repeat(50), changes('a'.repeat(50), '')), '');
  assert.throws(() => apply('short', [[2, 10]])); assert.throws(() => apply(undefined, ['a'])); assert.throws(() => apply('x'.repeat(1000), Array(2000).fill([0, 1000])), /long/);
});

async function shared() {
  const f = await relayFixture(), device = await f.device(), instance = randomUUID();
  const connect = async () => { const peer = await f.peer(); peer.send({ type: 'auth', role: 'agent', token: device.token, instance }); await peer.next('ready'); return peer; };
  const agent = await connect(), client = await f.peer('client', f.account.token);
  agent.send({ type: 'sources', sources: [chat] }); await client.next('sources', m => m.sources.length === 1);
  const open = (peer: typeof client, more = {}) => peer.send({ type: 'subscribe', deviceId: device.id, sourceId: 'chat', ...more });
  return { f, device, connect, agent, client, open };
}

test('WEAK an agent sends compressed screens and only what changed, and every client still sees all of it', async () => {
  const { f, agent, client, open } = await shared();
  try {
    const modern = await f.peer('client', f.account.token); open(client); open(modern, { changes: true }); await client.next('screen'); const empty = await modern.next('screen');
    const first = JSON.stringify(talk(0, 100)); agent.socket.send(gzipSync(first)); await client.next('screen', m => m.messages?.length === 100);
    const got = await modern.next('screen', m => m.messages?.length === 100).catch(async () => JSON.parse(apply(JSON.stringify(empty), (await modern.next('screen.changes')).steps))); assert.deepEqual(got, JSON.parse(first));
    const second = JSON.stringify(talk(1, 101)); agent.send({ type: 'screen.changes', sourceId: 'chat', steps: changes(first, second) });
    assert.equal((await client.next('screen')).messages.at(-1).text.slice(0, 12), 'Message 100.');
    const update = await modern.next('screen.changes'); assert.ok(JSON.stringify(update).length < 2000); assert.equal(apply(first, update.steps), second);
  } finally { await f.close(); }
});

test('WEAK changes to something that was never sent ask for a new connection, and cannot smuggle anything else in', async () => {
  const { f, agent, connect } = await shared();
  try {
    agent.send({ type: 'screen.changes', sourceId: 'chat', steps: ['{}'] }); assert.equal((await agent.closed)[0], 1013);
    const again = await connect(); again.send({ type: 'sources', sources: [chat] }); again.send({ type: 'screen', sourceId: 'chat', text: 'a' });
    again.send({ type: 'screen.changes', sourceId: 'chat', steps: [JSON.stringify({ type: 'screen', sourceId: 'other', text: 'a' })] }); assert.equal((await again.closed)[0], 1008);
    const client = await f.peer('client', f.account.token); client.send({ type: 'screen.changes', sourceId: 'chat', steps: ['a'] }); assert.equal((await client.closed)[0], 1008);
    const bomb = await f.peer(); bomb.socket.send(gzipSync('a'.repeat(5_000_000))); assert.equal((await bomb.closed)[0], 1008);
  } finally { await f.close(); }
});

test('WEAK a slow client is sent one screen at a time, and the newest next', async () => {
  const { f, device, agent } = await shared();
  try {
    const slow = await f.peer('client', f.account.token, { autoPong: false }); const pings: Buffer[] = []; slow.socket.on('ping', mark => pings.push(mark));
    slow.send({ type: 'subscribe', deviceId: device.id, sourceId: 'chat' }); await slow.next('screen');
    for (const text of ['one', 'two', 'three']) agent.send({ type: 'screen', sourceId: 'chat', text });
    await setTimeout(200); assert.equal(slow.messages.some(m => m.type === 'screen'), false, 'nothing queues behind what has not arrived');
    slow.socket.pong(pings[0]); assert.equal((await slow.next('screen')).text, 'three');
    await setTimeout(100); assert.equal(slow.messages.some(m => m.type === 'screen'), false);
  } finally { await f.close(); }
});

test('WEAK a computer that drops keeps its place, refuses input meanwhile, and goes on where it was', async () => {
  const { f, device, connect, agent, client, open } = await shared();
  try {
    open(client); await client.next('screen'); agent.send({ type: 'screen', sourceId: 'chat', text: 'before' }); await client.next('screen');
    client.send({ type: 'input', requestId: 'sent', text: 'hello', enter: true }); const request = await agent.next('input');
    agent.socket.terminate(); assert.equal((await client.next('sources', m => m.sources[0]?.away)).sources.length, 1);
    for (const [requestId, message] of [['in', { type: 'input', text: 'a', enter: true }], ['di', { type: 'dictate', dictationId: 'd', part: 0, last: true, audio: '' }]] as const) client.send({ requestId, ...message });
    assert.match((await client.next('result', m => m.requestId === 'in')).error, /reconnecting. Nothing was sent/); assert.equal((await client.next('result', m => m.requestId === 'di')).retry, true);
    const back = await connect(); back.send({ type: 'result', requestId: request.requestId, ok: true }); assert.deepEqual(await client.next('result'), { type: 'result', requestId: 'sent', ok: true });
    back.send({ type: 'sources', sources: [chat] }); await client.next('sources', m => m.sources.length === 1 && !m.sources[0].away);
    back.send({ type: 'screen', sourceId: 'chat', text: 'after' }); assert.equal((await client.next('screen')).text, 'after'); assert.equal(client.messages.some(m => m.type === 'source.closed'), false);
    assert.equal(back.messages.some(m => m.type === 'input'), false, 'what was refused is never delivered later');
  } finally { await f.close(); }
});

test('WEAK a computer that stops sharing, or is removed, is gone at once', async () => {
  const { f, device, agent, client, connect } = await shared();
  try {
    client.messages.length = 0; agent.socket.close(); await client.next('sources', m => m.sources.length === 0);
    const again = await connect(); again.send({ type: 'sources', sources: [{ ...chat, name: 'Back again' }] }); await client.next('sources', m => m.sources[0]?.name === 'Back again'); client.messages.length = 0; again.socket.terminate(); await client.next('sources', m => m.sources[0]?.away);
    await f.app.inject({ method: 'DELETE', url: '/v1/devices/' + device.id, headers: { authorization: 'Bearer ' + f.account.token } }); await client.next('sources', m => m.sources.length === 0);
  } finally { await f.close(); }
});
