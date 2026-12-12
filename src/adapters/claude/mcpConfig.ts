import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config as routerConfig } from '../../config.js';

const thisDir = path.dirname(fileURLToPath(import.meta.url));

/** Resolves the channel subprocess entrypoint. Prefers the compiled dist
 * output (production/`npm start`); falls back to running the TS source
 * directly via tsx's ESM loader (dev mode, `npm run dev`, before a build).
 *
 * Every path here must be absolute. Claude Code spawns this MCP server with
 * its cwd set to the *session's workDir*, not the router's — so a bare
 * `tsx/esm` specifier resolved against that workDir and only worked when the
 * session happened to be created inside this repo. Anywhere else the loader
 * failed with ERR_MODULE_NOT_FOUND, the channel never bound its port, and the
 * session died with "no MCP server configured with that name". Resolve tsx
 * relative to *this module* instead. */
function resolveChannelServerCommand(): { command: string; args: string[] } {
  const compiledJs = path.join(thisDir, 'channelServer.js');
  if (fs.existsSync(compiledJs)) {
    return { command: process.execPath, args: [compiledJs] };
  }
  const sourceTs = path.join(thisDir, 'channelServer.ts');
  const tsxEsmLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href;
  return { command: process.execPath, args: ['--import', tsxEsmLoader, sourceTs] };
}

export interface McpConfigOptions {
  sessionId: string;
  channelPort: number;
  callbackBaseUrl: string;
  /** Per-session secret the channel subprocess presents when POSTing replies
   * back to /internal. The subprocess is spawned by Claude Code, not by us, so
   * env in this file is the only channel we have to give it a credential —
   * without one, turning on auth would silently 401 every reply. */
  channelToken: string;
  /** The other direction: the secret the ROUTER presents on `POST /inject`.
   * Without it any local process — including every other agent session, all
   * of which have Bash — could push events straight into this session past the
   * router's auth, scopes and event log. Separate from `channelToken` so the
   * two directions can't be confused for each other. */
  injectToken: string;
}

export interface WrittenMcpConfig {
  path: string;
}

/** Writes a per-session .mcp.json registering the router's channel server,
 * with connection details threaded through as env vars that Claude Code
 * will pass down to the subprocess it spawns for this MCP entry. */
export function writeMcpConfig(sessionDir: string, options: McpConfigOptions): WrittenMcpConfig {
  fs.mkdirSync(sessionDir, { recursive: true });
  const { command, args } = resolveChannelServerCommand();

  const config = {
    mcpServers: {
      'router-channel': {
        command,
        args,
        env: {
          ROUTER_CHANNEL_PORT: String(options.channelPort),
          ROUTER_CALLBACK_BASE_URL: options.callbackBaseUrl,
          ROUTER_SESSION_ID: options.sessionId,
          ROUTER_CHANNEL_TOKEN: options.channelToken,
          ROUTER_INJECT_TOKEN: options.injectToken,
          // Clusters are shelved by default; the channel hides its tools unless on.
          ...(routerConfig.clustersEnabled ? { ROUTER_CLUSTERS: '1' } : {}),
        },
      },
    },
  };

  const configPath = path.join(sessionDir, '.mcp.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
  return { path: configPath };
}
