import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createApp } from './support/database.js';

test('relay isolates owners, routes input results, and removes revoked sources', { timeout: 10_000 }, async () => {
  const app = createApp();
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const sockets: WebSocket[] = [];
  async function connect(role: string, token: string) {
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/v1/connect');
    sockets.push(socket);
    const queue: any[] = [];
    socket.on('message', raw => queue.push(JSON.parse(String(raw))));
    const next = async (type: string, predicate = (_value: any) => true) => {
      for (let attempts = 0; attempts < 200; attempts++) {
        const index = queue.findIndex(value => value.type === type && predicate(value));
        if (index >= 0) return queue.splice(index, 1)[0];
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`Missing ${type}`);
    };
    await once(socket, 'open');
    const send = (value: object) => socket.send(JSON.stringify(value));
    send({ type: 'auth', role, token });
    await next('ready');
    return { socket, next, send, queue };
  }
  try {
    const post = async (path: string, payload: object, token?: string) => (await app.inject({
      method: 'POST', url: '/v1/' + path, payload,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })).json();
    const alice = await post('auth/register', { email: 'a@example.com', password: 'secure example password' });
    const bob = await post('auth/register', { email: 'b@example.com', password: 'secure example password' });
    const pair = await post('pairings', { name: 'Office' });
    const { device } = await post('pairings/approve', { code: pair.code }, alice.token);
    const agent = await connect('agent', pair.pairingToken);
    const client = await connect('client', alice.token);
    const stranger = await connect('client', bob.token);
    const source = { id: 'pane-1', name: 'Codex in tmux', kind: 'terminal', interactive: true };
    agent.send({ type: 'sources', sources: [source] });
    assert.equal((await client.next('sources', value => value.sources.length === 1)).sources[0].deviceId, device.id);
    assert.deepEqual((await stranger.next('sources')).sources, []);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await client.next('subscribed');
    agent.send({ type: 'screen', sourceId: source.id, text: 'Choose an option' });
    assert.equal((await client.next('screen', value => value.text !== '')).text, 'Choose an option');
    client.send({ type: 'input', requestId: 'mobile-1', text: 'Option two', enter: true });
    const forwarded = await agent.next('input');
    assert.equal(forwarded.text, 'Option two');
    assert.equal(forwarded.sourceId, source.id);
    agent.send({ type: 'result', requestId: forwarded.requestId, ok: true });
    assert.equal((await client.next('result')).requestId, 'mobile-1');
    client.send({ type: 'key', requestId: 'choice-1', key: 'Down' });
    const key = await agent.next('key');
    assert.equal(key.key, 'Down');
    agent.send({ type: 'result', requestId: key.requestId, ok: true });
    assert.equal((await client.next('result')).requestId, 'choice-1');
    const window = { id: 'window-1', name: 'Existing IDE', kind: 'window', interactive: true };
    agent.send({ type: 'sources', sources: [source, window] });
    await client.next('sources', value => value.sources.length === 2);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: window.id });
    await client.next('subscribed');
    const frame = { type: 'frame', sourceId: window.id, frameId: 1, width: 800, height: 600, jpeg: '/9j/2Q==' };
    agent.send(frame);
    assert.deepEqual(await client.next('frame'), frame);
    client.send({ type: 'pointer', requestId: 'tap-1', frameId: 1, x: 0.25, y: 0.5, button: 'left' });
    const pointer = await agent.next('pointer');
    assert.equal(pointer.sourceId, window.id);
    assert.equal(pointer.x, 0.25);
    agent.send({ type: 'result', requestId: pointer.requestId, ok: true });
    assert.equal((await client.next('result')).requestId, 'tap-1');
    for (const message of [
      { type: 'scroll', requestId: 'scroll-1', frameId: 1, x: 0.5, y: 0.5, deltaY: 3 },
      { type: 'drag', requestId: 'drag-1', frameId: 1, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      { type: 'key', requestId: 'shortcut-1', key: 'A', modifiers: ['Primary'] },
    ]) {
      client.send(message);
      const routed = await agent.next(message.type);
      assert.equal(routed.sourceId, window.id);
      agent.send({ type: 'result', requestId: routed.requestId, ok: true });
      assert.equal((await client.next('result')).requestId, message.requestId);
    }
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: window.id });
    await client.next('subscribed');
    assert.deepEqual(await client.next('frame'), frame);
    agent.send({ type: 'sources', sources: [source, { ...window, interactive: false }] });
    await client.next('sources', value => value.sources.some((item: any) => item.id === window.id && !item.interactive));
    const viewer = await connect('client', alice.token);
    viewer.send({ type: 'subscribe', deviceId: device.id, sourceId: window.id });
    await viewer.next('subscribed');
    await viewer.next('frame');
    viewer.send({ type: 'pointer', requestId: 'rejected-tap', frameId: 1, x: 0.5, y: 0.5, button: 'left' });
    assert.equal((await once(viewer.socket, 'close'))[0], 1008);
    stranger.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await stranger.next('source.closed');
    agent.send({ type: 'screen', sourceId: source.id, text: 'Private to the owner' });
    stranger.send({ type: 'key', requestId: 'foreign', key: 'Enter' });
    assert.equal((await stranger.next('result')).ok, false);
    assert.deepEqual(stranger.queue.filter(value => ['subscribed', 'screen', 'frame'].includes(value.type)), []);
    const closed = once(agent.socket, 'close');
    await app.inject({ method: 'DELETE', url: `/v1/devices/${device.id}`,
      headers: { authorization: `Bearer ${alice.token}` } });
    await closed;
    await client.next('source.closed');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/pairings/status',
      payload: { pairingToken: pair.pairingToken } })).statusCode, 410);
  } finally {
    for (const socket of sockets) socket.terminate();
    await app.close();
  }
});
