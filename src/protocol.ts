import { z } from 'zod';

const id = z.string().min(1).max(100);
export const sourceSchema = z.object({
  id, name: z.string().min(1).max(160),
  kind: z.enum(['terminal', 'window']), interactive: z.boolean(),
});
export type Source = z.infer<typeof sourceSchema>;

export const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), role: z.enum(['agent', 'client']), token: z.string().max(256) }),
  z.object({ type: z.literal('sources'), sources: z.array(sourceSchema).max(32) }),
  z.object({ type: z.literal('screen'), sourceId: id, text: z.string().max(65_536) }),
  z.object({ type: z.literal('subscribe'), deviceId: id, sourceId: id }),
  z.object({ type: z.literal('input'), requestId: id, text: z.string().min(1).max(8_000), enter: z.boolean() }),
  z.object({ type: z.literal('key'), requestId: id,
    key: z.enum(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'Space', 'C-c']) }),
  z.object({ type: z.literal('result'), requestId: id, ok: z.boolean(), error: z.string().max(200).optional() }),
]);
