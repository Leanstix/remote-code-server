import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, changes, firstRoom, mark, newest, nextStep } from '../src/changes.js';
import { messageSchema, screenSchema, type Screen } from '../src/protocol.js';

const makeScreen = (): Screen => ({
  type: 'screen',
  sourceId: 'chat',
  text: '0123456789'.repeat(100),
  messages: [
    { who: 'you', text: 'a'.repeat(90), detail: 'context' },
    { who: 'assistant', text: 'b'.repeat(40), detail: 'x'.repeat(20) },
    { who: 'step', text: 'c'.repeat(30) },
  ],
  sessions: Array.from({ length: 8 }, (_, i) => ({ provider: 'codex', id: `session-${i}`, name: `Session ${i}` })),
});

test('SCREEN WINDOW counts message detail and metadata against the exact room boundary', () => {
  const screen = makeScreen();
  // Latest entry costs 30 + 40; its predecessor costs 40 + 20 + 40.
  const exact = newest(screen, 170);
  assert.deepEqual(exact.messages, screen.messages!.slice(1));
  assert.deepEqual(newest(screen, 169).messages, screen.messages!.slice(2));
  assert.equal(exact.text, screen.text.slice(-170));
  assert.equal(screenSchema.safeParse(exact).success, true);
});

test('SCREEN WINDOW keeps one oversized latest message and preserves the original screen', () => {
  for (const detail of [undefined, 'details']) {
    const screen: Screen = {
      ...makeScreen(),
      messages: [
        { who: 'you', text: 'earlier' },
        { who: 'assistant', text: 'x'.repeat(300), ...(detail === undefined ? {} : { detail }) },
      ],
    };
    const original = structuredClone(screen);
    const partial = newest(screen, 100);
    assert.deepEqual(partial.messages, [
      { who: 'assistant', text: 'x'.repeat(100), ...(detail === undefined ? {} : { detail: '' }) },
    ]);
    assert.deepEqual(screen, original);
    assert.equal(screenSchema.safeParse(partial).success, true);
  }
});

test('SCREEN WINDOW limits session count at boundaries without reordering or adding optional fields', () => {
  const screen = makeScreen();
  for (const [room, count] of [[199, 1], [200, 1], [201, 2], [400, 2], [401, 3], [1600, 8]]) {
    assert.deepEqual(newest(screen, room).sessions, screen.sessions!.slice(0, count));
  }
  const terminal: Screen = { type: 'screen', sourceId: 'terminal', text: 'hello' };
  assert.deepEqual(newest(terminal, 2), { ...terminal, text: 'lo' });
  assert.strictEqual(newest(screen, 1_000_000), screen);
});

test('SCREEN WINDOW can reconstruct the full valid screen from consecutive partial windows', () => {
  const source = makeScreen();
  let previous = JSON.stringify(newest(source, 100));
  for (const room of [170, 201, 400, 1600, 1_000_000]) {
    const next = JSON.stringify(newest(source, room));
    const wire = JSON.parse(JSON.stringify({ type: 'screen.changes', sourceId: source.sourceId,
      steps: changes(previous, next) }));
    const packet = messageSchema.parse(wire);
    assert.equal(packet.type, 'screen.changes');
    if (packet.type !== 'screen.changes') assert.fail('Unexpected packet');
    previous = apply(previous, packet.steps);
    assert.equal(previous, next);
    assert.equal(mark(previous), mark(next));
    assert.equal(screenSchema.safeParse(JSON.parse(previous)).success, true);
  }
  assert.deepEqual(JSON.parse(previous), source);
});

test('SCREEN WINDOW adjusts progressively at strict latency boundaries and clamps its step', () => {
  assert.equal(nextStep(firstRoom, 999), firstRoom * 4);
  assert.equal(nextStep(firstRoom, 1000), firstRoom);
  assert.equal(nextStep(firstRoom, 3000), firstRoom);
  assert.equal(nextStep(firstRoom, 3001), firstRoom / 2);
  assert.equal(nextStep(250_000, 1), 500_000);
  assert.equal(nextStep(500_000, 1), 500_000);
  assert.equal(nextStep(firstRoom / 4, 3001), firstRoom / 4);
});

test('SCREEN WINDOW accepts exact decoded length but rejects cumulative overflow and past-end copies', () => {
  const base = '0123456789';
  assert.equal(apply(base, [[8, 2], '🙂', [0, 1]], 5), '89🙂0');
  assert.throws(() => apply(base, [[8, 2], '🙂', [0, 1]], 4), /Too long/);
  assert.throws(() => apply(base, [[9, 2]]), /another text/);
  assert.equal(apply(base, [[10, 0]], 0), '');
});
