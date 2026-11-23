# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org/).

## Unreleased

## 0.2.0 — 2026-11-23

### Added

- **Favicon** for the web UI and sign-in page, light and dark variants of the mark, matching the site.
- **Session names.** Give a session a name when you create it, or rename it later from its header. The rail, the command palette and the browser tab all use it.
- **Cross-project dashboard.** Every session the router holds, grouped by project, with live counts per status.
- **Project scoping.** The sidebar can be narrowed to one project, and the command palette jumps between projects.
- **Archive.** Stopped and errored sessions move out of the rail into their own page, and leave it again when resumed.
- **First-run state.** With no sessions, the main view offers a New session button.
- **Version in the sidebar**, linked to that release's notes.
- **New typefaces.** Sora for the interface, Geist Mono only for ids, paths, ports and the terminal, and the wordmark in Grenze to match the site.

### Changed

- **Quieter copy everywhere.** Page subtitles, helper paragraphs and keyboard hints are gone; empty states are an icon and a few words ("No activity yet", "Archive is empty"); confirmation dialogs say what happens in one line.
- **The signal-path strip is gone.** Two of its four stops were fixed text; the channel port and agent PID now sit in Details, which says "not bound" / "no process" when they're missing.
- **Claude's mark** in place of the "claude" text label in the sidebar, dashboard and archive.
- **Running is green** (was teal, which sat too close to the brand cyan).
- **The dashboard is the landing view**, first in the sidebar, at `/`. The sessions view moves to `/session` (`/sessions` is the REST API); the old `/dashboard` address redirects.
- **Light theme by default**, with the mark's brand cyan (#06b5e1) as the primary action color in both themes. A theme is only remembered once you toggle it.
- **Navigation lives in one sidebar.** The desktop topbar is gone; brand, nav, sessions and account controls share the left column.
- **One page frame.** Dashboard, Archive and Settings share a title, description and column width, and Settings no longer has a separate back link.
- **Paths stay on one line.** A session's working directory is elided in the middle instead of wrapping mid-segment.
- **Landing page modernised** with a web UI video and a features grid, keeping the original palette and type.

### Fixed

- **The `claude` binary is resolved by the router** instead of trusting a bare name. On Windows, every new session failed to start with `File not found` once Claude Code v2.1.223 stopped shipping an extensionless `claude` shim.
- **Terminal key labels** are spelled out instead of notated.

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
