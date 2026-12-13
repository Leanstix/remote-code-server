import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { messageSchema } from './protocol.js';
import { authorized, send, type Connection } from './connections.js';
import type { Store } from './store.js';

type Message = z.infer<typeof messageSchema>;

export function createSources(connections: Set<Connection>, db: Store) {
  const pending = new Map<string, { agent: Connection; client: Connection; requestId: string; sourceId: string;
    timer: ReturnType<typeof setTimeout> }>();
  const active = () => [...connections].filter(item => item.socket.readyState === 1 && authorized(db, item));
  // One workstation can run several sharing processes, so the source picks the connection.
  const agentFor = (client: Connection) => active().find(item => item.role === 'agent'
    && item.userId === client.userId && item.deviceId === client.subscription?.deviceId
    && item.sources.some(source => source.id === client.subscription?.sourceId));

  function publish() {
    const online = active();
    for (const client of online.filter(item => item.role === 'client')) {
      const sources = online.filter(item => item.role === 'agent' && item.userId === client.userId)
        .flatMap(agent => agent.sources.map(source => ({ ...source, deviceId: agent.deviceId, deviceName: agent.name })));
      send(client.socket, { type: 'sources', sources });
      if (client.subscription && !sources.some(source => source.deviceId === client.subscription?.deviceId
        && source.id === client.subscription?.sourceId)) {
        client.subscription = undefined;
        send(client.socket, { type: 'source.closed' });
      }
    }
  }

  function forget(connection: Connection) {
    for (const [id, request] of pending) {
      if (request.client === connection || request.agent === connection) {
        clearTimeout(request.timer);
        pending.delete(id);
        send(request.client.socket, { type: 'result', requestId: request.requestId,
          ok: false, error: 'Connection lost. Delivery is unknown. Check the shared source before sending again.' });
      }
    }
    publish();
  }

  function handle(connection: Connection, message: Message) {
    if (connection.role === 'agent') {
      if (message.type === 'sources') {
        if (new Set(message.sources.map(source => source.id)).size !== message.sources.length) throw new Error();
        const siblings = active().filter(item => item !== connection && item.role === 'agent' && item.deviceId === connection.deviceId);
        if (siblings.some(item => item.sources.some(shared => message.sources.some(source => source.id === shared.id)))) throw new Error();
        connection.sources = message.sources;
        for (const id of connection.screens.keys()) {
          if (!message.sources.some(source => source.id === id && source.kind !== 'window')) connection.screens.delete(id);
        }
        for (const id of connection.frames.keys()) {
          if (!message.sources.some(source => source.id === id && source.kind === 'window')) connection.frames.delete(id);
        }
        publish();
        return;
      }
      if (message.type === 'screen' || message.type === 'frame') {
        if (!connection.sources.some(source => source.id === message.sourceId && (message.type === 'frame' ? source.kind === 'window' : source.kind !== 'window'))) throw new Error();
        if (message.type === 'frame') connection.frames.set(message.sourceId, message);
        else {
          if (message.sessions && !connection.sources.some(source => source.id === message.sourceId && source.aiWorkspace)) throw new Error();
          connection.screens.set(message.sourceId, message);
        }
        for (const client of active()) {
          if (client.userId === connection.userId && client.subscription?.deviceId === connection.deviceId
            && client.subscription?.sourceId === message.sourceId && client.socket.bufferedAmount < 256_000) {
            send(client.socket, message);
          }
        }
        return;
      }
      if (message.type === 'result') {
        const request = pending.get(message.requestId);
        if (request?.agent !== connection) return;
        clearTimeout(request.timer);
        pending.delete(message.requestId);
        if (authorized(db, request.client)) {
          if (message.openedSourceId && !connection.sources.some(source => source.id === message.openedSourceId && source.workspaceId === request.sourceId)) {
            send(request.client.socket, { type: 'result', requestId: request.requestId, ok: false, error: 'The opened conversation is unavailable.' });
          } else send(request.client.socket, { ...message, requestId: request.requestId });
        }
        return;
      }
      throw new Error();
    }
    if (message.type === 'subscribe') {
      connection.subscription = { deviceId: message.deviceId, sourceId: message.sourceId };
      const agent = agentFor(connection);
      if (!agent) {
        // Sources can close while a selection is in transit. Foreign and missing
        // sources get the same answer, so nothing about other accounts is revealed.
        connection.subscription = undefined;
        send(connection.socket, { type: 'source.closed' });
        return;
      }
      send(connection.socket, { type: 'subscribed', ...connection.subscription });
      const frame = agent.frames.get(message.sourceId);
      if (frame) send(connection.socket, frame);
      else send(connection.socket, agent.screens.get(message.sourceId) ?? { type: 'screen', sourceId: message.sourceId, text: '' });
      return;
    }
    if (message.type === 'input' || message.type === 'key' || message.type === 'pointer' || message.type === 'scroll' || message.type === 'drag'
      || message.type === 'keepUnlocked') {
      const agent = agentFor(connection);
      if (!agent) {
        send(connection.socket, { type: 'result', requestId: message.requestId, ok: false,
          error: 'The shared source closed. Nothing was sent.' });
        return;
      }
      const source = agent.sources.find(source => source.id === connection.subscription?.sourceId);
      if (!source?.interactive) throw new Error();
      if (message.type === 'keepUnlocked' && source.keepUnlocked === undefined) throw new Error();
      if (['pointer', 'scroll', 'drag'].includes(message.type) && source.kind !== 'window') throw new Error();
      if ([...pending.values()].filter(request => request.client === connection).length >= 16) throw new Error();
      const id = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        send(connection.socket, { type: 'result', requestId: message.requestId, ok: false,
          error: 'Delivery is unknown. Check the shared source before sending again.' });
      }, 30_000);
      pending.set(id, { agent, client: connection, requestId: message.requestId, sourceId: connection.subscription!.sourceId, timer });
      send(agent.socket, { ...message, requestId: id, sourceId: connection.subscription!.sourceId });
      return;
    }
    throw new Error();
  }
  return { handle, publish, forget };
}
