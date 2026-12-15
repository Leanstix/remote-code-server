# Remote Code: Server

Remote Code is a developer tool for monitoring and interacting with explicitly shared workstation applications and terminal sessions from an Android phone.

## Status

Working backend with persistent PostgreSQL accounts, revocable sessions, browser-approved pairing, named computers with their online state, and an authenticated WebSocket relay. The relay isolates account owners and forwards explicitly shared sources, text screens, bounded JPEG window images, scaled pointer actions, navigation keys, and acknowledged input.

## Run locally

Requires Node.js 24 or newer and PostgreSQL (tested with version 17). Start a local development database using Docker Compose, or use an existing PostgreSQL database:

```sh
npm ci
docker compose up -d --wait
cp .env.example .env
npm run build
node --env-file=.env dist/main.js
```

The default address is `http://127.0.0.1:3001`. The server applies versioned migrations in a transaction before accepting requests. A database connection is required; there is no fallback database. Account tokens expire after seven days. Passwords use scrypt and credentials are hashed before storage. `.env` is not automatically loaded by `npm start`; use the explicit Node command above locally, or set environment variables in your hosting dashboard.

| Setting | Default | Purpose |
| --- | --- | --- |
| HOST | 127.0.0.1 | Listening interface |
| PORT | 3001 | HTTP port |
| DATABASE_URL | Required | PostgreSQL connection URL supplied by your database provider |
| DATABASE_SCHEMA | public | Lowercase schema name; a custom schema is created on startup |
| DATABASE_POOL_MAX | 5 | Maximum connections per server process, from 1 to 50 |
| ALLOWED_ORIGINS | Empty | Comma-separated web origins for separate web hosting |
| TRUST_PROXY | Empty | Reverse proxy to believe for client addresses: `loopback` or comma-separated addresses/CIDRs |

Run the web client on port 5173. Its development proxy forwards `/v1` HTTP and WebSocket requests here. For remote access, place the API behind HTTPS with WebSocket upgrades enabled. The agent initiates its connection to this API.

## Deployment and database operations

For a hosted Node service, build with `npm ci && npm run build` and start with `npm start`. Configure `DATABASE_URL`, `HOST=0.0.0.0`, and `ALLOWED_ORIGINS` for your public web application. The hosting service may supply `PORT`. Store the connection URL as a secret; use the provider's TLS connection settings. `DATABASE_PATH` is no longer used.

Use a dedicated database. The database role needs permission to create tables and indexes in the selected schema (and to create the schema when using a custom name). Migrations use an advisory transaction lock to serialize startup. Keep the default `public` schema when your managed connection pooler does not support custom PostgreSQL startup options. Set `DATABASE_POOL_MAX` within the provider's connection limit, allowing connections for migrations, backups and other applications.

Back up PostgreSQL using your provider's backup facilities or `pg_dump --format=custom --file=remote-code.dump "$DATABASE_URL"`. Restore into a separate database with `pg_restore --dbname="$RESTORE_DATABASE_URL" remote-code.dump`, then verify accounts and devices before switching traffic. Backups contain authentication data and need restricted access.

Existing SQLite files are not imported automatically. Preserve any old database and its backups. If it contains accounts or paired devices that must survive, export and migrate those records separately before switching a live service; starting against a new PostgreSQL database creates an empty account/device store.

The Compose configuration is for local development only and uses a disposable password. Data survives container restarts in a named volume; `docker compose down -v` deletes it.

Rate limits apply per client address. Behind a reverse proxy, set `TRUST_PROXY` (for example `loopback` when the proxy runs on the same host); otherwise every user shares the proxy's single limit. Leave it empty when clients connect directly, since forwarded addresses can be forged.

The relay processes terminal content in plaintext in server memory. TLS protects transport when HTTPS/WSS is configured. The latest terminal screen or window image is kept in memory for each live source. Window images are forwarded only to an authorized client subscribed to that source. View-only sources reject input. Durable transcript history and end-to-end encryption are pending.

The current relay runs as one process. Multi-instance routing, password recovery, email verification, and higher-frame-rate video remain planned. The workstation must stay awake and connected. See [the connection protocol](docs/protocol.md).

## Operational tests

Use a disposable PostgreSQL database; tests create and drop isolated schemas. Never point `TEST_DATABASE_URL` at production. The Compose development database can be used locally:

```sh
export TEST_DATABASE_URL=postgresql://remote_code:local_development_only@127.0.0.1:5432/remote_code
npm run build && npm test
```

The suite exercises real HTTP/WebSocket peers, PostgreSQL persistence, concurrent registration and pairing, transaction rollback, account isolation, rate limits, revocation, unknown delivery, and bounded media/input. CI supplies a PostgreSQL 17 service.

With the agent and web repositories beside this one, `npm run test:workspace` runs the complete phone-to-terminal scenario with nothing mocked. It also requires `TEST_DATABASE_URL`, tmux and Playwright Chromium; its isolated schema is reused across the server crash/restart and removed afterward.

See the [shared test catalogue and pending device/desktop acceptance cases](docs/operational-integrity.md). CI runs on pull requests. Preserve individual micro commits.

## Related repositories

- [remote-code-web](https://github.com/Leanstix/remote-code-web)
- [remote-code-android](https://github.com/Leanstix/remote-code-android)
- [remote-code-agent](https://github.com/Leanstix/remote-code-agent)
- [remote-code-vscode](https://github.com/Leanstix/remote-code-vscode)

## License

MIT. See [LICENSE](LICENSE).
