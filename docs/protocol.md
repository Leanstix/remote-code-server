# Connection protocol version 1

The HTTP API uses JSON and `Authorization: Bearer <account token>` for account routes. Register at `POST /v1/auth/register` and sign in at `POST /v1/auth/login` with an email and a password of at least 12 characters. Account tokens expire after seven days. Logout revokes the current token.

To pair, the agent sends `{ "name": "Office" }` to `POST /v1/pairings`. The response contains a code, pairingToken, and expiry. A signed-in user confirms the code through `POST /v1/pairings/approve`, optionally with a `name` for the computer that replaces the one the agent sent. The agent polls `POST /v1/pairings/status` with its pairingToken. After approval, that token becomes the device credential. Pending requests expire in ten minutes. Credentials are hashed in PostgreSQL.

Connect to `/v1/connect` over WebSocket. Send `{ "type": "auth", "role": "agent" | "client", "token": "..." }` as the first frame. Use the device credential for agents and an account session for clients. Hosted deployments require HTTPS and WSS. Credentials stay out of URLs.

Agents add an optional `instance` to `auth`: a random identifier that stays the same for the lifetime of one sharing process. A workstation can keep up to 16 sharing processes connected, each advertising its own sources with unique IDs. Reconnecting with the same `instance` replaces that process's previous connection only. Agents that omit `instance` replace each other.

Agents publish a complete list with `{ "type": "sources", "sources": [{ "id": "...", "name": "...", "kind": "terminal", "interactive": true }] }`. Advertise only sources explicitly selected on the workstation. A source can also have kind `window` and send the image messages documented below.

Clients receive `sources` messages containing their online workstations and sources, then send `{ "type": "subscribe", "deviceId": "...", "sourceId": "..." }`. Agents send `{ "type": "screen", "sourceId": "...", "text": "..." }`. Terminal screens are current text snapshots. The relay keeps only the most recent snapshot in memory.

Clients send `{ "type": "input", "requestId": "unique-id", "text": "...", "enter": true }`. The relay forwards input only to the subscribed source when it is interactive. Agents return `{ "type": "result", "requestId": "...", "ok": true }` or `ok: false` with an error. Acknowledgment confirms input delivery to the selected application or terminal. The coding assistant determines when to process it. Disconnected inputs are discarded. Clients must never automatically retry an input with an unknown outcome.

Source removal, or an agent closing its connection normally, emits `source.closed` to subscribed clients and an updated source list. Subscribing to a source that is missing, already closed, or owned by another account also returns `source.closed` and keeps the connection open. Input without an available source returns `ok: false` and is never queued. Device revocation closes the agent connection. Authorization is checked throughout each connection. The relay must never forward between different owners.

The server answers `{ "type": "ready", "protocolVersion": 1, "heartbeat": true, "inputInterval": 50 }` after authentication. When `heartbeat` is true, agents and clients may send `{ "type": "ping" }` and receive `{ "type": "pong" }`. A peer that hears nothing for several pings in a row should treat the link as dead and reconnect. The server itself allows three, because weak networks fall silent for long moments: a phone changing networks or a workstation waking from sleep otherwise keeps a socket that looks open but delivers nothing. Peers must not send `ping` to a server that does not advertise `heartbeat`.

A server that supports more than the original messages lists them in `features` of `ready`: `devices`, `preview`, `respond`, `compressed` and `changes`, described below. Clients must not send those messages to a server that does not list them, because unknown messages close the connection with 1008.

`inputInterval` is the shortest time in milliseconds a client should leave between input messages. Clients use 200 when it is absent. A connection may send 400 messages in ten seconds, of which at most 100 may be anything other than input, `result` or `ping`; exceeding either closes it with 1008.

Close code 1008 means the credential or message was rejected; peers must not retry automatically. Code 1013 (slow connection or authentication deadline), 1011 (server storage failure), and ordinary disconnects are temporary; peers reconnect and authenticate again.

Clients can send a `key` message with `requestId` and one of `Enter`, `Escape`, `Up`, `Down`, `Left`, `Right`, `Tab`, `Space`, or `C-c`, plus `Backspace`, `Delete`, `Insert`, `Home`, `End`, `PageUp`, `PageDown`, F1–F12, A–Z, and 0–9. An optional `modifiers` array accepts `Control`, `Alt`, `Shift`, `Meta`, and `Primary`. `Primary` resolves to Command on macOS application windows and Control on Windows, Linux, and tmux. `C-c` always sends Control+C. These follow the same subscription, interactive-access, and acknowledgment rules as text input.

## Weak networks

Conversations are sent whole, so on a slow link each update would queue behind the one before. These things prevent that:

