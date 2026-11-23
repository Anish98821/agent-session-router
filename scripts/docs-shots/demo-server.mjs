// Demo server for docs screenshots: the REAL built web UI (public/ from the
// worktree) with fixture data in place of the router API. No agents run.
import { createRequire } from 'node:module';
import http from 'node:http';
import path from 'node:path';

import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'package.json'));
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT ?? 4800);
const now = Date.now();
const ago = (min) => new Date(now - min * 60_000).toISOString();

let port = 51200;
let pid = 18400;
function session(id, name, workDir, projectRoot, status, createdMin, extra = {}) {
  return {
    id: `sess_${id}`,
    agentType: 'claude',
    status,
    createdAt: ago(createdMin),
    updatedAt: ago(Math.max(0, createdMin - 1)),
    workDir,
    name,
    projectRoot,
    metadata: {},
    adapterInfo:
      status === 'running' || status === 'starting'
        ? { channelPort: port++, pid: pid += 137, mcpConfigPath: 'x', claudeSessionId: 'x' }
        : { mcpConfigPath: 'x' },
    ...extra,
  };
}

const P = '/Users/dev/code';
const sessions = [
  session('7f3c9a12-4b1e-4d2a-9c11-2f6b8e0d4a71', 'fix flaky CI', `${P}/payments-api`, `${P}/payments-api`, 'running', 42),
  session('a41e77d0-1c2b-4f9e-8a3d-5b6c7d8e9f01', 'bump stripe sdk', `${P}/payments-api`, `${P}/payments-api`, 'running', 18),
  session('c0ffee11-2233-4455-8899-aabbccddeeff', 'sentry triage', `${P}/web-app`, `${P}/web-app`, 'running', 95),
  session('d00dfeed-1111-2222-3333-444455556666', 'review PR #218', `${P}/web-app/packages/ui`, `${P}/web-app`, 'starting', 1),
  session('e1e2e3e4-5555-6666-7777-888899990000', 'nightly backup check', `${P}/infra`, `${P}/infra`, 'error', 310, {
    lastError: 'Channel did not bind within 45s',
  }),
  session('f0f1f2f3-aaaa-bbbb-cccc-ddddeeeeffff', 'migrate to pg 17', `${P}/infra`, `${P}/infra`, 'stopped', 1440, {
    resumable: true,
  }),
  session('0a0b0c0d-9999-8888-7777-666655554444', 'docs typos', `${P}/web-app`, `${P}/web-app`, 'stopped', 2880),
];

const timelines = {
  sess_7f3c9a12: {
    events: [
      {
        content:
          'CI failed on main — job "test (node 22)", run #4127.\n\nFAIL test/webhooks/retry.test.ts\n  ✕ retries a 503 with backoff (5012 ms)\n    Timeout: exceeded 5000 ms',
        meta: { source: 'github-actions', run: '4127' },
        min: 9,
      },
      { content: 'Same job green on the re-run. Merge when ready.', meta: { source: 'github-actions' }, min: 2 },
    ],
    replies: [
      {
        text:
          'The retry test waits on real timers, so a slow runner tips it over 5 s. Switched it to fake timers and advanced the clock explicitly — no behaviour change. Pushed fix/retry-test-timers; the suite runs in 1.2 s locally.',
        min: 6,
      },
      { text: 'Merged. Closing the incident.', min: 1 },
    ],
  },
};

function eventsFor(id) {
  const key = Object.keys(timelines).find((k) => id.startsWith(k));
  if (!key) return { events: [], replies: [] };
  const t = timelines[key];
  const events = t.events.map((e, i) => ({
    id: `evt_${i}`,
    sessionId: id,
    content: e.content,
    meta: e.meta,
    receivedAt: ago(e.min),
  }));
  const replies = t.replies.map((r, i) => ({
    id: `rep_${i}`,
    sessionId: id,
    eventId: `evt_${i}`,
    text: r.text,
    receivedAt: ago(r.min),
  }));
  return { events, replies };
}

const app = express();
app.use(express.json());
app.get('/health', (_q, r) => r.json({ ok: true }));
app.get('/auth/status', (_q, r) =>
  r.json({ required: true, source: 'stored', canManageKeys: true, pinRequired: true, pinUnlocked: true, pinUpdatedAt: ago(9000) }),
);
app.get('/auth/keys', (_q, r) =>
  r.json({
    currentKeyId: 'k1',
    keys: [
      { id: 'k1', name: 'laptop', scope: 'admin', createdAt: ago(20000), lastUsedAt: ago(1) },
      { id: 'k2', name: 'github-actions', scope: 'webhook', createdAt: ago(15000), lastUsedAt: ago(2) },
      { id: 'k3', name: 'sentry', scope: 'webhook', createdAt: ago(9000), lastUsedAt: ago(30) },
    ],
  }),
);
app.get('/sessions', (_q, r) => r.json(sessions));
app.get('/sessions/:id', (q, r) => {
  const s = sessions.find((x) => x.id === q.params.id);
  s ? r.json(s) : r.status(404).json({ error: 'not found' });
});
app.get('/sessions/:id/events', (q, r) => r.json(eventsFor(q.params.id)));
app.use(express.static(path.join(ROOT, 'public')));
app.get('*', (_q, r) => r.sendFile(path.join(ROOT, 'public', 'index.html')));

// Scripted terminal: Claude Code-style output, no real session or account.
const E = '\x1b[';
const dim = (s) => `${E}2m${s}${E}0m`;
const bold = (s) => `${E}1m${s}${E}0m`;
const orange = (s) => `${E}38;5;173m${s}${E}0m`;
const green = (s) => `${E}32m${s}${E}0m`;
const red = (s) => `${E}31m${s}${E}0m`;
const SCRIPT = [
  `${orange('✻')} ${bold('Claude Code')}`,
  dim('  ~/code/payments-api'),
  '',
  `${dim('←')} ${bold('router-channel')}: CI failed on main — job "test (node 22)", run #4127.`,
  '',
  `${orange('⏺')} Reading the failing test and the retry helper.`,
  `  ${dim('⎿')}  Read ${bold('test/webhooks/retry.test.ts')} (88 lines)`,
  `  ${dim('⎿')}  Read ${bold('src/webhooks/retry.ts')} (54 lines)`,
  '',
  `${orange('⏺')} The test waits on real timers; a slow runner tips it past 5 s.`,
  `  Switching to fake timers and advancing the clock explicitly.`,
  '',
  `${orange('⏺')} ${bold('Update')}(test/webhooks/retry.test.ts)`,
  `  ${dim('⎿')}  Updated with ${green('6 additions')} and ${red('3 removals')}`,
  '',
  `${orange('⏺')} ${bold('Bash')}(npm test -- retry)`,
  `  ${dim('⎿')}  ${green('✓')} retries a 503 with backoff ${dim('(12 ms)')}`,
  `     ${green('Tests  14 passed (14)')}  ${dim('1.2s')}`,
  '',
  `${orange('⏺')} ${bold('router-channel')} - reply ${dim('(MCP)')}`,
  `  ${dim('⎿')}  sent`,
  '',
  `${dim('─'.repeat(70))}`,
  `${bold('>')} `,
].join('\r\n');

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (!/\/terminal$/.test(req.url ?? '')) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.send(JSON.stringify({ type: 'ready', scrollback: SCRIPT }));
    ws.on('message', () => {});
  });
});
server.listen(PORT, '127.0.0.1', () => console.log(`demo on http://127.0.0.1:${PORT}`));
