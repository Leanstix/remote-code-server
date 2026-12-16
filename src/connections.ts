import type { WebSocket } from 'ws';
import { sessionFor } from './auth.js';
import { deviceFor } from './pairing.js';
import type { Store } from './store.js';
import type { Source, WindowFrame, Screen } from './protocol.js';

export type Connection = {
  socket: WebSocket; token: string; userId: string; role: 'agent' | 'client';
  deviceId?: string; name?: string; instance?: string; sources: Source[]; screens: Map<string, Screen>;
  frames: Map<string, WindowFrame>;
  // The last screens of an agent as they were written, which its next changes refer to.
  written: Map<string, string>;
  // An agent whose connection broke keeps its place for a moment, so that a short drop closes nothing for anyone.
  away?: ReturnType<typeof setTimeout>;
  // The connection that took its place.
  next?: Connection;
  subscription?: { deviceId: string; sourceId: string;
    // Whether the client understands changes, whether its request is still to be answered, the last screen it was sent, how much is still on its way, and whether there is something newer.
    changes?: boolean; opening?: boolean; shown?: string; before?: string; sending: number; stale?: boolean; room: number; step: number; at: number };
  // Clients that asked to follow their computers' names and online status, and what they were last told.
  watching?: boolean; devices?: string;
};

export function send(socket: WebSocket, message: object | string) {
  if (socket.bufferedAmount > 1_000_000) return socket.close(1013, 'Slow connection');
  if (socket.readyState === 1) socket.send(typeof message === 'string' ? message : JSON.stringify(message));
}

export async function authorized(db: Store, connection: Connection) {
  try {
    return connection.role === 'agent'
      ? (await deviceFor(db, connection.token))?.id === connection.deviceId
      : (await sessionFor(db, connection.token)).id === connection.userId;
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 401) return false;
    throw error;
  }
}

export async function authenticate(db: Store, socket: WebSocket, role: 'agent' | 'client', token: string,
  instance?: string): Promise<Connection> {
  const base = { socket, token, role, sources: [], screens: new Map<string, Screen>(), frames: new Map<string, WindowFrame>(), written: new Map<string, string>() };
  if (role === 'client') return { ...base, userId: (await sessionFor(db, token)).id };
  const device = await deviceFor(db, token);
  if (!device) throw new Error('Unknown workstation');
  return { ...base, userId: device.user_id, deviceId: device.id, name: device.name, instance };
}
