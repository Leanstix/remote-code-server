import type { WebSocket } from 'ws';
import { sessionFor } from './auth.js';
import { deviceFor } from './pairing.js';
import type { Store } from './store.js';
import type { Source, WindowFrame, Screen } from './protocol.js';

export type Connection = {
  socket: WebSocket; token: string; userId: string; role: 'agent' | 'client';
  deviceId?: string; name?: string; instance?: string; sources: Source[]; screens: Map<string, Screen>;
  frames: Map<string, WindowFrame>;
  subscription?: { deviceId: string; sourceId: string };
  // Clients that asked to follow their computers' names and online status, and what they were last told.
  watching?: boolean; devices?: string;
};

export function send(socket: WebSocket, message: object) {
  if (socket.bufferedAmount > 1_000_000) return socket.close(1013, 'Slow connection');
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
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
  const base = { socket, token, role, sources: [], screens: new Map<string, Screen>(), frames: new Map<string, WindowFrame>() };
  if (role === 'client') return { ...base, userId: (await sessionFor(db, token)).id };
  const device = await deviceFor(db, token);
  if (!device) throw new Error('Unknown workstation');
  return { ...base, userId: device.user_id, deviceId: device.id, name: device.name, instance };
}
