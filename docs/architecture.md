# Architecture

How `agent-session-router` is put together, and why the unusual parts are
unusual. Every component named here exists in `src/`; nothing below is
aspirational.

The one-line summary: **the router keeps a live AI coding CLI session open and
gives you two independent ways to talk to it** — a real terminal, and a
structured event channel.

---

## 1. System overview

The core knows nothing about any specific agent. It only calls the
`SessionAdapter` interface; adapters are plugins.

```mermaid
flowchart TB
    subgraph clients["Clients"]
        CI["CI / monitoring /<br/>arbitrary webhooks"]
        BROWSER["Browser<br/>(Vite + React SPA)"]
        CURL["curl / scripts"]
    end

    subgraph proc["Router process (single Express app + http.Server)"]
        direction TB
        GATE["rate limiter → auth gate<br/>lib/rateLimit · routes/auth"]

        subgraph core["Agent-agnostic core"]
            REG["SessionRegistry<br/>lifecycle + workDir allowlist"]
            EVT["EventStore"]
            PERSIST["PersistenceStore<br/>sessions.json + router.lock"]
        end

        ROUTES["routes/<br/>sessions · webhooks · status<br/>filesystem · terminal · auth"]
        STATIC["express.static(public/)<br/>built webui"]
        IFACE{{"SessionAdapter<br/>interface"}}
    end

    subgraph adapters["Adapters (agent-specific plugins)"]
        CLAUDE["ClaudeAdapter<br/>working"]
        CODEX["CodexAdapter<br/>stub → 501"]
    end

    SESSION["Live claude CLI session<br/>in a pty"]

    CI --> GATE
    CURL --> GATE
    BROWSER --> GATE
    GATE --> ROUTES
    GATE --> STATIC
    ROUTES --> REG
    ROUTES --> EVT
    REG --> PERSIST
    REG --> IFACE
    IFACE --> CLAUDE
    IFACE --> CODEX
    CLAUDE --> SESSION

    classDef core fill:#0f766e22,stroke:#0f766e
    classDef stub fill:#64748b22,stroke:#64748b,stroke-dasharray:4 3
    class REG,EVT,PERSIST core
    class CODEX stub
```

`buildServer()` returns a plain Express app and exposes `registry`, `adapters`
and `authGate` on `app.locals`. `index.ts` wraps it in an explicit
`http.Server` because a WebSocket upgrade needs the raw server — see §4.

---

## 2. The central idea: two independent lines into one session

This is the part worth understanding before changing anything. A single session
is reachable **two ways at once**, and they do not interfere.

```mermaid
flowchart LR
    subgraph router["Router process"]
        TS["TerminalSession<br/>96 KB scrollback ring"]
        CA["ClaudeAdapter"]
    end

    subgraph session["One session"]
        PTY["claude CLI<br/>(node-pty pseudo-terminal)"]
        CH["channelServer.ts<br/>local HTTP + MCP stdio"]
    end

    HUMAN["Browser terminal<br/>xterm.js over WebSocket"]
    MACHINE["Webhooks / CI /<br/>future: Chrome ext, task tracker"]

    HUMAN <-->|"keystrokes + output<br/>raw bytes"| TS
    TS <-->|"pty stream"| PTY
    MACHINE -->|"structured events"| CA
    CA -->|"POST /inject"| CH
    CH -->|"MCP notification"| PTY
    CH -->|"reply tool → POST /internal"| CA

    classDef human fill:#f59e0b22,stroke:#f59e0b
    classDef machine fill:#0d948822,stroke:#0d9488
    class HUMAN,TS,PTY human
    class MACHINE,CA,CH machine
```

- **Amber — the pty line.** Raw terminal I/O, human-facing. What you see in the
  Terminal tab.
- **Teal — the channel line.** Structured events in, replies out. Machine-facing.

Both target the same running agent. This separation is what lets a webhook
arrive while you are typing in the terminal, and it is the foundation the
planned consumers (screenshot annotation, task tracker) compose onto.

