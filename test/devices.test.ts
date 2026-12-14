import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { relayFixture } from './support/relay.js';

const call = (f: Awaited<ReturnType<typeof relayFixture>>, method: 'GET' | 'PATCH' | 'POST' | 'DELETE', url: string, token: string, payload?: object) =>
  f.app.inject({ method, url: '/v1' + url, payload, headers: { authorization: `Bearer ${token}` } });

test('DEVICE-NAME a computer can be named while connecting it and renamed by its owner only', async () => {
  const f = await relayFixture();
  try {
    const pairing = await f.post('pairings', { name: 'linux-9f2c' });
    const approved = await f.post('pairings/approve', { code: pairing.code, name: '  Office desk ' }, f.account.token);
    assert.equal(approved.device.name, 'Office desk');
    const id = approved.device.id;
    assert.equal((await f.post('pairings/status', { pairingToken: pairing.pairingToken })).device.name, 'Office desk');
    assert.equal((await call(f, 'PATCH', `/devices/${id}`, f.foreign.token, { name: 'Mine now' })).statusCode, 404);
    for (const name of ['', '   ', 'x'.repeat(81), 5, undefined]) assert.equal((await call(f, 'PATCH', `/devices/${id}`, f.account.token, { name })).statusCode, 400);
    assert.equal((await call(f, 'PATCH', `/devices/${id}`, f.account.token, { name: 'Studio' })).json().device.name, 'Studio');
    const unnamed = await f.post('pairings', { name: 'laptop' });
    assert.equal((await f.post('pairings/approve', { code: unnamed.code, name: '' }, f.account.token)).device.name, 'laptop');
  } finally { await f.close(); }
});

test('DEVICE-ONLINE owners see computers come and go, and names change on live shares', async () => {
  const f = await relayFixture();
  try {
    const office = await f.device(undefined, 'Office');
    const plain = await f.peer('client', f.account.token);
    const client = await f.peer('client', f.account.token);
    client.send({ type: 'watch' });
    const first = (await client.next('devices')).devices;
    assert.deepEqual(first, [{ id: office.id, name: 'Office', online: false, lastSeen: null }]);
    const agent = await f.peer('agent', office.token);
    const online = (await client.next('devices')).devices[0];
    assert.equal(online.online, true); assert.equal(typeof online.lastSeen, 'number');
    agent.send({ type: 'sources', sources: [{ id: 's', name: 'Shell', kind: 'terminal', interactive: true }] });
    await client.next('sources', m => m.sources.length === 1);
    await call(f, 'PATCH', `/devices/${office.id}`, f.account.token, { name: 'Studio' });
    assert.equal((await client.next('devices')).devices[0].name, 'Studio');
    assert.equal((await client.next('sources', m => m.sources[0]?.deviceName === 'Studio')).sources.length, 1);
    assert.equal((await call(f, 'GET', '/devices', f.account.token)).json().devices[0].online, true);
    assert.deepEqual((await call(f, 'GET', '/devices', f.foreign.token)).json().devices, []);
    agent.socket.close();
    assert.equal((await client.next('devices', m => !m.devices[0].online)).devices[0].name, 'Studio');
    await call(f, 'DELETE', `/devices/${office.id}`, f.account.token);
    assert.deepEqual((await client.next('devices', m => !m.devices.length)).devices, []);
    assert.equal(plain.messages.some(m => m.type === 'devices'), false, 'Older clients reject message types they do not know');
  } finally { await f.close(); }
});

