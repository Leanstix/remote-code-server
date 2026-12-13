import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { messageSchema } from './protocol.js';
import { authenticate, authorized, send, type Connection } from './connections.js';
import { userFor } from './auth.js';
import { devicesFor, renameDevice } from './pairing.js';
import type { Store } from './store.js';
import { createSources } from './sources.js';

const maxSharesPerWorkstation = 16;
// Typing live sends many small messages. Everything else is large or reaches every client, so it stays tightly limited.
const maxMessages = 400, maxUpdates = 100;
const small = new Set(['input', 'key', 'respond', 'pointer', 'scroll', 'drag', 'result', 'ping']);
const inputInterval = 50;
// Peers use these only when the server names them, so older clients and servers keep working together.
const features = ['devices', 'preview', 'respond'];

export function registerRelay(app: FastifyInstance, db: Store) {
  const connections = new Set<Connection>();
  const sources = createSources(connections, db);
  function seen(connection: Connection) {
    if (connection.role !== 'agent') return;
    // Closing connections report here too, and the database may already be gone by then.
    try { db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), connection.deviceId!); } catch { /* Only the last-seen time is lost. */ }
  }
  app.register(async scope => {
    await scope.register(websocket, { options: { maxPayload: 1_100_000 } });
    scope.get('/v1/connect', { websocket: true }, socket => {
      let connection: Connection | undefined;
      let alive = true;
      let windowStart = Date.now();
      let messages = 0, updates = 0;
      const timeout = setTimeout(() => socket.close(1013, 'Authentication timed out'), 5000);
      const heartbeat = setInterval(() => {
        if (!alive || (connection && !authorized(db, connection))) {
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
      }, 15_000);
      socket.on('pong', () => { alive = true; });
      socket.on('message', raw => {
        try {
          if (Date.now() - windowStart > 10_000) { messages = updates = 0; windowStart = Date.now(); }
          if (++messages > maxMessages) throw new Error('Too many messages');
          const message = messageSchema.parse(JSON.parse(raw.toString()));
          if (!small.has(message.type) && ++updates > maxUpdates) throw new Error('Too many updates');
          if (!connection) {
            if (message.type !== 'auth') throw new Error('Authenticate first');
            connection = authenticate(db, socket, message.role, message.token, message.instance);
            if (connection.role === 'agent') {
              const shares = [...connections].filter(item => item.deviceId === connection?.deviceId && item.socket.readyState === 1);
              // The same process reconnecting replaces its stale connection. Other
              // processes on that workstation keep sharing their own sessions.
              for (const previous of shares) {
                if (previous.instance === connection.instance) previous.socket.close(1008, 'Workstation reconnected');
              }
              if (shares.filter(item => item.instance !== connection?.instance).length >= maxSharesPerWorkstation) {
                connection = undefined;
                socket.close(1008, 'Too many sessions shared from this workstation');
                return;
              }
            }
            connections.add(connection);
            seen(connection);
            clearTimeout(timeout);
            send(socket, { type: 'ready', protocolVersion: 1, heartbeat: true, inputInterval, features });
            sources.publish();
            return;
          }
          if (!authorized(db, connection)) throw new Error('Access revoked');
          if (message.type === 'ping') send(socket, { type: 'pong' });
          else sources.handle(connection, message);
        } catch (error) {
          const storage = (error as { code?: string }).code === 'ERR_SQLITE_ERROR';
          if (storage) console.error('Relay storage failure:', error);
          // 1008 tells peers to stop retrying, so reserve it for rejected access or messages.
          socket.close(storage ? 1011 : 1008, storage ? 'Server storage unavailable' : 'Invalid message or authorization');
        }
      });
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        if (connection) {
          connections.delete(connection);
          seen(connection);
          sources.forget(connection);
        }
      });
    });
    scope.addHook('preClose', async () => {
      for (const connection of connections) connection.socket.terminate();
    });
  });
  app.get('/v1/devices', async request => ({ devices: devicesFor(db, userFor(db, request).id, sources.isOnline) }));
  app.patch<{ Params: { id: string } }>('/v1/devices/:id', async request => {
    const user = userFor(db, request);
    const name = renameDevice(db, user.id, request.params.id, (request.body as { name?: unknown } | null)?.name);
    for (const connection of connections) if (connection.deviceId === request.params.id) connection.name = name;
    sources.publish();
    return { device: { id: request.params.id, name } };
  });
  app.delete<{ Params: { id: string } }>('/v1/devices/:id', async (request, reply) => {
    const user = userFor(db, request);
    db.prepare('DELETE FROM devices WHERE id = ? AND user_id = ?').run(request.params.id, user.id);
    for (const connection of connections) {
      if (connection.deviceId === request.params.id && connection.userId === user.id) {
        connection.socket.close(1008, 'Workstation revoked');
      }
    }
    sources.publish();
    return reply.code(204).send();
  });
}
