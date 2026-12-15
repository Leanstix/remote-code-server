import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('SHUTDOWN pending input acknowledgments do not retain the process after pool closure', { timeout: 10_000 }, async t => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { relayFixture } from './test/support/relay.ts';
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
    console.log('closed');
  `], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, output);
  assert.match(output, /closed/);
});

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
