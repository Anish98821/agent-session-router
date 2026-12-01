# agent-session-router

## What this is

An agent-agnostic webhook router: external systems (CI, monitoring, chat
platforms, arbitrary webhooks) POST an event to a specific running AI coding
CLI session, and the router delivers it in-band. Optionally, the session's
reply is POSTed back to a `callback_url`.

The core (session registry, REST API, webhook ingestion) never knows
anything about a specific agent CLI — it only calls the `SessionAdapter`
interface (`src/adapters/SessionAdapter.ts`). Adapters are agent-specific
plugins.

- **Claude Code adapter**: fully working (v1), built on [Claude Code
  Channels](https://code.claude.com/docs/en/channels).
- **Codex CLI adapter**: stub only, returns `501`. Planned approach: bridge
  to `codex app-server`'s `turn/steer` / `thread/inject_items` (see
  `raysonmeng/agent-bridge` for prior art).

See `README.md` for the API surface and manual smoke-test steps.

## How the Claude adapter actually works (non-obvious parts)

MCP servers are spawned *by* Claude Code, not by an external process, so the
router can't attach a "channel" to a session directly. Per session:

1. Router spawns the `claude` CLI itself via **`node-pty`** (a real
   pseudo-terminal — not `child_process.spawn`), pointed at a generated
   per-session `.mcp.json`.
2. That config registers `src/adapters/claude/channelServer.ts` as an MCP
   server. Claude Code spawns *that* script itself over stdio.
3. `channelServer.ts` runs a small local HTTP listener (port allocated per
   session) — this is what the router actually talks to: `POST /inject`
   pushes an event in, and the channel's `reply` MCP tool POSTs replies back
   to the router's internal route.

This means there are **two independent lines of communication** into a
session: the pty/terminal stream (raw keystrokes/output, human-facing) and
the MCP channel/HTTP stream (structured events, machine-facing). They don't
interfere with each other — this is by design and is what makes the "keep
the channel alive alongside a terminal view" product direction (below)
already architecturally sound.

### Why `node-pty`, not `child_process.spawn`

Claude Code's Channels feature requires a genuine interactive TTY —
confirmed by reverse-engineering the CLI binary (`isNonInteractiveSession`
gate tied to `runOnboarding`). A plain piped child process gets treated as
`--print`-style non-interactive and errors out. `processManager.ts` spawns
via `pty.spawn(...)` for this reason.

### `pty.spawn` needs an absolute path WITH its extension

**node-pty does not walk `PATH`, and does not apply `PATHEXT`** — unlike
`child_process.spawn`, it opens the exact name it is handed. So a bare
`claude` fails with `File not found:` (the name after the colon is *empty*,
because resolution produced nothing) even though `where claude` succeeds and
the CLI runs fine in a shell.

`findClaudeCommand()` used to call `where claude` purely as an existence
check, discard its output and return the bare string `claude`. That worked
only for as long as an extensionless `claude` file sat in a `PATH` directory
— which the native installer used to ship alongside `claude.exe`. A Claude
Code update (2026-08-06, v2.1.223) left only `claude.exe` in
`~/.local/bin`, and **every new session immediately failed to start** with
`Session failed to start … "File not found: "`. Nothing in this repo had
changed.

It now walks `PATH` itself, tries each `PATHEXT` extension, and returns an
absolute path; `where`/`which` are gone. Two things to keep:

- **Everything handed to `pty.spawn` must be absolute and carry its
  extension.** The resolved name may be uppercase (`claude.EXE`) since
  `PATHEXT` is uppercase — harmless on a case-insensitive filesystem, but
  don't compare it to a lowercase literal.
- **The invariant under test is "the result is executable", not "we found
  something".** `test/unit/claudeSpawnConfig.test.ts` asserts the return
  value is absolute *and* `statSync`s as a real file; verified to fail
  against the old resolver.

Note this is a whole class of breakage: an agent CLI updating itself
underneath the router looks exactly like a router bug. The spawn log line
records the resolved `command`, so check that first.

### Auto-accepted interactive dialogs

Two prompts only appear in a real interactive TTY on first run per session:
workspace trust, and the one-time "loading development channels" warning.
`processManager.ts` watches the pty output for their text and auto-sends
`\r`, since this router runs on behalf of a single trusted local user, not a
shared terminal.

**Both of these broke once, in ways that only showed up for *some* workDirs** —
symptom in both cases was the channel health check timing out. If a session
fails only in certain folders, suspect these two first:

1. **Bare module specifiers in the generated `.mcp.json`.** Claude Code spawns
   the MCP server with cwd set to the *session's workDir*, not the router's,
   so `node --import tsx/esm ...` resolved `tsx` against the user's folder and
   only worked when that folder was this repo. `mcpConfig.ts` now resolves the
   tsx loader to an absolute file URL via
   `createRequire(import.meta.url).resolve(...)`. Every path written into the
   config must be absolute — `test/unit/claudeSpawnConfig.test.ts` asserts it.
2. **Reworded trust prompt.** Claude Code changed "Do you trust the files in
   this folder" to "Quick safety check: Is this a project you created or one
   you trust?", so auto-accept stopped firing and any session in a
   not-yet-trusted folder hung until timeout. `AUTO_DIALOGS` entries now carry
   *several* markers (heading + selectable option text + the old wording) and
   fire if any matches, with the real captured TUI text pinned in tests.

**Gotcha**: Claude Code's TUI renders inter-word gaps using `ESC[nC`
(cursor-forward) rather than literal space characters, so naive
`buffer.includes(...)` matching fails against raw pty output. `processManager.ts`
has a `toPlainText()` normalizer that converts cursor-forward sequences back
to spaces and strips other CSI/OSC sequences before matching. This is a
known fragility point — see "Deferred / open threads" below re: replacing it
with `@xterm/headless`.

### Channel health check, and why failures used to compound

`ClaudeAdapter.create()` spawns the pty, then polls
`http://127.0.0.1:<port>/health` until the channel subprocess binds. The full
critical path is: `claude` cold start → it reads the generated `.mcp.json` →
it spawns `node`(+`tsx`) for `channelServer.ts` → MCP stdio handshake →
*only then* does `httpServer.listen()` run (`channelServer.ts` connects MCP
before binding). Measured ~2.6s on an unloaded machine.

**Fixed bug worth not reintroducing**: the pty is only recorded in `states`
*after* the health poll succeeds, so when the poll threw, the process was
neither killed nor reachable by `destroy()` (`if (!state) return`). Every
timeout orphaned a live `claude` process holding the workDir and its port —
and since orphans compete for CPU, each one made the next spawn slower, so
timeouts were self-reinforcing ("I keep getting this"). `create()` now kills
the child in a `catch` around `waitForHealth`. If you refactor that function,
keep the kill.

The poll also aborts early if the pty exits (no point burning the full
timeout on a dead process) and puts the last ~1.2KB of CLI output into the
error message, since a bare "did not become healthy" says nothing about
whether Claude was stuck on a dialog, missing from PATH, or crashed. Timeout
is `ROUTER_CHANNEL_HEALTH_TIMEOUT_MS` (default 45s, was a hardcoded 10s).

### Permission scoping for the `reply` tool

Session spawn args include `--allowedTools mcp__router-channel__reply` —
this pre-approves *only* the channel's own reply tool (so routed webhook
events don't deadlock on an interactive "Do you want to proceed?" prompt).
Everything else (Bash, Edit, other MCP tools) still goes through normal
Claude Code permission prompts. Deliberately not using
`--dangerously-skip-permissions`, since webhook content is externally
triggered/untrusted input.

### Resume across a router restart — and why it isn't "reattach"

`POST /sessions/:id/resume`. Every restored `running` session is still marked
`stopped` on boot; what changed is that it can be **relaunched**.

**Reattach is not possible and the wording matters.** The router owns the pty
master, so when it exits the agent is torn down with it — the record is dead by
construction, not merely disconnected. Real reattach would mean the agent
outliving the router (a detached supervisor or tmux holding the pty, with the
channel port and token rediscoverable afterwards). That is a different
architecture, not a flag. What we do instead is spawn a *new* process that
continues the same conversation.

Mechanism: `ClaudeAdapter.create` mints the Claude conversation id itself
(`crypto.randomUUID()`) and passes `--session-id`, so it lands on
`ClaudeAdapterInfo.claudeSessionId` and survives into the snapshot. Resume
spawns `--resume <that uuid>`. Deliberately **not** on the secret side of the
split like `channelToken`: it only names a transcript on this machine.

Things that will bite if changed:

- **`--resume` must always carry an explicit uuid.** A bare `--resume` opens
  the interactive session picker and waits — from the router's side that is
  indistinguishable from the trust-prompt hang, i.e. the channel never binds
  and the health check burns its whole timeout. `buildClaudeArgs` is a separate
  exported function precisely so `claudeSpawnConfig.test.ts` can pin this
  without spawning anything.
