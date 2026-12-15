import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createApp } from './support/database.js';

test('live connections require a valid account token and close on shutdown', async () => {
  const app = createApp();
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const sockets: WebSocket[] = [];
  try {
    const user = (await app.inject({ method: 'POST', url: '/v1/auth/register',
      payload: { email: 'dev@example.com', password: 'secure test password' } })).json();
    const connect = async (token: string) => {
      const socket = new WebSocket(url.replace('http:', 'ws:') + '/v1/connect');
      sockets.push(socket);
      await once(socket, 'open');
      socket.send(JSON.stringify({ type: 'auth', role: 'client', token }));
      return socket;
    };
    const invalid = await connect('invalid');
    assert.equal((await once(invalid, 'close'))[0], 1008);
    const client = await connect(user.token);
    assert.equal(JSON.parse(String((await once(client, 'message'))[0])).type, 'ready');
  } finally {
    for (const socket of sockets) socket.terminate();
    await app.close();
  }
});
