import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as pty from 'node-pty';
import { logger } from '../../lib/logger.js';

/** Same discovery strategy as claude-code-web's ClaudeBridge.findClaudeCommand()
 * (C:\Projects\claude-code-web\src\claude-bridge.js) — check common install
 * locations, fall back to relying on PATH. */
function findClaudeCommand(): string {
  const candidates = [
    'claude',
    path.join(process.env.HOME ?? process.env.USERPROFILE ?? '/', '.claude', 'local', 'claude'),
    path.join(process.env.HOME ?? process.env.USERPROFILE ?? '/', '.local', 'bin', 'claude'),
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ];

  for (const cmd of candidates) {
    try {
      if (fs.existsSync(cmd)) return cmd;
      execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
      return cmd;
    } catch {
      continue;
    }
  }

  logger.warn('Claude command not found on PATH or common locations, defaulting to "claude"');
  return 'claude';
}

export interface SpawnClaudeOptions {
  workDir: string;
  mcpConfigPath: string;
  onData?: (chunk: string) => void;
  onExit?: (code: number) => void;
}

/** Prompts that only appear in a real interactive TTY session (workspace
 * trust, the one-time "loading development channels" warning). We watch the
 * pty's combined output stream for these and auto-accept them, since this
 * router is spawning `claude` on behalf of a single trusted local user, not
 * presenting a terminal to anyone. Each entry fires once.
 *
 * Each dialog lists *several* markers and fires if any one matches. Claude
 * Code reworded the trust prompt ("Do you trust the files in this folder" ->
 * "Quick safety check: Is this a project you created or one you trust?"),
 * which silently broke auto-accept: sessions whose workDir had not been
 * trusted before would sit on the prompt forever and fail the channel health
 * check. Matching the selectable option text as well as the heading makes
 * that far less likely to break again — but this is still string matching
 * against a TUI, so a failed match is a prime suspect for any future
 * "did not become healthy" report. */
export const AUTO_DIALOGS: Array<{ name: string; markers: string[]; response: string }> = [
  {
    name: 'workspace trust',
    markers: [
      'Yes, I trust this folder', // current option text
      'Quick safety check', // current heading
      'Do you trust the files in this folder', // pre-2.1.220 wording
    ],
    response: '\r',
  },
  {
    name: 'development channels warning',
    markers: ['I am using this for local development', 'Loading development channels'],
    response: '\r',
  },
];

const ESC = String.fromCharCode(0x1b);
const CURSOR_FORWARD = new RegExp(`${ESC}\\[(\\d+)C`, 'g');
const OSC_SEQUENCE = new RegExp(`${ESC}\\][^${String.fromCharCode(0x07)}]*${String.fromCharCode(0x07)}`, 'g');
const CSI_SEQUENCE = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g');

/** Claude Code's TUI redraws by cursor-positioning each word rather than
 * emitting literal runs of spaces — e.g. "I" + CSI "1C" (cursor forward 1) +
 * "am" instead of "I am". Convert those cursor-forward moves back into
 * spaces and drop the remaining ANSI/OSC control sequences so dialog text
 * can be matched as plain, contiguous strings. */
export function toPlainText(raw: string): string {
  return raw
    .replace(CURSOR_FORWARD, (_match, n: string) => ' '.repeat(Number(n)))
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, '');
}

/** Initial pty dimensions. Exported so the terminal layer reports the same
 * size a freshly attached client should assume, instead of guessing. */
export const PTY_COLS = 120;
export const PTY_ROWS = 40;

export function spawnClaudeSession(options: SpawnClaudeOptions): pty.IPty {
  const command = findClaudeCommand();
  const args = [
    '--dangerously-load-development-channels',
    'server:router-channel',
    '--mcp-config',
    options.mcpConfigPath,
    // Pre-approve only the channel's own reply tool so routed events don't
    // block on an interactive "Do you want to proceed?" prompt per event.
    // Everything else (Bash, Edit, other MCP tools) still goes through
    // normal permission prompts.
    '--allowedTools',
    'mcp__router-channel__reply',
  ];

  logger.info('Spawning Claude Code session', { command, args, workDir: options.workDir });

  const term = pty.spawn(command, args, {
    name: 'xterm-color',
    cols: PTY_COLS,
    rows: PTY_ROWS,
    cwd: options.workDir,
    env: { ...process.env, FORCE_COLOR: '0' } as Record<string, string>,
  });

  let buffer = '';
  const fired = new Set<string>();

  term.onData((chunk: string) => {
    options.onData?.(chunk);

    buffer = (buffer + toPlainText(chunk)).slice(-4000);
    for (const dialog of AUTO_DIALOGS) {
      if (fired.has(dialog.name)) continue;
      const matched = dialog.markers.find((marker) => buffer.includes(marker));
      if (!matched) continue;
      fired.add(dialog.name);
      logger.info('Auto-responding to interactive prompt', { dialog: dialog.name, matched });
      setTimeout(() => term.write(dialog.response), 150);
    }
  });

  term.onExit(({ exitCode }) => options.onExit?.(exitCode));

  return term;
}
