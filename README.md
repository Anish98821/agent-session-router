<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Anish98821/agent-session-router/main/docs/assets/banner-on-dark.png" />
    <img src="https://raw.githubusercontent.com/Anish98821/agent-session-router/main/docs/assets/banner-on-light.png" alt="agent session router" width="420" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-session-router"><img src="https://img.shields.io/npm/v/agent-session-router?color=06b5e1&labelColor=222" alt="npm" /></a>
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-555?labelColor=222" alt="MIT" /></a>
  <a href="https://github.com/Anish98821/agent-session-router/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Anish98821/agent-session-router/ci.yml?label=ci&labelColor=222" alt="CI" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20-555?labelColor=222" alt="Node 20+" /></a>
</p>

<p align="center">
  <a href="https://asr.anishu.dev"><strong>Website</strong></a> ·
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/docs/architecture.md">Architecture</a> ·
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/docs/adapters.md">Adapters</a> ·
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anish98821/agent-session-router/main/docs/assets/shots/dashboard-light.webp" alt="The web UI dashboard: sessions grouped by project, with live status" width="820" />
</p>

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
personal self-hosting.

For running it on a Linux box or in a container, `deploy/` carries a reference
Dockerfile, a compose file and notes on the two credentials involved. Treat it
as a **sketch that has not been run yet**: it is traced against the source but
no image has been built from it. `deploy/README.md` lists exactly what is
unverified.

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
> the `/login` form. That includes inbound `POST /webhooks/:id`, so CI and
> monitoring senders need it too. Without a token set, the router **refuses to
> start** on a non-loopback interface rather than warning and continuing.
>
> **Or manage keys from the web UI** at `/settings` (the gear in the topbar, or
> `⌘K` → "Settings and access keys"): create as many named keys as you like and
> revoke them one at a time.
> Keys are stored **hashed** in `ROUTER_DATA_DIR` and survive restarts; a key's
> value is shown exactly once, because the router keeps no copy of it.
>
> Each key has a **scope**. `admin` is everything; `webhook` can post an event
> to a session and nothing else — no session list, no filesystem, **no
> terminal**. Give CI a `webhook` key: with a single shared token, a leaked CI
> credential is an interactive shell on your machine, and with a scoped one it
> can only send your agent a message.
>
> If `ROUTER_AUTH_TOKEN` is set it wins, and the UI refuses to manage keys at
> all — the deployment owns that secret, not the app.
>
> **A 6-digit web UI PIN** can be set in the same place. It is a *second factor*
> over the browser and the terminal, never a credential: 6 digits is ~20 bits,
> which a distributed attack exhausts in about an hour, so it is not something
> to expose a port behind. What it does is re-lock an unattended browser after
> 30 minutes idle, which a cookie-borne key never does on its own. It never
> applies to bearer-token calls, so webhook senders are unaffected. Wrong PINs
> lock out globally after 5 attempts; presenting an admin key as a bearer token
> clears that, so you can always recover with `curl`.
>
> A token is defence in depth, not a substitute for an authenticating proxy. If
> you publish this over a tunnel, put an identity layer (e.g. Cloudflare Access)
> in front of the whole hostname as well.
>
> **Behind a tunnel, a loopback source address means nothing.** `cloudflared`
> connects from localhost, so every request through it looks local. The router
> detects proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`, …) and, once it
> has seen one, refuses both *creating the first key* and *disabling
> authentication* — even from localhost — for the rest of the process. If you
> genuinely need to do either, stop the tunnel, or move
> `~/.agent-session-router/auth.json` aside and restart.

Requires:
- Node.js 20+
- The `claude` CLI installed and on `PATH` (or in one of the standard install
  locations — see `src/adapters/claude/processManager.ts`)
- A Claude Pro/Max or Console account with Channels available (research
  preview feature as of writing)

## API

- `POST /sessions` — `{ agentType: 'claude' | 'codex', workDir: string, name?: string, metadata?: object }` → `201` with the created `SessionRecord`, `501` for `codex` (not implemented yet), `400` if `workDir` doesn't exist, or `403` if it is outside the permitted roots (see `ROUTER_ALLOWED_ROOTS`, which defaults to your home directory).
- `GET /sessions` — list, optional `?agentType=` / `?status=` filters. Each record carries a derived `projectRoot` (the enclosing git repository, else the `workDir` itself), which the web UI groups by.
- `GET /sessions/:id` — `404` if missing.
- `PATCH /sessions/:id` — `{ name: string | null }` → `200` with the updated record. Renames the session; `null` or `""` clears the name. `400` if `name` is missing from the body, longer than 80 characters, or contains control characters. Allowed at any status — it touches no process. See "Naming sessions" below.
- `POST /sessions/:id/resume` — relaunches a stopped session with its conversation intact → `202` with the record in `starting`. `409` if it is already running or has no resumable conversation, `501` if the agent type doesn't support it. See "Resuming a session after a restart" below.
- `DELETE /sessions/:id` — stops the session, `204`.
- `POST /webhooks/:sessionId` — `{ content: string | ContentBlock[], callback_url?: string, meta?: object }` → `202` with `{ eventId }` once the event is handed to the session. `404` if the session doesn't exist, `409` if it isn't running, `400` if `callback_url` is not an https URL to a public address. A body that isn't a JSON envelope is taken as the content verbatim, so `curl -d 'build failed'` works with no content-type. See "Content blocks" below for the array form.
- `GET /sessions/:id/events` — recent events/replies for that session (useful when you didn't pass a `callback_url`).
- `GET /clusters` — every cluster with its `memberIds`. `POST /clusters` — `{ name }` → `201`; `400` if the name is empty, over 60 characters, has control characters or is already taken. `PATCH /clusters/:id` — `{ name }` renames. `DELETE /clusters/:id` — `204`; its sessions keep running but leave the cluster. See "Clusters" below.
- `PUT /sessions/:id/cluster` — `{ clusterId: string | null }` → `200` with the updated record. Puts the session in that cluster (moving it out of any other), or takes it out with `null`. `404` for an unknown cluster.
- `GET /clusters/:id/messages` — the recent session-to-session messages in that cluster, including ones the router blocked and why.
- `GET /auth/status` — `{ required, source: 'env' | 'stored' | 'none', canManageKeys }`. Public, so the UI can render before it has a credential. Never returns a key or its hash.
- `GET /auth/keys` — `{ keys, currentKeyId }`. Hashes are never included; `currentKeyId` marks the key the caller is using.
- `POST /auth/keys` — `{ name, scope: 'admin' | 'webhook' }` → `201` with `{ token, key }`. **The only time a key's plaintext is returned.** `400` on an unknown scope, `409` if `ROUTER_AUTH_TOKEN` owns access, `403` if creating the *first* key from off-machine.
- `DELETE /auth/keys/:id` — revokes one key, `204`. Every other key keeps working. `409` on the last admin key (create another first, or turn auth off), `404` if unknown.
- `DELETE /auth/token` — turns authentication off entirely, `204`. `409` if access is env-managed or the router is bound to a non-loopback address.
- `POST /auth/pin` — `{ pin }`, 6 digits → `201`. Sets or replaces the web UI PIN, invalidating every existing unlock. `POST /auth/pin/unlock` exchanges the PIN for an unlock cookie (`401` wrong, `429` locked out). `DELETE /auth/pin` removes it, `204`.

Any request from a browser (cookie-authenticated) gets `423 Locked` while the UI PIN is unlocked; bearer-token calls are never affected.

### Content blocks

`content` is **either a string or an array of blocks**. The string form is not
legacy and is not going away — it is what `curl -d 'text'` and the lenient
raw-body path produce, and it stays the shape most senders use.

```jsonc
{
  "content": [
    { "type": "text",  "text": "here is the annotated screenshot" },
    { "type": "image", "data": "iVBORw0KGgo…", "mimeType": "image/png" }
  ]
}
```

- The block shape is **MCP's**, not the Anthropic API's, because the hop that
  carries these into a session is an MCP notification from `channelServer.ts`.
  Blocks pass through untranslated.
- `data` is **bare base64 — no `data:` prefix**, no whitespace, no base64url.
  Each of those is a `400` with a message saying so, rather than being repaired.
- `mimeType` must be one of `image/png`, `image/jpeg`, `image/gif`,
  `image/webp`. **`image/svg+xml` is deliberately excluded**: an inline SVG can
  carry script, and the web UI renders event content that arrived from an
  external sender.
- Caps: 64 kB per text block, 4 MB per image block (measured on the base64
  string), 16 blocks, and an 8 MB request body — the body limit is the real
  outer bound on one request.
- Anything that isn't a text or image block is a `400`. An unknown block is
  never forwarded half-understood.

Both spellings are collapsed to one array by `toContentBlocks()` in
`src/lib/content.ts`; consumers should use it rather than branching on the union
themselves.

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
- *Reattaching* to the original agent process across a router restart. The
  router owns the pty, so the process dies with it and any `running` session in
  the snapshot is marked `stopped` on boot. Sessions can be **resumed** instead
  — see below — which restores the conversation but not the process.

## Projects

Sessions are grouped in the web UI by the project they sit in — the enclosing
git repository if there is one, otherwise the working directory itself. So a
session at `repo/` and one at `repo/app/` appear under the same project.

Nothing to configure and nothing to create: the grouping is derived from
`workDir` on every boot, so existing sessions are grouped retroactively. Each
project header carries a **＋** that starts a session already pointed at that
folder, and `Ctrl/Cmd+K` lists projects for jumping and for spawning into.

## Naming sessions

A session can carry a name, so a rail full of sessions in the same repo reads as
what each one is *for* rather than as a column of identical folder names. Set it
when you create the session, or rename it later from the pencil next to the
title in the detail pane:

```bash
curl -X PATCH http://127.0.0.1:4500/sessions/sess_abc123 \
  -H 'content-type: application/json' \
  -d '{"name":"nightly deploy"}'
