import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';

test('SHUTDOWN live phones and agents are released as retryable and do not block exit', { timeout: 5000 }, async () => {
  const f = await relayFixture();
  const device = await f.device();
  const agent = await f.peer('agent', device.token);
  const client = await f.peer('client', f.account.token);
  agent.send({ type: 'sources', sources: [{ id: 'pane', name: 'Terminal', kind: 'terminal', interactive: true }] });
  await client.next('sources', m => m.sources.length === 1);
  client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'pane' });
  await client.next('subscribed');
  client.send({ type: 'key', requestId: 'pending', key: 'Enter' });
  await agent.next('key');
  await f.app.close();
  for (const peer of [agent, client]) assert.notEqual((await peer.closed)[0], 1008);
});
