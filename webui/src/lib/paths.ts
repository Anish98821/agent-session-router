/** Last path segment — the name a human actually recognises a session by.
 * Handles both separators, because the router runs on Windows and POSIX and
 * the workDir string comes straight from whichever one is hosting. */
export function basename(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  const name = idx === -1 ? trimmed : trimmed.slice(idx + 1);
  return name || trimmed || p;
}

/** Elide the middle of a long path. The head (drive/root) and the tail (the
 * actual project) both carry meaning; the middle rarely does, so truncating at
 * the end — the CSS default — throws away the useful half. */
export function truncateMiddle(value: string, max = 44): string {
  if (value.length <= max) return value;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.45);
  const tail = Math.floor(keep * 0.55);
  return `${value.slice(0, head)}…${value.slice(value.length - tail)}`;
}

/** Short, human clock time. Falls back to the raw string rather than showing
 * "Invalid Date" if the server ever hands over something unparseable. */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString();
}

/** Coarse relative time for the activity log. Deliberately low-resolution —
 * the exact timestamp is one hover away, and "3m ago" is what you actually
 * scan for. */
export function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** Readable absolute timestamp for the details list. The raw ISO string stays
 * available via a title attribute — precise when you need it, out of the way
 * when you don't. */
export function formatAbsolute(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
