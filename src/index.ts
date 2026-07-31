import http from 'node:http';
import { buildServer } from './server.js';
import { config } from './config.js';
import { isLoopbackHost } from './lib/net.js';
import { logger } from './lib/logger.js';
import { resolveAuthPolicy } from './lib/authPolicy.js';
import { attachTerminalSocket } from './routes/terminal.js';

// Resolved here rather than inside buildServer so this check can consult it,
// and then handed to buildServer so there is exactly one policy object — the
// same one the rotate route mutates and the terminal socket reads.
const authPolicy = resolveAuthPolicy(config.authToken, config.dataDir);

// Refuse, rather than warn, when the router would be reachable off-machine
// with no credential. Every surface behind this port — spawning processes,
// browsing the filesystem, an interactive agent terminal — is one an
// unauthenticated caller must never reach, and a warning is too easy to miss
// in a log.
if (!authPolicy.required && !isLoopbackHost(config.host)) {
  logger.error(
    'Refusing to start: ROUTER_HOST is a non-loopback interface but no operator token ' +
      'is configured. This API can spawn processes, browse the filesystem and hand out ' +
      'live terminal access. Set --auth-token / ROUTER_AUTH_TOKEN, generate one from the ' +
      'web UI on a loopback bind first, or bind loopback.',
    { host: config.host },
  );
  process.exit(1);
}

const app = buildServer({ authPolicy });

// The terminal endpoint is a WebSocket upgrade, which needs the raw
// http.Server rather than the Express app — so the server is created
// explicitly here instead of via app.listen()'s implicit one.
const server = http.createServer(app);
attachTerminalSocket(server, app.locals.registry, app.locals.adapters, app.locals.authGate);

server.listen(config.port, config.host, () => {
  logger.info('agent-session-router listening', {
    host: config.host,
    port: config.port,
    dataDir: config.dataDir,
  });

  // A non-loopback bind is a real decision even with auth on, and an
  // unauthenticated loopback bind is worth stating too: any other process or
  // user on this machine can still drive it.
  if (!isLoopbackHost(config.host)) {
    logger.warn('Router is bound to a non-loopback interface.', { host: config.host });
  } else if (!authPolicy.required) {
    logger.warn(
      'No operator token configured — anything on this machine can spawn agent ' +
        'processes, browse the filesystem and drive live sessions from a terminal. ' +
        'Generate one in the web UI under Settings, or set ROUTER_AUTH_TOKEN.',
    );
  }
});
