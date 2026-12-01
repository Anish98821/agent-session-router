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

/** Heartbeat interval. Cloudflare (and most proxies) drop a WebSocket that
 * carries nothing for ~100s, and a terminal waiting on an agent is often
 * silent for longer than that. A protocol ping every 25s keeps it open; a
 * missed pong by the next tick means the peer is gone, so the socket is
 * terminated rather than left half-open. */
export const TERMINAL_PING_MS = 25_000;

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

  // History first, so a terminal opened mid-session shows what already
  // happened instead of an empty screen.
  send({
    type: "ready",
    scrollback: attachment.scrollback,
    cols: attachment.cols,
    rows: attachment.rows,
  });

  let alive = true;
  ws.on("pong", () => {
    alive = true;
  });
  const heartbeat = setInterval(() => {
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    ws.ping();
  }, TERMINAL_PING_MS);
  heartbeat.unref?.();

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
    clearInterval(heartbeat);
    // Detach only. The agent keeps running — closing a tab must not stop work.
    attachment.detach();
    logger.info("Terminal detached", { sessionId });
  });

  ws.on("error", (err) => {
    logger.warn("Terminal socket error", { sessionId, error: String(err) });
    clearInterval(heartbeat);
    attachment.detach();
  });
}
