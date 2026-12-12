type LogFields = Record<string, unknown>;
type Level = 'info' | 'warn' | 'error';

/**
 * JSON lines by default: that is what services, log files and pipes want.
 * `asr start` in an interactive terminal switches to `pretty` — short readable
 * lines — and to `quiet` while it starts, so the startup status block it
 * prints stands in for the routine startup chatter. Warnings and errors are
 * never held back.
 */
const mode = { pretty: false, quiet: false };

const COLOR: Record<Level, string> = { info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' };

function prettyLine(level: Level, msg: string, fields?: LogFields): string {
  const color = !process.env.NO_COLOR;
  const dim = (s: string) => (color ? `\x1b[2m${s}\x1b[22m` : s);
  const time = new Date().toTimeString().slice(0, 8);
  const tag = level.padEnd(5);
  const extra = Object.entries(fields ?? {})
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  return `  ${dim(time)}  ${color ? `${COLOR[level]}${tag}\x1b[39m` : tag}  ${msg}${extra ? `  ${dim(extra)}` : ''}`;
}

function log(level: Level, msg: string, fields?: LogFields): void {
  if (mode.quiet && level === 'info') return;
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (mode.pretty) {
    out(prettyLine(level, msg, fields));
    return;
  }
  out(JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }));
}

export const logger = {
  info: (msg: string, fields?: LogFields) => log('info', msg, fields),
  warn: (msg: string, fields?: LogFields) => log('warn', msg, fields),
  error: (msg: string, fields?: LogFields) => log('error', msg, fields),
  /** Human-readable lines instead of JSON (interactive terminals). */
  setPretty: (on: boolean) => {
    mode.pretty = on;
  },
  /** Hold back info lines (warnings and errors still show). */
  setQuiet: (on: boolean) => {
    mode.quiet = on;
  },
};
