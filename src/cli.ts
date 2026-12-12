#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOTS_DELIMITER } from './lib/workspaceRoots.js';
import { banner, paint, runInit } from './initCommand.js';
import { KeysError, keysUsage, parseKeysArgs, runKeys } from './keysCommand.js';

/**
 * CLI entrypoint for a global install (`bin: asr`, with `agent-session-router`
 * kept as a longer alias). Commands: `init` (first-time setup), `start` (the
 * router), `help`, `version`. Bare `asr` shows help and starts nothing.
 *
 * For `start`:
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

/** Top-level help: what bare `asr` prints. */
export function usage(): string {
  return [
    'Usage: asr <command> [options]   (alias: agent-session-router)',
    '',
    'Commands:',
    '  init      first-time setup: creates your admin key',
    '  start     start the router and web UI',
    '  keys      list, create, rotate and revoke access keys',
    '  help      show this help',
    '  version   print the version',
    '',
    'New here? Run `asr init`, then `asr start`.',
    'Run `asr <command> --help` for its options.',
  ].join('\n');
}

/** `asr start --help`. */
export function startUsage(): string {
  const rows = Object.entries(FLAGS).map(([name, spec]) => [`  ${name} ${spec.placeholder}`, spec.help] as const);
  rows.push(['  -h, --help', 'Show this help and exit']);
  const width = Math.max(...rows.map(([left]) => left.length));
  return [
    'Usage: asr start [options]',
    '',
    'Starts the router HTTP API and web UI. Run `asr init` once first.',
    '',
    'Options:',
    ...rows.map(([left, right]) => `${left.padEnd(width)}  ${right}`),
    '',
    'The router can spawn processes, browse the filesystem and hand out',
    'keystroke access to a live agent, so it binds loopback by default.',
    'Only pass --host if you understand that.',
  ].join('\n');
}

export function initUsage(): string {
  return [
    'Usage: asr init [options]',
    '',
    'First-time setup: creates the data directory and an admin key, and',
    'prints the key once. Safe to re-run: an existing setup is left alone.',
    '',
    'Options:',
    '  --data-dir <path>   where to set up (default ~/.agent-session-router)',
    '  --new-key           create another admin key (e.g. you lost yours)',
    '  -h, --help          show this help',
  ].join('\n');
}

export interface InitArgs {
  dataDir?: string;
  newKey: boolean;
  help: boolean;
}

export function parseInitArgs(argv: string[], cwd: string = process.cwd()): InitArgs {
  const out: InitArgs = { newKey: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--new-key') out.newKey = true;
    else if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[(i += 1)];
      if (!value || value.startsWith('-')) throw new CliUsageError('option --data-dir requires a value');
      out.dataDir = path.resolve(cwd, value);
    } else throw new CliUsageError(`unknown option for init: ${arg}`);
  }
  return out;
}

export type Command =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'init'; argv: string[] }
  | { kind: 'start'; argv: string[] }
  | { kind: 'keys'; argv: string[] };

/** Picks the command. Bare `asr` is help, never a server start. */
export function parseCommand(argv: string[]): Command {
  const [first, ...rest] = argv;
  if (first === undefined || first === 'help' || first === '--help' || first === '-h') return { kind: 'help' };
  if (first === 'version' || first === '--version' || first === '-v') return { kind: 'version' };
  if (first === 'init') return { kind: 'init', argv: rest };
  if (first === 'start') return { kind: 'start', argv: rest };
  if (first === 'keys') return { kind: 'keys', argv: rest };
  if (first.startsWith('-')) {
    throw new CliUsageError(`missing command. To start the router: asr start ${argv.join(' ')}`);
  }
  throw new CliUsageError(`unknown command: ${first}`);
}

export function readVersion(): string {
  // Resolved relative to this module, never process.cwd(), so it reports the
  // installed package's version rather than whatever the user cd'd into.
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  return JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version as string;
}

function fail(message: string, help: string): never {
  process.stderr.write(`asr: ${message}\n\n${help}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  let command: Command;
  try {
    command = parseCommand(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    fail(error.message, usage());
  }

  if (command.kind === 'help') {
    process.stdout.write(`${banner(paint(process.stdout))}\n${usage()}\n`);
    return;
  }
  if (command.kind === 'version') {
    process.stdout.write(`${readVersion()}\n`);
    return;
  }

  if (command.kind === 'init') {
    let args: InitArgs;
    try {
      args = parseInitArgs(command.argv);
    } catch (error) {
      if (!(error instanceof CliUsageError)) throw error;
      fail(error.message, initUsage());
    }
    if (args.help) {
      process.stdout.write(`${initUsage()}\n`);
      return;
    }
    const dataDir =
      args.dataDir ?? process.env.ROUTER_DATA_DIR ?? path.join(os.homedir(), '.agent-session-router');
    runInit({ dataDir, newKey: args.newKey, port: Number(process.env.ROUTER_PORT ?? 4500) });
    return;
  }

  if (command.kind === 'keys') {
    // --data-dir is shared with init, so peel it off with the same parser.
    const dataDirIndex = command.argv.findIndex((a) => a === '--data-dir' || a.startsWith('--data-dir='));
    let rest = command.argv;
    let dataDirArg: string | undefined;
    if (dataDirIndex !== -1) {
      const taken = command.argv[dataDirIndex].includes('=') ? 1 : 2;
      try {
        dataDirArg = parseInitArgs(command.argv.slice(dataDirIndex, dataDirIndex + taken)).dataDir;
      } catch (error) {
        if (!(error instanceof CliUsageError)) throw error;
        fail(error.message, keysUsage());
      }
      rest = [...command.argv.slice(0, dataDirIndex), ...command.argv.slice(dataDirIndex + taken)];
    }
    if (rest.includes('--help') || rest.includes('-h') || rest[0] === 'help') {
      process.stdout.write(`${keysUsage()}\n`);
      return;
    }
    const dataDir = dataDirArg ?? process.env.ROUTER_DATA_DIR ?? path.join(os.homedir(), '.agent-session-router');
    try {
      const outcome = runKeys(parseKeysArgs(rest), dataDir);
      process.stdout.write(outcome.text);
      process.exitCode = outcome.code;
    } catch (error) {
      if (!(error instanceof KeysError)) throw error;
      process.stderr.write(`asr keys: ${error.message}\n`);
      process.exitCode = 1;
    }
    return;
  }

  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(command.argv);
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    fail(error.message, startUsage());
  }
  if (parsed.help) {
    process.stdout.write(`${startUsage()}\n`);
    return;
  }

  Object.assign(process.env, parsed.env);

  // Last, and dynamic — see the note at the top of this file.
  await import('./index.js');
}

/** Whether this file is the program being run, rather than imported by a test.
 * Compares REAL paths: a global install reaches this file through a symlink
 * (`/usr/local/bin/asr` on macOS/Linux, the `npm link` junction on Windows), so
 * argv[1] names the link while import.meta.url names the target. Comparing the
 * raw strings made every such install exit silently without starting. */
export function isEntrypoint(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return pathToFileURL(argv1).href === moduleUrl;
  }
}

// Guard so the test suite can import parseArgs without starting a server.
if (isEntrypoint(process.argv[1], import.meta.url)) {
  void main();
}
