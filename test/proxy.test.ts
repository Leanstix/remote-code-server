import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';

async function statuses(options: Parameters<typeof createApp>[0], forwarded: (index: number) => string, remoteAddress = '127.0.0.1') {
  const app = createApp(options);
  try {
    const result: number[] = [];
    for (let index = 0; index < 65; index++) {
      result.push((await app.inject({ url: '/health', remoteAddress, headers: { 'x-forwarded-for': forwarded(index) } })).statusCode);
    }
    return result;
  } finally { await app.close(); }
}
const limited = (values: number[]) => values.filter(value => value === 429).length;
const distinct = (index: number) => `203.0.113.${index + 1}`;

test('PROXY-TRUSTED separate users behind a trusted proxy have separate rate limits', async () => {
  assert.equal(limited(await statuses({ trustProxy: ['loopback'] }, distinct)), 0);
});
test('PROXY-TRUSTED one user behind a trusted proxy is still limited', async () => {
  assert.equal(limited(await statuses({ trustProxy: ['loopback'] }, () => '203.0.113.9')), 5);
});
test('PROXY-FORGERY direct clients cannot evade limits with forwarded addresses', async () => {
  assert.equal(limited(await statuses({}, distinct)), 5);
});
test('PROXY-FORGERY an untrusted sender is limited by its real address', async () => {
  assert.equal(limited(await statuses({ trustProxy: ['loopback'] }, distinct, '198.51.100.7')), 5);
});
