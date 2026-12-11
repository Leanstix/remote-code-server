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

test('scrolling, drag paths and shortcuts have finite bounded payloads', () => {
  const scroll = { type: 'scroll', requestId: 'scroll', frameId: 1, x: 0.5, y: 0.5, deltaY: 3 };
  assert.equal(messageSchema.safeParse(scroll).success, true);
  assert.equal(messageSchema.safeParse({ ...scroll, deltaY: 0 }).success, false);
  assert.equal(messageSchema.safeParse({ ...scroll, deltaY: 1000 }).success, false);
  const drag = { type: 'drag', requestId: 'drag', frameId: 1, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };
  assert.equal(messageSchema.safeParse(drag).success, true);
  assert.equal(messageSchema.safeParse({ ...drag, durationMs: 10000 }).success, false);
  assert.equal(messageSchema.safeParse({ ...drag, points: [{ x: -1, y: 0 }, { x: 1, y: 1 }] }).success, false);
  assert.equal(messageSchema.safeParse({ type: 'key', requestId: 'key', key: 'A', modifiers: ['Primary'] }).success, true);
  assert.equal(messageSchema.safeParse({ type: 'key', requestId: 'key', key: 'run-command' }).success, false);
  assert.equal(messageSchema.safeParse({ type: 'input', requestId: 'text', text: 'first\nsecond', enter: false }).success, true);
});
