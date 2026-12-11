<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Anish98821/agent-session-router/main/docs/assets/banner-on-dark.png" />
    <img src="https://raw.githubusercontent.com/Anish98821/agent-session-router/main/docs/assets/banner-on-light.png" alt="agent session router" width="260" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-session-router"><img src="https://img.shields.io/npm/v/agent-session-router?style=flat-square&color=cb3837&logo=npm&logoColor=white" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/agent-session-router"><img src="https://img.shields.io/npm/l/agent-session-router?style=flat-square&color=blue" alt="MIT license" /></a>
  <a href="https://github.com/Anish98821/agent-session-router/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Anish98821/agent-session-router/ci.yml?style=flat-square&label=ci" alt="CI status" /></a>
</p>

<p align="center">
  <a href="https://asr.anishu.dev">Website</a> ·
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/docs/manual.md">User manual</a> ·
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/docs/architecture.md">Architecture</a> ·
  <a href="https://github.com/Anish98821/agent-session-router/blob/main/CHANGELOG.md">Changelog</a>
</p>

**Send webhooks straight into a running coding-agent session, and get its reply back.**

- **Events in.** CI failures, alerts, chat messages: anything that can `POST` reaches
  the session you address, mid-conversation.
- **Replies out.** Pass a `callback_url` and the agent's answer is posted back to it.
- **A web UI for you.** Every session grouped by project, with a live terminal,
  an activity log and one-click resume after a restart.
- **Sessions that talk.** Put sessions in a cluster and they can message each
  other, with the router in the middle and loop guards on.

## Install

```bash
npm install -g agent-session-router
agent-session-router
```

The web UI is at `http://127.0.0.1:4500`. You need Node 20+ and the `claude` CLI
on `PATH`, signed in to an account with
[Channels](https://code.claude.com/docs/en/channels). On Linux, `node-pty`
compiles from source, so install `python3` and `build-essential` first.

## Quickstart

Start a session from the web UI, or from the shell:

```bash
curl -X POST http://127.0.0.1:4500/sessions \
  -H 'content-type: application/json' \
  -d '{"agentType":"claude","workDir":"/path/to/project"}'
```

Then send it something:

```bash
curl -X POST http://127.0.0.1:4500/webhooks/<session-id> \
  -d 'CI build #42 failed on main'
```

The event lands in the session as a channel message. Send a JSON body with a
`callback_url` to have the reply posted back.

## API

| Endpoint | What it does |
| --- | --- |
| `POST /sessions` | Start a session in a folder |
| `GET /sessions`, `GET /sessions/:id` | List sessions, or show one |
| `PATCH /sessions/:id` | Rename a session |
| `POST /sessions/:id/resume` | Relaunch a stopped session with its conversation intact |
| `DELETE /sessions/:id` | Stop a session |
| `POST /webhooks/:sessionId` | Deliver an event (text, or text and images) |
| `GET /sessions/:id/events` | Recent events and replies |
| `/clusters` | Create, rename and delete clusters, and read their messages |
| `/auth/*` | Access keys and the web UI PIN |

Request and response shapes are in the
[user manual](https://github.com/Anish98821/agent-session-router/blob/main/docs/manual.md#api).

## Exposing it

The router binds to `127.0.0.1` and refuses to listen anywhere else without a
token. Create access keys in the web UI under **Settings**: `admin` keys for you,
`webhook` keys for CI (they can post events and nothing else). If you put it
behind a tunnel, add an identity layer such as Cloudflare Access too. Details are
in the [user manual](https://github.com/Anish98821/agent-session-router/blob/main/docs/manual.md#platform-support).

## CLI reference

```
agent-session-router [options]
  --port <n>                        default 4500
  --host <addr>                     default 127.0.0.1
  --auth-token <secret>             require this token on every request
  --allowed-roots <paths>           folders sessions may run in (default: home)
  --data-dir <path>                 default ~/.agent-session-router
  --callback-base-url <url>         default http://127.0.0.1:<port>
  --channel-health-timeout-ms <ms>  default 45000
  -h, --help
  -v, --version
```

Each flag sets the matching `ROUTER_*` env var. To run a second instance, pass both
`--port` and `--data-dir`.

## Development

```bash
npm install
npm run dev      # router in watch mode
npm test
npm run build
```

Built with TypeScript, `node-pty` and MCP, with a React web UI. Agents plug in
through a `SessionAdapter` interface: Claude Code works today, and Codex is in
progress. See
[architecture.md](https://github.com/Anish98821/agent-session-router/blob/main/docs/architecture.md)
and [adapters.md](https://github.com/Anish98821/agent-session-router/blob/main/docs/adapters.md).

## License

MIT
