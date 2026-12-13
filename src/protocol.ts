import { z } from 'zod';

const id = z.string().min(1).max(100);
const coordinate = z.number().min(0).max(1);
const frameId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const button = z.enum(['left', 'right']);
const modifier = z.enum(['Control', 'Alt', 'Shift', 'Meta', 'Primary']);
const key = z.enum(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'Space', 'C-c',
  'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']);
export const sourceSchema = z.object({
  id, name: z.string().min(1).max(160),
  kind: z.enum(['terminal', 'window', 'chat']), interactive: z.boolean(),
  // Present when the workstation offers to stay unlocked while the window is shared.
  keepUnlocked: z.boolean().optional(),
  aiWorkspace: z.boolean().optional(), workspaceId: id.optional(),
  provider: z.enum(['codex', 'claude']).optional(), sessionId: id.optional(),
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
  sessions: z.array(z.object({ provider: z.enum(['codex', 'claude']), id, name: z.string().min(1).max(160) })).max(256).optional() });
export type Screen = z.infer<typeof screenSchema>;

export const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), role: z.enum(['agent', 'client']), token: z.string().max(256),
    instance: id.optional() }),
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('sources'), sources: z.array(sourceSchema).max(32) }),
  screenSchema,
  frameSchema,
  z.object({ type: z.literal('subscribe'), deviceId: id, sourceId: id }),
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
  z.object({ type: z.literal('result'), requestId: id, ok: z.boolean(), error: z.string().max(200).optional(), openedSourceId: id.optional() }),
]);