- **Compressed.** With the `compressed` feature, an agent may send any message as a binary WebSocket message holding the same JSON, compressed with gzip. Towards clients the server uses the WebSocket compression that browsers and Android negotiate by themselves.
- **Changes.** With the `changes` feature, an agent may follow a `screen` with `{ "type": "screen.changes", "sourceId": "...", "steps": [...] }`. The steps build the exact JSON text of the next `screen` from that of the one before: a string is new text, and `[from, length]` copies from the previous text, counted in UTF-16 units. A client that sends `"changes": true` in `subscribe` receives the same in place of a `screen` when it is shorter. Changes that do not fit close the connection with 1013.
- **Newest first.** The first screen on a new connection holds only the end of a long conversation, about 4,000 letters. The rest follows as changes, in steps that grow on a quick connection and shrink on a slow one.
- **Going on after a break.** Each side can name the last screen it has by its mark, a hash of its JSON text (`mark` in `src/changes.ts`). `ready` tells a returning agent what the server has in `holds`, by source, and a client sends the mark of its own last screen as `holds` in `subscribe`. If the server still knows that screen, `subscribed` says `"kept": true` and changes continue from it. Otherwise everything starts with a new first screen.
- **One at a time.** The server sends a client the next screen only when the last has arrived, and then the newest. It knows from a WebSocket ping sent behind each screen. Agents do the same with `ping` and `pong`.
- **Holding a place.** When an agent connection breaks without closing normally (1000 or no code), its sources stay listed for 60 seconds with `"away": true`. Input is refused meanwhile and never delivered later. When the same `instance` authenticates again it takes over the sources, and may repeat the `result` of requests from the old connection. Results for unknown requests are ignored.

A `dictate` message can carry `part`, counting from 0. Numbered parts may be sent again when their fate is unknown, which a result with `"retry": true` says.

## Computers

`GET /v1/devices` returns `{ "devices": [{ "id": "...", "name": "...", "online": true, "lastSeen": 1765632000000 }] }`. A computer is online while at least one of its agent connections is open. `lastSeen` is a time in milliseconds, or `null` when it has never connected. An agent may stay connected with an empty source list, which makes the computer show as online without sharing anything. `PATCH /v1/devices/:id` with `{ "name": "..." }` renames a computer, and `DELETE /v1/devices/:id` revokes it.

With the `devices` feature, a client sends `{ "type": "watch" }` once after `ready`. The server answers with `{ "type": "devices", "devices": [...] }` in the same shape, and sends it again whenever a computer of that account connects, disconnects, is renamed, added, or removed.

## Previews

With the `preview` feature, a client sends `{ "type": "preview", "deviceId": "...", "sourceId": "..." }` to see what a source shows without subscribing to it. The server answers once with `{ "type": "preview", "deviceId": "...", "sourceId": "...", "jpeg": "..." }` for a window or `"text"` for a terminal or conversation, taken from the latest screen it holds. Text is the last 1,000 characters, or the last thing said in a conversation, and is empty when there is no screen yet. Nothing is answered for a source that is gone or belongs to another account.

## Application window images

An agent advertising `kind: "window"` sends a `frame` message with `sourceId`, integer `frameId`, `width`, `height`, and a JPEG `jpeg` field encoded as base64. The encoded image is limited to 1,000,000 characters and dimensions to 4096 pixels on each axis. Window frames and terminal text use separate caches. Subscription restores the latest available frame. Images are discarded when a source is removed. Slow clients skip frames to avoid a backlog.

A client sends `pointer` with `requestId`, the displayed `frameId`, normalized `x` and `y` in the inclusive range 0 to 1, and `button` of `left` or `right`. These actions require an interactive window belonging to the client's account. The agent validates the image age and dimensions before mapping the point to the native window. Taps older than five seconds or referring to changed dimensions fail through a `result` acknowledgment. Clients should request a fresh view and let the user retry.

The existing `input` and `key` messages also apply to interactive windows. A window text input can set `enter: false` to type without submission. An acknowledgment confirms delivery to the application input system. The application determines how to process that input.

## Keeping the workstation unlocked

A locked workstation refuses window input. An agent that can prevent automatic locking adds `keepUnlocked` to its window source: the current state, `false` unless the owner chose otherwise. Sources without the field do not offer the choice.

A client changes it with `{ "type": "keepUnlocked", "requestId": "...", "on": true }`, which follows the same subscription, interactive-access, and acknowledgment rules as input. The agent answers with a `result` and publishes its sources again with the new state, so every client shows it. The state belongs to one sharing process and ends with it. It only prevents locking after inactivity. It never unlocks a workstation, changes its settings, or stops someone from locking it. Clients should say that anyone at the workstation can use it in the meantime.

## Scrolling, dragging, and multiline text

Interactive windows accept `scroll` with `requestId`, `frameId`, normalized `x`/`y`, and signed integer `deltaX`/`deltaY` steps. Each axis is bounded to −20 through 20, and at least one must be nonzero. Positive values scroll right or down inside the application.

