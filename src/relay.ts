import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { apply, mark } from './changes.js';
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
const maxPayload = 1_100_000;
// Weak networks fall silent for long moments and come back. Three quiet heartbeats in a row are a dead link,
// and a computer keeps its place for this long after one.
const maxQuiet = 3, graceful = 60_000;
// Saves most of the traffic towards phones. Browsers and Android both understand it by themselves.
const perMessageDeflate = { threshold: 1024, serverNoContextTakeover: true, clientNoContextTakeover: true, concurrencyLimit: 4, zlibDeflateOptions: { level: 5 } };
// Peers use these only when the server names them, so older clients and servers keep working together.
const features = ['devices', 'preview', 'respond', 'compressed', 'changes'];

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
    await scope.register(websocket, { options: { maxPayload, perMessageDeflate } });
    scope.get('/v1/connect', { websocket: true }, socket => {
      let connection: Connection | undefined;
      let quiet = 0, stopped = false, heartbeatPending = false;
      let windowStart = Date.now();
      let messages = 0, updates = 0, queued = 0, queuedBytes = 0;
      let processing = Promise.resolve();
      const stop = (code: number, reason: string) => { stopped = true; socket.close(code, reason); };
      const timeout = setTimeout(() => stop(1013, 'Authentication timed out'), 20_000);
      const heartbeat = setInterval(() => {
        if (heartbeatPending || stopped) return;
        heartbeatPending = true;
        void (async () => {
          if (quiet >= maxQuiet || (connection && !await authorized(db, connection))) { stopped = true; socket.terminate(); return; }
          if (stopped || socket.readyState !== 1) return;
          quiet++;
          socket.ping();
        })().catch(() => { stopped = true; socket.terminate(); }).finally(() => { heartbeatPending = false; });
      }, 15_000);
      socket.on('pong', mark => { quiet = 0; if (connection) void sources.arrived(connection, mark.toString()).catch(() => {}); });
      socket.on('message', (raw, isBinary) => {
        if (stopped || closing) return;
        // Over a slow link the answer to a ping waits behind what is being sent, which shows just as well that someone is there.
        quiet = 0;
        let size = 0, content = '';
        let message: ReturnType<typeof messageSchema.parse>;
        try {
          if (Date.now() - windowStart > 10_000) { messages = updates = 0; windowStart = Date.now(); }
          if (++messages > maxMessages) throw new Error('Too many messages');
          // Binary messages are the same JSON, compressed.
          content = (isBinary ? gunzipSync(raw as Buffer, { maxOutputLength: maxPayload }) : raw).toString();
          size = Buffer.byteLength(content);
          message = messageSchema.parse(JSON.parse(content));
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
            await seen(authenticated);
            if (stopped || closing || socket.readyState !== 1) return;
            // From here to `ready` nothing waits, so nobody reaches a computer that does not know yet that it is connected.
            connection = authenticated;
            if (connection.role === 'agent') {
              const shares = [...connections].filter(item => item.deviceId === connection?.deviceId && item.socket.readyState === 1);
              for (const previous of [...connections]) {
                if (previous.deviceId !== connection.deviceId || previous.instance !== connection.instance) continue;
                if (connection.instance) sources.resume(previous, connection);
                previous.socket.close(1008, 'Workstation reconnected');
              }
              if (shares.filter(item => item.instance !== connection?.instance).length >= maxSharesPerWorkstation) {
                connection = undefined;
                stop(1008, 'Too many sessions shared from this workstation');
                return;
              }
            }
            connections.add(connection);
            clearTimeout(timeout);
            send(socket, { type: 'ready', protocolVersion: 1, heartbeat: true, inputInterval, features,
              // What a computer that comes back had already sent, so it can go on from there.
              ...(connection.written.size ? { holds: Object.fromEntries([...connection.written].map(([id, text]) => [id, mark(text)])) } : {}) });
            await sources.publish();
            return;
          }
          if (!await authorized(db, connection)) throw new Error('Access revoked');
          if (stopped || closing || socket.readyState !== 1) return;
          if (message.type === 'ping') send(socket, { type: 'pong' });
          else if (message.type === 'screen.changes') {
            if (connection.role !== 'agent') throw new Error('Only computers show something');
            const before = connection.written.get(message.sourceId);
            // A fresh connection starts with whole screens again, so this is never a reason to turn a computer away for good.
            try { content = apply(before, message.steps, maxPayload); } catch { stop(1013, 'Send the whole screen first'); return; }
            const screen = messageSchema.parse(JSON.parse(content));
            if (screen.type !== 'screen' || screen.sourceId !== message.sourceId) throw new Error('Not a screen');
            connection.written.set(screen.sourceId, content);
            await sources.handle(connection, screen);
          } else {
            await sources.handle(connection, message);
            if (message.type === 'screen') connection.written.set(message.sourceId, content);
          }
        }).catch(error => {
          const storage = error instanceof StorageError;
          if (storage) console.error('Relay storage failure:', error);
          stop(storage ? 1011 : 1008, storage ? 'Server storage unavailable' : 'Invalid message or authorization');
        }).finally(() => { queued--; queuedBytes -= size; });
      });
      socket.on('error', () => socket.terminate());
      socket.on('close', code => {
        stopped = true;
        clearTimeout(timeout);
        clearInterval(heartbeat);
        if (connection) {
          const left = connection;
          // Those who stop sharing say so when they close. Everyone else may be on a bad network and gets time to return.
          if (!closing && connections.has(left) && left.role === 'agent' && left.instance && left.sources.length && ![1000, 1005, 1008].includes(code)) {
            left.away = setTimeout(() => { left.away = undefined; connections.delete(left); void sources.forget(left).catch(error => console.error('Relay publication failed:', error)); }, graceful);
            left.away.unref();
          } else connections.delete(connection);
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
