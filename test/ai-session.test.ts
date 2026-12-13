import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayFixture } from './support/relay.js';

test('AI transcripts and follow-ups are routed only to the selected owner and survive resubscription', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const agent = await f.peer('agent', device.token);
    const client = await f.peer('client', f.account.token);
    const foreign = await f.peer('client', f.foreign.token);
    const source = { id: 'conversation', name: 'Codex · task', kind: 'chat', interactive: true };
    agent.send({ type: 'sources', sources: [source] });
    await client.next('sources', message => message.sources.length === 1);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await client.next('subscribed');
    agent.send({ type: 'screen', sourceId: source.id, text: 'Codex\nReady for a follow-up' });
    assert.equal((await client.next('screen', message => !!message.text)).text, 'Codex\nReady for a follow-up');
    client.send({ type: 'input', requestId: 'follow', text: 'Continue', enter: true });
    const input = await agent.next('input');
    assert.equal(input.sourceId, source.id);
    agent.send({ type: 'result', requestId: input.requestId, ok: true });
    assert.equal((await client.next('result')).ok, true);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await client.next('subscribed');
    assert.equal((await client.next('screen', message => !!message.text)).text, 'Codex\nReady for a follow-up');
    foreign.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await foreign.next('source.closed');
    assert.equal(foreign.messages.some(message => message.type === 'screen'), false);
  } finally { await f.close(); }
});
