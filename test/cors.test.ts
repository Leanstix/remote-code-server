import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';

test('browser API access is restricted to configured web origins', async () => {
  const app = createApp({ allowedOrigins: ['https://web.example.com'] });
  try {
    const preflight = (origin: string) => app.inject({ method: 'OPTIONS', url: '/v1/me', headers: {
      origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization',
    } });
    assert.equal((await preflight('https://web.example.com')).headers['access-control-allow-origin'], 'https://web.example.com');
    assert.equal((await preflight('https://other.example.com')).headers['access-control-allow-origin'], undefined);
  } finally { await app.close(); }
});
