import os from 'node:os';
import path from 'node:path';
import { resolveAuthPolicy } from './lib/authPolicy.js';

/**
 * `asr init`: first-time setup. Creates the data directory and the first admin
 * key, and prints the key once (the router keeps only its hash).
 *
 * Deliberately imports nothing that reads `config.ts`: the data dir arrives as
 * an argument, so `--data-dir` works without the env-var dance `start` needs.
 */

export interface InitOptions {
  dataDir: string;
  /** Mint another admin key even though one exists (the "lost my key" path). */
  newKey: boolean;
  /** Port to mention in the next steps; the router's default unless given. */
  port: number;
}

export interface InitResult {
  /** The new key's value, or undefined when nothing was created. */
  token?: string;
  alreadySetUp: boolean;
  keyCount: number;
}

/** The effect, separated from the printing so it can be tested. */
export function initialise(options: Pick<InitOptions, 'dataDir' | 'newKey'>): InitResult {
  // No env token here: init manages stored keys, which is what `start` reads
  // unless ROUTER_AUTH_TOKEN overrides them.
  const policy = resolveAuthPolicy(undefined, options.dataDir);
  const existing = policy.listKeys().length;
  if (existing > 0 && !options.newKey) {
    return { alreadySetUp: true, keyCount: existing };
  }
  const name = existing > 0 ? `Admin key (${new Date().toISOString().slice(0, 10)})` : 'Initial admin key';
  // The first key is the main one: it can be rotated but never revoked.
  const { token } = policy.createKey(name, 'admin', { primary: existing === 0 });
  return { token, alreadySetUp: existing > 0, keyCount: existing + 1 };
}

// ── Presentation ────────────────────────────────────────────────────────

interface Paint {
  brand: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
  ok: (s: string) => string;
  warn: (s: string) => string;
}

function paint(stream: NodeJS.WriteStream): Paint {
  const on = Boolean(stream.isTTY) && !process.env.NO_COLOR;
  const wrap = (open: string, close: string) => (s: string) => (on ? `${open}${s}${close}` : s);
  return {
    // The brand cyan (#06b5e1) where the terminal can show it, plain cyan otherwise.
    brand: wrap(process.env.COLORTERM || process.env.WT_SESSION ? '\x1b[38;2;6;181;225m' : '\x1b[36m', '\x1b[39m'),
    dim: wrap('\x1b[2m', '\x1b[22m'),
    bold: wrap('\x1b[1m', '\x1b[22m'),
    ok: wrap('\x1b[32m', '\x1b[39m'),
    warn: wrap('\x1b[33m', '\x1b[39m'),
  };
}

const ART = [
  '   ▄▀█ █▀ █▀█',
  '   █▀█ ▄█ █▀▄',
];

export function banner(p: Paint): string {
  return ['', ...ART.map((line) => p.brand(line)), p.dim('   agent session router'), ''].join('\n');
}

function tildify(dir: string): string {
  const home = os.homedir();
  return dir === home || dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir;
}

function box(p: Paint, text: string): string[] {
  const inner = text.length + 4;
  return [
    `   ${p.dim('┌' + '─'.repeat(inner) + '┐')}`,
    `   ${p.dim('│')}  ${p.bold(text)}  ${p.dim('│')}`,
    `   ${p.dim('└' + '─'.repeat(inner) + '┘')}`,
  ];
}

export function renderInit(result: InitResult, options: InitOptions, p: Paint): string {
  const url = `http://localhost:${options.port}`;
  const step = (cmd: string, what: string) => `     ${p.brand(cmd.padEnd(24))}  ${what}`;
  const lines = [banner(p)];
  const tick = p.ok('✓');

  if (!result.token) {
    lines.push(
      `   ${tick} Already set up ${p.dim(`(${result.keyCount} key${result.keyCount === 1 ? '' : 's'} in ${tildify(options.dataDir)})`)}`,
      '',
      `   ${p.dim('Next')}`,
      step('asr start', 'start the router'),
      step(url, 'open the web UI'),
      '',
      `   ${p.dim('Lost your key?')} ${p.brand('asr init --new-key')}`,
      '',
    );
    return lines.join('\n');
  }

  lines.push(
    `   ${tick} Data directory   ${p.dim(tildify(options.dataDir))}`,
    `   ${tick} ${result.alreadySetUp ? 'New admin key created' : 'Admin key created'}`,
    '',
    `   ${p.dim('Your key')}`,
    ...box(p, result.token),
    `   ${p.warn('Copy it now.')} ${p.dim('It is shown only this once.')}`,
    '',
    `   ${p.dim('Next')}`,
    step('asr start', 'start the router'),
    step(url, 'sign in with the key above'),
    '',
  );
  return lines.join('\n');
}

export function runInit(options: InitOptions, stream: NodeJS.WriteStream = process.stdout): void {
  const result = initialise(options);
  stream.write(renderInit(result, options, paint(stream)));
}

export { paint };
