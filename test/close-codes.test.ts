import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { openStore } from '../src/store.js';

test('WS-STORAGE a database failure closes as temporary so valid agents keep retrying', async t => {
  t.mock.method(console, 'error', () => {});
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-storage-'));
  const databasePath = join(directory, 'state.sqlite');
  const app = createApp({ databasePath });
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const db = openStore(databasePath);
    db.exec('DROP TABLE devices');
    db.close();
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/v1/connect');
    await once(socket, 'open');
    socket.send(JSON.stringify({ type: 'auth', role: 'agent', token: 'paired-device' }));
    const [code, reason] = await once(socket, 'close');
    assert.equal(code, 1011);
    assert.doesNotMatch(String(reason), /devices|SQL/i);
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});
