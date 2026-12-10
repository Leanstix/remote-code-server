import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageSchema } from '../src/protocol.js';

test('window media and pointer coordinates are bounded and typed', () => {
  const frame = { type: 'frame', sourceId: 'window', frameId: 1, width: 800, height: 600, jpeg: '/9j/2Q==' };
  assert.equal(messageSchema.safeParse(frame).success, true);
  for (const invalid of [{ jpeg: 'data:text/html,<script>' }, { width: 0 }, { frameId: -1 }, { jpeg: 'a'.repeat(1_000_001) }]) {
    assert.equal(messageSchema.safeParse({ ...frame, ...invalid }).success, false);
  }
  const pointer = { type: 'pointer', requestId: 'tap', frameId: 1, x: 0.5, y: 1, button: 'left' };
  assert.equal(messageSchema.safeParse(pointer).success, true);
  for (const invalid of [{ x: -0.1 }, { y: 1.1 }, { button: 'execute' }]) {
    assert.equal(messageSchema.safeParse({ ...pointer, ...invalid }).success, false);
  }
});
