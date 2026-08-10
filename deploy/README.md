# Linux / container deployment

Status: **reference sketch, not yet run.** The code is platform-clean (every
`process.platform` branch treats POSIX as the default and `win32` as the
exception), so the port is not the hard part. Authentication and workspace
semantics are.

```
docker compose -f deploy/docker-compose.yml up -d --build
```

## The two credentials, which are unrelated and both required

Easy to conflate; failure modes look nothing alike.

| | What it authenticates | Where it lives | Symptom if missing |
|---|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | the `claude` CLI to Anthropic | container env | sessions spawn, then die; channel never binds; health check burns its full timeout |
| router API key | callers to the router | `auth.json` on the data volume | container exits 1 at boot, or every request 401s |

The Claude credential must be minted somewhere with a browser — the
interactive OAuth flow cannot complete on a headless box. `claude setup-token`
on your laptop produces a long-lived token; verify the exact command against
your installed CLI version before relying on it, since auth flows change.

## Bootstrapping the router's own auth — order matters

`index.ts` exits 1 on a non-loopback bind with no credential, and in a
container every bind is non-loopback. So the container cannot start until one
of these is true. They are **not** equivalent:

**Option A — `ROUTER_AUTH_TOKEN` in the environment.** Simple, declarative,
survives volume loss. Cost: the web UI reports access as deployment-managed
and refuses to manage keys, so you get **one shared secret that is also a
terminal credential**. A key handed to a CI webhook sender is then the same
credential that opens `WS /sessions/:id/terminal` — a leaked CI token becomes
remote code execution rather than message injection. That is exactly what
scoped keys exist to prevent.

**Option B — bootstrap a scoped key inside the container (recommended).**
Keeps `webhook`-scoped keys, which cannot open a shell.

There is a chicken-and-egg here, and it has one correct resolution. Traced
through the code rather than assumed:

- With no `ROUTER_AUTH_TOKEN` and no `auth.json`, `AuthPolicy.source` is
  `'none'`, so `required` is `false`.
- `index.ts` exits 1 when `!required && !isLoopbackHost(host)`.
- The image sets `ROUTER_HOST=0.0.0.0`.

So a first run with the image defaults **does not start** — you cannot exec
into a container that already exited. The first boot has to bind loopback:

```bash
# 1. First boot bound to loopback INSIDE the container, so the startup refusal
#    does not fire. The tunnel cannot reach it here, which is the point.
docker compose -f deploy/docker-compose.yml run -d --name asr-bootstrap \
  -e ROUTER_HOST=127.0.0.1 router

# 2. Mint the first admin key from inside — loopback socket, no proxy headers.
docker exec asr-bootstrap node -e "fetch('http://127.0.0.1:4500/auth/keys',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'bootstrap',scope:'admin'})}).then(r=>r.text()).then(console.log)"

# 3. Record the plaintext NOW. It is returned exactly once, only the hash is
#    stored, and there is deliberately no endpoint that can show it again.

# 4. Tear down the bootstrap container. auth.json persists on the volume.
docker rm -f asr-bootstrap

# 5. Normal start. `required` is now true (a stored key), so 0.0.0.0 is
#    accepted and the tunnel can come up alongside it.
docker compose -f deploy/docker-compose.yml up -d --build
```

**Step 5 must come after step 2, not before.** Two guards gate the bootstrap:
it is loopback-only, **and** the `exposed` flag in `buildAuthGate` is sticky —
once any request has arrived carrying proxy headers, minting a first key is
refused for the rest of the process even from loopback. That is deliberate
(`cloudflared` connects from localhost, so a loopback socket does not prove the
caller is local). Bring the tunnel up first and the bootstrap is closed until
you restart the router.

Note that step 1 mounts the same named volumes as the compose service, which is
what carries `auth.json` forward to step 5. If you change the volume names,
change them in both places or the key vanishes with the bootstrap container.

## What changes versus the laptop deployment

