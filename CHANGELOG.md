# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org/).

## Unreleased

## 0.4.0 — 2026-12-13

### Added

- **Set a PIN right after signing in.** If no web UI PIN is set, the first sign-in in a browser opens a full-page offer to set one. **Not now** is remembered in that browser.

### Changed

- **The first key is called "Mint key"** (was "Initial admin key"). Existing keys keep their names.
- **The web UI follows your system theme** until you pick one with the toggle, and switches live when the system does. No light flash on load for dark systems.
- **The sign-in page matches the web UI:** the same font, input and blue button, the tiled favicon, and "Access key" in place of "access token".

## 0.3.0 — 2026-12-13

### Added

- **`asr` command, with `init` and `start`.** The CLI is now `asr` (`agent-session-router` still works as an alias). `asr init` is the first-time setup: it creates your admin key and prints it once, with a banner and next steps; `asr init --new-key` mints another if you lose it. `asr start` runs the router and refuses until `init` has been run. Bare `asr` prints help instead of starting a server.
- **`asr keys`.** List, create (`--webhook` for a CI-only key), rotate and revoke keys from the terminal, with the same rules as Settings. A running router picks changes up on its next request.
- **`asr start` in a terminal** shows a banner and a status block (address, sessions, data folder), then readable log lines. Piped or redirected output stays JSON.
- **Main key, with rotate.** The key `asr init` creates is the main key: Settings marks it, offers **Rotate** (new value, same name; a browser signed in with it stays signed in) and never offers to revoke it. Any key can be rotated (`POST /auth/keys/:id/rotate`).
- **Clusters (experimental, off by default).** Set `ROUTER_CLUSTERS=1` to enable. Group sessions into a named cluster and they can message each other through the router: `cluster_members` lists who is there, `send_to` sends, and answering with `reply` routes back to the sender. Only you create clusters and add sessions. The dashboard draws each cluster as the router with its sessions around it, and lights the line while messages pass. Back-and-forth chains stop after 4 messages, and per-pair and per-cluster rate limits stop runaway loops. Adding, removing or starting a session in a cluster sends it a briefing (who is there, how to reach them), and the other members a note.
- **Events carry their id to the agent** (`event_id` in the channel event), so `reply` can name the event it answers.

### Fixed

- **A global install did nothing when run.** The CLI only started when the path you ran matched its own file exactly, so reaching it through a symlink (every global install on macOS and Linux, and `npm link` on Windows) exited silently.

### Security

- **Authentication is always on.** The option to turn it off is gone (`DELETE /auth/token` and the Settings switch). `asr start` refuses to run until `asr init` has created a key. Until a key exists, the router answers only this machine: anything through a proxy or tunnel is refused, including the terminal socket.
- **The channel's `/inject` port now requires a per-session token.** Any local process, including other agent sessions, could previously push events straight into a session past the router's auth and event log.

## 0.2.0 — 2026-11-23

### Added

- **Favicon** for the web UI and sign-in page, light and dark variants of the mark, matching the site.
- **Session names.** Give a session a name when you create it, or rename it later from its header. The rail, the command palette and the browser tab all use it.
- **Cross-project dashboard.** Every session the router holds, grouped by project, with live counts per status.
- **Project scoping.** The sidebar can be narrowed to one project, and the command palette jumps between projects.
- **Sessions have addresses.** `/session/<id>` survives a refresh, works with Back, and can be opened in a new tab. A link to a removed session says so.
- **Security switches in Settings.** Requiring a key and the web UI PIN are each a switch; turning either off, or revoking a key, asks first and spells out what changes.
- **First-run state.** With no sessions, the main view offers a New session button.
- **Version in the sidebar footer**, linked to that release's notes.
- **New typefaces.** Sora for the interface, Geist Mono only for ids, paths, ports and the terminal, and the wordmark in Grenze to match the site.

### Changed

