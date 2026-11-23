---
name: release
description: Cut and publish an agent-session-router release — version bump, changelog, merge to main, tag-triggered npm publish, site deploy. Use when the user asks to release, publish, bump the version, or ship to npm.
---

# Releasing agent-session-router

Publishing to npm happens **only** when a `v*` tag is pushed. `.github/workflows/release.yml` then verifies the tag against `package.json`, builds, runs the suite, publishes with provenance via Trusted Publishing (OIDC, no `NPM_TOKEN`), and cuts a GitHub Release whose body is that version's `CHANGELOG.md` section. Pushing to `main` alone never publishes.

## 0. Never release from the live checkout

The router you are probably talking through runs as `tsx watch src/index.ts` from the main checkout (`C:\Projects\agent-session-router`). Any `git checkout`, `git merge` or `npm version` there rewrites files it imports, which restarts the router and drops every session, this one included.

Do every step below **in a worktree**:

```bash
git -C C:/Projects/agent-session-router worktree add ../asr-release main
cd C:/Projects/asr-release && npm ci
```

Push with `git push origin HEAD:main` from the worktree. The main checkout's `main` then lags `origin/main` until the user restarts the router and pulls. That is their call, not yours.

## 1. Pick the version (SemVer, pre-1.0)

- Bug fixes only → patch (0.x.Z)
- New features, behavior or API changes → minor (0.X.0)
- Ask the user if the changes straddle the line.

## 2. Preflight

```bash
git status --short
npm run typecheck
npm run build      # tests need public/ (gitignored vite output)
npm test
npm pack --dry-run # eyeball the tarball: dist/, public/, README, LICENSE, banner.png
```

## 3. Bump the version, in ONE place

`npm version <x.y.z> --no-git-tag-version`. The CLI's `--version` and the web UI's sidebar label both read `package.json` (the UI at build time through Vite `define`), so there is nothing else to keep in sync.

## 4. Finalize the changelog

In `CHANGELOG.md`, rename `## Unreleased` to `## X.Y.Z — YYYY-MM-DD` and add a fresh empty `## Unreleased` above it. The release workflow extracts the body by that exact heading, so keep the em dash format.

## 5. Commit, push, tag

```bash
git add -A && git commit -m "Release X.Y.Z"
git push origin HEAD:main
git tag vX.Y.Z && git push origin vX.Y.Z
```

Watch: `gh run list --workflow release.yml --limit 1`, then `gh run watch <id>`. Confirm with `npm view agent-session-router version`. The registry can lag ~3 minutes after a green publish, so a stale `npm view` right away is not a failure.

## 6. Deploy the site (if docs/ changed)

```bash
npx wrangler deploy -c site.wrangler.jsonc
```

That serves `docs/` at https://asr.anishu.dev (Worker `asr-site`).

## Gotchas

- The workflow skips `npm publish` when the version is already on the registry, so re-running a tag is safe. Re-cutting a release still means a new patch version.
- node-pty compiles from source on the Linux runner. The workflow installs and tests on node 22's bundled npm and only upgrades npm for the publish step. Don't reorder that (see the comment in `release.yml`).
- README images must be absolute `raw.githubusercontent.com` URLs. npmjs.com does not resolve relative paths.
