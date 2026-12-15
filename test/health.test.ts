import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';

test('reports the connection protocol version', async () => {
  const app = createApp();
  try {
    const response = await app.inject('/health');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: 'ok', protocolVersion: 1 });
  } finally {
    await app.close();
  }
});
