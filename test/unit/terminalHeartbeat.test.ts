import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { buildServer } from '../../src/server.js';
import {
  TERMINAL_HEARTBEAT_MS,
  attachTerminalSocket,
  markSocketAlive,
  runHeartbeatSweep,
  type HeartbeatSocket,
} from '../../src/routes/terminal.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';
import type {
  AdapterHandle,
  TerminalAttachment,
  TerminalListener,
} from '../../src/adapters/SessionAdapter.js';

/**
 * The terminal socket had NO keepalive of any kind, which meant two things
 * neither of which was visible from inside the process:
 *
 * 1. Every proxy in front of it closed an idle terminal on its own schedule —
 *    Cloudflare at 100s, nginx's default `proxy_read_timeout` at 60 — and the
 *    operator had to hit Reconnect.
 * 2. A socket whose other end vanished (laptop asleep, phone off signal) never
 *    produced a close frame, so the pty attachment leaked and went on
 *    buffering output for a listener that was gone.
 *
 * The server pings because the BROWSER CANNOT: the JS WebSocket API has no
 * ping(). Browsers answer a Ping with a Pong in their own stack, so a
 * server-initiated ping is what puts bytes on the wire in both directions.
 */
describe('terminal heartbeat', () => {
  describe('sweep logic', () => {
    function fakeSocket() {
      return { ping: vi.fn(), terminate: vi.fn() } as unknown as HeartbeatSocket & {
        ping: ReturnType<typeof vi.fn>;
        terminate: ReturnType<typeof vi.fn>;
      };
    }

    it('pings a live socket instead of tearing it down', () => {
      const ws = fakeSocket();
      markSocketAlive(ws as never);

      runHeartbeatSweep([ws]);

      expect(ws.ping).toHaveBeenCalledTimes(1);
      expect(ws.terminate).not.toHaveBeenCalled();
    });

    it('tolerates one missed pong before giving up on a socket', () => {
      // Not 1 strike: a GC pause or a handover from Wi-Fi to cellular can cost
      // a single pong, and killing a working terminal over that is worse than
      // carrying a dead one for one more interval.
      const ws = fakeSocket();
      markSocketAlive(ws as never);

      runHeartbeatSweep([ws]); // strike 1
      runHeartbeatSweep([ws]); // strike 2
      expect(ws.terminate).not.toHaveBeenCalled();
      expect(ws.ping).toHaveBeenCalledTimes(2);

      runHeartbeatSweep([ws]); // over the limit
      expect(ws.terminate).toHaveBeenCalledTimes(1);
    });

    it('never reaps a socket that keeps answering', () => {
      const ws = fakeSocket();
      markSocketAlive(ws as never);

      for (let i = 0; i < 50; i += 1) {
        runHeartbeatSweep([ws]);
        markSocketAlive(ws as never); // the pong
      }

      expect(ws.terminate).not.toHaveBeenCalled();
      expect(ws.ping).toHaveBeenCalledTimes(50);
    });

    it('stops pinging a socket it has terminated', () => {
      const ws = fakeSocket();
      markSocketAlive(ws as never);
      runHeartbeatSweep([ws]);
      runHeartbeatSweep([ws]);
      runHeartbeatSweep([ws]); // terminates
      const pingsAtDeath = ws.ping.mock.calls.length;

      runHeartbeatSweep([ws]);

      // A dead socket must not keep collecting ping() calls — ws throws on a
      // ping after terminate once the underlying socket is gone.
      expect(ws.ping).toHaveBeenCalledTimes(pingsAtDeath);
    });
  });

  describe('interval', () => {
    it('fits two pings inside the tightest timeout in front of this', () => {
      // nginx `proxy_read_timeout` defaults to 60s and a GCP HTTPS LB backend
      // to 30s — both TIGHTER than the Cloudflare 100s that surfaced the bug.
      // One ping per window is arithmetically enough, since each resets the
      // idle timer; two is what leaves margin for a timer the event loop ran
      // late. If this constant is ever raised, it must still clear this.
      const TIGHTEST_PROXY_IDLE_MS = 30_000;
      expect(TERMINAL_HEARTBEAT_MS * 2).toBeLessThanOrEqual(TIGHTEST_PROXY_IDLE_MS);
    });
  });

  describe('over a real socket', () => {
    class TerminalMockAdapter extends MockAdapter {
      detached = 0;
      attachTerminal(_handle: AdapterHandle, _listener: TerminalListener): TerminalAttachment {
        return {
          scrollback: '',
          cols: 80,
          rows: 24,
          write: () => {},
          resize: () => {},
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

    beforeEach(async () => {
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-hb-'));
      adapter = new TerminalMockAdapter();
      const app = buildServer({
        dataDir,
        allowedRoots: [dataDir],
        rateLimit: false,
        adapters: { claude: adapter, codex: new CodexAdapter() },
      });
      server = http.createServer(app);
      attachTerminalSocket(server, app.locals.registry, app.locals.adapters, app.locals.authGate);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      baseUrl = `ws://127.0.0.1:${port}`;
    });

    afterEach(async () => {
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('a browser-side client answers the server ping without any client code', async () => {
      // The whole design rests on this: the pong comes from the WebSocket
      // implementation, not from anything webui does. `ws` behaves as a browser
      // does here, so if this stops holding, the keepalive is silently gone.
      const created = await fetch(`${baseUrl.replace('ws:', 'http:')}/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentType: 'claude', workDir: dataDir }),
      }).then((r) => r.json());

      const ws = new WebSocket(`${baseUrl}/sessions/${created.id}/terminal`);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });

      const pong = new Promise<void>((resolve) => ws.once('pong', () => resolve()));
      ws.ping();
      await pong;

      ws.terminate();
    });
  });
});
