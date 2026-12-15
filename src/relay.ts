import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { messageSchema } from './protocol.js';
import { authenticate, authorized, send, type Connection } from './connections.js';
import { userFor } from './auth.js';
import { devicesFor, renameDevice } from './pairing.js';
import { StorageError, type Store } from './store.js';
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
  let closing = false;
  async function seen(connection: Connection) {
    if (connection.role !== 'agent') return;
    // Closing connections report here too, and the database may already be gone by then.
    try { await db.query('UPDATE devices SET last_seen = $1 WHERE id = $2', [Date.now(), connection.deviceId!]); } catch { /* Only the last-seen time is lost. */ }
  }
  app.register(async scope => {
    await scope.register(websocket, { options: { maxPayload: 1_100_000 } });
    scope.get('/v1/connect', { websocket: true }, socket => {
      let connection: Connection | undefined;
      let alive = true, stopped = false, heartbeatPending = false;
      let windowStart = Date.now();
      let messages = 0, updates = 0, queued = 0, queuedBytes = 0;
      let processing = Promise.resolve();
      const stop = (code: number, reason: string) => { stopped = true; socket.close(code, reason); };
      const timeout = setTimeout(() => stop(1013, 'Authentication timed out'), 5000);
      const heartbeat = setInterval(() => {
        if (heartbeatPending || stopped) return;
        heartbeatPending = true;
        void (async () => {
          if (!alive || (connection && !await authorized(db, connection))) { stopped = true; socket.terminate(); return; }
          if (stopped || socket.readyState !== 1) return;
          alive = false;
          socket.ping();
        })().catch(() => { stopped = true; socket.terminate(); }).finally(() => { heartbeatPending = false; });
      }, 15_000);
      socket.on('pong', () => { alive = true; });
      socket.on('message', raw => {
        if (stopped || closing) return;
        const size = Buffer.byteLength(raw.toString());
        let message: ReturnType<typeof messageSchema.parse>;
        try {
          if (Date.now() - windowStart > 10_000) { messages = updates = 0; windowStart = Date.now(); }
          if (++messages > maxMessages) throw new Error('Too many messages');
          message = messageSchema.parse(JSON.parse(raw.toString()));
          if (!small.has(message.type) && ++updates > maxUpdates) throw new Error('Too many updates');
        } catch { stop(1008, 'Invalid message or authorization'); return; }
        // Database operations can wait. Bound the retained messages and media while preserving wire order.
        if (queued >= maxMessages || queuedBytes + size > 2_200_000) { stop(1013, 'Server is busy; reconnect'); return; }
        queued++; queuedBytes += size;
        processing = processing.then(async () => {
          if (stopped || closing || socket.readyState !== 1) return;
          if (!connection) {
            if (message.type !== 'auth') throw new Error('Authenticate first');
            const authenticated = await authenticate(db, socket, message.role, message.token, message.instance);
            if (stopped || closing || socket.readyState !== 1) return;
            connection = authenticated;
            if (connection.role === 'agent') {
              const shares = [...connections].filter(item => item.deviceId === connection?.deviceId && item.socket.readyState === 1);
              for (const previous of shares) {
                if (previous.instance === connection.instance) previous.socket.close(1008, 'Workstation reconnected');
              }
              if (shares.filter(item => item.instance !== connection?.instance).length >= maxSharesPerWorkstation) {
                connection = undefined;
                stop(1008, 'Too many sessions shared from this workstation');
                return;
              }
            }
            connections.add(connection);
            await seen(connection);
            if (stopped || closing || socket.readyState !== 1) return;
            clearTimeout(timeout);
            send(socket, { type: 'ready', protocolVersion: 1, heartbeat: true, inputInterval, features });
            await sources.publish();
            return;
          }
          if (!await authorized(db, connection)) throw new Error('Access revoked');
          if (stopped || closing || socket.readyState !== 1) return;
          if (message.type === 'ping') send(socket, { type: 'pong' });
          else await sources.handle(connection, message);
        }).catch(error => {
          const storage = error instanceof StorageError;
          if (storage) console.error('Relay storage failure:', error);
          stop(storage ? 1011 : 1008, storage ? 'Server storage unavailable' : 'Invalid message or authorization');
        }).finally(() => { queued--; queuedBytes -= size; });
      });
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        stopped = true;
        clearTimeout(timeout);
        clearInterval(heartbeat);
        if (connection) {
          connections.delete(connection);
          if (!closing) {
            void seen(connection);
            void sources.forget(connection).catch(error => console.error('Relay publication failed:', error));
          }
        }
      });
    });
    scope.addHook('preClose', async () => {
      closing = true;
      await sources.close();
      await Promise.all([...connections].map(seen));
      for (const connection of connections) connection.socket.terminate();
    });
  });
  app.get('/v1/devices', async request => ({ devices: await devicesFor(db, (await userFor(db, request)).id, sources.isOnline) }));
  app.patch<{ Params: { id: string } }>('/v1/devices/:id', async request => {
    const user = await userFor(db, request);
    const name = await renameDevice(db, user.id, request.params.id, (request.body as { name?: unknown } | null)?.name);
    for (const connection of connections) if (connection.deviceId === request.params.id) connection.name = name;
    await sources.publish();
    return { device: { id: request.params.id, name } };
  });
  app.delete<{ Params: { id: string } }>('/v1/devices/:id', async (request, reply) => {
    const user = await userFor(db, request);
    await db.query('DELETE FROM devices WHERE id = $1 AND user_id = $2', [request.params.id, user.id]);
    for (const connection of connections) {
      if (connection.deviceId === request.params.id && connection.userId === user.id) {
        connection.socket.close(1008, 'Workstation revoked');
      }
    }
    await sources.publish();
    return reply.code(204).send();
  });
}