---

## 3. Inverted spawn ownership, and the health-check critical path

**MCP servers are spawned by Claude Code, not by us.** The router cannot attach
a channel to a session directly, so it goes the long way round: it writes a
per-session `.mcp.json`, and Claude Code starts the channel process itself.

```mermaid
sequenceDiagram
    autonumber
    participant API as POST /sessions
    participant REG as SessionRegistry
    participant AD as ClaudeAdapter
    participant PTY as claude CLI (node-pty)
    participant CH as channelServer.ts

    API->>REG: create({agentType, workDir})
    REG->>REG: assertAllowedDirectory(workDir)
    Note over REG: 403 outside allowlist / 400 missing<br/>BEFORE any adapter work
    REG->>AD: preflight() then create()
    AD->>AD: allocatePort() · mint channelToken
    AD->>AD: writeMcpConfig(.mcp.json)<br/>absolute paths only
    AD->>PTY: pty.spawn(claude --mcp-config …)
    Note over PTY: real TTY required —<br/>a piped child is treated as --print
    PTY-->>PTY: auto-accept trust +<br/>dev-channels dialogs
    PTY->>CH: Claude Code spawns the MCP server
    CH->>CH: MCP stdio handshake
    CH->>CH: httpServer.listen(127.0.0.1:port)
    loop poll until healthy (default 45s)
        AD->>CH: GET /health
    end
    CH-->>AD: 200 ok
    AD-->>REG: handle → status running
```

Two things this diagram is meant to make obvious:

1. **The health check waits on a four-step chain** (cold start → read config →
   spawn node → MCP handshake → bind). Measured ~2.6s idle; timeouts here are
   usually something earlier in the chain, not a slow port bind.
2. **The pty is recorded in `states` only after the poll succeeds**, so a failed
   poll must kill the child in a `catch` — otherwise every timeout orphans a
   live `claude` process holding the workDir, and orphans compete for CPU, which
   makes the next spawn slower. That bug was self-reinforcing.

---

## 4. Event round trip

```mermaid
sequenceDiagram
    autonumber
    participant EXT as External sender
    participant WH as POST /webhooks/:id
    participant CH as channelServer
    participant CC as Claude Code
    participant INT as POST /internal/…/reply
    participant CB as callback_url

    EXT->>WH: {content, callback_url?}
    WH->>WH: validate envelope +<br/>assertSafeCallbackUrl
    WH->>CH: POST /inject
    CH->>CC: MCP notification<br/>notifications/claude/channel
    Note over CC: arrives in-band as a channel<br/>block tagged source=router-channel
    WH-->>EXT: 202 {eventId}
    CC->>CH: reply tool (pre-approved via<br/>--allowedTools)
    CH->>INT: POST + Bearer channelToken
    INT->>CB: postToCallbackUrl (if registered)
```

The `reply` tool is pre-approved with `--allowedTools
mcp__router-channel__reply` so a routed event cannot deadlock on an interactive
permission prompt. Everything else (Bash, Edit) still prompts —
`--dangerously-skip-permissions` is deliberately **not** used, because webhook
content is untrusted input.

---

## 5. Trust boundaries

```mermaid
flowchart TB
    NET(["Network"])

    subgraph edge["Edge — operator's responsibility, not code"]
        CF["Cloudflare Access<br/>whole hostname + service tokens"]
    end

    subgraph app["Application"]
        RL["Rate limiter<br/>keyed on socket address"]
        MW["Express middleware<br/>app.use(authGate.middleware)"]
        UP["Upgrade handler<br/>authGate.allows(request)"]
        REST["REST routes + static webui"]
        WS["Terminal WebSocket"]
    end

    subgraph guards["Input guards"]
        WD["workDir allowlist<br/>realpath + segment compare"]
        SSRF["callback_url egress<br/>https + private ranges blocked"]
    end

    INTERNAL["/internal/…/reply<br/>per-session channel token"]
    AGENT["Agent with Bash + Edit"]

    NET --> CF --> RL
    RL --> MW --> REST
    RL --> UP --> WS
    REST --> WD --> AGENT
    WS --> AGENT
    REST --> SSRF
    NET -.->|"channelServer, spawned by<br/>Claude Code — cannot hold<br/>the operator token"| INTERNAL

    classDef danger fill:#e11d4822,stroke:#e11d48
    class AGENT danger
```

