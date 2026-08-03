# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org/).

## Unreleased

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
