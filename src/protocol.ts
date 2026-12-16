import { z } from 'zod';

const id = z.string().min(1).max(100);
const openIn = z.string().min(1).max(40);
const coordinate = z.number().min(0).max(1);
const frameId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const button = z.enum(['left', 'right']);
const modifier = z.enum(['Control', 'Alt', 'Shift', 'Meta', 'Primary']);
const key = z.enum(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'Space', 'C-c',
  'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']);
// Something an assistant is waiting for its owner to decide.
const waitingSchema = z.object({
  id: z.string().regex(/^\S{1,100}$/), kind: z.enum(['approval', 'question']), title: z.string().min(1).max(200),
  detail: z.string().max(2_000).optional(),
  questions: z.array(z.object({ id: z.string().min(1).max(500), question: z.string().min(1).max(500), many: z.boolean().optional(),
    options: z.array(z.string().min(1).max(200)).max(8),
    // The whole question when it had to be shortened, and more about each option in the same order.
    full: z.string().min(1).max(4_000).optional(),
    about: z.array(z.object({ text: z.string().max(1_000).optional(), preview: z.string().max(4_000).optional() })).max(8).optional(),
  })).min(1).max(6).optional(),
});
// What an assistant uses, and what it can be changed to with `/set`.
const settingSchema = z.object({
  id: z.enum(['permissions', 'model', 'effort']), value: z.string().min(1).max(100).optional(),
  options: z.array(z.object({ value: z.string().min(1).max(100), label: z.string().min(1).max(100), about: z.string().max(300).optional() })).min(1).max(40),
});
export const sourceSchema = z.object({
  id, name: z.string().min(1).max(160),
  kind: z.enum(['terminal', 'window', 'chat']), interactive: z.boolean(),
  // Present when the workstation offers to stay unlocked while the window is shared.
  keepUnlocked: z.boolean().optional(),
  aiWorkspace: z.boolean().optional(), workspaceId: id.optional(),
  provider: z.enum(['codex', 'claude']).optional(), sessionId: id.optional(),
  status: z.enum(['working', 'ready']).optional(), waiting: z.array(waitingSchema).max(5).optional(),
  settings: z.array(settingSchema).max(3).optional(),
  // Where else on the computer the conversation is open, such as VS Code. It is then watched, not replied to.
  openIn: openIn.optional(),
  // Set where spoken messages can be turned into text: how much of what that needs is on the computer, from 0 to 100.
  dictation: z.number().int().min(0).max(100).optional(),
});
export type Source = z.infer<typeof sourceSchema>;
export const frameSchema = z.object({
  type: z.literal('frame'), sourceId: id,
  frameId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096),
  jpeg: z.string().max(1_000_000).regex(/^\/9j\/[A-Za-z0-9+/]*={0,2}$/),
});
export type WindowFrame = z.infer<typeof frameSchema>;
export const screenSchema = z.object({ type: z.literal('screen'), sourceId: id, text: z.string().max(65_536),
  sessions: z.array(z.object({ provider: z.enum(['codex', 'claude']), id, name: z.string().min(1).max(160),
    status: z.enum(['working', 'ready']).optional(), openIn: openIn.optional() })).max(256).optional(),
  // The same conversation as `text`, split into who said what.
  messages: z.array(z.object({ who: z.enum(['you', 'assistant', 'step']), text: z.string().max(20_000), detail: z.string().max(8_000).optional() })).max(400).optional() });
export type Screen = z.infer<typeof screenSchema>;

const position = z.number().int().min(0).max(1_100_000);
export const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), role: z.enum(['agent', 'client']), token: z.string().max(256),
    instance: id.optional() }),
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('sources'), sources: z.array(sourceSchema).max(32) }),
  screenSchema,
  // The next screen of a source, told by what is different from the one sent before on the same connection.
  z.object({ type: z.literal('screen.changes'), sourceId: id, steps: z.array(z.union([z.string().max(1_100_000), z.tuple([position, position])])).max(20_000) }),
  frameSchema,
  z.object({ type: z.literal('subscribe'), deviceId: id, sourceId: id, changes: z.boolean().optional(), holds: z.string().regex(/^[0-9a-f]{16}$/).optional() }),
  z.object({ type: z.literal('watch') }),
  z.object({ type: z.literal('preview'), deviceId: id, sourceId: id }),
  z.object({ type: z.literal('respond'), requestId: id, deviceId: id, sourceId: id, waitingId: z.string().regex(/^\S{1,100}$/),
    reply: z.union([z.enum(['approve', 'decline']), z.record(z.string().max(500), z.array(z.string().max(2_000)).min(1).max(8))]) }),
  z.object({ type: z.literal('input'), requestId: id, text: z.string().min(1).max(8_000), enter: z.boolean() }),
  z.object({ type: z.literal('key'), requestId: id,
    key, modifiers: z.array(modifier).max(5).optional() }),
  z.object({ type: z.literal('pointer'), requestId: id,
    frameId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    x: z.number().min(0).max(1), y: z.number().min(0).max(1), button: z.enum(['left', 'right']) }),
  z.object({ type: z.literal('scroll'), requestId: id, frameId, x: coordinate, y: coordinate,
    deltaX: z.number().int().min(-20).max(20).default(0), deltaY: z.number().int().min(-20).max(20).default(0),
  }).refine(value => value.deltaX !== 0 || value.deltaY !== 0, 'Scroll needs a nonzero amount'),
  z.object({ type: z.literal('drag'), requestId: id, frameId, button: button.default('left'),
    points: z.array(z.object({ x: coordinate, y: coordinate })).min(2).max(64),
    durationMs: z.number().int().min(100).max(3000).default(500) }),
  z.object({ type: z.literal('keepUnlocked'), requestId: id, on: z.boolean() }),
  z.object({ type: z.literal('prepareDictation'), requestId: id }),
  // A piece of a recording. It is passed on and never kept.
  z.object({ type: z.literal('dictate'), requestId: id, dictationId: id, last: z.boolean(), part: z.number().int().min(0).max(10_000).optional(),
    audio: z.string().max(200_000).regex(/^[A-Za-z0-9+/]*={0,2}$/), language: z.string().regex(/^[a-z]{2,3}$/).optional() }),
  z.object({ type: z.literal('result'), requestId: id, ok: z.boolean(), text: z.string().max(8_000).optional(), error: z.string().max(200).optional(), openedSourceId: id.optional() }),
]);
