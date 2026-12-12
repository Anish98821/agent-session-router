import fs from 'node:fs';
import path from 'node:path';
import * as pty from 'node-pty';
import { config } from '../../config.js';
import { logger } from '../../lib/logger.js';

/** Candidate spellings of one executable path, most specific first.
 *
 * **node-pty does NOT apply PATHEXT, and does not walk PATH itself the way a
 * shell does.** Handing it a bare `claude`, or an absolute path with no
 * extension, fails with a bare `File not found:` (the name is empty in the
 * message because the resolution produced nothing) — even when `where claude`
 * succeeds, because the only file on disk is `claude.exe`. So every path this
 * module hands to `pty.spawn` must be absolute *and* carry its extension. */
function* executableVariants(candidate: string): Generator<string> {
  if (process.platform !== 'win32') {
    yield candidate;
    return;
  }
  if (path.extname(candidate)) {
    yield candidate;
    return;
  }
  const pathext = process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM';
  for (const ext of pathext.split(';')) {
    if (ext) yield candidate + ext;
  }
}

function findExecutable(candidate: string): string | undefined {
  for (const variant of executableVariants(candidate)) {
    try {
      if (!fs.statSync(variant).isFile()) continue;
      // On POSIX a readable-but-not-executable file of the right name is a
      // false positive; on win32 the extension is what confers executability.
      if (process.platform !== 'win32') fs.accessSync(variant, fs.constants.X_OK);
      return variant;
    } catch {
      continue;
    }
  }
  return undefined;
}

/** Walk PATH ourselves rather than shelling out to `where`/`which`. The old
 * version called `where` only to discard its output and return the bare name,
 * which is precisely the string node-pty cannot resolve. */
function searchPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const hit = findExecutable(path.join(dir, name));
    if (hit) return hit;
  }
  return undefined;
}

/** Resolve `claude` to an absolute executable path. PATH wins over the known
 * install locations, so the operator's chosen install is the one that runs. */
export function findClaudeCommand(): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '/';
  const fallbacks = [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ];

  const resolved = searchPath('claude') ?? fallbacks.map(findExecutable).find(Boolean);
  if (resolved) return resolved;

  logger.warn('Claude command not found on PATH or common locations, defaulting to "claude"');
  return 'claude';
}

export interface SpawnClaudeOptions {
  workDir: string;
  mcpConfigPath: string;
  /** Claude Code's own conversation id (a UUID). Always passed explicitly —
   * see the note on `resume` for why it is never left to the CLI to pick. */
  claudeSessionId: string;
  /** Relaunch the existing conversation instead of starting a new one. */
  resume?: boolean;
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

type ClaudeArgOptions = Pick<SpawnClaudeOptions, 'mcpConfigPath' | 'claudeSessionId' | 'resume'>;

/** Builds the CLI args for a session. Exported so tests can assert the two
 * invariants below without spawning a real process. */
export function buildClaudeArgs(options: ClaudeArgOptions): string[] {
  return [
    // `--resume <uuid>`, NEVER a bare `--resume`: with no id the CLI opens an
    // interactive session picker and waits, which from the router's side is
    // indistinguishable from the trust-prompt hang — the channel simply never
    // binds and the health check burns its full timeout.
    //
    // `--session-id <uuid>` on a fresh session is what makes resume possible
    // at all: it lets us name the conversation up front instead of trying to
    // scrape an id back out of the TUI later.
    ...(options.resume ? ['--resume', options.claudeSessionId] : ['--session-id', options.claudeSessionId]),
    '--dangerously-load-development-channels',
    'server:router-channel',
    '--mcp-config',
    options.mcpConfigPath,
    // Pre-approve only the channel's own tools so routed events don't block
    // on an interactive "Do you want to proceed?" prompt per event.
    // Everything else (Bash, Edit, other MCP tools) still goes through
    // normal permission prompts.
    //
    // send_to is pre-approved too: a cluster exists so sessions can
    // coordinate without the operator clicking through each message. What
    // bounds it is the router, not the prompt — only the operator puts
    // sessions in a cluster, the cluster is the boundary, and the hop and
    // rate limits in ClusterService stop runaway loops. A session in no
    // cluster gets a refusal from the router either way.
    '--allowedTools',
    'mcp__router-channel__reply',
    ...(config.clustersEnabled
      ? ['mcp__router-channel__cluster_members', 'mcp__router-channel__send_to']
      : []),
  ];
}

/** Environment for the spawned CLI.
 *
 * `CLAUDE_CODE_CHILD_SESSION` is deleted, not passed through. Claude Code sets
 * that marker in the environment of processes it spawns, and a child session
 * that inherits it runs with **transcript saving disabled** ("⚠ Transcript
 * saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker"). So if the
 * router itself is ever started from inside a Claude Code session — an
 * ordinary thing to do while developing it — every agent it spawns would write
 * no transcript, and `--resume` would have nothing to resume. The failure is
 * silent: sessions run fine, and only a later resume discovers the gap. */
export function buildClaudeEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = { ...base, FORCE_COLOR: '0' } as Record<string, string>;
  delete env.CLAUDE_CODE_CHILD_SESSION;
  return env;
}

export function spawnClaudeSession(options: SpawnClaudeOptions): pty.IPty {
  const command = findClaudeCommand();
  const args = buildClaudeArgs(options);

  logger.info('Spawning Claude Code session', {
    command,
    args,
    workDir: options.workDir,
    resume: options.resume ?? false,
  });

  const term = pty.spawn(command, args, {
    name: 'xterm-color',
    cols: PTY_COLS,
    rows: PTY_ROWS,
    cwd: options.workDir,
    env: buildClaudeEnv(),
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