- **Quieter copy everywhere.** Page subtitles, helper paragraphs and keyboard hints are gone; empty states are an icon and a few words ("No activity yet"); confirmation dialogs say what happens in one line.
- **The signal-path strip is gone.** Two of its four stops were fixed text; the channel port and agent PID now sit in Details, which says "not bound" / "no process" when they're missing.
- **Claude's mark** in place of the "claude" text label in the sidebar and dashboard.
- **Running is green** (was teal, which sat too close to the brand cyan).
- **The dashboard is the landing view**, at `/`. The old `/dashboard` address and other unknown paths redirect there.
- **Light theme by default**, with the mark's brand cyan (#06b5e1) as the primary action color in both themes. A theme is only remembered once you toggle it.
- **A header and a quieter sidebar.** The header carries the wordmark, a search bar for the command palette, the dashboard and the theme toggle. The sidebar is New session, the session list, and Settings, version and sign-out in the footer.
- **No separate archive.** Finished sessions past the newest three expand in place under "Recently stopped"; `/archive` redirects to the dashboard.
- **Settings redesigned.** Sections for API keys and the web UI PIN; creating a key and setting a PIN happen in dialogs, and a new key is revealed once in the same dialog.
- **Native form controls replaced.** Dropdowns, the checkbox, switches and the PIN field are shadcn components, and everything clickable shows a pointer.
- **One page frame.** Dashboard and Settings share a title and column width, and Settings no longer has a separate back link.
- **Paths stay on one line.** A session's working directory is elided in the middle instead of wrapping mid-segment.
- **Landing page refreshed** with the app's typefaces, a tabbed screenshot gallery in light and dark, and a features grid. Screenshots are reproducible with `scripts/docs-shots`.

### Fixed

- **The `claude` binary is resolved by the router** instead of trusting a bare name. On Windows, every new session failed to start with `File not found` once Claude Code v2.1.223 stopped shipping an extensionless `claude` shim.
- **Terminal key labels** are spelled out instead of notated.
- **The command palette is one surface.** It no longer sits as a card inside a padded frame of another colour, and its close button no longer straddles the two.
- **The wordmark's descenders** are no longer clipped.

## 0.1.0 — 2026-08-03

First release.

### Added

- **Agent-agnostic session router.** External systems POST an event to a specific running AI coding CLI session and the router delivers it in; the session's reply is optionally POSTed back to a `callback_url`. The core — session registry, REST API, webhook ingestion — knows nothing about any particular agent and talks only to the `SessionAdapter` interface.
- **Claude Code adapter.** Built on Claude Code Channels, with PTY-backed process management, per-session port allocation, MCP config generation and transcript capture.
- **Codex CLI adapter stub.** Returns `501 Not Implemented`; the planned approach is documented in `src/adapters/codex/CodexAdapter.ts`.
- **Web UI.** React SPA with a session rail grouped by project, a live terminal over WebSocket, an event timeline, a command palette and a `/settings` route.
- **Scoped API keys.** Named keys, individually revocable, stored hashed and surviving restarts. `admin` is everything; `webhook` can post an event to a session and nothing else — no session list, no filesystem, no terminal — so a leaked CI credential is not also a shell. A key's value is shown exactly once.
- **6-digit web UI PIN** as a second factor over the access key.
- **Session resume after a restart.**
- **Reference Linux deployment.** A Dockerfile and compose file in `deploy/`, traced against the source but not yet run — `deploy/README.md` lists what is unverified.

### Security

- **Binds `127.0.0.1` only.** The router can spawn processes, enumerate the filesystem and hand out live terminal access, so exposing it on a non-loopback interface requires an auth token; without one it refuses to start rather than warning and continuing.
- **A loopback socket is no longer treated as proof the caller is local.**
- **Data-directory locking.** A second instance sharing a data dir would silently erase the first's sessions, so the router takes a lock and refuses to start, naming the process already holding it. A lock left by a crash is reclaimed automatically.
