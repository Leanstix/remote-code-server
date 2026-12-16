import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { messageSchema } from './protocol.js';
import { changes, firstRoom, mark, newest, nextStep } from './changes.js';
import { authorized, send, type Connection } from './connections.js';
import type { Store } from './store.js';
import { devicesFor } from './pairing.js';

type Message = z.infer<typeof messageSchema>;
const shown = 'shown';
// Numbered pieces of a recording can be sent twice without harm, everything else is never repeated.
const again = (message: object) => 'part' in message && message.part !== undefined ? { retry: true } : {};
const reconnecting = (agent: Connection) => `${agent.name ?? 'Your computer'} has a weak connection and is reconnecting. Nothing was sent. Try again in a moment.`;

export function createSources(connections: Set<Connection>, db: Store) {
  let closing = false;
  const pending = new Map<string, { agent: Connection; client: Connection; requestId: string; sourceId: string;
    timer: ReturnType<typeof setTimeout>; retry?: boolean }>();
  const active = async () => {
    const here = (item: Connection) => item.socket.readyState === 1 || !!item.away;
    const peers = [...connections].filter(here);
    const valid = await Promise.all(peers.map(item => authorized(db, item)));
    // A computer may have come back on a new connection while this was looked up. Then that one counts, instead of neither.
    const newest = (item: Connection): Connection => item.next ? newest(item.next) : item;
    return [...new Set(peers.filter((_, index) => valid[index]).map(newest))].filter(item => connections.has(item) && here(item));
  };
  // One workstation can run several sharing processes, so the source picks the connection.
  const agentOf = async (client: Connection, target?: { deviceId: string; sourceId: string }) => (await active()).find(item => item.role === 'agent'
    && item.userId === client.userId && item.deviceId === target?.deviceId
    && item.sources.some(source => source.id === target?.sourceId));
  const agentFor = (client: Connection) => agentOf(client, client.subscription);

  function forward(client: Connection, agent: Connection, sourceId: string, requestId: string, message: object, patience = 60_000) {
    if (closing) return;
    if ([...pending.values()].filter(request => request.client === client).length >= 16) throw new Error();
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      send(client.socket, { type: 'result', requestId, ok: false, ...again(message),
        error: 'Delivery is unknown. Check the shared source before sending again.' });
    }, patience);
    pending.set(id, { agent, client, requestId, sourceId, timer, ...again(message) });
    send(agent.socket, { ...message, requestId: id, sourceId });
  }

  // What clients that just lost their connection had on screen, for when they come back.
  const left = new Map<string, { text: string; at: number }>();
  const leftAs = (client: Connection, target: { deviceId: string; sourceId: string }, text: string) => [client.userId, target.deviceId, target.sourceId, mark(text)].join('/');
  function remember(client: Connection) {
    const target = client.subscription;
    if (!target?.changes) return;
    for (const [key, { at }] of left) if (Date.now() - at > 120_000 || left.size >= 200) left.delete(key);
    // The last screen may never have arrived.
    for (const text of [target.before, target.shown]) if (text) left.set(leftAs(client, target, text), { text, at: Date.now() });
  }
  function recall(client: Connection, target: { deviceId: string; sourceId: string }, holds: string) {
    // The old connection of a phone often looks alive for a while after the phone has come back.
    for (const { userId, subscription } of connections) {
      if (userId !== client.userId || subscription?.deviceId !== target.deviceId || subscription.sourceId !== target.sourceId) continue;
      for (const text of [subscription.shown, subscription.before]) if (text && mark(text) === holds) return text;
    }
    return left.get([client.userId, target.deviceId, target.sourceId, holds].join('/'))?.text;
  }

  // Shows a client the newest there is. On a slow link the next one waits until the last has arrived, instead of queueing behind it.
  function show(client: Connection, agent: Connection) {
    const subscription = client.subscription;
    // Clients pass over everything before the answer to their request, so it comes first.
    if (!subscription || subscription.opening) return;
    const frame = agent.frames.get(subscription.sourceId);
    if (subscription.sending >= (frame ? 2 : 1) || client.socket.bufferedAmount >= 256_000) { subscription.stale = true; return; }
    const screen = agent.screens.get(subscription.sourceId) ?? { type: 'screen' as const, sourceId: subscription.sourceId, text: '' };
    const part = subscription.changes ? newest(screen, subscription.room) : screen, text = JSON.stringify(frame ?? part);
    subscription.stale = !frame && part !== screen && JSON.stringify(screen) !== text;
    if (subscription.stale) subscription.room += subscription.step;
    if (frame || !subscription.changes || subscription.shown === undefined) send(client.socket, text);
    else {
      if (text === subscription.shown) { if (subscription.stale) show(client, agent); return; }
      const steps = JSON.stringify({ type: 'screen.changes', sourceId: subscription.sourceId, steps: changes(subscription.shown, text) });
      send(client.socket, steps.length < text.length ? steps : text);
    }
    if (!frame) { subscription.before = subscription.shown; subscription.shown = text; }
    subscription.sending++; subscription.at = performance.now();
    if (client.socket.readyState === 1) client.socket.ping(shown);
  }
  // Every client answers a ping once it has received everything before it.
  async function arrived(client: Connection, mark: string) {
    const subscription = client.subscription;
    if (mark !== shown || !subscription) return;
    subscription.sending = Math.max(0, subscription.sending - 1);
    subscription.step = nextStep(subscription.step, performance.now() - subscription.at);
    if (!subscription.stale || closing) return;
    const agent = await agentFor(client);
    if (agent && client.subscription === subscription && subscription.stale) show(client, agent);
  }

  const isOnline = (deviceId: string) => [...connections].some(item => (item.socket.readyState === 1 || item.away) && item.role === 'agent' && item.deviceId === deviceId);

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
        .flatMap(agent => agent.sources.map(source => ({ ...source, deviceId: agent.deviceId, deviceName: agent.name, ...(agent.away ? { away: true } : {}) })));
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
    if (connection.role === 'client') remember(connection);
    for (const [id, request] of pending) {
      // An agent that comes back tells how everything ended that it had already received.
      if (request.client === connection || (request.agent === connection && !connection.away)) {
        clearTimeout(request.timer);
        pending.delete(id);
        send(request.client.socket, { type: 'result', requestId: request.requestId,
          ok: false, ...(request.retry ? { retry: true } : {}), error: 'Connection lost. Delivery is unknown. Check the shared source before sending again.' });
      }
    }
    await publish();
  }

  // The same sharing process on a new connection goes on where its old one broke off.
  function resume(previous: Connection, next: Connection) {
    clearTimeout(previous.away); previous.away = undefined;
    next.sources = previous.sources; next.written = previous.written; next.screens = previous.screens; next.frames = previous.frames;
    for (const request of pending.values()) if (request.agent === previous) request.agent = next;
    previous.next = next; connections.delete(previous); connections.add(next);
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
        for (const id of connection.written.keys()) if (!message.sources.some(source => source.id === id)) connection.written.delete(id);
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
            && client.subscription?.sourceId === message.sourceId) show(client, connection);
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
      const subscription: Connection['subscription'] = connection.subscription = { deviceId: message.deviceId, sourceId: message.sourceId, changes: message.changes, opening: true, sending: 0, room: firstRoom, step: firstRoom, at: 0 };
      const agent = await agentFor(connection);
      if (connection.subscription !== subscription) return;
      if (!agent) {
        // Sources can close while a selection is in transit. Foreign and missing
        // sources get the same answer, so nothing about other accounts is revealed.
        connection.subscription = undefined;
        send(connection.socket, { type: 'source.closed' });
        return;
      }
      const held = message.changes && message.holds ? recall(connection, message, message.holds) : undefined;
      if (held !== undefined) { subscription.shown = held; subscription.room = Infinity; }
      // Whoever sees the same as before is told so, as nothing else would come.
      send(connection.socket, { type: 'subscribed', deviceId: message.deviceId, sourceId: message.sourceId, ...(held === undefined ? {} : { kept: true }) });
      subscription.opening = false;
      show(connection, agent);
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
      if (agent.away) { refuse(reconnecting(agent)); return; }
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
      if (agent.away) { send(connection.socket, { type: 'result', requestId: message.requestId, ok: false, error: reconnecting(agent), retry: true }); return; }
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
      if (agent.away) { send(connection.socket, { type: 'result', requestId: message.requestId, ok: false, error: reconnecting(agent) }); return; }
      forward(connection, agent, connection.subscription!.sourceId, message.requestId, message);
      return;
    }
    throw new Error();
  }
  async function close() {
    closing = true;
    for (const request of pending.values()) clearTimeout(request.timer);
    pending.clear();
    for (const connection of connections) clearTimeout(connection.away);
    await publication;
  }

  return { handle, publish, forget, resume, arrived, isOnline, close };
}
