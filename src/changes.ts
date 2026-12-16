// What is new in a text, beside the parts it shares with the text before: either new characters, or where to copy from.
export type Step = string | [from: number, length: number];
const block = 32;

// A conversation grows at its end and is cut at its beginning, so whole stretches stay the same but move.
export function changes(before: string, after: string): Step[] {
  const known = new Map<string, number>(), steps: Step[] = [];
  for (let at = 0; at + block <= before.length; at += block) { const piece = before.slice(at, at + block); if (!known.has(piece)) known.set(piece, at); }
  let written = 0;
  for (let at = 0; at + block <= after.length;) {
    let from = known.get(after.slice(at, at + block));
    if (from === undefined) { at++; continue; }
    let start = at, end = at + block, to = from + block;
    while (start > written && from > 0 && after[start - 1] === before[from - 1]) { start--; from--; }
    while (end < after.length && to < before.length && after[end] === before[to]) { end++; to++; }
    if (start > written) steps.push(after.slice(written, start));
    steps.push([from, end - start]);
    at = written = end;
  }
  if (written < after.length) steps.push(after.slice(written));
  return steps;
}

export function apply(before: string | undefined, steps: Step[], longest = 1_100_000) {
  if (before === undefined) throw new Error('Nothing to change');
  let after = '';
  for (const step of steps) {
    if (typeof step !== 'string' && step[0] + step[1] > before.length) throw new Error('These changes belong to another text');
    after += typeof step === 'string' ? step : before.slice(step[0], step[0] + step[1]);
    if (after.length > longest) throw new Error('Too long');
  }
  return after;
}