A `drag` includes `requestId`, the initial displayed `frameId`, 2–64 normalized `points`, an optional `button` (default `left`), and `durationMs` between 100 and 3000 (default 500). The agent performs one bounded mouse-down/move/mouse-up operation and releases the button on failure. Both actions use the pointer frame age and geometry checks and acknowledgment rules. They are rejected for terminal sources.

Text supports up to 8000 characters including newlines and tabs. The agent normalizes CRLF/CR to LF and rejects other control characters. Native keyboard adapters use Shift+Enter for application newlines before optional final submission. Wayland uses the approved Clipboard portal to paste literal UTF-8 text, including newlines and tabs, and places that text in the workstation clipboard. The application controls their behavior. The tmux adapter uses bracketed paste when the target supports it, preserves literal newlines, and presses Enter only when `enter` is true. The relay does not interpret the text as a shell command or decide when the assistant accepts it.

## AI workspace

A project-level chat source advertises `aiWorkspace: true`. Its `screen` can include a bounded `sessions` array of `{provider: "codex" | "claude", id, name, status?: "working" | "ready", openIn?}`. `openIn` names where the conversation is open on the computer, such as `VS Code`, in at most 40 characters. The agent puts those first. The latest complete catalog is cached with its text and restored on subscription. Clients send `/new <provider>`, `/open <provider> <session-id>`, `/refresh`, or `/close <source-id>` as complete `input` messages to that workspace. The agent validates existing IDs against the shared project; arbitrary project paths and executables are not accepted.

Opened chat sources advertise `workspaceId`, `provider`, and `sessionId`. They carry `openIn` while the conversation is open elsewhere on the computer. Clients then show it without a message box, and the agent refuses replies with an explanation. The agent publishes the updated source list before acknowledging an open request with `openedSourceId`. The relay accepts that target only when it belongs to the requested workspace on the same agent connection. Clients switch only after a matching success acknowledgment and an authoritative source-list entry matching the workspace and device. Creation requests with unknown delivery are never replayed automatically.

## Conversations

A chat source may report `status`, either `working` or `ready`, and up to five `waiting` items: things the assistant cannot continue without. A waiting item is `{ id, kind: "approval", title, detail? }` or `{ id, kind: "question", title, questions: [{ id, question, options, many?, full?, about? }] }`. A question without options expects free text. `many` allows several answers. `question` holds at most 500 characters and an option 200; a longer question ends with a note, and `full` carries up to 4,000 characters of it. `about` describes the options in the same order, each with an optional `text` and an optional `preview`, such as code, to show as plain text. Clients may ignore `full` and `about`. Items disappear from the source list once they are settled, wherever that happened.

A chat source whose assistant can be adjusted reports up to three `settings`: `{ id: "permissions" | "model" | "effort", value?, options: [{ value, label, about? }] }`. `value` is missing when the computer uses something that is not on the list. A client changes one by sending the complete prompt `/set <id> <value>` with `input`; the new value arrives with the next source list. The agent accepts only values it listed. Clients may ignore `settings`.

Its `screen` may carry `messages` next to `text`: the same conversation split into `{ who: "you" | "assistant" | "step", text, detail? }`, at most 400 entries. A step is something the assistant did, with its output or change in `detail`. Clients that do not know `messages` show `text`.

With the `respond` feature, a client settles a waiting item without subscribing: `{ "type": "respond", "requestId", "deviceId", "sourceId", "waitingId", "reply" }`. The reply is `"approve"` or `"decline"` for an approval, or an object with a list of answers for each question ID. It needs an interactive source of the client's account and is acknowledged with `result` like other input. An item that was already settled returns `ok: false`.

## Dictation

A chat source whose computer can turn speech into text carries `dictation`: how much of what that needs is on the computer, from 0 to 100. Below 100, a client sends `{ "type": "prepareDictation", "requestId" }` to start the download, about 160 MB once per computer. The agent acknowledges with `result` once the download runs, and `dictation` in the source list shows how far it is.

At 100, a client records and sends the pieces in order as `{ "type": "dictate", "requestId", "dictationId", "audio", "last", "language"? }`. `dictationId` is the same for one recording, `audio` is base64 of mono 16 kHz G.711 µ-law with at most 200,000 characters, and `language` is the two-letter code of the language spoken. Without it the computer recognises the language. Every piece is acknowledged with `result`. The one for the last piece carries `text`, empty when nothing was said, and may take up to two minutes. The text is never sent to the assistant: the client puts it in its message box. A recording lasts at most five minutes.

Both follow the subscription and interactive-access rules of input. The relay passes audio on and keeps none of it. Clients that see no `dictation` must not send these messages, because older servers close the connection on them and leave the field out.
