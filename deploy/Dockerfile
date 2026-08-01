# syntax=docker/dockerfile:1
#
# Linux image for agent-session-router. Build context is the REPO ROOT:
#   docker build -f deploy/Dockerfile -t agent-session-router .
#
# Two things drive the shape of this file:
#
# 1. node-pty is a native module. It must be compiled against the same
#    Node/glibc that will run it, so the builder and runtime stages share one
#    base image. Building on alpine (musl) and running on bookworm (glibc) —
#    or vice versa — produces a module that loads and then segfaults.
# 2. The router spawns `claude`, so the CLI has to exist IN this image. The
#    router is not the workload; it is a supervisor for the workload.

# ---------------------------------------------------------------- build stage
FROM node:22-bookworm-slim AS build

# node-pty has no prebuild for every platform/Node combination, so assume it
# compiles from source. These are build-only and never reach the final image.
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy manifests first so `npm ci` is cached independently of source edits.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# tsc -> dist/, vite -> public/. Both are gitignored, so they must be built
# here rather than copied in.
RUN npm run build

# Drop devDependencies (React, Vite, tsx, vitest) but keep node-pty's compiled
# binary — `prune` removes packages, it does not rebuild the survivors.
RUN npm prune --omit=dev

# -------------------------------------------------------------- runtime stage
FROM node:22-bookworm-slim AS runtime

# git: agents clone and commit, and projectRoot.ts walks up looking for `.git`
#      to group sessions — without it every session is its own project.
# ca-certificates: callback_url is https-only unless private callbacks are
#      explicitly enabled, so outbound TLS must verify.
# ripgrep: Claude Code shells out to it for search.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git ca-certificates ripgrep \
 && rm -rf /var/lib/apt/lists/*

# The agent CLI this router supervises.
RUN npm install -g @anthropic-ai/claude-code

# Non-root. The router hands out a shell, so running as uid 0 would make every
# session root in the container — the allowlist is a policy check, not a
# sandbox, and should not be the only thing standing between a webhook and /etc.
RUN useradd --create-home --shell /bin/bash router
USER router
WORKDIR /app

COPY --from=build --chown=router:router /app/node_modules ./node_modules
COPY --from=build --chown=router:router /app/dist ./dist
COPY --from=build --chown=router:router /app/public ./public
COPY --from=build --chown=router:router /app/package.json ./package.json

# Where sessions are allowed to be rooted. Deliberately NOT the home directory
# (the default): on this image home also holds ~/.claude credentials and
# ~/.agent-session-router/auth.json, and a session rooted at home could read
# both — including the key hashes that gate the router itself.
RUN mkdir -p /home/router/workspace

ENV NODE_ENV=production \
    ROUTER_PORT=4500 \
    ROUTER_HOST=0.0.0.0 \
    ROUTER_ALLOWED_ROOTS=/home/router/workspace \
    ROUTER_DATA_DIR=/home/router/.agent-session-router

# ROUTER_HOST=0.0.0.0 is mandatory in a container (nothing outside the network
# namespace can reach 127.0.0.1) and index.ts EXITS 1 on a non-loopback bind
# with no credential. So this image cannot start without either
# ROUTER_AUTH_TOKEN in the environment or an auth.json on the mounted data
# volume. That refusal is the feature; see deploy/README.md for the two ways
# to satisfy it and why they are not equivalent.

EXPOSE 4500

# Uses the router's own liveness endpoint, which is exempt from auth.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.ROUTER_PORT||4500)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/cli.js"]
