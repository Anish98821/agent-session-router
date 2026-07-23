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

## Setup

```bash
npm install
cp .env.example .env   # optional, defaults are fine for local use
npm run build
npm start               # or `npm run dev` for tsx watch mode
```

Requires:
- Node.js 20+
- The `claude` CLI installed and on `PATH` (or in one of the standard install
  locations — see `src/adapters/claude/processManager.ts`)
- A Claude Pro/Max or Console account with Channels available (research
  preview feature as of writing)

## API

- `POST /sessions` — `{ agentType: 'claude' | 'codex', workDir: string, metadata?: object }` → `201` with the created `SessionRecord`, or `501` for `codex` (not implemented yet).
- `GET /sessions` — list, optional `?agentType=` / `?status=` filters.
- `GET /sessions/:id` — `404` if missing.
- `DELETE /sessions/:id` — stops the session, `204`.
- `POST /webhooks/:sessionId` — `{ content: string, callback_url?: string, meta?: object }` → `202` once the event is handed to the session. `404` if the session doesn't exist, `409` if it isn't running.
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

**Known manual step:** starting a session uses
`--dangerously-load-development-channels`, which shows a one-time
confirmation dialog in the spawned Claude Code process on first start per
session. This is acceptable for personal/single-user use (which this is
built for) but means the full webhook → Claude → reply loop isn't
automatable end-to-end in CI yet — see the manual smoke test below.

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
3. Watch the router's logs — the spawned `claude` process will show a
   one-time confirmation dialog for `--dangerously-load-development-channels`.
   Approve it in that process's own terminal/output the first time.
4. Poll `GET /sessions/:id` until `status` is `running`.
5. Fire a webhook with a callback URL (any endpoint you control that logs
   its POST body):
   ```bash
   curl -X POST http://127.0.0.1:4500/webhooks/<id> \
     -H 'content-type: application/json' \
     -d '{"content":"CI build #42 failed on main","callback_url":"https://example.com/echo"}'
   ```
6. Confirm the event shows up as a `<channel source="router-channel" ...>`
   tag in the Claude Code session's output, and that once Claude calls the
   `reply` tool, your callback endpoint receives the POST.
7. `DELETE /sessions/:id` and confirm the `claude` process (and its channel
   subprocess) exit.

## What's not built yet (by design, see the plan)

- Codex CLI adapter (stub only — real implementation should bridge to
  `codex app-server`'s `turn/steer` / `thread/inject_items`; see
  `raysonmeng/agent-bridge` for prior art).
- Content/header-based routing across multiple candidate sessions — v1 uses
  explicit `POST /webhooks/:sessionId` addressing only.
- Reattaching to sessions across a router restart (any `running` session
  found in the snapshot on boot is marked `stopped`, not resumed).
