# agent-session-router

An agent-agnostic webhook router: external systems (CI, monitoring alerts, chat
platforms, arbitrary webhooks) POST an event to a specific running AI coding
CLI session, and the router delivers it in. Optionally, the session's reply is
POSTed back to a `callback_url` you provide.

The core (session registry, REST API, webhook ingestion) never knows anything
about a specific agent — it only calls a `SessionAdapter` interface
(`src/adapters/SessionAdapter.ts`). v1 ships a fully working **Claude Code**
adapter (built on [Claude Code Channels](https://code.claude.com/docs/en/channels))
and a **Codex CLI** adapter stub that returns `501 Not Implemented` (see
`src/adapters/codex/CodexAdapter.ts` for the planned v1.1 approach).

## Install

```bash
npm install -g agent-session-router
agent-session-router --port 4500
```

Or from a checkout:

```bash
npm install
cp .env.example .env   # optional, defaults are fine for local use
npm run build
npm start               # or `npm run dev` for tsx watch mode
```

`agent-session-router --help` lists the flags (`--port`, `--host`,
`--data-dir`, `--callback-base-url`, `--channel-health-timeout-ms`). Each one
just sets the matching `ROUTER_*` env var, so precedence is flag > env var >
default and there is only ever one config path.

### Running a second instance

Pass **both** `--port` and `--data-dir`:

```bash
agent-session-router --port 4501 --data-dir ~/.agent-session-router-b
```

Passing only `--port` is the mistake to avoid. Both instances would share
`~/.agent-session-router/sessions.json`, and since each rewrites the whole file
from its own in-memory list, they would quietly erase each other's sessions.
The router takes a lock on its data directory and refuses to start rather than
let that happen, naming the process already holding it. A lock left behind by a
crash is reclaimed automatically — no file to delete by hand.

`callback_url` routing needs no extra flag: `callbackBaseUrl` derives from the
port, so channel replies find the right instance.

### Platform support

This package is the **run-it-on-your-own-machine** path — local development and
personal self-hosting. It is deliberately not the production/remote deployment
story; that needs a container image carrying the `claude` CLI, its credentials
and a working TTY, which doesn't exist yet (see *What's not built yet*).

| Platform | Install |
|---|---|
| macOS (arm64/x64) | Prebuilt, no toolchain needed |
| Windows (arm64/x64) | Prebuilt, no toolchain needed |
| Linux (x64/arm64) | **Compiles `node-pty` from source** |

The router needs a real pseudo-terminal, so it depends on `node-pty`, and the
current release ships no Linux prebuilt binary. On Linux the install therefore
falls back to `node-gyp` and needs a build toolchain present *before* you
install — a stock `node:*-slim` image or a minimal CI runner will fail at
install time, not at runtime:

```bash
# Debian/Ubuntu
sudo apt-get install -y python3 build-essential
```

If you containerise this yourself, use a **glibc** base (`node:22-slim`,
Debian) rather than Alpine — the native addon won't load against musl.

> **The router binds to `127.0.0.1` only.** It can spawn agent processes,
> enumerate the filesystem and hand out live terminal access to a running
> session, so it is reachable from this machine only unless you explicitly set
> `ROUTER_HOST`.
>
> **Exposing it requires a token.** Set `--auth-token` / `ROUTER_AUTH_TOKEN` and
> the API, the web UI and the terminal socket all require it — as a
> `Authorization: Bearer <token>` header, or the cookie the browser gets from
> the `/login` form. Without a token set, the router **refuses to start** on a
> non-loopback interface rather than warning and continuing.
>
> A token is defence in depth, not a substitute for an authenticating proxy. If
> you publish this over a tunnel, put an identity layer (e.g. Cloudflare Access)
> in front of the whole hostname as well.

Requires:
- Node.js 20+
- The `claude` CLI installed and on `PATH` (or in one of the standard install
  locations — see `src/adapters/claude/processManager.ts`)
- A Claude Pro/Max or Console account with Channels available (research
  preview feature as of writing)

## API

- `POST /sessions` — `{ agentType: 'claude' | 'codex', workDir: string, metadata?: object }` → `201` with the created `SessionRecord`, `501` for `codex` (not implemented yet), `400` if `workDir` doesn't exist, or `403` if it is outside the permitted roots (see `ROUTER_ALLOWED_ROOTS`, which defaults to your home directory).
- `GET /sessions` — list, optional `?agentType=` / `?status=` filters.
- `GET /sessions/:id` — `404` if missing.
- `DELETE /sessions/:id` — stops the session, `204`.
- `POST /webhooks/:sessionId` — `{ content: string, callback_url?: string, meta?: object }` → `202` once the event is handed to the session. `404` if the session doesn't exist, `409` if it isn't running, `400` if `callback_url` is not an https URL to a public address.
- `GET /sessions/:id/events` — recent events/replies for that session (useful when you didn't pass a `callback_url`).

## How the Claude adapter works

MCP servers are spawned *by* Claude Code, not by an external process, so the
router can't attach a "channel" to a session directly. Instead, for each
Claude session:

1. The router spawns the `claude` CLI itself as a child process, pointed at a
   generated per-session `.mcp.json` (`~/.agent-session-router/sessions/<id>/.mcp.json`).
2. That config registers `src/adapters/claude/channelServer.ts` as an MCP
   channel server. Claude Code spawns *that* script itself, over stdio, as
   normal MCP behavior.
3. `channelServer.ts` also runs a small local HTTP listener (port allocated
   per session) — this is what the router actually talks to: `POST /inject`
   to push an event in, and the channel's `reply` MCP tool POSTs replies back
   to the router's internal `/internal/adapters/claude/:sessionId/reply` route.

**First-run dialogs are auto-accepted.** A real interactive TTY shows two
one-time prompts per session — the workspace-trust check, and the warning from
`--dangerously-load-development-channels`. `processManager.ts` watches the pty
output for them and sends `\r`, since the router runs on behalf of a single
trusted local user. No manual approval is needed.

## Testing

```bash
npm test
```

Unit tests (`test/unit/`) cover the registry, webhook validation, the HTTP
API end-to-end against a mock adapter, the Codex stub's `501` behavior, and
the callback client — none of them spawn a real `claude` process.

### Manual end-to-end smoke test (requires a real `claude` install)

1. Start the router: `npm start`.
2. Create a session:
   ```bash
   curl -X POST http://127.0.0.1:4500/sessions \
     -H 'content-type: application/json' \
     -d '{"agentType":"claude","workDir":"/absolute/path/to/some/project"}'
   ```
3. Poll `GET /sessions/:id` until `status` is `running`. First start in a new
   folder takes a few seconds — the `claude` cold start, the MCP handshake and
   the channel port bind are all on that path.
4. Fire a webhook with a callback URL (any endpoint you control that logs
   its POST body):
   ```bash
   curl -X POST http://127.0.0.1:4500/webhooks/<id> \
     -H 'content-type: application/json' \
     -d '{"content":"CI build #42 failed on main","callback_url":"https://example.com/echo"}'
   ```
5. Confirm the event shows up as a `<channel source="router-channel" ...>`
   tag in the Claude Code session's output, and that once Claude calls the
   `reply` tool, your callback endpoint receives the POST.
6. `DELETE /sessions/:id` and confirm the `claude` process (and its channel
   subprocess) exit.

## What's not built yet (by design, see the plan)

- Codex CLI adapter (stub only — real implementation should bridge to
  `codex app-server`'s `turn/steer` / `thread/inject_items`; see
  `raysonmeng/agent-bridge` for prior art).
- Content/header-based routing across multiple candidate sessions — v1 uses
  explicit `POST /webhooks/:sessionId` addressing only.
- Reattaching to sessions across a router restart (any `running` session
  found in the snapshot on boot is marked `stopped`, not resumed).
