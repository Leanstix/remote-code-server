# Connection protocol version 1

The HTTP API uses JSON and `Authorization: Bearer <account token>` for account routes. Register at `POST /v1/auth/register` and sign in at `POST /v1/auth/login` with an email and a password of at least 12 characters. Account tokens expire after seven days. Logout revokes the current token.

To pair, the agent sends `{ "name": "Office" }` to `POST /v1/pairings`. The response contains a code, pairingToken, and expiry. A signed-in user confirms the code through `POST /v1/pairings/approve`. The agent polls `POST /v1/pairings/status` with its pairingToken. After approval, that token becomes the device credential. Pending requests expire in ten minutes. Credentials are hashed in SQLite.

Connect to `/v1/connect` over WebSocket. Send `{ "type": "auth", "role": "agent" | "client", "token": "..." }` as the first frame. Use the device credential for agents and an account session for clients. Hosted deployments require HTTPS and WSS. Credentials stay out of URLs.

Agents publish a complete list with `{ "type": "sources", "sources": [{ "id": "...", "name": "...", "kind": "terminal", "interactive": true }] }`. Advertise only sources explicitly selected on the workstation. A source can also have kind `window`. Window capture is a future adapter.

Clients receive `sources` messages containing their online workstations and sources, then send `{ "type": "subscribe", "deviceId": "...", "sourceId": "..." }`. Agents send `{ "type": "screen", "sourceId": "...", "text": "..." }`. Terminal screens are current text snapshots. The relay keeps only the most recent snapshot in memory.

Clients send `{ "type": "input", "requestId": "unique-id", "text": "...", "enter": true }`. The relay forwards input only to the subscribed source when it is interactive. Agents return `{ "type": "result", "requestId": "...", "ok": true }` or `ok: false` with an error. Acknowledgment confirms input delivery to the terminal. The coding assistant determines when to process it. Disconnected inputs are discarded. Clients must never automatically retry an input with an unknown outcome.

Source removal or agent disconnection emits `source.closed` to subscribed clients and an updated source list. Device revocation closes the agent connection. Authorization is checked throughout each connection. The relay must never forward between different owners.

Clients can send a `key` message with `requestId` and one of `Enter`, `Escape`, `Up`, `Down`, `Left`, `Right`, `Tab`, `Space`, or `C-c`. These follow the same subscription, interactive-access, and acknowledgment rules as text input.