Three things this diagram exists to prevent someone undoing:

- **`MW` and `UP` are separate paths.** Express middleware never runs for a
  WebSocket upgrade. Auth added only as `app.use()` secures every REST route and
  leaves the terminal socket — an interactive shell into an agent with Bash and
  Edit — wide open, while making the app *look* secured. Both call the same
  `isAuthenticated`, and a test asserts an unauthenticated upgrade is refused.
- **`/internal` is not covered by the operator token, on purpose.**
  `channelServer.ts` is spawned by Claude Code and configured only through env in
  its generated `.mcp.json`, so it cannot hold that secret. Gating it on the
  operator token would 401 every reply — and the failure surfaces only inside
  the agent's own tool result, i.e. silently.
- **The red node is the actual threat model.** A permitted `workDir` still means
  a fully capable agent; the allowlist bounds *where*, not *what*. Real
  containment is a container, not application code.

---

## 6. Storage

```mermaid
flowchart LR
    DD["dataDir<br/>~/.agent-session-router"]
    SJ["sessions.json<br/>whole-list load/save"]
    LK["router.lock<br/>{pid, startedAt}"]
    SD["sessions/&lt;id&gt;/.mcp.json"]

    DD --> SJ
    DD --> LK
    DD --> SD
```

`save()` rewrites the entire file from a private in-memory list, so two routers
sharing a `dataDir` would silently erase each other's sessions. `router.lock`
makes that fail loudly instead; a stale lock from a crash is reclaimed via a pid
liveness check. Writes go through a per-pid temp file to avoid a rename race.

Sessions are **not** reattached across a router restart — anything left
`running` in the snapshot is marked `stopped` on boot. The router owns the pty
master, so the agent process dies with it; there is no live process left to
reattach to.

They can, however, be **resumed**: `POST /sessions/:id/resume` relaunches the
agent with its conversation intact, keeping the router's session id, workDir
and metadata so webhook senders pointed at that id keep working.

```mermaid
flowchart LR
    SNAP["sessions.json<br/>status: running"]
    BOOT["restore() on boot"]
    STOP["status: stopped<br/>resumable: ?"]
    ADP["adapter.canResume<br/>transcript on disk?"]
    RES["POST /sessions/:id/resume"]
    NEW["claude --resume uuid<br/>new pid, new port, new token"]

    SNAP --> BOOT --> STOP
    ADP -. recomputed every boot .-> STOP
    STOP --> RES --> NEW
```

What carries over is the agent's conversation, not the process: the relaunched
session gets a new pid, a freshly allocated channel port, a re-minted channel
token and an empty terminal scrollback. `resumable` is recomputed on every boot
rather than trusted from the snapshot, because the agent's transcript can be
deleted between runs.

---

## 7. Build and serving

```mermaid
flowchart LR
    SRC["webui/<br/>TS + React sources"]
    VITE["vite build"]
    PUB["public/<br/>generated, gitignored"]
    EXP["express.static"]

    SRC --> VITE --> PUB --> EXP
```

There is **no second process at runtime**. The server knows nothing about the
build; it just serves a directory. `publicDir` is resolved relative to
`import.meta.url`, so it works identically under `tsx` in dev and compiled
`dist/` in production. In dev, `vite` proxies `/sessions`, `/webhooks`, `/fs`,
`/health` and `/internal` to the Express port so `fetch` is same-origin either
way and the client needs no base-URL config.
