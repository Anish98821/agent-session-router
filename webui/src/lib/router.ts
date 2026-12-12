import { useCallback, useEffect, useState } from 'react';

/**
 * A ~30-line history router.
 *
 * Deliberately not react-router: there are two routes, and the whole client is
 * a localhost SPA whose bundle we keep small on purpose (the xterm chunk is
 * already lazy-loaded for exactly this reason). What a router library would add
 * here is nested routes, loaders and params — none of which exist.
 *
 * Requires the SPA fallback in `src/server.ts`; without it a refresh on
 * `/settings` 404s. The two are a pair — if you remove one, remove the other.
 */

/** Notifies hook instances of a pushState, which fires no event of its own. */
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** Where each top-level view lives. */
export const ROUTES = {
  dashboard: '/',
  settings: '/settings',
  /** Every session. Not `/sessions`: that is the REST API. */
  history: '/history',
} as const;

/** A session's own address. Singular on purpose: `/sessions` is the REST API,
 * and a refresh there would return JSON. */
export function sessionPath(id: string): string {
  return `/session/${encodeURIComponent(id)}`;
}

/** The session id a path names, or null. */
export function sessionIdFrom(pathname: string): string | null {
  const m = /^\/session\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (to === window.location.pathname) return;
  if (options.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  notify();
}

export function useRoute(): string {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const sync = () => setPathname(window.location.pathname);
    listeners.add(sync);
    // Back/forward go through popstate; our own navigate() calls notify().
    window.addEventListener('popstate', sync);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  return pathname;
}

/** Props for an anchor that navigates client-side but is still a real link —
 * middle-click, ctrl-click and "open in new tab" keep working, which a
 * `<button onClick={navigate}>` silently breaks. */
export function useLinkProps(to: string) {
  const onClick = useCallback(
    (e: React.MouseEvent) => {
      // Let the browser handle anything that isn't a plain left click.
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      navigate(to);
    },
    [to],
  );
  return { href: to, onClick };
}
