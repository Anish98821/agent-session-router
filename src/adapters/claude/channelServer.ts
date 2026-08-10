#!/usr/bin/env node
/**
 * This file is NOT run directly by the router process. It is spawned BY
 * Claude Code itself, per that session's generated .mcp.json (see
 * mcpConfig.ts) — Claude Code owns this subprocess's lifecycle over stdio,
 * exactly like any other MCP server.
 *
 * It has two faces:
 *  - MCP-over-stdio to Claude Code (registers as a "channel" via the
 *    `claude/channel` experimental capability, and exposes a `reply` tool
 *    for two-way communication).
 *  - Plain HTTP to the router process (GET /health, POST /inject), so the
 *    router can push events in and this script can push replies back out.
 *
 * Env vars (injected by mcpConfig.ts into the .mcp.json server entry):
 *   ROUTER_CHANNEL_PORT      - local port this script's HTTP listener binds to
 *   ROUTER_CALLBACK_BASE_URL - base URL of the router, for POSTing replies back
 *   ROUTER_SESSION_ID        - the session id this channel belongs to
 *   ROUTER_CHANNEL_TOKEN     - per-session secret presented when POSTing replies
 */
import http from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const PORT = Number(process.env.ROUTER_CHANNEL_PORT ?? 0);
const CALLBACK_BASE_URL = process.env.ROUTER_CALLBACK_BASE_URL ?? '';
const SESSION_ID = process.env.ROUTER_SESSION_ID ?? '';
const CHANNEL_TOKEN = process.env.ROUTER_CHANNEL_TOKEN ?? '';

if (!PORT || !CALLBACK_BASE_URL || !SESSION_ID) {
  process.stderr.write('channelServer: missing ROUTER_CHANNEL_PORT/ROUTER_CALLBACK_BASE_URL/ROUTER_SESSION_ID env vars\n');
  process.exit(1);
}

const mcp = new Server(
  { name: 'router-channel', version: '0.1.0' },
  {
    capabilities: { tools: {}, experimental: { 'claude/channel': {} } },
    instructions:
      'Events pushed by the external session router arrive as ' +
      '<channel source="router-channel" ...>content</channel>. ' +
      'If a reply is warranted, call the `reply` tool with the response text.',
  },
);

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'reply',
      description: 'Send a reply back through the session router to whoever triggered the originating webhook.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The reply text.' },
          event_id: { type: 'string', description: 'The id of the event being replied to, if known.' },
        },
        required: ['text'],
      },
    },
  ],
}));

mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== 'reply') {
    return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }] };
  }
  const args = request.params.arguments as { text?: string; event_id?: string } | undefined;
  const text = args?.text;
  if (!text) {
    return { isError: true, content: [{ type: 'text', text: 'Missing required "text" argument.' }] };
  }

  try {
    const res = await fetch(`${CALLBACK_BASE_URL}/internal/adapters/claude/${SESSION_ID}/reply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Identifies this subprocess as the channel for its session. The
        // router's /internal route is not covered by the operator auth token,
        // so this is the credential that route checks.
        ...(CHANNEL_TOKEN ? { authorization: `Bearer ${CHANNEL_TOKEN}` } : {}),
      },
      body: JSON.stringify({ text, eventId: args?.event_id }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { isError: true, content: [{ type: 'text', text: `Router rejected reply: HTTP ${res.status}` }] };
    }
    return { content: [{ type: 'text', text: 'sent' }] };
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: `Failed to deliver reply: ${String(err)}` }] };
  }
});

await mcp.connect(new StdioServerTransport());

const httpServer = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, sessionId: SESSION_ID }));
    return;
  }

  if (req.method === 'POST' && req.url === '/inject') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      void (async () => {
        try {
          // `content` is a string OR an array of MCP content blocks. It is
          // passed through UNTRANSLATED: the router validated it (lib/content.ts
          // rejects anything that is not a text or image block) and the block
          // shape was chosen to be MCP's precisely so this hop does not have to
          // convert. Re-deriving the shape here would be a second opinion about
          // the wire format, in the one file that cannot be unit-tested against
          // a real Claude Code.
          const { content, meta } = JSON.parse(body) as {
            content: unknown;
            meta?: Record<string, string>;
          };
          await mcp.notification({
            method: 'notifications/claude/channel',
            params: { content, meta },
          });
          res.writeHead(202, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      })();
    });
    return;
  }

  res.writeHead(404);
  res.end();
});

httpServer.listen(PORT, '127.0.0.1', () => {
  process.stderr.write(`channelServer: listening on 127.0.0.1:${PORT} for session ${SESSION_ID}\n`);
});