test('DEVICE-MIGRATE a database from before online status opens with its computers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-store-'));
  const path = join(directory, 'old.sqlite');
  try {
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL);
      CREATE TABLE devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL);
      INSERT INTO users VALUES ('u', 'a@example.com', 'x'); INSERT INTO devices VALUES ('d', 'u', 'Office', 'h');`);
    old.close();
    for (let opened = 0; opened < 2; opened++) {
      const db = openStore(path);
      assert.deepEqual({ ...db.prepare('SELECT name, last_seen FROM devices').get() }, { name: 'Office', last_seen: null });
      db.close();
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('RESPOND answers a waiting assistant without opening it, for its owner only', async () => {
  const f = await relayFixture();
  try {
    const office = await f.device();
    const agent = await f.peer('agent', office.token);
    const client = await f.peer('client', f.account.token), stranger = await f.peer('client', f.foreign.token);
    const questions = [{ id: 'order', question: 'Which first?', options: ['Newest', 'In stock'], full: 'Which first, and why?', about: [{ text: 'By date', preview: 'sort(date)' }, {}] }];
    const source = { id: 'chat', name: 'Claude Code', kind: 'chat', interactive: true, status: 'working', waiting: [
      { id: 'a-1', kind: 'approval', title: 'Run this command?', detail: 'npm test' }, { id: 'q-1', kind: 'question', title: 'Which first?', questions }] };
    agent.send({ type: 'sources', sources: [source] });
    const seen = (await client.next('sources', m => m.sources.length === 1)).sources[0];
    assert.deepEqual(seen.waiting, source.waiting); assert.equal(seen.status, 'working');
    const target = { deviceId: office.id, sourceId: 'chat' };
    client.send({ type: 'respond', requestId: 'r1', ...target, waitingId: 'a-1', reply: 'approve' });
    const approval = await agent.next('input');
    assert.equal(approval.text, '/approve a-1'); assert.equal(approval.enter, true); assert.equal(approval.sourceId, 'chat');
    agent.send({ type: 'result', requestId: approval.requestId, ok: true });
    assert.equal((await client.next('result')).requestId, 'r1');
    client.send({ type: 'respond', requestId: 'r2', ...target, waitingId: 'q-1', reply: { order: ['In stock'] } });
    assert.equal((await agent.next('input')).text, '/answer q-1 {"order":["In stock"]}');
    client.send({ type: 'respond', requestId: 'r3', ...target, waitingId: 'gone', reply: 'decline' });
    assert.equal((await client.next('result', m => m.requestId === 'r3')).ok, false);
    stranger.send({ type: 'respond', requestId: 'r4', ...target, waitingId: 'a-1', reply: 'approve' });
    assert.equal((await stranger.next('result')).ok, false);
    assert.equal(agent.messages.some(m => m.type === 'input'), false);
    agent.send({ type: 'sources', sources: [{ ...source, interactive: false }] });
    await client.next('sources', m => m.sources[0]?.interactive === false);
    client.send({ type: 'respond', requestId: 'r5', ...target, waitingId: 'a-1', reply: 'approve' });
    assert.equal((await client.closed)[0], 1008);
  } finally { await f.close(); }
});

test('PREVIEW returns the latest picture or text to the owner and nothing to anyone else', async () => {
  const f = await relayFixture();
  try {
    const office = await f.device();
    const agent = await f.peer('agent', office.token);
    const client = await f.peer('client', f.account.token), stranger = await f.peer('client', f.foreign.token);
    agent.send({ type: 'sources', sources: [{ id: 't', name: 'Shell', kind: 'terminal', interactive: false },
      { id: 'w', name: 'Window', kind: 'window', interactive: false }, { id: 'c', name: 'Chat', kind: 'chat', interactive: true }] });
    agent.send({ type: 'screen', sourceId: 't', text: 'x'.repeat(3000) + '\nlast line\n\n\n' });
    agent.send({ type: 'screen', sourceId: 'c', text: 'raw', messages: [{ who: 'assistant', text: 'All done.' }, { who: 'step', text: 'Ran npm test' }] });
    agent.send({ type: 'frame', sourceId: 'w', frameId: 1, width: 8, height: 8, jpeg: '/9j/2Q==' });
    await client.next('sources', m => m.sources.length === 3);
    await new Promise(resolve => setTimeout(resolve, 50));
    for (const sourceId of ['t', 'w', 'c']) { client.send({ type: 'preview', deviceId: office.id, sourceId }); stranger.send({ type: 'preview', deviceId: office.id, sourceId }); }
    const text = (await client.next('preview', m => m.sourceId === 't')).text;
    assert.ok(text.endsWith('last line')); assert.equal(text.length, 1000);
    assert.equal((await client.next('preview', m => m.sourceId === 'w')).jpeg, '/9j/2Q==');
    assert.equal((await client.next('preview', m => m.sourceId === 'c')).text, 'All done.');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(stranger.messages.some(m => m.type === 'preview'), false);
  } finally { await f.close(); }
});