**`workDir` stops meaning "my projects."** There is no `C:\Projects` on a VPS.
`ROUTER_ALLOWED_ROOTS` is set to `/home/router/workspace` and repos are cloned
in there. Deliberately not the home directory — the default — because on this
image home also holds `~/.claude` credentials and `auth.json`, and a session
rooted at home could read the hashes gating the router itself.

**Sessions do not survive a container restart, but records do.** Unchanged
from the laptop behaviour: the router owns the pty, so a restart tears every
agent down and each is relaunched via `POST /sessions/:id/resume`. Resume reads
transcripts from `~/.claude/projects/`, which is why `claude-home` is a volume
and not scratch space. Without it every restart silently makes every session
non-resumable, and the Resume button just disappears.

**PIN lockout state is in memory**, so `docker compose restart` clears it.
Documented in `pinLock.ts`; an attacker cannot restart your container, but you
should know it is not persisted.

**Cold starts are slower.** `ROUTER_CHANNEL_HEALTH_TIMEOUT_MS` is raised to 60s
because the critical path — `claude` boot, `.mcp.json` read, channel subprocess
spawn, MCP handshake, port bind — is measured at ~2.6s on an unloaded laptop
and a small VPS is neither unloaded nor a laptop. Raise it further before
suspecting a bug.

**Whatever terminates TLS in front of this has an idle timeout, and it applies
to the terminal WebSocket.** The router pings every attached terminal every 15s
(`TERMINAL_HEARTBEAT_MS`), which is what keeps the socket from being culled
mid-session, so in the normal case there is nothing to configure.

Know the numbers anyway, because the instinct that self-hosting escapes this is
backwards — **nginx's default is stricter than Cloudflare's**:

| In front of the router | Idle timeout | Note |
|---|---|---|
| nginx | **60s** (`proxy_read_timeout` default) | tighter than the tunnel |
| Cloudflare tunnel | 100s | not adjustable below Enterprise |
| GCP HTTPS LB | 30s (backend default) | tightest of these |
| AWS ALB | 60s (default idle timeout) | adjustable |
| Caddy, Traefik | none by default | survives on its own |

The heartbeat clears all of them. If you shorten a proxy's timeout below ~30s,
raise the heartbeat's frequency to match rather than discovering it as "the
terminal keeps disconnecting". For nginx the conventional belt-and-braces is
`proxy_read_timeout 7d;` on the terminal location.

Note this is also why a stateful NAT or firewall between operator and router is
not a problem any more: an idle terminal is no longer idle at the TCP level.

## Security posture: this is a real escalation

On the laptop the router is behind a tunnel you control, on a machine that is
often asleep. On an always-on VPS it is permanently reachable, and every layer
that was "good enough because it is my laptop" is now the only thing there is.

The application layers are built (scoped keys, PIN second factor, `workDir`
allowlist, SSRF guards, rate limiting, auth on both the Express gate and the
WebSocket upgrade). What is still outstanding from the backlog, and what I
would want in place **before** moving rather than after:

- **Cloudflare Access over the whole hostname**, with a service token for CI
  webhook senders. This is the identity layer the app's own auth was never
  meant to be the sole substitute for.
- **Idle hibernation.** A container running agents bills continuously.

Nothing in this directory adds an edge identity layer. It publishes the router
with the app's own auth as the only gate — the same posture as the current
laptop setup, which was chosen knowingly there. On a permanently-reachable box
that choice deserves re-making rather than inheriting.

## Unverified in this sketch

Listed rather than buried, because none of it has been run:

- The whole thing. No image has been built and no container started.
- `claude setup-token` as the headless auth path — confirm against your CLI.
- Whether node-pty needs the source build at all on `node:22-bookworm-slim`, or
  ships a usable prebuild. The toolchain is installed unconditionally.
- The Option B sequence is traced against the source (`AuthPolicy.source`, the
  `index.ts` refusal, `assertBootstrapAllowed`) but has not been executed.
  `docker compose run` volume handling in particular deserves a real test.
- Whether Claude Code's first-run interactive dialogs (workspace trust,
  development channels) present identically on Linux. `AUTO_DIALOGS` matches
  TUI strings, and a missed match looks exactly like a channel health timeout —
  the single most-documented failure mode in this codebase.
