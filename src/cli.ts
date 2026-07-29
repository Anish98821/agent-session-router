#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOTS_DELIMITER } from './lib/workspaceRoots.js';

/**
 * CLI entrypoint for a global install (`bin: agent-session-router`).
 *
 * Flags deliberately do not introduce a second config path: each one simply
 * writes the env var that `src/config.ts` already reads, and the real
 * entrypoint is then **dynamically imported as the very last step**. That
 * ordering is load-bearing — `config.ts` evaluates `port`, `host`, `dataDir`
 * and `channelHealthTimeoutMs` eagerly at module-evaluation time, so anything
 * imported statically here would freeze the config before the flags are
 * applied. Precedence falls out as flag > env var > built-in default.
 */

/** Thrown for anything the user can fix by re-typing the command. */
export class CliUsageError extends Error {}

type FlagKind = 'string' | 'number' | 'path';

const FLAGS: Record<string, { env: string; kind: FlagKind; placeholder: string; help: string }> = {
  '--port': { env: 'ROUTER_PORT', kind: 'number', placeholder: '<n>', help: 'Port to listen on (default 4500)' },
  '--host': {
    env: 'ROUTER_HOST',
    kind: 'string',
    placeholder: '<addr>',
    help: 'Interface to bind (default 127.0.0.1; see the warning below)',
  },
  '--auth-token': {
    env: 'ROUTER_AUTH_TOKEN',
    kind: 'string',
    placeholder: '<secret>',
    help: 'Shared secret required by the API, web UI and terminal socket',
  },
  '--allowed-roots': {
    env: 'ROUTER_ALLOWED_ROOTS',
    kind: 'string',
    placeholder: '<paths>',
    help: `Directories sessions may run in, ${ROOTS_DELIMITER}-separated (default: your home directory)`,
  },
  '--data-dir': {
    env: 'ROUTER_DATA_DIR',
    kind: 'path',
    placeholder: '<path>',
    help: 'Where sessions are persisted (default ~/.agent-session-router)',
  },
  '--callback-base-url': {
    env: 'ROUTER_CALLBACK_BASE_URL',
    kind: 'string',
    placeholder: '<url>',
    help: 'Base URL sessions use to reach this router (default http://127.0.0.1:<port>)',
  },
  '--channel-health-timeout-ms': {
    env: 'ROUTER_CHANNEL_HEALTH_TIMEOUT_MS',
    kind: 'number',
    placeholder: '<ms>',
    help: 'How long to wait for a session channel to bind (default 45000)',
  },
};

export interface ParsedArgs {
  /** Env patch to apply. A flag that was not passed produces **no key at all**,
   * so it can never clobber an env var the user set themselves. */
  env: Record<string, string>;
  help: boolean;
  version: boolean;
}

export function parseArgs(argv: string[], cwd: string = process.cwd()): ParsedArgs {
  const env: Record<string, string> = {};
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--version' || arg === '-v') {
      version = true;
      continue;
    }

    // Accept both `--flag value` and `--flag=value`.
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const spec = FLAGS[name];
    if (!spec) {
      throw new CliUsageError(`unknown option: ${arg}`);
    }

    let value: string | undefined;
    if (eq === -1) {
      value = argv[i + 1];
      // Guard against `--port --host x` silently consuming the next flag.
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError(`option ${name} requires a value`);
      }
      i += 1;
    } else {
      value = arg.slice(eq + 1);
      if (value === '') throw new CliUsageError(`option ${name} requires a value`);
    }

    if (spec.kind === 'number') {
      // Without this a bad value becomes NaN and only surfaces much later,
      // inside listen() or a setTimeout.
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) {
        throw new CliUsageError(`option ${name} expects a number, got: ${value}`);
      }
      value = String(parsed);
    } else if (spec.kind === 'path') {
      // Resolve here, not later: a relative path would otherwise be read
      // against whatever cwd a spawned subprocess happens to inherit — the
      // same bug class already documented for the generated .mcp.json.
      value = path.resolve(cwd, value);
    }

    env[spec.env] = value;
  }

  return { env, help, version };
}

export function usage(): string {
  const rows = Object.entries(FLAGS).map(([name, spec]) => [`  ${name} ${spec.placeholder}`, spec.help] as const);
  rows.push(['  -h, --help', 'Show this help and exit'], ['  -v, --version', 'Print the version and exit']);
  const width = Math.max(...rows.map(([left]) => left.length));
  return [
    'Usage: agent-session-router [options]',
    '',
    'Starts the agent-session-router HTTP API and web UI.',
    '',
    'Options:',
    ...rows.map(([left, right]) => `${left.padEnd(width)}  ${right}`),
    '',
    'The router has no authentication and can spawn processes, browse the',
    'filesystem and hand out keystroke access to a live agent — so it binds',
    'loopback by default. Only pass --host if you understand that.',
  ].join('\n');
}

export function readVersion(): string {
  // Resolved relative to this module, never process.cwd(), so it reports the
  // installed package's version rather than whatever the user cd'd into.
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  return JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version as string;
}

async function main(): Promise<void> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    process.stderr.write(`agent-session-router: ${error.message}\n\n${usage()}\n`);
    process.exit(1);
  }

  if (parsed.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (parsed.version) {
    process.stdout.write(`${readVersion()}\n`);
    return;
  }

  Object.assign(process.env, parsed.env);

  // Last, and dynamic — see the note at the top of this file.
  await import('./index.js');
}

// Guard so the test suite can import parseArgs without starting a server.
// pathToFileURL (rather than a hand-built file:// string) is what makes this
// hold on Windows, where argv[1] is a backslashed path with a drive letter.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main();
}
