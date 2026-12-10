import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { messageSchema } from './protocol.js';
import { authenticate, authorized, send, type Connection } from './connections.js';
import { userFor } from './auth.js';
import type { Store } from './store.js';

export function registerRelay(app: FastifyInstance, db: Store) {
  const connections = new Set<Connection>();
  app.register(async scope => {
    await scope.register(websocket, { options: { maxPayload: 100_000 } });
    scope.get('/v1/connect', { websocket: true }, socket => {
      let connection: Connection | undefined;
      let alive = true;
      const timeout = setTimeout(() => socket.close(1008, 'Authentication required'), 5000);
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
          const message = messageSchema.parse(JSON.parse(raw.toString()));
          if (!connection) {
            if (message.type !== 'auth') throw new Error('Authenticate first');
            connection = authenticate(db, socket, message.role, message.token);
            for (const previous of connections) {
              if (connection.role === 'agent' && previous.deviceId === connection.deviceId) {
                previous.socket.close(1008, 'Workstation reconnected');
              }
            }
            connections.add(connection);
            clearTimeout(timeout);
            send(socket, { type: 'ready', protocolVersion: 1 });
            return;
          }
          if (!authorized(db, connection)) throw new Error('Access revoked');
          throw new Error('Unsupported message');
        } catch { socket.close(1008, 'Invalid message or authorization'); }
      });
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        if (connection) connections.delete(connection);
      });
    });
    scope.addHook('preClose', async () => {
      for (const connection of connections) connection.socket.terminate();
    });
  });
  app.delete<{ Params: { id: string } }>('/v1/devices/:id', async (request, reply) => {
    const user = userFor(db, request);
    db.prepare('DELETE FROM devices WHERE id = ? AND user_id = ?').run(request.params.id, user.id);
    for (const connection of connections) {
      if (connection.deviceId === request.params.id && connection.userId === user.id) {
        connection.socket.close(1008, 'Workstation revoked');
      }
    }
    return reply.code(204).send();
  });
}
