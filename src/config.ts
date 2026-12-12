import path from 'node:path';
import os from 'node:os';
import { parseAllowedRoots } from './lib/workspaceRoots.js';

export const config = {
  port: Number(process.env.ROUTER_PORT ?? 4500),
  /** Interface to bind. Defaults to loopback **deliberately**: this API has no
   * authentication, and it can spawn processes (`POST /sessions`), enumerate
   * the filesystem (`GET /fs/browse`) and — once the terminal socket lands —
   * hand out live keystroke access to a running agent. Binding 0.0.0.0 by
   * default made all of that reachable from any machine on the network.
   * Exposing it is now an explicit opt-in via ROUTER_HOST. */
  host: process.env.ROUTER_HOST ?? '127.0.0.1',
  /** Shared operator secret. When unset, auth is off and `index.ts` refuses a
   * non-loopback bind — so the only unauthenticated configuration is one
   * nothing off-machine can reach. */
  authToken: process.env.ROUTER_AUTH_TOKEN || undefined,
  /** Directories a session may be rooted at, and the picker may list.
   * Defaults to the user's home — see lib/workspaceRoots.ts. */
  allowedRoots: parseAllowedRoots(process.env.ROUTER_ALLOWED_ROOTS),
  /** Allow callback_url to point at private/loopback/link-local addresses.
   * Off by default: an unvalidated callback is an SSRF pivot into the LAN. */
  allowPrivateCallbacks: process.env.ROUTER_ALLOW_PRIVATE_CALLBACKS === '1',
  dataDir: process.env.ROUTER_DATA_DIR ?? path.join(os.homedir(), '.agent-session-router'),
  /** How long to wait for a session's channel subprocess to bind its port.
   * The critical path is: `claude` CLI cold start -> it reads the generated
   * .mcp.json -> it spawns node(+tsx) for channelServer -> MCP stdio
   * handshake -> only then does the HTTP listener bind. On Windows, with
   * several sessions competing, 10s was routinely too tight. */
  channelHealthTimeoutMs: Number(process.env.ROUTER_CHANNEL_HEALTH_TIMEOUT_MS ?? 45_000),
  /** Clusters (sessions messaging each other through the router) are shelved
   * for this release: off unless ROUTER_CLUSTERS=1. A getter so tests can flip
   * the env var without re-importing the module. */
  get clustersEnabled(): boolean {
    return process.env.ROUTER_CLUSTERS === '1';
  },
  get callbackBaseUrl(): string {
    return process.env.ROUTER_CALLBACK_BASE_URL ?? `http://127.0.0.1:${this.port}`;
  },
};
