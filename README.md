# Remote Code: Server

Remote Code is a developer tool for monitoring and interacting with explicitly shared workstation applications and terminal sessions from an Android phone.

## Planned scope

Authentication, device pairing and revocation, source authorization, and a WebSocket relay for terminal output and selected application-window images. The service can run on a developer-owned host. Higher-frame-rate video transport remains planned.

## Status

Working development backend with persistent SQLite accounts, revocable sessions, browser-approved pairing, workstation revocation, and an authenticated WebSocket relay. The relay isolates account owners and forwards explicitly shared sources, text screens, bounded JPEG window images, scaled pointer actions, navigation keys, and acknowledged input.

## Run locally

Requires Node.js 24 or newer.

```sh
npm ci
npm run build
npm test
npm start
```

The default address is `http://127.0.0.1:3001`. Data is stored in `data/remote-code.sqlite`. Back up the database using SQLite backup tools. Account tokens expire after seven days. Passwords use scrypt and credentials are hashed before storage.

| Setting | Default | Purpose |
| --- | --- | --- |
| HOST | 127.0.0.1 | Listening interface |
| PORT | 3001 | HTTP port |
| DATABASE_PATH | data/remote-code.sqlite | Persistent database |
| ALLOWED_ORIGINS | Empty | Comma-separated web origins for separate web hosting |
| TRUST_PROXY | Empty | Reverse proxy to believe for client addresses: `loopback` or comma-separated addresses/CIDRs |

Run the web client on port 5173. Its development proxy forwards `/v1` HTTP and WebSocket requests here. For remote access, place the API behind HTTPS with WebSocket upgrades enabled. The agent initiates its connection to this API.

Rate limits apply per client address. Behind a reverse proxy, set `TRUST_PROXY` (for example `loopback` when the proxy runs on the same host); otherwise every user shares the proxy's single limit. Leave it empty when clients connect directly, since forwarded addresses can be forged.

The relay processes terminal content in plaintext in server memory. TLS protects transport when HTTPS/WSS is configured. The latest terminal screen or window image is kept in memory for each live source. Window images are forwarded only to an authorized client subscribed to that source. View-only sources reject input. Durable transcript history and end-to-end encryption are pending.

The current relay runs as one process. Multi-instance routing, password recovery, email verification, and dedicated assistant integrations remain planned. The workstation must stay awake and connected. See [the connection protocol](docs/protocol.md).

## Operational tests

Run `npm run build && npm test`. The suite exercises real HTTP/WebSocket peers, SQLite persistence, account isolation, rate limits, revocation, unknown delivery, and bounded media/input.

With the agent and web repositories beside this one, `npm run test:workspace` runs the complete phone-to-terminal scenario with nothing mocked.

See the [shared test catalogue and pending device/desktop acceptance cases](docs/operational-integrity.md). CI runs on pull requests. Preserve individual micro commits.

## Related repositories

- [remote-code-web](https://github.com/Leanstix/remote-code-web)
- [remote-code-android](https://github.com/Leanstix/remote-code-android)
- [remote-code-agent](https://github.com/Leanstix/remote-code-agent)
- [remote-code-vscode](https://github.com/Leanstix/remote-code-vscode)

## License

License selection is pending. No open-source license has been granted yet.
