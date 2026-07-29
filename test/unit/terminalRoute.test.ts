import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { buildServer } from '../../src/server.js';
import { attachTerminalSocket } from '../../src/routes/terminal.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';
import type {
  AdapterHandle,
  TerminalAttachment,
  TerminalListener,
} from '../../src/adapters/SessionAdapter.js';

/** MockAdapter with a terminal bolted on, so the route can be exercised
 * without spawning a real `claude` process. */
class TerminalMockAdapter extends MockAdapter {
  written: string[] = [];
  resized: Array<[number, number]> = [];
  detached = 0;
  listener?: TerminalListener;

  attachTerminal(_handle: AdapterHandle, listener: TerminalListener): TerminalAttachment {
    this.listener = listener;
    return {
      scrollback: 'previous output\r\n',
      cols: 120,
      rows: 40,
      write: (d) => this.written.push(d),
      resize: (c, r) => this.resized.push([c, r]),
      detach: () => {
        this.detached += 1;
      },
    };
  }
}

let server: http.Server;
let baseUrl: string;
let dataDir: string;
let adapter: TerminalMockAdapter;

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    ws.once('message', (raw) => resolve(JSON.parse(String(raw))));
    ws.once('error', reject);
  });
}

/** Resolves with the HTTP status when the upgrade is rejected. */
function expectUpgradeRejection(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('open', () => {
      ws.close();
      reject(new Error('expected the upgrade to be rejected, but it connected'));
    });
    ws.on('error', reject);
  });
}

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-term-'));
  adapter = new TerminalMockAdapter();
  const app = buildServer({ dataDir, allowedRoots: [dataDir], adapters: { claude: adapter, codex: new CodexAdapter() } });
  server = http.createServer(app);
  attachTerminalSocket(server, app.locals.registry, app.locals.adapters, app.locals.authGate);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  baseUrl = `ws://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createSession(): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentType: 'claude', workDir: dataDir }),
  });
  const body = (await res.json()) as { id: string };
  // The registry creates the record synchronously and spawns in the
  // background; wait for the handle to exist.
  await new Promise((r) => setTimeout(r, 50));
  return body.id;
}

describe('terminal WebSocket', () => {
  it('replays scrollback on connect', async () => {
    const id = await createSession();
    const ws = new WebSocket(`${baseUrl}/sessions/${id}/terminal`);
    const ready = await nextMessage(ws);

    expect(ready.type).toBe('ready');
    expect(ready.scrollback).toBe('previous output\r\n');
    expect(ready.cols).toBe(120);
    ws.close();
  });

  it('streams live output and forwards keystrokes and resizes', async () => {
    const id = await createSession();
    const ws = new WebSocket(`${baseUrl}/sessions/${id}/terminal`);
    await nextMessage(ws); // ready

    const output = nextMessage(ws);
    adapter.listener?.onData('hello from the pty');
    expect(await output).toEqual({ type: 'output', data: 'hello from the pty' });

    ws.send(JSON.stringify({ type: 'input', data: 'ls\r' }));
    ws.send(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }));
    await new Promise((r) => setTimeout(r, 80));

    expect(adapter.written).toEqual(['ls\r']);
    expect(adapter.resized).toEqual([[80, 24]]);
    ws.close();
  });

  it('ignores malformed frames rather than dropping the session', async () => {
    const id = await createSession();
    const ws = new WebSocket(`${baseUrl}/sessions/${id}/terminal`);
    await nextMessage(ws);

    ws.send('not json at all');
    await new Promise((r) => setTimeout(r, 80));

    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(adapter.written).toEqual([]);
    ws.close();
  });

  /** Closing a browser tab must never stop the agent. */
  it('detaches on close without killing the session', async () => {
    const id = await createSession();
    const ws = new WebSocket(`${baseUrl}/sessions/${id}/terminal`);
    await nextMessage(ws);

    ws.close();
    await new Promise((r) => setTimeout(r, 120));

    expect(adapter.detached).toBe(1);
    expect(adapter.destroyed).not.toContain(id);
  });

  it('rejects the upgrade for an unknown session with 404', async () => {
    await expect(expectUpgradeRejection(`${baseUrl}/sessions/sess_nope/terminal`)).resolves.toBe(
      404,
    );
  });

  it('rejects the upgrade with 501 when the adapter provides no terminal', async () => {
    // The real condition: an adapter that simply doesn't implement the
    // optional attachTerminal capability. Plain MockAdapter has no terminal,
    // which is exactly the shape the Codex stub (and any future non-pty
    // adapter) has. It must refuse the same way the REST surface does rather
    // than opening a socket that silently produces nothing.
    const app = buildServer({
      dataDir,
      allowedRoots: [dataDir],
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
    const alt = http.createServer(app);
    attachTerminalSocket(alt, app.locals.registry, app.locals.adapters, app.locals.authGate);
    await new Promise<void>((resolve) => alt.listen(0, '127.0.0.1', resolve));
    const port = (alt.address() as { port: number }).port;

    const created = await fetch(`http://127.0.0.1:${port}/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentType: 'claude', workDir: dataDir }),
    });
    const { id } = (await created.json()) as { id: string };
    await new Promise((r) => setTimeout(r, 50));

    const status = await expectUpgradeRejection(`ws://127.0.0.1:${port}/sessions/${id}/terminal`);
    await new Promise<void>((resolve) => alt.close(() => resolve()));

    expect(status).toBe(501);
  });
});
