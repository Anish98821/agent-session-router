import { useEffect, useRef } from 'react';

/** Calls `fn` every `intervalMs`. The callback lives in a ref so that a
 * re-render (which gives `fn` a new identity, since it closes over state)
 * cannot reset the timer and starve the poll.
 *
 * Deliberately does NOT fire immediately: the initial fetch — and any refetch
 * caused by a dependency change, e.g. the user changing a filter — belongs to
 * the caller's own effect, which reacts to `fn`'s identity. Doing it here too
 * would either double-fetch on mount or leave a filter change up to a full
 * interval stale. */
export function usePoll(fn: () => void, intervalMs: number): void {
  const saved = useRef(fn);
  saved.current = fn;

  useEffect(() => {
    const id = setInterval(() => saved.current(), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
}
