import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createApp } from './support/database.js';
import { openTestStore, testDatabase } from './support/database.js';

test('WS-STORAGE a database failure closes as temporary so valid agents keep retrying', async t => {
  t.mock.method(console, 'error', () => {});
  const options = testDatabase(t);
  const app = createApp(options);
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const db = await openTestStore(options);
    await db.query('DROP TABLE devices');
    await db.close();
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/v1/connect');
    await once(socket, 'open');
    socket.send(JSON.stringify({ type: 'auth', role: 'agent', token: 'paired-device' }));
    const [code, reason] = await once(socket, 'close');
    assert.equal(code, 1011);
    assert.doesNotMatch(String(reason), /devices|SQL/i);
  } finally { await app.close(); }
});