- **`CLAUDE_CODE_CHILD_SESSION` is deleted from the spawned env**
  (`buildClaudeEnv`). Claude Code sets that marker in processes it spawns, and
  a session that inherits it runs with **transcript saving off** ("⚠ Transcript
  saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker"). Since the
  router is routinely developed *from inside* a Claude Code session, passing
  `process.env` through unchanged meant every agent it spawned wrote no
  transcript — and resume would silently have nothing to resume. Verified by
  spawning with and without the var.
- **`create` and `resume` share one `launch()`.** A resumed session must get
  the same channel wiring, health gate and orphan-kill behaviour. The port,
  channel token and `.mcp.json` are all **re-minted per launch** — reusing the
  recorded port would point the channel at the wrong place.
- **`resumable` is recomputed at every boot, never trusted from the snapshot**,
  via the optional `adapter.canResume`. The transcript can be deleted between
  runs, and a Resume button that always 409s is worse than no button. It is
  also false for a session that never received an event: Claude Code writes no
  transcript file until the conversation has content (verified).
- **`resume`/`canResume` are OPTIONAL `SessionAdapter` members**, exactly like
  `attachTerminal`. The core must never assume an agent can be resumed.

Transcript discovery (`adapters/claude/transcripts.ts`) reads
`~/.claude/projects/<workdir-slug>/<uuid>.jsonl`, where the slug is the cwd with
every non-alphanumeric character dashed out. That layout is an **undocumented
implementation detail**, so the lookup falls back to scanning the projects
directory for the uuid, and every failure degrades to "don't offer resume"
rather than throwing.

Not carried over, and documented rather than hidden: pid, channel port, channel
token, terminal scrollback, in-flight work at the moment of the restart, and the
in-memory `EventStore` history.

**Known gap**: if an agent exits while the router keeps running, nothing moves
the record off `running`, so resume refuses it until the next restart. Fixing
that means propagating the adapter's `onExit` into the registry.

## Security — read before touching auth, `workDir` or `callback_url`

The threat model is not abstract. `POST /sessions` spawns an agent with Bash
and Edit at a caller-chosen directory, and `WS /sessions/:id/terminal` is an
interactive shell into it. A mistake here is remote code execution, not a data
leak. There are three layers, each written not to depend on the one outside it:
Cloudflare Access at the edge (operator's job, not code), the shared token
below, then input hardening.

### Auth has TWO call sites and they must not drift

`ROUTER_AUTH_TOKEN` / `--auth-token`, **or a token generated from the web UI**
(see below). One operator, one secret — deliberately not user management.
Presented as `Authorization: Bearer` (curl, CI) or the `asr_auth` cookie
(browser).

**The WebSocket upgrade bypasses Express middleware entirely.**
`attachTerminalSocket` binds the raw `http.Server` `'upgrade'` event, so
`app.use(authGate.middleware)` in `buildServer()` does *not* cover it. There is
a second, explicit `authGate.allows(request)` check inside the upgrade handler
in `routes/terminal.ts`, before `wss.handleUpgrade`. Auth added only as
`app.use()` would secure every REST route and leave the *remote shell* open
while making the app look secured. Both call sites share one `isAuthenticated`
in `lib/auth.ts` — keep it that way.

Consequences worth not undoing:
- `attachTerminalSocket`'s `authGate` parameter is **required, not optional**.
  An optional parameter that silently defaults to "open" is exactly the mistake
  it exists to prevent.
- `rejectUpgrade` carries a status→reason map. It used to hardcode
  `404 ? 'Not Found' : 'Not Implemented'`, which would label a 401 "Not
  Implemented".
- The cookie is what makes the terminal work at all: **the browser WebSocket
  API cannot set headers**, so a bearer-only scheme would leave the terminal
  unable to authenticate.
- No token + a non-loopback `ROUTER_HOST` is **fatal** (`index.ts` exits 1), not
  a warning. Unauthenticated loopback stays allowed so local workflows are
  unchanged.
- `test/unit/auth.test.ts` asserts an unauthenticated upgrade is refused. That
  test was verified to *fail* when the check is removed — if you touch it,
  re-verify that, or it is worthless.

### Scoped API keys — the gate holds an object, not a string

`lib/authPolicy.ts` + `lib/tokenStore.ts`. There are now **many named keys**,
each individually revocable and each carrying a **scope**: `admin` (everything)
or `webhook` (`POST /webhooks/:id` and nothing else). Deliberately only two —
more becomes a permissions system nobody asked for.

**The scope is the point of the feature.** With one shared secret, the token
handed to a CI sender is the same credential that opens `WS
/sessions/:id/terminal`, so a leaked CI key is remote code execution rather
than message injection.

Two structural rules hold it up:

1. **`buildAuthGate` takes a policy object, not a token string.**
   `attachTerminalSocket` captures the gate once at startup, so a captured
   string would leave the terminal socket honouring a revoked key forever.
2. **`scopeAllows` is ONE function called from BOTH the Express gate and the
   upgrade handler.** A scope enforced only in middleware leaves a
   webhook-scoped key able to open a shell — precisely what the narrow
   credential exists to prevent. `authGate.allows` therefore returns
   `'ok' | 'unauthenticated' | 'forbidden'`, not a boolean: the upgrade must
   answer **403** for a valid-but-narrow key, since telling a CI operator
   "unauthorized" sends them hunting for a bad token. Verified live against a
   running router — 403 by bearer *and* by cookie.

`AuthPolicy` reads the store on **every** check rather than caching it, so
creating or revoking a key is effective on both call sites instantly.

Other decisions worth not undoing:

- **Token format is `asr_<keyid>_<secret>`, parsed with `indexOf`, never
  `split('_')`.** The base64url secret can itself contain underscores — a real
  minted key in testing was `asr_5b7f83ca_wqk_Hhmx…` — so `split` yields four
  parts and mis-parses a valid token. The embedded id also makes verification a
  lookup instead of a comparison against every key, and gives the UI a
  non-secret handle per row.
- **v1 single-token files still authenticate.** Those tokens carry no embedded
  id, so `resolve()` falls back to a scan over keys marked `legacy`. Dropping
  that path would silently lock the operator out of their own router on a
  routine update.
- **Only hashes are stored** (`auth.json`, written `0o600` at the temp-file
  stage so there is no world-readable window). A key's plaintext is returned
  exactly once, so there is no "show me this key" endpoint to add later — the
  router genuinely cannot answer it. A plain SHA-256 rather than a slow KDF is
  deliberate and only valid **because the token is always 32 random bytes we
  minted**; if this ever accepts an operator-chosen string, that reasoning
  expires with it.
- **`lastUsedAt` is throttled** (in memory, flushed at most once a minute).
  Writing it through per request puts a disk write on the webui's 3s poll.
- **The last admin key cannot be revoked** (409). Otherwise auth becomes
  unmanageable without hand-deleting `auth.json`. Turning auth off entirely
  stays a separate, explicit action.
- **Creating a key does NOT re-issue the caller's cookie** — except when
  bootstrapping the very first one. Otherwise an admin creating a narrow
  webhook key would silently downgrade their own session to it.
- **The bootstrap (`POST /auth/keys` with nothing configured) is
  loopback-only.** It is reachable at all only because the middleware
  short-circuits on `!policy.required`. That is already safe — you cannot reach
  the UI unauthenticated except from this machine, since `index.ts` exits 1 on
  a non-loopback bind with no key — but that is a property of a check in a
  *different file*, so `assertBootstrapAllowed` restates it locally.
- **`DELETE /auth/token` is refused on a non-loopback bind.** Otherwise it
  routes straight around the startup refusal: start with a key, then switch
  auth off while exposed.
- **A truncated or hand-edited `auth.json` is treated as no keys**, not as
  broken ones — half-enabled auth is a router that rejects every credential
  with no way to fix it from the UI.

### `/settings` is a real route, which means an SPA fallback

Key management outgrew a dialog, so it lives at `/settings`
(`webui/src/components/SettingsPage.tsx`), rendered in **AppShell's main slot**
— the topbar and rail stay put, so there is one chassis rather than two, and
`AppShell` still owns no data fetching.

Routing is `webui/src/lib/router.ts`, ~30 lines of `pushState` + `popstate`.
**Deliberately not react-router**: there are two routes and no nested routes,
loaders or params to justify the bundle. `pushState` fires no event, so
`navigate()` notifies a module-level listener set itself.

**The client router and the server fallback in `server.ts` are a pair — remove
one and you must remove the other**, or a refresh on `/settings` 404s. Three
things about that fallback are load-bearing, and `test/unit/spaFallback.test.ts`
pins each:

1. **Registered after every API router**, so it only fires when nothing matched
   and a typo'd endpoint still 404s instead of returning 200 + `index.html`.
2. **Behind `authGate.middleware`**, exactly like `express.static`. In front of
   it, it would hand the app bundle to an unauthenticated visitor — undoing the
   "login form, not the bundle" property that mounting auth before the static
   middleware exists to give. Verified live: unauthenticated `GET /settings`
   returns the login form with zero `assets/` references.
3. **GET + `Accept: text/html` only, and never `/internal/*`** — those 404s are
   read by a subprocess, not a browser.

Links use `useLinkProps`, which renders a real `<a href>` and only intercepts a
plain left click, so middle-click and ctrl-click still open a tab. A
`<button onClick={navigate}>` silently breaks that.

Note the mobile trap here: at 320px the create form's footer had "Turn off
authentication" and "Create key" side by side, and **"Create key" was clipped
while `scrollWidth === innerWidth`** — the page did not scroll sideways, so the
usual overflow check saw nothing. It stacks below `sm` now. When checking a new
layout, look at it as well as measuring it.

### A loopback socket does NOT prove the caller is local (tunnels)

`lib/net.ts`: `arrivedViaProxy` / `isLocalRequest`.

`cloudflared` connects to the router **from localhost**, so every request that
arrives through a tunnel has `socket.remoteAddress === '127.0.0.1'` — including
one from the other side of the world. Two guards were written assuming a
loopback socket meant the operator was at the keyboard, and a tunnel silently
defeated both:

1. `assertBootstrapAllowed` — "the first key can only be minted from this
   machine".
2. `DELETE /auth/token` — refused only when `bindHost` is non-loopback, which
   behind a tunnel it never is.

Chained, they took a router from secured to **one unauthenticated POST from
anywhere away from an admin key**, which on this API is a shell. Dormant while a
key exists; live the moment auth is switched off or `auth.json` is lost.

**The asymmetry that makes trusting proxy headers correct here:** using
`CF-Connecting-IP` / `X-Forwarded-For` / … to **deny** is sound even though
using them to **allow** is not. They are client-settable, so a forged one can
only ever cause a *refusal*, never an escalation. This is the exact mirror of
`sourceKey()` in `lib/auth.ts`, which refuses to key rate limits on
`X-Forwarded-For` precisely because that would be trusting the header to
*permit* something. **The two rules look contradictory and are not — do not
unify them.**

**The sticky `exposed` flag** is the other half. A header check only sees the
request in front of it, and a request from the operator's own browser genuinely
*is* local even while a tunnel publishes the same port to the world. So once any
request has arrived through a proxy, the gate treats the router as exposed for
the rest of the process and refuses both operations even from loopback. It is
deliberately **not** configuration — a flag the operator must remember to set is
insecure by omission, the same reasoning that put the `workDir` allowlist in the
core rather than in each adapter's `preflight`. It lives in the `buildAuthGate`
closure, not at module level, so it cannot leak between tests.

Known false positive, documented rather than hidden: a legitimate local reverse
proxy makes "turn off authentication" unavailable from the UI. That is the safe
direction, and it is recoverable by moving `auth.json` aside by hand.

`test/unit/tunnelExposure.test.ts` pins all of it, and was verified to fail (3
tests, including minting an admin key through a simulated tunnel) against the
old socket-only check.

### The web UI PIN is a SECOND factor, and the arithmetic is why

`lib/pinLock.ts`. Six digits is 10^6 — about 20 bits. Against one source and
the 10/min failure limiter that averages ~35 days, but **a 1,000-host botnet
gets 10,000 attempts a minute and averages under an hour**. So a PIN is never a
credential here: `index.ts` still refuses to start non-loopback without a real
key, and nothing in `pinLock.ts` satisfies that check. What it buys is the one
thing a bearer token cannot do — a key sits in a cookie forever, and this
re-locks on idle.

**scrypt, not sha256.** This is the case `tokenStore.ts` said its plain SHA-256
was only valid until: hashing is fine for 32 random bytes we minted because
there is nothing to guess, but a 10^6 space falls offline in microseconds. Per-
PIN salt, `N=32768`, ~100ms a verification (which throttles online guessing for
free). If a PIN is ever accepted where a key is expected, or vice versa, that
distinction is the thing to re-check.

**THE ENFORCEMENT RULE: the PIN applies to credentials presented by *cookie*,
never by *bearer header*.** `presentedCredential()` reports which, and
collapsing it back to a bare string is how the regression returns — a PIN over
bearer calls 423s every CI and monitoring sender the moment it is switched on,
which is a silent outage of the router's actual job. Pinned by the first test in
`test/unit/pinLock.test.ts`.

Enforced at **both** call sites as ever, and the upgrade answers **423**, not
401: the key is valid and only the second factor is missing, so `api.ts` must
not bounce the operator to the sign-in form.

Other decisions worth not undoing:

- **Lockout is GLOBAL, not per-IP** — per-IP is exactly what a distributed
  guess defeats. Normally too brutal, except **a valid admin *bearer* key
  clears it**, so the token is always the recovery path and an attacker cannot
  lock the operator out of their own router. That recovery path is what makes
  the harsh counter affordable; remove it and the policy has to soften.
- Lockout state is **in memory**, so a restart resets it. Acceptable — an
  attacker cannot restart the router — and documented rather than hidden.
- **Setting the PIN rotates the unlock secret**, which invalidates every unlock
  already in the wild. A compromised session must not survive the response to
  it. It also means the operator who just set it gets a fresh unlock in the same
  response, rather than being asked to type what they chose a second ago.
- The unlock is a **signed cookie carrying its own issue time**, so it survives
  a restart with nothing persisted per session, and is refreshed only once it
  has some age — otherwise every response carries a `Set-Cookie`.

**Two interaction bugs found in the browser, both pinned:**

1. **`/assets/*` must be exempt from the lock.** A locked browser doing a cold
   page load gets `index.html` through (it is an HTML GET) but its `<script>`
   request carries an `Accept` without `text/html`, so it was answered 423 — the
   bundle never loaded and the page rendered **blank**, with no lock screen and
   no error. The PIN gates data, not the app shell, and the visitor is already
   key-authenticated.
2. **`unlockWithPin` deliberately does NOT go through `api()`.** A wrong PIN
   answers 401, and `api()` treats any 401 as "credential gone" and navigates to
   `/login` — so a typo threw the operator out to the sign-in form and told them
   their key was bad when it was fine. This is the one endpoint where a 401 is
   an expected answer, so it reads the response itself.

### Two client-side traps, both found in a browser and both pinned

- **`webui/src/api.ts` retries ONCE on a 401 before redirecting to `/login`.**
  Changing credentials has an unavoidable window where a request that left
  beforehand comes back 401 even though the browser already holds the new
  cookie; on the 3s poll loop that bounced the operator to the login form
  seconds after a rotation meant to keep them signed in. Retrying is safe for
  every verb because a 401 is refused at the gate before any handler runs.
  `test/unit/webui/api.test.ts` pins both halves.
- **`SettingsPage` holds `onAuthChanged` in a ref so `refresh` has a stable
  identity.** Without it the reset-on-open effect depends on a callback whose
  identity changes on every parent render (`App` passes an inline lambda), so
  it re-fired and wiped the one-shot key reveal *immediately after creating a
  key* — and since the value is shown exactly once, it was simply lost. Same
  bug class as the old `innerHTML` rebuilds eating the composer's text.

  `test/unit/webui/settingsPage.test.tsx` pins it, and note **why its api
  mock is stateful**: the wipe only fires when `authRequired` actually changes
  (off → on, i.e. the first key). A mock reporting `required: true` from the
  start re-renders the parent once and then never again, React bails out of the
  state update, and the bug hides — the first version of this test passed
  against the broken component. It was then verified to fail against it.

### `/internal` uses a different credential, on purpose

`channelServer.ts` POSTs replies to `/internal/adapters/claude/:id/reply`. That
subprocess is spawned **by Claude Code**, not by us, and can only be configured
through env in its generated `.mcp.json` — so it cannot hold the operator
token. Gating `/internal` on the operator token would 401 every reply, and the
failure surfaces only inside the agent's own tool result, i.e. silently.

So `ClaudeAdapter.create` mints a per-session `channelToken`, threads it through
`mcpConfig.ts` as `ROUTER_CHANNEL_TOKEN`, and `verifyChannelToken` checks it.
Session-scoped, so one channel cannot reply as another, and it holds even when
`callbackBaseUrl` is public. The token is kept in adapter state and deliberately
**not** on `ClaudeAdapterInfo`, which is serialised into `GET /sessions`.

### `workDir` allowlist lives in the core, not in `preflight`

`ROUTER_ALLOWED_ROOTS` / `--allowed-roots`, defaulting to the user's home.
Enforced in `SessionRegistry.create` immediately *before* `adapter.preflight`.

Not in `preflight` itself, despite that being the obvious hook: `preflight` is
adapter-owned, so a policy there is reimplemented by every future adapter and
one that forgets is **insecure by omission** — a silent failure mode. The core
owns the policy; `preflight` stays for agent-specific checks.

Two ways to get the check wrong, both pinned by tests:
1. **`fs.realpath`, not `path.resolve`** — a symlink inside an allowed root
   pointing outside would otherwise pass while looking compliant.
2. **Segment comparison via `path.relative`, not string prefixes** —
   `/home/anish-evil` must not pass a `/home/anish` root.

`GET /fs/browse` shares the same policy (`lib/workspaceRoots.ts`): a picker
offering folders the API then refuses is incoherent, and the enumeration is
itself a leak. Its `roots` is now the configured allowlist rather than every
drive letter, and `parent` is null at the top of the *allowlist* rather than the
filesystem root — otherwise the UI offers an "up" that always 403s.

### `callback_url` SSRF (`lib/safeFetch.ts`)

https to a public address only; `http` and private/loopback targets need
`ROUTER_ALLOW_PRIVATE_CALLBACKS=1`. **This is a behaviour change for local dev**
— a callback listener on `127.0.0.1` now requires that opt-in.

- Validated at `POST /webhooks` (so the caller gets a 400) *and* again in
  `callbackClient` where the socket actually opens.
- `redirect: 'manual'` with per-hop revalidation, capped at 3. One 302 to
  `169.254.169.254` defeats an entry-point-only check completely.
- **IPv4-mapped IPv6 must be handled in BOTH spellings.** `new URL()` normalizes
  `::ffff:127.0.0.1` to `::ffff:7f00:1` before any check sees it, so guarding
  only the dotted form leaves the bypass wide open. This was a live bug in the
  first version of the guard.
- DNS rebinding is **not** fully closed (pinning the resolved IP needs a custom
  undici Agent). That is a documented known limit in the file, not an oversight
  — don't let it read as a complete check.

Rate limiting (`lib/rateLimit.ts`) keys on `req.socket.remoteAddress`, **never
`X-Forwarded-For`**: that header is client-settable, so keying on it allows
unlimited attempts and is worse than no limiter. The tight cap on
`POST /sessions` is also the runaway guardrail the future `spawn_session` tool
will need.

### Clusters — the boundary is the point

`src/clusters/ClusterService.ts`, `src/routes/clusters.ts`, the `cluster_members`
/ `send_to` tools in `channelServer.ts`, and `ClustersSection.tsx` on the
dashboard. Decided with the user (task 0076): clusters sit **alongside** project
grouping, and **only humans** create clusters and assign members.

Rules that hold it up — keep all of them:

1. **The cluster is the boundary, checked at send time.** Membership can change
   between a message and its reply, so `routeReply` re-checks it rather than
   trusting the conversation's start. No cluster, no messaging (403).
2. **Every message goes through the router.** That is what makes it loggable,
   rate-limitable and stoppable. It is also why task 0072 landed first: before
   it, the channel's `POST /inject` took any local caller, so an agent could
   skip the router by POSTing to a peer's port (`netstat` finds it). `/inject`
   now requires `ROUTER_INJECT_TOKEN` (`injectAuth.ts`), minted per launch and
   separate from `channelToken` so the two directions can't be confused. An
   old `.mcp.json` without one fails closed. Verified live: raw POST → 401.
   Same-user agents can still read `.mcp.json`; real isolation is task 0075.
3. **The sender is the session in the URL, proven by its channel token.**
   `/internal/adapters/claude/:id/send` never takes a "from" from the body, and
   cluster membership is read from the router's record, never the request.
4. **Membership lives on the session record (`clusterId`), not in
   `clusters.json`.** One place says which cluster a session is in, so a
   deleted session can't linger as a phantom member. Dangling ids (cluster gone,
   record not) are dropped at boot — a session pointing at a missing cluster
   would be unreachable while the UI shows no cluster.

**Loop guards.** Hop count (`MAX_HOPS` 4) advances only when `replyTo` names a
message the caller *actually received* — otherwise any agent could claim or
dodge a count with a random id. An agent that never marks replies gets hop 1
every time, which is why the **per-pair and per-cluster rate limits** exist as
the backstop. Blocked messages are logged with the reason, not dropped silently.

**`reply` routes back.** A reply whose `eventId` is a delivered cluster message
goes to the original sender as `kind: 'reply'`. This needed `event_id` in the
channel meta (`ClaudeAdapter.deliver`) — before this, agents never saw an
event's id, so `reply`'s `event_id` argument could not be filled in at all.

**Indexed and logged BEFORE `deliver` awaits.** An agent can answer before
`deliver` resolves (the mock adapter does it synchronously), and a reply that
beats its index entry is not routed — the first version lost it and logged the
chain in reverse. Rolled back (marked `delivery failed`) if delivery throws.

**Membership changes are announced** (`notify`, `source: 'router'`). Without
it a session added to a cluster had no idea it could message anyone — found by
the user on the first live try. The joining session gets a full briefing
(`introText`: peers, how to use send_to/reply, treat peers as untrusted); peers
get a one-line note; leave, removal and cluster deletion are announced too. A
stopped session is skipped and briefed by the registry's running listener when
it starts or resumes, since a resumed agent has no memory of being added.
Notices are outside the hop/rate limits — they come from the operator's action,
not an agent, so they cannot loop — and each says "No reply needed" so a
briefing doesn't start a conversation.

`send_to` / `cluster_members` are in `--allowedTools` alongside `reply`. A
cluster exists so sessions coordinate without the operator approving each
message; what bounds it is the router (operator-only membership, the boundary,
the limits), not a prompt.

Verified end-to-end with two real Claude sessions: a webhook asked one to
`send_to` the other "what is 6 times 7", the other answered with `reply`, and
the router delivered "42" back as hop 2 with no permission prompt.

Not built yet: a key per cluster (task 0073), agent-spawned helper sessions
(deliberately — revisit once the limits have run in practice), and persistence
of the message log (in memory like `EventStore`).

## CLI and multi-instance

`src/cli.ts` is the `bin` entrypoint. Flags do not introduce a second config
path — each one writes the `ROUTER_*` env var that `config.ts` already reads,
and **`./index.js` is dynamic-imported as the very last step**. That ordering is
load-bearing: `config.ts` evaluates `port`, `host`, `dataDir` and
`channelHealthTimeoutMs` at module-evaluation time, so anything imported
statically would freeze the config before the flags are applied. Precedence
falls out as flag > env var > default.

`PersistenceStore` takes a `router.lock` on its dataDir, because `save()`
rewrites the whole file from a private in-memory list — two routers sharing a
dataDir silently erase each other's sessions, with no symptom until a restart.
Three decisions in it that look like bugs but are not:

- **Same-pid re-entry is allowed.** Constructing two stores in one process is
  legitimate (reloading a snapshot; two `buildServer()` calls in a test), and
  the footgun being guarded is two OS *processes*.
- **A corrupt or truncated lock is treated as stale**, not fatal — otherwise a
  crash mid-write leaves a dataDir that can never be started again without
  deleting a file by hand.
- **Process handlers are installed once** for a module-level set of releases,
  not three per store, which would trip Node's max-listeners warning.

To run a second instance, pass **both** `--port` and `--data-dir`; `--port`
alone is the mistake the lock exists to catch.

## Product direction (long-term vision, not yet built)

This is where the user wants the project to go — keep this in mind when
proposing designs, even for unrelated-looking tasks, since most future work
should compose toward this rather than away from it.

**Core idea**: each session keeps two live lines of communication —
(1) a direct terminal view/input (like `claude-code-web`'s xterm.js
approach), and (2) the existing MCP channel connection, which stays enabled
to accept input from *other* sources beyond webhooks. The channel is the
generalized "inject something into this specific running session" primitive.

Planned consumers of that channel primitive:
- **Chrome extension** for annotating web components via screenshot —
  annotated screenshots should land directly in the *current* session via
  the channel, not spawn a new one.
- **Task tracker integration** ("task dir") — attaching a task tracker to
  the central router so each task can spawn new sessions, human-in-the-loop:
  a running session triggers creation of a new one via the router itself
  (implies a `spawn_session` MCP tool, with a rate-limit/cap guardrail
  against runaway spawning).
- **Remote session management** — deploy/host the router on a domain so
  sessions aren't bound to one machine; start/monitor sessions from a phone.
  This is a distinct, later hardening phase: real auth, HTTPS, secret handling
  for Claude auth on a remote box, idle-timeout/hibernation for cost control.
  (Session persistence + resume across restarts is now built.)

**Session-management web UI: built (Vite + React SPA).** Source lives in
`webui/` (`index.html` + `src/`, TypeScript + React); `vite build` emits
static assets to `public/`, which Express serves exactly as before —
`src/server.ts` mounts `express.static(publicDir)`, resolved relative to
`src/`/`dist/` via `import.meta.url` so it works in both `tsx` dev and
compiled prod. **The server knows nothing about the build**; there is no
second process at runtime.

- `npm run build` → `build:server` (tsc) + `build:webui` (vite build)
- `npm run dev:webui` → Vite dev server, which proxies `/sessions`,
  `/webhooks`, `/fs`, `/health`, `/internal` to the Express port so `fetch`
  is same-origin in dev and prod alike and the client needs no base-URL config
- `npm run typecheck` covers both tsconfigs (`webui/` needs its own — the root
  one sets `rootDir: src` and a DOM-less `lib`)
- `public/` is generated and **gitignored**; never edit it by hand

`webui/src/api.ts` re-exports the server's own types via `import type … from
'../../src/types.js'`, so the client can't drift from the contract. Type-only
imports are erased, so Vite never resolves into `src/` and no server code
reaches the bundle. React and Vite are **devDependencies** — they're bundled at
build time, so nothing new is a runtime dep, and `npm pack` still ships only
`dist/` + the built `public/` (the task-0006 files allowlist).

Styling is **Tailwind v4** (CSS-first — tokens live in `@theme` in
`webui/src/index.css`; there is deliberately no `tailwind.config.js`) with
**shadcn/ui** primitives in `webui/src/components/ui/`. Polls every 3s.

Auth follows the rest of the API (see the Security section above): when
`ROUTER_AUTH_TOKEN` is set, an unauthenticated visitor gets a server-rendered
login form and **not the app bundle** — `express.static` sits behind the gate.
`api.ts` redirects to `/login` on a 401 rather than raising a toast on every
poll tick, and the Sign-out control renders only when `GET /auth/status` says a
token is configured, so it is never a dead button.

### Design system — read this before adding UI

**The one rule: saturated colour means exactly one thing, session state.**
Chrome, buttons, borders and text are greyscale; primary actions are near-white
on dark and near-black on light. There is intentionally **no brand accent
hue**. Adding a coloured button quietly destroys the property that makes status
readable at a glance. The rule is repeated as a comment at the top of
`index.css` so it's found before it's broken.

- **Signal tokens** — `--signal-running` (teal), `--signal-starting` (amber),
  `--signal-error` (rose), `--signal-stopped` (slate), exposed to Tailwind as
  `text-signal-*` / `bg-signal-*`. Light-mode values are deliberately darker:
  the dark teal and amber fail contrast on white, which matters more here than
  usual precisely because status is carried by colour.
- **Colour is never the only channel.** `StatusDot` always renders a text label
  or an `sr-only` accessible name. Selection in the rail is an edge marker plus
  a surface lift, never a hue.
- **Two type voices.** IBM Plex **Mono is the default** — ids, ports, paths,
  pids, timestamps, status, buttons, labels. IBM Plex **Sans is opt-in**
  (`font-sans`) for prose only: help text, empty states, descriptions. Fonts
  are bundled via `@fontsource`, latin subsets only, **never a CDN** — this is
  a localhost tool that must work offline. Use the static packages, not
  `@fontsource-variable`, whose single stylesheet drags every subset (85 kB of
  Cyrillic) into the tarball.
- **`label-eyebrow`** is the custom utility for uppercase micro-labels.

**The signature element is the signal path** (`SignalPath.tsx`), rendered in
the detail header as `webhook ▸ router ▸ channel :51378 ▸ claude #4242`. Every
hop is derived from real record data and dims when that data is absent, so it
doubles as diagnostics: a dim **channel** hop means the MCP subprocess never
bound its port — the single most-documented failure mode in this codebase — and
a dim **agent** hop means no process is attached. Keep everything around it
quiet; this is the one place the design spends boldness.

**Reserved slots — build into these rather than beside them:**

- The detail pane is **tabbed** (Overview / Activity / Terminal). The Terminal
  tab already exists and is disabled, so the pty view (backlog item 1) drops in
  without restructuring the pane.
- `EventTimeline.tsx` renders content through an `EventContent` dispatcher
  rather than assuming a string. That prediction paid off: image blocks landed
  as one extra branch and a small `ImageBlock` component, with the list itself
  untouched. See "Content blocks" below.
- `AppShell.tsx` owns **no data fetching** — it takes the rail and detail as
  slots. That is what lets the hosted-auth phase wrap it in an unauthenticated
  state without untangling chrome from data loading. Keep it that way.
- The topbar leaves room for an instance/host switcher (tasks 0010/0012).
- The command palette's actions are described as data, so a new verb ("attach
  terminal", "switch instance") is one entry rather than new UI.

**Mobile is a first-class target — verified at 320/360/390/414/768px**, not
just asserted from CSS. Two local edits to the generated shadcn primitives keep
it working, and they must survive any `shadcn add --overwrite`:
`dialog.tsx` and `alert-dialog.tsx` both carry `max-h-[calc(100dvh-2rem)]
overflow-y-auto` (marked `LOCAL CHANGE` in the files). Without it a tall dialog
— the directory picker on a phone — renders its footer *below* the viewport
with no way to scroll to it, so "Use this folder" is simply unclickable. Both
files also drop to `p-4` on small screens.

Other mobile-specific decisions worth not undoing: the topbar brand needs
`min-w-0` + `truncate` or it wraps onto three lines and blows out the
fixed-height header; the New session button collapses to its icon below `sm`
(the label costs ~90px of a 390px bar); the detail tab strip is wrapped in a
`no-scrollbar overflow-x-auto` container because at 320px the three tabs are
~2px wider than the viewport; and the picker's rows and toolbar buttons get
taller tap targets below `sm`. When changing layout, re-check with
`documentElement.scrollWidth > innerWidth` at 320px — that is the check that
catches a sideways-scrolling page.

**The `@/` alias is declared in three places and they must stay in sync:**
`vite.config.ts` (build), `webui/tsconfig.json` (typecheck), and
`vitest.config.ts` (tests — vitest does **not** read `vite.config.ts` when it
has its own config). The root `tsconfig.json` also carries it, solely so the
shadcn CLI resolves components into `webui/src/` instead of creating a literal
`./@` directory; run `npx shadcn@4 add <component>` from the **repo root**, not
from `webui/` (which has no `package.json` and hangs the dependency install).

**Why this replaced the static `app.js` — don't reintroduce the pattern.**
The old UI rebuilt whole subtrees with `innerHTML` on every poll tick, and the
same bug class bit twice: the detail pane wiped out whatever the user was
mid-typing in the webhook input (and dropped its focus), and the directory
picker detached the `<li>` mid-double-click so the second half of the gesture
landed on a replaced element. Both carried hand-written workarounds — capture
value/focus immediately before the rebuild and bail out while typing; patch row
classes instead of re-rendering — that were easy to undo by accident.

Both workarounds are **deleted, not ported**. React keeps the elements mounted,
so the properties hold for free. Two jsdom test files pin them so the pattern
can't creep back:

- `test/unit/webui/sessionDetail.test.tsx` — types into the composer, waits for
  a real 3s poll tick, then asserts the value, the focus *and* that it's the
  same element instance. (Verified this fails if the composer is keyed so it
  remounts per tick.)
- `test/unit/webui/browseDialog.test.tsx` — asserts a clicked row is still the
  same connected node afterwards, which is the property double-click depends
  on, plus filter/denied-path/selection behaviour.

Note the webui tests are `.tsx` and opt into a DOM with a
`// @vitest-environment jsdom` docblock; the default environment stays `node`
for the server tests. jsdom implements neither `HTMLDialogElement.showModal`
nor `scrollIntoView`, so the dialog tests stub the former and the picker
optional-calls the latter.

**Next.js was considered and rejected** for this: it's a server framework and
we already have Express, SSR/RSC/routing buy nothing for a localhost SPA over a
REST API, and it would bloat the npm CLI package that the publish tasks are
trying to keep small. Vite gives the declarative rendering (and the bundler that
the planned xterm.js terminal view needs) without a second server.

### Project grouping — built

The rail groups sessions by project instead of listing them flat. A project is
**derived, never created**: `src/lib/projectRoot.ts` walks up from `workDir`
looking for a `.git` marker and falls back to the `workDir` itself, so
`repo/` and `repo/app/` are one project and every session always has one (the
UI never needs a null case). `SessionRegistry` recomputes `projectRoot` on
create *and* on every restore, which backfills sessions that predate the
feature. A project the operator has to create would be a second source of
truth that drifts from the folders that actually exist — don't add one.

Three things here are load-bearing:

- **The upward walk stops at the allowlist boundary**, not just at the
  filesystem root. The resolved root is handed back as the prefilled `workDir`
  for "new session in this project", so a root above `ROUTER_ALLOWED_ROOTS`
  would prefill a path `POST /sessions` then 403s — the same incoherence the
  `/fs/browse` roots exist to avoid.
- **Ordering is by `createdAt`, never `updatedAt`** (`webui/src/lib/grouping.ts`),
  in both dimensions. `updatedAt` moves on every status change and every event,
  so ordering by it reshuffles the rail on a 3s poll tick — under the user's
  cursor. This is the same bug class as the old `innerHTML` rebuilds.
- **A row must not just repeat its group header.** The first cut rendered
  `basename(workDir)` per row, so a project's sessions all read identically and
  the list carried no information — the exact problem grouping was meant to
  fix. `sessionLabel()` resolves the session's `name` → path relative to the
  project root → short session id, and the second line carries status-in-words
  plus age, which is what separates siblings. (It read `metadata.name` until
  names became first-class — see "Session names" below for why reading the bag
  here now would be a way to disagree with the server.)

Smaller decisions worth not undoing: the group header is **two sibling
buttons** (toggle + "＋"), because a `<button>` nested inside a `<button>` is
invalid HTML; the toggle carries an explicit `aria-label` so it announces
"router project" rather than "router 1/2"; collapsed groups persist in
`localStorage` (a group that silently unfolds itself feels broken); the header
is `sticky` so the project stays named while scrolling; and selecting a session
inside a collapsed group **expands it** — a palette jump must never land on a
hidden row. Header counts read `running/total`, so a folded project still
reports whether anything is alive inside it.

### The rail scopes to ONE project; the dashboard is the cross-project view

Grouping every project inline made the rail grow without bound (task 0062). It
now has a **project switcher** (`webui/src/components/ProjectSwitcher.tsx`) at
the top, and scoping to a project renders its sessions **flat** — inside one
project a group header only repeats what the switcher already says, and its
collapse control could then hide the very rows you asked for.

- **"All projects" is a real entry, not the absence of a choice.** It keeps the
  grouped view reachable rather than deleting it, and it is what the rail falls
  back to. The sentinel is `ALL_PROJECTS` (`null`), and **every falsy spelling
  normalises to it** in both the switcher and the rail. That is not defensive
  padding: `undefined` compares unequal to `null`, so an unset prop read as "a
  project is selected", matched nothing, and emptied the rail.
- **The scope is deliberately NOT auto-reset when the project vanishes from the
  list.** A scoped project can be absent for two reasons the client cannot tell
  apart — its last session was removed, or the rail's status filter excluded all
  of them. Resetting would silently discard the operator's choice every time
  they filtered by a status that project happens to lack. Instead the switcher
  keeps naming it (from the path, since there is no group to ask) and the rail
  renders a scoped empty state carrying the way back. Saying "no sessions yet"
  there — the *unscoped* message — reads as a bug while the switcher above is
  counting sessions.
- **Selecting a session re-scopes the rail if it lives elsewhere.** A jump from
  the dashboard or the palette must never leave the detail pane describing a
  session with no row — the same rule that makes a palette jump expand a
  collapsed group.
- The switcher is **not** in the topbar: CLAUDE.md reserves that for the
  instance/host switcher, and the two would look alike while meaning very
  different things ("which router" vs "what this rail is filtered to").
- The palette's **Projects** group now *scopes* instead of selecting the
  project's newest session, which discarded the choice just made.

**The dashboard** (`/dashboard`, `DashboardPage.tsx`) answers "what is alive,
everywhere". It renders in AppShell's main slot exactly like `/settings` — the
SPA fallback is already `app.get('*')`, so no server change was needed.

- **Why a railway and not a chart.** Nothing here is a magnitude; the question
  is identity and state. So each project is a **line** and each session a
  **station** — a rounded rectangle on a track. The shape carries the grouping.
- **Projects are NOT colour-coded.** A per-project hue is exactly the
  categorical palette this design system refuses, and it would put saturated
  colour on something other than session state. Lines are told apart by plate
  and position; the track is chrome, only the stations carry signal.
- **`STATUS_META.edge` exists separately from `.border`.** `border-signal-error`
  tints all four sides, which turned an errored station into a rose outline and
  a line of them into a wall of colour. `edge` tints only the left rule.
- **`starting` counts as active.** The most-documented failure mode in this
  codebase is a session that never finishes starting; a view of "what is
  running" that omits them hides exactly the sessions worth looking at.
- Status tiles are **always all of them, including zeroes** — a tile that
  vanishes at zero reflows the row on a poll tick and makes "no errors" look
  like "errors aren't shown here". One hero figure per view, in proportional
  figures (`figure-display`), because the global `tnum` makes a 48px number read
  loose.
- **There is no Stopped tile**, deliberately. Stopped is the resting state of
  every session that ever existed, so as a headline number it only ever grows
  and says nothing. It belongs to the archive — a list you go to, not a figure
  that follows you around.
- `StatusTile` renders `<StatusDot showLabel>` rather than a bare dot plus its
  own copy of the word: the dot carries an `sr-only` name when the label is
  suppressed, so writing the label beside it announced the status **twice**.
- The track **scrolls inside its own container**; the page must never scroll
  sideways. Verified at 320/390px by the iframe method below.

### The rail lists LIVE work; finished sessions go to /archive

Stopped and errored sessions accumulate forever while running ones do not, so
listing them inline eventually buries the sessions you came to look at (task
0063). The rail now renders only `running`/`starting` inline, then **one**
`Recently stopped` separator carrying the newest `RECENT_INACTIVE_LIMIT` (3),
then a link to `/archive` for the rest.

- **The exception that must not be removed:** when the status filter names a
  finished status, the split is switched off and everything matching renders
  inline. The operator explicitly asked to see stopped or errored sessions;
  capping what they just asked for at three is the interface arguing with them.
- **`ProjectGroup.total` is carried alongside `sessions`.** The group header
  reads *live/total*, and after filtering `sessions.length` is the live count —
  using it for both makes every project report `n/n` and the ratio stops meaning
  anything. Pinned by `sessionRail.test.tsx` ("2/3").
- A project with nothing live **drops out of the grouped view** rather than
  rendering as an empty header; it stays reachable from the switcher and the
  archive.
- "Nothing running in this router/project right now" appears whenever nothing is
  live but finished rows are listed below. The first version of that message was
  written for a state that could never occur — the test caught it as dead code.

**`/archive` is a VIEW, not a state.** There is no archived flag and nothing is
filed by hand: a session is in the archive exactly when it is not running or
starting. That is what stops the page from ever disagreeing with the rail, and a
resumed session leaves on its own. It groups by project, orders by `createdAt`
like everything else, and **shows `lastError` inline** — chasing a failure is the
main reason to open it at all.

### The sidebar owns navigation; there is no desktop topbar

`AppShell` is a full-height left sidebar: brand, New session + search, nav group
(Sessions / Dashboard / Archive / Settings), the session rail, then a footer with
the theme toggle and Sign out. The topbar that remains is `md:hidden` and exists
only to carry the drawer toggle on a phone.

- Two chromes competing for the same controls is what this replaced — Settings,
  Dashboard and Sign out used to sit in a topbar while the rail sat beside it.
- `NAV` is **described as data**, so a new destination is one entry rather than
  new markup — the same reasoning as the command palette's actions.
- Nav entries are real `<a href>` via `useLinkProps`, so middle-click and
  ctrl-click still open a tab. They close the drawer **only when it is open**,
  which is to say only on a phone; closing it on desktop would hide the session
  list for no reason.
- `'/'` is matched exactly, not by prefix — every path starts with it, so a
  `startsWith` test lights up Sessions on every route.
- **AppShell still owns no data fetching.** That is what will let the hosted
  phase wrap it in an unauthenticated state without untangling chrome from data.

### The brand mark, and the one hole in the auth gate

`webui/public/brand/icon-on-{dark,light}.png`, served at `/brand/`, used by the
sidebar, the lock screen and the server-rendered sign-in page.

- **`/brand` is mounted AHEAD of `authGate.middleware`.** The sign-in page is
  shown to visitors who have no credential yet, so anything it references must
  load without one — behind the gate its own logo 401s and renders broken. This
  is a real hole in "nothing is served unauthenticated", so it is kept as narrow
  as possible: its own path, its own directory, containing only these two PNGs.
  **Do not move the app's `public/` mount up to match** — that one stays behind
  the gate, which is the entire reason an unauthenticated visitor gets a login
  form instead of the application. Verified: `/` and `/settings` return the form
  with the mark and zero `assets/` references; `/brand/icon-on-dark.png` is 200.
- **Two files, not one plus `filter: invert(1)`** — the usual monochrome-logo
  trick would flip the blue node orange.
- **Never redraw the mark as inline SVG.** `docs/assets/README.md` records that
  this was tried and rejected: tracing the two diagonals off the raster left
  their slopes inconsistent by enough to see at logo sizes.
- `.gitignore`'s `public/` rule is now **`/public/`**. Unanchored it also matched
  `webui/public/`, which is Vite's publicDir and holds *source* files — the brand
  PNGs were silently untracked.

### Session names — one field, and a legacy alias that must not outlive it

`SessionRecord.name` (optional), `src/lib/sessionName.ts`, `PATCH /sessions/:id`.

Naming existed before this, badly: `sessionLabel()` read `metadata.name`, and
the only way to set it was to type `name=…` into the create dialog's free-form
metadata box. The read path was real, the write path was folklore.

**`name` is now the only field anything reads.** `metadata.name` survives purely
as an *input alias* — honoured by `create`, promoted onto the record by
`restore` — because operators already had names set that way and an upgrade that
silently blanks them is the worst kind of regression. The metadata entry is not
deleted on create: the bag belongs to whoever sent it, and the two agree at that
point anyway.

**The bug that alias creates, and the one line that closes it.** `restore`
promotes `metadata.name` whenever a record has no name, and an `undefined` name
is not serialised at all — so *clearing* a name appeared to work and then came
back on the next router restart, and only then. `rename` therefore deletes
`metadata.name` as well as writing the field. `test/unit/sessionNames.test.ts`
pins it, and was verified to fail against the version without the delete (the
cleared name reappeared as `"from the bag"`). If you touch `rename`, keep the
delete or re-verify that test still fails without it.

Other decisions worth not undoing:

- **Names are validated, not sanitised.** Over 80 characters, or containing
  `\p{Cc}`/`\p{Cf}`, is a 400. The format-character half is the load-bearing
  one: a bidi override (U+202E) re-orders how everything after it *renders*, and
  the delete confirmation names the session in its prose — so a name could be
  made to read as a different session in the one dialog that exists to stop you
  killing the wrong thing. Stripping silently would leave the operator with a
  name they did not type; refusing says so.
- **`""`, `null`, `"   "` and absent all mean "no name"** — collapsed in one
  place, `normalizeSessionName`, so "clear the name" never becomes a separate
  branch at each call site. But **`PATCH` with no `name` key at all is a 400**,
  not a no-op: a 200 for a request that changed nothing is how a client sending
  the wrong shape goes unnoticed.
- **`rename` works at any status**, unlike almost everything else on the
  registry. Labelling the session you are debugging is the case the feature
  exists for, so refusing on `error` would break the main use.
- **`PATCH` deliberately misses the tight `POST /sessions` rate-limit rule**
  (that rule matches on method as well as prefix). Renaming spawns nothing, so
  it belongs in the general bucket.
- **The rename editor is seeded once from the click, never synced from
  `record`.** This is the composer bug in a different costume — a 3s poll tick
  landing mid-rename would replace what the operator was typing with the
  server's current name. Pinned in `sessionDetail.test.tsx` next to the
  composer's own version of the same assertion.

Path comparison in the webui goes through `samePath()`, not `===`: a real
record on this machine had `workDir` `C:/Projects/x` against a server-derived
`projectRoot` of `C:\Projects\x`. It is display-only — **path security
comparisons stay on the server** in `lib/workspaceRoots.ts`, where symlinks can
be resolved.

Verified at 320 and 390px by rendering the app in a same-origin iframe and
measuring `scrollWidth > innerWidth` (the window itself refused to resize):
no sideways overflow, group toggle 41px tall, "＋" 36px.

**Working-directory picker**: the New session dialog's workDir field has a
"Browse…" button opening a second `<dialog>` backed by `GET /fs/browse`
(`src/routes/filesystem.ts`). Browser APIs can't hand back an absolute
filesystem path, and the consumer of `workDir` is a `node-pty` process on the
same box, so the router does the listing itself. Response carries `roots`
(drive letters on win32 — `parent` is null at a root, so without these a drive
root is a dead end), `separator`, `home`, and `entries[].hidden`; dotfolders
are listed only with `showHidden=1`. Permission-denied dirs (Windows scatters
reparse-point junctions through AppData that EPERM on `scandir`) map to a
403 `AccessDeniedError` rather than an unhandled 500.

Picker interaction rules, preserved in `webui/src/components/BrowseDialog.tsx`:
click selects, double-click/Enter opens, Backspace goes up, arrows move the
highlight, and a filter that hides the highlighted row drops it (so "Use this
folder" can't point at a row the user can no longer see). Rows are keyed by
path, so React updates classes in place — which is what makes click-then-
double-click work without the class-patching hack the old `app.js` needed.

One subtlety worth keeping: the scroll-into-view for a newly selected row runs
in a `useEffect` on the selection, *not* inside the click handler. Calling it
inline queries the DOM before React has applied the new class and scrolls to
the previously selected row.

### Content blocks — an event can carry an image

`AdapterEvent.content` is `string | ContentBlock[]` (`src/types.ts`), and
`src/lib/content.ts` owns the schema, the caps and the normalisers.

**The string is not legacy and is not being migrated away.** Every sender
written before this posts one, the lenient raw-body path in `routes/webhooks.ts`
produces one, and `curl -d 'text'` is the interface the landing page leads with.
The union is the feature; a migration to blocks-only would break the common
case to serve the rare one.

**`toContentBlocks()` is the one place the union is collapsed**, and consumers
should use it rather than branching themselves. Two call sites each handling the
string case is how the spellings drift, and the bug then shows up only for
whichever sender is rarer. `contentToText()` is the other direction, for places
that genuinely cannot show an image — it renders one as `[image: image/png]`
rather than dropping it, because a log line reading "CI failed" when a
screenshot was also attached describes the event inaccurately.

Decisions worth not undoing:

- **The block shape is MCP's (`{type,data,mimeType}`), not the Anthropic API's
  (`{type,source:{media_type,data}}`).** The hop that carries these into a
  session is an MCP notification from `channelServer.ts`, so matching the wire
  format we actually speak means blocks pass through **untranslated**. Choosing
  the API's shape would mean converting at the one hop that matters, in the one
  file that cannot be unit-tested against a real Claude Code.
- **`image/svg+xml` is NOT on the allowlist**, and that is a security decision
  rather than a formatting one. An inline SVG can carry `<script>`, the webui
  timeline rebuilds a `data:` URL from these fields, and event content arrives
  from an external webhook sender. The four allowed types are raster only.
- **base64 is validated strictly, not repaired.** A `data:` prefix, whitespace
  or base64url characters are each a 400 with a message saying which — a sender
  that gets a silent repair ships an encoding bug and finds out when an image
  fails to decode inside the agent.
- **The webhook route parses a bigger body than everything else** (8 MB, scoped
  to `/webhooks` in `server.ts`), because a full-screen PNG does not fit in
  256 kb once base64'd. That body limit — not `MAX_BLOCKS × MAX_IMAGE_BYTES` —
  is the effective outer bound on one request.
- **Rate limiting moved ahead of the body parsers** as part of that. It was
  below them, which was harmless while every route parsed at most 256 kb; with
  an 8 MB path it would let an unauthenticated caller make the process buffer
  and parse a large body at any rate and only then be told it was over its
  limit. The limiter reads only method, path and socket address, so it never
  needed to run after parsing. **Don't move it back down.**
- **`EventStore` now has a byte budget as well as a count cap.** 200 events was
  a memory bound only while content was text; 200 × 4 MB is 800 MB in a process
  that also holds a pty and scrollback per session. The newest event is never
  evicted even if it alone exceeds the budget — a store that discards what it
  was just handed is a worse failure than one briefly over budget, and the
  per-block caps are what stop a single event being unbounded.

**The open question, documented rather than hidden**: whether Claude Code's
`notifications/claude/channel` renders a non-string `content` the way we want is
**not verified** — it is an experimental capability with no published schema,
and it cannot be tested without a live session. The risk is contained by
construction: text senders still send strings and are on exactly the path they
were before, so only the new image path can be affected. If images arrive
mangled in the agent, that hop is the first place to look, and the fix belongs
in `channelServer.ts` where the notification is built.

### Terminal view — built

Both lines of communication into a session are now reachable from the browser:
the MCP channel (events/replies) and the **pty stream** (a real terminal).

- `GET /sessions/:id/terminal` is a **WebSocket** upgrade (`src/routes/terminal.ts`,
  `ws@8` — the project's first runtime dependency added for webui work).
  Everything else the webui uses is bundled at build time.
- Because an upgrade needs the raw `http.Server`, `src/index.ts` now creates one
  explicitly. **`buildServer()` still returns a plain Express app** and exposes
  `registry`/`adapters` on `app.locals`, so the supertest-based tests keep
  running without binding a port. Don't "tidy" that into a changed return type.
- Refusals happen **at the upgrade** with a real status — 404 for an unknown
  session or one with no live process, 501 for an adapter with no pty.
  Accepting the socket and then closing it would leave the browser showing a
  terminal that connected and vanished with nothing to explain.
- Protocol is tagged JSON so keystrokes and resizes stay distinguishable:
  client sends `{type:'input'|'resize'}`, server sends
  `{type:'ready'|'output'|'exit'|'error'}`. `ready` carries the scrollback.

**`attachTerminal` is an OPTIONAL member of `SessionAdapter`.** That is
deliberate — the core stays agent-agnostic, and an adapter that isn't
pty-backed (the Codex stub, or anything API-driven later) simply doesn't
implement it. Never make the core assume a session has a terminal.

**Three properties that must not regress:**

1. **Detaching never kills the pty.** Closing a tab, switching tabs, or a
   dropped socket only removes a listener. Verified live: attached, detached,
   and `claude.exe` was still running. `terminalSession.test.ts` asserts
   `pty.kill` is not called.
2. **Scrollback is separate from the error tail.** `TerminalSession` keeps a
   96KB ring buffer replayed on attach, so a terminal opened mid-session isn't
   blank. `ClaudeAdapter`'s 4KB `outputTail` is a different thing — it exists
   only to put recent CLI output into a *spawn failure* message. Conflating
   them either blows memory on the error path or replays nothing.
3. **Sub-2 resize dimensions are ignored, not clamped.** A hidden or
   not-yet-laid-out terminal legitimately measures 0; clamping it up to 2
   resizes the real pty and wrecks the view for every other attached client.

### The terminal heartbeat — THE SERVER PINGS, because the browser cannot

`TERMINAL_HEARTBEAT_MS` (15s) in `routes/terminal.ts`. There was no keepalive at
all, which cost two things that both looked like something else:

- **The operator had to keep hitting Reconnect.** Every proxy in the path closes
  an idle WebSocket on its own schedule, and they are tighter than people
  expect: **Cloudflare 100s**, **nginx `proxy_read_timeout` 60s by default**,
  **GCP HTTPS LB 30s**. Reading output for two minutes without typing was enough
  to be cut off. Note this is emphatically **not** a Cloudflare quirk to escape
  by self-hosting — stock nginx is *stricter*, so a "real server" deployment
  would have made it worse, not better.
- **Dead sockets leaked.** A laptop that sleeps or a phone that loses signal
  never sends a close frame, so the socket stayed open as far as this process
  knew and its pty attachment went on buffering output for a listener that no
  longer existed. Nothing detected that before.

**The direction is forced, not chosen.** The browser WebSocket API has no
`ping()` — JS cannot send a control frame. Browsers *answer* a Ping with a Pong
automatically, inside their own WebSocket stack (RFC 6455 §5.5.2). So a
server-initiated ping is the only way to get bytes moving in both directions on
an idle terminal, and **nothing in `webui/` participates** — there is no client
code to keep in sync, which is the nice property of doing it this way.

Details worth not undoing:

- **15s is two pings inside the tightest window (30s).** One is arithmetically
  enough since each ping resets the idle timer; the second is margin for a timer
  the event loop ran late, and being wrong costs a dead terminal rather than a
  retry. `terminalHeartbeat.test.ts` pins the relationship rather than the
  number, so raising it has to keep clearing 30s.
- **Two missed pongs before reaping, not one.** A GC pause or a Wi-Fi-to-
  cellular handover can cost a single pong, and killing a working terminal over
  one is worse than carrying a dead one for another interval.
- **`terminate()`, not `close()`**, for a reaped socket: a half-open connection
  will never complete a closing handshake, which is the whole case that branch
  exists for.
- **The sweep interval is `unref`'d.** Without it a router with no attached
  terminals refuses to exit, and every test touching this module hangs after its
  assertions pass.
- **Liveness lives in a `WeakMap`, not an `isAlive` property bolted onto the
  socket** — the usual pattern needs a cast at every use, and the map lets the
  state be collected with the socket.

`runHeartbeatSweep` is exported separately so the logic is testable without
waiting 15s of real time or faking the clock — same reasoning as
`buildClaudeArgs` and `clampedTerminalHeight`.

**Still not done, and deliberate**: the client does not auto-reconnect. A reaped
or proxy-closed socket still shows the Reconnect button. With the heartbeat in
place that should now be rare enough not to matter; if it doesn't turn out that
way, auto-reconnect with a backoff is the next thing, not a shorter interval.

**Resize policy:** the pty has one size, so with several terminals attached the
most recent resize wins — one client shrinking its window shrinks everyone's.
Acceptable for a single-operator tool; documented rather than left to surprise.

**On-screen key bar** (`webui/src/components/terminalKeys.ts`): a phone keyboard
has no Esc, Tab, Ctrl, Alt or arrows, so most of Claude Code's shortcuts are
unreachable there — including **Shift+Tab, the only way to cycle permission
mode**. The bar sends the right sequences as ordinary `{type:'input'}` frames.

The list was read from the running TUI's own `?` panel (v2.1.220) rather than
guessed, and the sequences were verified against a live session — sending
**CSI Z (`\x1b[Z`)** really does cycle the footer through
`manual → accept edits → plan mode → auto mode`. If Claude Code's shortcuts
change, re-read that panel rather than guessing; the quickest way is to attach
to a session's terminal socket, send `?`, and reattach to read the scrollback.

Two details worth keeping: buttons call `preventDefault()` on **mousedown** so
pressing one doesn't blur the terminal (which on a phone dismisses the
keyboard), and focus is returned to the terminal after the write. The strip
scrolls inside its own container to hold the 320px floor.

**Why the terminal would not scroll on a phone (task 0064).** Reported as
intermittent with unknown repro. It was three separate causes wearing one
symptom, and each alone reproduces it — fixing one and stopping would have
looked like a partial fix of a flaky bug:

1. **`fit()` was gated on the WebSocket.** `sendResize` opened with
   `if (ws.readyState !== OPEN) return;` *before* calling `fit.fit()`, so every
   resize arriving while the socket was still connecting — fonts finishing, the
   tab laying out, a rotation during connect — was **dropped rather than merely
   not reported**. The terminal kept the row count it measured in its first
   frame. Measure always; report only when open. That split is the fix, and
   `sessionTerminal.test.tsx` was verified to fail against the old ordering.
2. **`60vh` is the wrong unit on a phone.** `vh` resolves against the *largest*
   viewport — URL bar hidden — so the box was taller than the screen and its
   bottom rows sat under the browser chrome. Now `60dvh`, with a `@supports`
   fallback, in `index.css` rather than a Tailwind arbitrary value because it
   needs that fallback and a descendant selector.
3. **Viewport units ignore the virtual keyboard.** With the keyboard up the
   element does not change size, so *nothing* re-measures — not xterm, not the
   ResizeObserver — and the lower half of the terminal is simply behind the
   keyboard. `visualViewport` is the only thing that reports this, so the
   component listens to it and clamps the host's height (and `min-height`, or
   the `min-h-64` utility silently wins) to what is visible.

**The common thread, and the thing to keep**: in every one of them xterm sized
its scroll viewport to an element that was bigger than the visible area, so it
believed every row was on screen and offered nothing to scroll. If this is ever
reported again, check that relationship first rather than looking for a touch
handler.

Two smaller points that came out of it: the initial measurement goes through the
same `fitNow()` wrapper as every other one, because a bare `fit.fit()` right
after `term.open()` throws on a not-yet-laid-out host and took the component
down with it; and the height arithmetic lives in `lib/terminalViewport.ts` as a
pure function so it can be tested without xterm, a socket or a real layout —
`clampedTerminalHeight` returns `null` on desktop, which is what keeps the fix
invisible everywhere the bug isn't.

**Client:** `webui/src/components/SessionTerminal.tsx`, xterm 6 + fit addon,
**lazy-loaded** via `React.lazy` — it's ~340 kB, more than the rest of the app
combined, for a tab most sessions never open. It mounts only while its tab is
active (so clicking through sessions doesn't open sockets), themes itself from
our CSS tokens and re-skins on theme toggle, and shows honest connection state
with a reconnect action.

**Destructive-action guard, updated.** Delete used to fire a native blocking
`confirm()`. It is now a shadcn `AlertDialog` that names the agent and folder
being killed. The guard is unchanged in intent — the *blocking* part is gone,
which also means this UI can be driven by browser automation without a modal
freezing the session. `alert()` on failure likewise became a toast. Feedback
generally goes through `sonner`; keep the rule that an action's name survives
the flow (a control labelled "Remove" produces "Session removed").

Backlog, roughly in the order it's likely to get picked up:
1. ~~Browser-based terminal view~~ — **built**, see the Terminal section above.
   (`C:\Projects\claude-code-web` remains a separate third-party project used
   only as an architecture reference, **not** something we own or depend on.)
2. "Default/current session" concept for the webhook API (currently
   requires explicit `sessionId` in the URL).
3. ~~Extend `AdapterEvent` to carry image content blocks~~ — **built**, see
   "Content blocks" below. The screenshot-annotation workflow now has a route
   into a running session.
4. `spawn_session` MCP tool for session-triggers-session, with a cap.
5. Remote/hosted deployment hardening (see above). The **application** side is
   now done — shared-token auth covering HTTP and the WebSocket upgrade,
   runtime token generation/rotation from the UI, a `workDir` allowlist,
   `callback_url` SSRF guards and rate limiting (see the Security section).
   What remains is deployment: an identity layer at the edge
   (Cloudflare Access over the whole hostname, plus a service token for CI
   webhook senders), HTTPS, secret handling for Claude auth on a remote box,
   and idle hibernation. Session *resume* across a restart is built (see
   "Resume across a router restart" above); what is still missing there is
   optional auto-resume on boot, which needs a concurrency cap since parallel
   cold starts are what made channel health timeouts compound.

## Deferred / open investigation threads

- **`--teammate-mode in-process`**: a Claude Code CLI flag used by
  `kbwo/ccmanager` to avoid conflicts between Claude Code's own multi-agent
  teams feature and external pty-based session management. Not yet
  investigated for relevance to our pty setup — worth checking whether our
  router should pass it too.
- **Replace hand-rolled ANSI parsing with `@xterm/headless`**: our
  `toPlainText()` regex approach in `processManager.ts` is fragile (already
  broke once on cursor-forward rendering). `ccmanager` uses `@xterm/headless`
  (a real terminal-emulator library) to track screen state instead of
  regexing raw escape codes. Worth adopting for dialog detection once the
  webui work above is further along.

## External reference projects (not owned by this repo)

- `C:\Projects\claude-code-web` — third-party web terminal for Claude Code
  (WebSocket + `node-pty` + `xterm.js`, human-driven, no webhook/channel
  concept). Used only as an architecture reference for the browser-terminal
  and `findClaudeCommand()` patterns. Do not treat it as part of this
  project or assume it's ours.
- `GWUDCAP/cc-sessions` and `kbwo/ccmanager` — researched externally for
  design ideas around multi-session CLI management; not dependencies.

## Testing

```bash
npm test          # unit tests, no real claude process spawned
npx tsc -p tsconfig.json   # typecheck
```

Manual end-to-end smoke test (spawns a real `claude` process) is documented
in `README.md`.
