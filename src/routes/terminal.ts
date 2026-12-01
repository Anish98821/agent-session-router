import type { Server } from "node:http";
import type { Socket } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type {
  AdapterHandle,
  SessionAdapter,
} from "../adapters/SessionAdapter.js";
import type { SessionRegistry } from "../registry/SessionRegistry.js";
import type { AuthGate } from "./auth.js";
import { logger } from "../lib/logger.js";
import type { AgentType } from "../types.js";

/** Messages are tagged rather than raw bytes so keystrokes and resizes stay
 * distinguishable on one socket. Client -> server. */
type ClientMessage =
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number };

const TERMINAL_PATH = /^\/sessions\/([^/]+)\/terminal$/;

/** How often the server pings an attached terminal.
 *
 * THE SERVER PINGS, NOT THE CLIENT, and that is not a style choice: the browser
 * WebSocket API has no `ping()` — JS cannot send a control frame. What it does
 * do is answer a Ping with a Pong automatically (RFC 6455 §5.5.2), in the
 * browser's own WebSocket stack. So a server-side ping is the only way to get
 * traffic flowing in BOTH directions on an otherwise idle terminal, which is
 * exactly what an intermediary's idle timer is watching for.
 *
 * The interval has to sit under the tightest timeout in front of us, and those
 * are shorter than people expect:
 *
 *   nginx  `proxy_read_timeout`   60s   (default)
 *   Cloudflare proxied WebSocket 100s
 *   GCP HTTPS LB backend          30s   (default)
 *
 * 15s is chosen so that TWO pings fit inside the smallest of them. One would be
 * arithmetically enough — each ping resets the idle timer — but it leaves no
 * margin for a timer the event loop ran late under load, and being wrong here
 * costs the operator a dead terminal rather than a retry. The cost of the
 * second ping is a few bytes a minute per attached terminal, which is nothing
 * beside the pty's own output.
 */
export const TERMINAL_HEARTBEAT_MS = 15_000;

/** Missed pongs before a socket is considered dead and torn down.
 *
 * Not 1. A single missed pong is a hiccup — a GC pause, a phone switching from
 * Wi-Fi to cellular — and killing a working terminal over one is worse than
 * carrying a dead one for another 20s. Two gives ~40-60s to reap, while still
 * being far quicker than the never that came before. */
const MAX_MISSED_PONGS = 2;

/** Per-socket liveness, kept OUTSIDE the socket object.
 *
 * The usual `ws.isAlive = true` pattern bolts an untyped property onto a
 * library type, which then needs a cast at every use. A WeakMap keys the same
 * state off the socket and lets it be collected with it. */
const missedPongs = new WeakMap<WebSocket, number>();

/** One pass of the heartbeat, extracted so it can be tested without waiting
 * {@link TERMINAL_HEARTBEAT_MS} of real time or faking the clock.
 *
 * Takes the minimum surface it needs rather than a full WebSocket, so a test
 * can hand it a pair of spies. */
export type HeartbeatSocket = Pick<WebSocket, "ping" | "terminate">;

export function runHeartbeatSweep(clients: Iterable<HeartbeatSocket>): void {
  for (const ws of clients) {
    const socket = ws as WebSocket;
    const missed = missedPongs.get(socket) ?? 0;
    if (missed >= MAX_MISSED_PONGS) {
      // terminate(), not close(): a half-open socket will never complete a
      // closing handshake, which is the entire case this branch exists for.
      ws.terminate();
      continue;
    }
    missedPongs.set(socket, missed + 1);
    ws.ping();
  }
}

/** Called on every pong, and once when a terminal attaches. */
export function markSocketAlive(ws: WebSocket): void {
  missedPongs.set(ws, 0);
}

/** Rejects an upgrade with a real HTTP status.
 *
 * Accepting the socket and then closing it would leave the browser showing a
 * connected-then-vanished terminal with no explanation; a 404/501 on the
 * upgrade surfaces the actual reason. */
const REASON_PHRASES: Record<number, string> = {
  401: "Unauthorized",
  403: "Forbidden",
  423: "Locked",
  404: "Not Found",
  429: "Too Many Requests",
  501: "Not Implemented",
};

function rejectUpgrade(socket: Socket, status: number, message: string): void {
  const body = JSON.stringify({ error: message });
  socket.write(
    `HTTP/1.1 ${status} ${REASON_PHRASES[status] ?? "Error"}\r\n` +
      "content-type: application/json\r\n" +
      `content-length: ${Buffer.byteLength(body)}\r\n` +
      "connection: close\r\n" +
      `\r\n${body}`,
  );
  socket.destroy();
}

/**
 * Attaches the terminal WebSocket to an existing http.Server.
 *
 * Lives outside buildServer() because a WebSocket upgrade needs the raw
 * http.Server, while buildServer() deliberately keeps returning an Express app
 * so the supertest-based HTTP tests can keep running without binding a port.
 */