```

Renaming touches no process, so it works on a stopped or errored session too —
labelling the one that broke is half the reason to want names at all. Send
`null` or `""` to clear the name.

Unnamed sessions are not second-class: the UI falls back to the path relative to
the project root, and then to the short session id, so every row is always
distinguishable.

If you were labelling sessions with a `name` key in `metadata` before this
existed, those names still work — they are promoted onto the record the first
time the router restores it, and the metadata alias is dropped once you rename
the session explicitly.

## Clusters

A cluster is a named group of sessions that can message each other, with the
router in the middle. Create one on the dashboard (**New cluster**), then add
sessions to it from the cluster card or from a session's Overview tab. A session
is in at most one cluster.

Inside a cluster each session's agent gets two more channel tools:

- `cluster_members` — who is in the cluster: id, name, status and folder.
- `send_to(session, text)` — message one of them by id or name. It arrives in
  the recipient like a webhook event, marked `source="session"` with the
  sender's id and name. When the recipient answers it with `reply`, the router
  sends the answer back to the sender.

The rules:

- **The cluster is the boundary.** A session can only reach sessions in its own
  cluster, checked on every message. A session in no cluster can't message
  anyone.
- **Sessions are told.** When you add a session to a cluster, the router sends
  it a notice naming the cluster, the other sessions in it and how to reach
  them; the sessions already there get a one-line note that it joined. Leaving,
  being removed and the cluster being deleted are announced the same way, and a
  session that starts or resumes already in a cluster gets the same briefing.
  Notices say no reply is needed and don't count toward the limits below.
- **Only you create clusters and add sessions.** Agents can message within a
  cluster; they can't change who is in it or spawn sessions into it.
- **Everything goes through the router**, so every message is in the cluster's
  log, both sessions' Activity tabs and the dashboard, where the line to a
  session lights up while messages pass.
- **Loop guards.** A back-and-forth stops after 4 messages (ask, answer, follow
  up, answer). Each direction between two sessions is capped at 10 messages per
  5 minutes, and a whole cluster at 60 per 10 minutes. Anything over a limit is
  refused, logged as blocked, and the sending agent is told why.

`cluster_members` and `send_to` are pre-approved like `reply`, so they never
stop on a permission prompt. Messages from other sessions are labelled as
untrusted input in the agent's instructions — they are another agent's words,
not yours.

## Resuming a session after a restart

`POST /sessions/:id/resume` relaunches a stopped session's agent with its
conversation intact, keeping the same session id, workDir and metadata — so
webhook senders and callbacks pointed at that id keep working. Responds `202`
with the record in `starting`; poll `GET /sessions/:id` for the transition.

```bash
curl -X POST http://127.0.0.1:4500/sessions/sess_abc123/resume
```

In the web UI a **Resume** button appears in the session header when the
session can be resumed.

What does *not* carry over: the pid, the channel port, the channel token and
the terminal scrollback are all new, and anything the agent was doing mid-turn
when the router stopped is lost. Recorded events/replies are also gone, since
`EventStore` is in-memory.

The action is only offered when the agent's conversation is actually still on
disk, rechecked on every boot — so a transcript deleted between runs means no
Resume button rather than a button that fails. A session that never received an
event has no conversation to resume. `409` means the session is running, has no
recorded conversation id, or its transcript is gone; `501` means the agent type
doesn't support resuming at all (the Codex stub).
