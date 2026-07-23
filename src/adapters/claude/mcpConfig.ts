import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisDir = path.dirname(fileURLToPath(import.meta.url));

/** Resolves the channel subprocess entrypoint. Prefers the compiled dist
 * output (production/`npm start`); falls back to running the TS source
 * directly via tsx's ESM loader (dev mode, `npm run dev`, before a build). */
function resolveChannelServerCommand(): { command: string; args: string[] } {
  const compiledJs = path.join(thisDir, 'channelServer.js');
  if (fs.existsSync(compiledJs)) {
    return { command: process.execPath, args: [compiledJs] };
  }
  const sourceTs = path.join(thisDir, 'channelServer.ts');
  return { command: process.execPath, args: ['--import', 'tsx/esm', sourceTs] };
}

export interface McpConfigOptions {
  sessionId: string;
  channelPort: number;
  callbackBaseUrl: string;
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
        },
      },
    },
  };

  const configPath = path.join(sessionDir, '.mcp.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
  return { path: configPath };
}
