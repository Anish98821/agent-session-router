import http from 'node:http';
import os from 'node:os';
import { buildServer } from './server.js';
import { config } from './config.js';
import { isLoopbackHost } from './lib/net.js';
import { logger } from './lib/logger.js';
import { resolveAuthPolicy } from './lib/authPolicy.js';
import { attachTerminalSocket } from './routes/terminal.js';
import { banner, paint } from './initCommand.js';

// Resolved here rather than inside buildServer so this check can consult it,
// and then handed to buildServer so there is exactly one policy object — the
// same one the rotate route mutates and the terminal socket reads.
const authPolicy = resolveAuthPolicy(config.authToken, config.dataDir);

// Authentication is always on, so a router with no key does not start: the
// first key comes from `asr init`, which shows it to the operator once.
if (!authPolicy.required) {
  process.stderr.write(
    `\n  asr: not set up yet. Run \`asr init\` first to create your admin key.\n` +
      `  (data directory: ${config.dataDir})\n\n`,
  );
  process.exit(1);
}

// In a terminal: a banner and a status block instead of JSON startup lines.
// Piped or redirected (services, log files), output stays JSON lines.
const interactive = Boolean(process.stdout.isTTY) && !process.env.ASR_LOG_JSON;
if (interactive) {
  logger.setPretty(true);
  logger.setQuiet(true);
  process.stdout.write(`${banner(paint(process.stdout))}\n`);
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
  if (interactive) {
    const p = paint(process.stdout);
    const shownHost = config.host === '127.0.0.1' ? 'localhost' : config.host;
    const sessions = app.locals.registry.list() as { resumable?: boolean }[];
    const resumable = sessions.filter((s) => s.resumable).length;
    const home = os.homedir();
    const dataDir = config.dataDir.startsWith(home) ? `~${config.dataDir.slice(home.length)}` : config.dataDir;
    process.stdout.write(
      [
        `   ${p.ok('✓')} Running at   ${p.brand(`http://${shownHost}:${config.port}`)}`,
        `     Sessions     ${sessions.length}${resumable ? p.dim(` (${resumable} resumable)`) : ''}`,
        `     Data         ${p.dim(dataDir)}`,
        '',
        `   ${p.dim('Ctrl+C to stop. Activity shows below.')}`,
        '',
        '',
      ].join('\n'),
    );
    logger.setQuiet(false);
  }

  // A non-loopback bind is a real decision even with auth on.
  if (!isLoopbackHost(config.host)) {
    logger.warn('Router is bound to a non-loopback interface.', { host: config.host });
  }
});
