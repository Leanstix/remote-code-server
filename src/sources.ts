import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { messageSchema } from './protocol.js';
import { authorized, send, type Connection } from './connections.js';
import type { Store } from './store.js';
import { devicesFor } from './pairing.js';

type Message = z.infer<typeof messageSchema>;

export function createSources(connections: Set<Connection>, db: Store) {
  let closing = false;
  const pending = new Map<string, { agent: Connection; client: Connection; requestId: string; sourceId: string;
    timer: ReturnType<typeof setTimeout> }>();
  const active = async () => {
    const peers = [...connections].filter(item => item.socket.readyState === 1);
    const valid = await Promise.all(peers.map(item => authorized(db, item)));
    return peers.filter((item, index) => valid[index] && connections.has(item) && item.socket.readyState === 1);
  };
  // One workstation can run several sharing processes, so the source picks the connection.
  const agentOf = async (client: Connection, target?: { deviceId: string; sourceId: string }) => (await active()).find(item => item.role === 'agent'
    && item.userId === client.userId && item.deviceId === target?.deviceId
    && item.sources.some(source => source.id === target?.sourceId));
  const agentFor = (client: Connection) => agentOf(client, client.subscription);

  function forward(client: Connection, agent: Connection, sourceId: string, requestId: string, message: object, patience = 30_000) {
    if (closing) return;
    if ([...pending.values()].filter(request => request.client === client).length >= 16) throw new Error();
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      send(client.socket, { type: 'result', requestId, ok: false,
        error: 'Delivery is unknown. Check the shared source before sending again.' });
    }, patience);
    pending.set(id, { agent, client, requestId, sourceId, timer });
    send(agent.socket, { ...message, requestId: id, sourceId });
  }

  const isOnline = (deviceId: string) => [...connections].some(item => item.socket.readyState === 1 && item.role === 'agent' && item.deviceId === deviceId);

  let publication = Promise.resolve();
  async function publishNow() {
    if (closing) return;
    const online = await active();
    for (const client of online.filter(item => item.role === 'client')) {
      if (closing) return;
      if (client.watching) {
        const connected = new Set(online.filter(item => item.role === 'agent').map(item => item.deviceId));
        const devices = await devicesFor(db, client.userId, id => connected.has(id));
        if (closing) return;
        const snapshot = JSON.stringify(devices);
        if (snapshot !== client.devices) { client.devices = snapshot; send(client.socket, { type: 'devices', devices }); }
      }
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

  function publish() {
    if (closing) return Promise.resolve();
    const next = publication.then(publishNow);
    publication = next.catch(() => {});
    return next;
  }

  async function forget(connection: Connection) {
    for (const [id, request] of pending) {
      if (request.client === connection || request.agent === connection) {
        clearTimeout(request.timer);
        pending.delete(id);
        send(request.client.socket, { type: 'result', requestId: request.requestId,
          ok: false, error: 'Connection lost. Delivery is unknown. Check the shared source before sending again.' });
      }
    }
    await publish();
  }

  async function handle(connection: Connection, message: Message) {
    if (closing) return;
    if (connection.role === 'agent') {
      if (message.type === 'sources') {
        if (new Set(message.sources.map(source => source.id)).size !== message.sources.length) throw new Error();
        const siblings = (await active()).filter(item => item !== connection && item.role === 'agent' && item.deviceId === connection.deviceId);
        if (siblings.some(item => item.sources.some(shared => message.sources.some(source => source.id === shared.id)))) throw new Error();
        connection.sources = message.sources;
        for (const id of connection.screens.keys()) {
          if (!message.sources.some(source => source.id === id && source.kind !== 'window')) connection.screens.delete(id);
        }
        for (const id of connection.frames.keys()) {
          if (!message.sources.some(source => source.id === id && source.kind === 'window')) connection.frames.delete(id);
        }
        await publish();
        return;
      }
      if (message.type === 'screen' || message.type === 'frame') {
        if (!connection.sources.some(source => source.id === message.sourceId && (message.type === 'frame' ? source.kind === 'window' : source.kind !== 'window'))) throw new Error();
        if (message.type === 'frame') connection.frames.set(message.sourceId, message);
        else {
          if (message.sessions && !connection.sources.some(source => source.id === message.sourceId && source.aiWorkspace)) throw new Error();
          connection.screens.set(message.sourceId, message);
        }
        for (const client of await active()) {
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
        if (await authorized(db, request.client)) {
          if (message.openedSourceId && !connection.sources.some(source => source.id === message.openedSourceId && source.workspaceId === request.sourceId)) {
            send(request.client.socket, { type: 'result', requestId: request.requestId, ok: false, error: 'The opened conversation is unavailable.' });
          } else send(request.client.socket, { ...message, requestId: request.requestId });
        }
        return;
      }
      throw new Error();
    }
    if (message.type === 'watch') {
      connection.watching = true;
      await publish();
      return;
    }
    if (message.type === 'preview') {
      const agent = await agentOf(connection, message);
      if (!agent) return;
      const screen = agent.screens.get(message.sourceId);
      const said = screen?.messages?.filter(item => item.who !== 'step').at(-1)?.text;
      const frame = agent.frames.get(message.sourceId);
      // The end of a terminal is what changed last. Trailing blank rows would hide it.
      send(connection.socket, { type: 'preview', deviceId: message.deviceId, sourceId: message.sourceId,
        ...(frame ? { jpeg: frame.jpeg } : { text: (said ?? screen?.text ?? '').trimEnd().slice(-1_000) }) });
      return;
    }
    if (message.type === 'subscribe') {
      connection.subscription = { deviceId: message.deviceId, sourceId: message.sourceId };
      const agent = await agentFor(connection);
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
    if (message.type === 'respond') {
      const agent = await agentOf(connection, message);
      const source = agent?.sources.find(source => source.id === message.sourceId);
      const refuse = (error: string) => send(connection.socket, { type: 'result', requestId: message.requestId, ok: false, error });
      const waiting = source?.waiting?.find(item => item.id === message.waitingId);
      if (!agent || !waiting) { refuse('That was already answered, or the conversation closed.'); return; }
      if (!source?.interactive) throw new Error();
      const reply = message.reply;
      if ((typeof reply === 'string') !== (waiting.kind === 'approval')) throw new Error();
      const text = typeof reply === 'string' ? `/${reply} ${waiting.id}` : `/answer ${waiting.id} ${JSON.stringify(reply)}`;
      if (text.length > 8_000) { refuse('That answer is too long.'); return; }
      // Every agent already accepts these commands as ordinary messages.
      forward(connection, agent, message.sourceId, message.requestId, { type: 'input', text, enter: true });
      return;
    }
    if (message.type === 'prepareDictation' || message.type === 'dictate') {
      const agent = await agentFor(connection), source = agent?.sources.find(source => source.id === connection.subscription?.sourceId);
      if (source && !source.interactive) throw new Error();
      if (!agent || source?.dictation === undefined) {
        send(connection.socket, { type: 'result', requestId: message.requestId, ok: false, error: 'This conversation does not take dictation now.' });
        return;
      }
      // A slow computer needs a while for the last piece, and nothing is delivered that could be sent twice.
      forward(connection, agent, source.id, message.requestId, message, 120_000);
      return;
    }
    if (message.type === 'input' || message.type === 'key' || message.type === 'pointer' || message.type === 'scroll' || message.type === 'drag'
      || message.type === 'keepUnlocked') {
      const agent = await agentFor(connection);
      if (!agent) {
        send(connection.socket, { type: 'result', requestId: message.requestId, ok: false,
          error: 'The shared source closed. Nothing was sent.' });
        return;
      }
      const source = agent.sources.find(source => source.id === connection.subscription?.sourceId);
      if (!source?.interactive) throw new Error();
      if (message.type === 'keepUnlocked' && source.keepUnlocked === undefined) throw new Error();
      if (['pointer', 'scroll', 'drag'].includes(message.type) && source.kind !== 'window') throw new Error();
      forward(connection, agent, connection.subscription!.sourceId, message.requestId, message);
      return;
    }
    throw new Error();
  }
  async function close() {
    closing = true;
    for (const request of pending.values()) clearTimeout(request.timer);
    pending.clear();
    await publication;
  }

  return { handle, publish, forget, isOnline, close };
}