export function attachTerminalSocket(
  server: Server,
  registry: SessionRegistry,
  adapters: Record<AgentType, SessionAdapter>,
  /** The auth gate from buildServer(). **Required on purpose**: this socket is
   * a live shell into an agent, and an optional parameter that silently
   * defaults to "open" is precisely the mistake this argument exists to
   * prevent. Pass `app.locals.authGate`. */
  authGate: Pick<AuthGate, "allows">,
): WebSocketServer {
  // noServer: we do the routing ourselves so non-terminal upgrades are left
  // alone rather than swallowed.
  const wss = new WebSocketServer({ noServer: true });

  // The heartbeat sweep. Two jobs, and both matter:
  //
  // 1. KEEPS THE CONNECTION ALIVE. An idle terminal sends nothing for as long
  //    as the operator is reading, and every proxy in the path is watching for
  //    exactly that. Cloudflare cut ours at 100s; nginx's default would cut it
  //    at 60. The ping (and the browser's automatic pong) is traffic, so the
  //    idle timer never fires.
  // 2. REAPS DEAD SOCKETS. A laptop that sleeps or a phone that loses signal
  //    leaves a socket that is open as far as this process knows: no close
  //    frame ever arrives, so the pty attachment leaks and keeps buffering
  //    output for a listener that is gone. Nothing detected this before.
  const sweep = setInterval(() => runHeartbeatSweep(wss.clients), TERMINAL_HEARTBEAT_MS);

  // unref so an idle heartbeat never holds the process open. Without it, a
  // router with no attached terminals would refuse to exit, and every test
  // touching this module would hang after its assertions passed.
  sweep.unref?.();
  wss.on("close", () => clearInterval(sweep));

  server.on("upgrade", (request, socket, head) => {
    const url = request.url ?? "";
    const match = TERMINAL_PATH.exec(url.split("?")[0]);
    if (!match) return; // Not ours — leave it for anything else listening.

    // BEFORE any session lookup, and before wss.handleUpgrade. Express
    // middleware does not run for an upgrade, so this is the only thing
    // standing between the network and an interactive agent terminal.
    // Checking first also avoids leaking which session ids exist.
    //
    // The path is passed through so the SAME scope rule applies here as in the
    // Express gate. Without it a webhook-scoped CI key — handed out precisely
    // because it should only be able to post events — would open a shell.
    const decision = authGate.allows(request, "GET", url.split("?")[0]);
    if (decision === "unauthenticated") {
      rejectUpgrade(socket as Socket, 401, "Authentication required");
      return;
    }
    if (decision === "locked") {
      // The key is valid; the UI PIN has simply timed out. The terminal is the
      // most sensitive surface here, so it re-locks with everything else.
      rejectUpgrade(
        socket as Socket,
        423,
        "Locked — enter the UI PIN to unlock this browser",
      );
      return;
    }
    if (decision === "forbidden") {
      // 403, not 401: the credential is valid, it is just too narrow. Saying
      // "unauthorized" would send a CI operator hunting for a bad token.
      rejectUpgrade(
        socket as Socket,
        403,
        "This key is not scoped for terminal access",
      );
      return;
    }

    const sessionId = decodeURIComponent(match[1]);
    const record = registry.tryGet(sessionId);
    if (!record) {
      rejectUpgrade(socket as Socket, 404, `No session ${sessionId}`);
      return;
    }

    const adapter = adapters[record.agentType];
    if (!adapter?.attachTerminal) {
      // Mirrors the REST surface: an agent without a pty has no terminal.
      rejectUpgrade(
        socket as Socket,
        501,
        `The ${record.agentType} adapter does not provide a terminal`,
      );
      return;
    }

    const handle = registry.getHandle(sessionId);
    if (!handle) {
      // A record restored from disk after a router restart has no live
      // process — v1 never reattaches. Say so instead of opening a dead socket.
      rejectUpgrade(
        socket as Socket,
        404,
        `Session ${sessionId} has no live process`,
      );
      return;
    }

    wss.handleUpgrade(request, socket as Socket, head, (ws) => {
      handleConnection(ws, handle, record.agentType, adapter);
    });
  });

  return wss;
}

function handleConnection(
  ws: WebSocket,
  handle: AdapterHandle,
  agentType: AgentType,
  adapter: SessionAdapter,
): void {
  const sessionId = handle.sessionId;
  const send = (payload: unknown) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
  };

  let attachment;
  try {
    attachment = adapter.attachTerminal!(handle, {
      onData: (chunk) => send({ type: "output", data: chunk }),
      onExit: (code) => {
        send({ type: "exit", code });
        ws.close();
      },
    });
  } catch (err) {
    // The session record exists but the live process doesn't — e.g. a record
    // restored from disk after a router restart, which is never reattached.
    send({ type: "error", message: (err as Error).message });
    ws.close();
    return;
  }

  logger.info("Terminal attached", { sessionId, agentType });

  // Reset on every pong, so a live socket never accumulates strikes. The
  // browser sends these itself; nothing in the webui client has to cooperate.
  markSocketAlive(ws);
  ws.on("pong", () => markSocketAlive(ws));

  // History first, so a terminal opened mid-session shows what already
  // happened instead of an empty screen.
  send({
    type: "ready",
    scrollback: attachment.scrollback,
    cols: attachment.cols,
    rows: attachment.rows,
  });

  ws.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw)) as ClientMessage;
    } catch {
      return; // Ignore malformed frames rather than tearing down the session.
    }
    if (msg.type === "input") attachment.write(msg.data);
    else if (msg.type === "resize") attachment.resize(msg.cols, msg.rows);
  });

  ws.on("close", () => {
    // Detach only. The agent keeps running — closing a tab must not stop work.
    attachment.detach();
    logger.info("Terminal detached", { sessionId });
  });

  ws.on("error", (err) => {
    logger.warn("Terminal socket error", { sessionId, error: String(err) });
    attachment.detach();
  });
}
