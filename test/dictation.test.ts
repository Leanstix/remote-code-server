import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayFixture } from './support/relay.js';

const audio = Buffer.alloc(32_000, 200).toString('base64');
async function conversation(more: object = { dictation: 100 }) {
  const f = await relayFixture(), device = await f.device(), agent = await f.peer('agent', device.token), client = await f.peer('client', f.account.token);
  agent.send({ type: 'sources', sources: [{ id: 'chat', name: 'Claude Code · task', kind: 'chat', interactive: true, ...more }] });
  const [source] = (await client.next('sources', m => m.sources.length === 1)).sources;
  client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'chat' }); await client.next('subscribed');
  return { f, device, agent, client, source };
}

test('DICTATION pieces reach the selected conversation in order, and the text only its owner', async () => {
  const { f, agent, client, source } = await conversation({ dictation: 12 });
  try {
    const foreign = await f.peer('client', f.foreign.token);
    assert.equal(source.dictation, 12);
    client.send({ type: 'prepareDictation', requestId: 'p' });
    const prepare = await agent.next('prepareDictation'); assert.equal(prepare.sourceId, 'chat');
    agent.send({ type: 'result', requestId: prepare.requestId, ok: true }); assert.deepEqual(await client.next('result'), { type: 'result', requestId: 'p', ok: true });
    for (const [requestId, last] of [['one', false], ['two', true]] as const) client.send({ type: 'dictate', requestId, dictationId: 'd', audio, last, language: 'en' });
    for (const last of [false, true]) {
      const piece = await agent.next('dictate');
      assert.deepEqual([piece.sourceId, piece.dictationId, piece.last, piece.language, piece.audio === audio], ['chat', 'd', last, 'en', true]);
      agent.send({ type: 'result', requestId: piece.requestId, ok: true, ...(last ? { text: 'Fix the cart' } : {}) });
    }
    assert.deepEqual(await client.next('result'), { type: 'result', requestId: 'one', ok: true });
    assert.deepEqual(await client.next('result'), { type: 'result', requestId: 'two', ok: true, text: 'Fix the cart' });
    assert.equal(foreign.messages.some(m => JSON.stringify(m).includes('Fix the cart')), false);
  } finally { await f.close(); }
});

test('DICTATION a conversation that does not offer it answers so and stays connected', async () => {
  const { f, agent, client } = await conversation({});
  try {
    client.send({ type: 'dictate', requestId: 'one', dictationId: 'd', audio, last: true });
    assert.match((await client.next('result')).error, /does not take dictation/);
    client.send({ type: 'ping' }); await client.next('pong'); assert.equal(agent.messages.some(m => m.type === 'dictate'), false);
  } finally { await f.close(); }
});

for (const [label, more, message] of [['a conversation shared to watch', { dictation: 100, interactive: false }, {}], ['a piece that is too long', { dictation: 100 }, { audio: 'A'.repeat(200_001) }], ['something that is not audio', { dictation: 100 }, { audio: '<script>' }], ['an unknown language', { dictation: 100 }, { language: 'English' }]] as const) {
  test(`DICTATION refuses ${label}`, async () => {
    const { f, agent, client } = await conversation(more);
    try {
      client.send({ type: 'dictate', requestId: 'one', dictationId: 'd', audio, last: true, ...message });
      assert.equal((await client.closed)[0], 1008); assert.equal(agent.messages.some(m => m.type === 'dictate'), false);
    } finally { await f.close(); }
  });
}
