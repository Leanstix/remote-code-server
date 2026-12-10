import { z } from 'zod';

const id = z.string().min(1).max(100);
export const sourceSchema = z.object({
  id, name: z.string().min(1).max(160),
  kind: z.enum(['terminal', 'window']), interactive: z.boolean(),
});
export type Source = z.infer<typeof sourceSchema>;
export const frameSchema = z.object({
  type: z.literal('frame'), sourceId: id,
  frameId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096),
  jpeg: z.string().max(1_000_000).regex(/^\/9j\/[A-Za-z0-9+/]*={0,2}$/),
});
export type WindowFrame = z.infer<typeof frameSchema>;

export const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), role: z.enum(['agent', 'client']), token: z.string().max(256) }),
  z.object({ type: z.literal('sources'), sources: z.array(sourceSchema).max(32) }),
  z.object({ type: z.literal('screen'), sourceId: id, text: z.string().max(65_536) }),
  frameSchema,
  z.object({ type: z.literal('subscribe'), deviceId: id, sourceId: id }),
  z.object({ type: z.literal('input'), requestId: id, text: z.string().min(1).max(8_000), enter: z.boolean() }),
  z.object({ type: z.literal('key'), requestId: id,
    key: z.enum(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'Space', 'C-c']) }),
  z.object({ type: z.literal('pointer'), requestId: id,
    frameId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    x: z.number().min(0).max(1), y: z.number().min(0).max(1), button: z.enum(['left', 'right']) }),
  z.object({ type: z.literal('result'), requestId: id, ok: z.boolean(), error: z.string().max(200).optional() }),
]);
