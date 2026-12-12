import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Keyboard } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TERMINAL_KEYS } from '@/components/terminalKeys';
import { clampedTerminalHeight } from '@/lib/terminalViewport';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

type Status = 'connecting' | 'connected' | 'closed' | 'error';

/** Read the terminal's colours from the app's own tokens so it belongs to the
 * design system rather than sitting in a black box inside a light UI. Resolved
 * from computed styles because the tokens are CSS variables that change with
 * the theme. */
function themeFromTokens(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const foreground = v('--foreground', '#e8ecf2');
  return {
    background: v('--card', '#13171f'),
    foreground,
    cursor: foreground,
    cursorAccent: v('--card', '#13171f'),
    selectionBackground: v('--accent', '#1f2630'),
    // Status colours double as the ANSI palette's accents, keeping the
    // terminal inside the same colour language as the rest of the UI.
    green: v('--signal-running', '#4ade80'),
    yellow: v('--signal-starting', '#f5b944'),
    red: v('--signal-error', '#fb7185'),
    brightBlack: v('--muted-foreground', '#8b94a5'),
  };
}

/** Automatic retries after an unexpected drop, before falling back to the
 * Reconnect button. Backoff 1s, 2s, 4s… capped at 15s. */
const MAX_AUTO_RETRIES = 6;
const retryDelay = (n: number) => Math.min(15_000, 1000 * 2 ** n);

const STATUS_COPY: Record<Status, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  closed: 'Disconnected',
  error: 'Could not connect',
};

/**
 * Live view of the session's pty.
 *
 * Only mounted while its tab is active — opening a socket for every session
 * the user merely clicks would attach terminals nobody is looking at.
 */
export function SessionTerminal({ sessionId }: { sessionId: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [detail, setDetail] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Consecutive failed auto-retries; reset whenever a socket opens.
  const retriesRef = useRef(0);
  const { theme } = useTheme();

  // Kept in refs so the theme effect can re-skin a live terminal without
  // tearing down the socket.
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // Held so the on-screen key bar can write to the same socket the terminal
  // uses, without lifting the whole connection into state.
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      convertEol: false,
      cursorBlink: true,
      // xterm takes a literal family string, not CSS, so read the token the
      // rest of the UI uses rather than repeating the font name here.
      fontFamily:
        getComputedStyle(document.documentElement).getPropertyValue('--app-font-mono').trim() ||
        "'Geist Mono', ui-monospace, Consolas, monospace",
      fontSize: 12,
      theme: themeFromTokens(),
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;

    /** Re-measure the terminal against its host.
     *
     * DELIBERATELY NOT gated on the socket. This used to be the first line of
     * `sendResize`, which meant every resize arriving before the socket opened —
     * web fonts finishing, the tab laying out, a phone rotating during connect —
     * was dropped entirely rather than merely not reported. The terminal then
     * kept whatever row count it measured in the first frame, and if that was
     * more rows than actually fit, xterm believed all of them were visible and
     * offered nothing to scroll. The intermittency in task 0064 is this race.
     *
     * fit() throws if the host has no layout yet; that is a normal state during
     * mount and teardown, not an error worth surfacing. */
    const fitNow = () => {
      try {
        fit.fit();
      } catch {
        /* host not laid out yet — a later resize will land */
      }
    };

    // The first measurement goes through fitNow like every other one. It used
    // to be a bare `fit.fit()` immediately after `term.open(host)`, which
    // throws if the host has not been laid out yet — a normal state during
    // mount — and took the whole component down with it.
    fitNow();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${proto}//${window.location.host}/sessions/${encodeURIComponent(sessionId)}/terminal`,
    );

    /** Keep the terminal inside the area actually on screen.
     *
     * `dvh` (see index.css) tracks the browser's own chrome, but viewport units
     * ignore the VIRTUAL KEYBOARD. With the keyboard up, a 60dvh terminal keeps
     * its full height and its lower half sits behind the keyboard — and because
     * the element did not change size, neither xterm nor the ResizeObserver has
     * any reason to react. Nothing scrolls, and the rows you want are the ones
     * you cannot see. That matches the report's hunch that it follows the
     * on-screen key bar, which holds focus and so keeps the keyboard open.
     *
     * `visualViewport` is the only thing that reports the keyboard, so the
     * clamp is written against it and removed again when it retracts. */
    /** Never measure against a height this function itself set — that feeds
     * back, and the box then ratchets smaller (or refuses to grow again) one
     * event at a time. Clear first, measure what the stylesheet really gives
     * us, then decide. The arithmetic lives in lib/terminalViewport.ts. */
    const clampToVisibleViewport = () => {
      const vv = window.visualViewport;
      if (!vv) return;

      host.style.removeProperty('height');
      host.style.removeProperty('min-height');

      const px = clampedTerminalHeight({
        viewportHeight: vv.height,
        hostTop: host.getBoundingClientRect().top,
        naturalHeight: host.offsetHeight,
      });
      if (px === null) return;

      host.style.height = `${px}px`;
      // min-height too, or the `min-h-64` utility (16rem) silently wins and the
      // bottom of the terminal stays under the keyboard on a small screen —
      // which is the exact symptom this is here to remove.
      host.style.minHeight = `${px}px`;
    };

    const sendResize = () => {
      clampToVisibleViewport();
      fitNow();
      // Only the REPORT is gated on the socket; the measurement above always
      // happens, which is the whole point of the split.
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };

    // visualViewport fires continuously while a keyboard animates in, and each
    // event would otherwise cost a reflow plus a socket frame.
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(sendResize, 80);
    };

    wsRef.current = ws;
    // Set on unmount/re-run, on a real process exit and on a server-side
    // refusal: those closes are expected and must not trigger a reconnect.
    let settled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const reconnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(retryTimer);
      setDetail(null);
      setStatus('connecting');
      setAttempt((a) => a + 1);
    };
    // Coming back to the tab or the network is when a dropped socket gets
    // noticed, so retry right away instead of waiting out the backoff.
    const onWake = () => {
      if (document.visibilityState !== 'visible') return;
      if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) reconnect();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);

    // Fit on open as well as on `ready`: the socket opening is the first moment
    // a resize can actually be reported, and by then the layout has usually
    // settled past whatever it measured during mount.
    ws.onopen = () => {
      retriesRef.current = 0;
      setStatus('connected');
      sendResize();
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data as string) as {
        type: string;
        data?: string;
        scrollback?: string;
        message?: string;
        code?: number;
      };
      if (msg.type === 'ready') {
        if (msg.scrollback) term.write(msg.scrollback);
        sendResize();
      } else if (msg.type === 'output' && msg.data) {
        term.write(msg.data);
      } else if (msg.type === 'exit') {
        term.write(`\r\n\x1b[90m[process exited with code ${msg.code}]\x1b[0m\r\n`);
        settled = true;
        setStatus('closed');
      } else if (msg.type === 'error') {
        // The server refused for a reason (e.g. no live process): retrying
        // would get the same answer.
        settled = true;
        setDetail(msg.message ?? null);
        setStatus('error');
      }
    };

    ws.onerror = () => {
      if (!settled) setStatus('error');
    };
    ws.onclose = () => {
      if (settled) return;
      if (retriesRef.current < MAX_AUTO_RETRIES) {
        setStatus('connecting');
        retryTimer = setTimeout(reconnect, retryDelay(retriesRef.current));
        retriesRef.current += 1;
      } else {
        setStatus((s) => (s === 'error' ? s : 'closed'));
      }
    };

    const inputDisposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const observer = new ResizeObserver(() => sendResize());
    observer.observe(host);

    // The element's own size covers most cases, but not the two that matter on
    // a phone: the virtual keyboard (which changes no element's size at all)
    // and a rotation (where the ResizeObserver can fire mid-transition, against
    // dimensions that are about to change again).
    const vv = window.visualViewport;
    vv?.addEventListener('resize', scheduleResize);
    vv?.addEventListener('scroll', scheduleResize);
    window.addEventListener('orientationchange', scheduleResize);

    return () => {
      settled = true;
      clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      clearTimeout(resizeTimer);
      vv?.removeEventListener('resize', scheduleResize);
      vv?.removeEventListener('scroll', scheduleResize);
      window.removeEventListener('orientationchange', scheduleResize);
      observer.disconnect();
      inputDisposable.dispose();
      // Closing the socket detaches server-side; it does NOT stop the agent.
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [sessionId, attempt]);

  // Re-skin in place when the theme toggles, rather than rebuilding the
  // terminal and dropping the connection.
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = themeFromTokens();
  }, [theme]);

  function sendKey(seq: string) {
    const ws = wsRef.current;
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'input', data: seq }));
    // Return focus so typing continues where the user left off.
    termRef.current?.focus();
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full',
              status === 'connected' && 'bg-signal-running',
              status === 'connecting' && 'bg-signal-starting',
              status === 'closed' && 'bg-signal-stopped',
              status === 'error' && 'bg-signal-error',
            )}
          />
          {STATUS_COPY[status]}
          {detail && <span className="text-signal-error">— {detail}</span>}
        </span>
        {(status === 'closed' || status === 'error') && (
          <Button
            variant="outline"
            size="sm"
            className="h-7"
            onClick={() => {
              retriesRef.current = 0;
              setDetail(null);
              setStatus('connecting');
              setAttempt((a) => a + 1);
            }}
          >
            Reconnect
          </Button>
        )}
        <span className="flex-1" />
        <ShortcutsMenu disabled={status !== 'connected'} onSend={sendKey} />
      </div>

      {/* The terminal is inherently wide; it scrolls inside its own box so it
          can never push the page sideways on a phone. Height and touch
          behaviour live on .terminal-host in index.css — they need a @supports
          fallback and a descendant selector, which a utility class cannot
          express. See task 0064. */}
      <div className="overflow-hidden rounded-md border border-border bg-card p-2">
        <div ref={hostRef} className="terminal-host min-h-64 w-full" />
      </div>
    </div>
  );
}

/** The on-screen keys, tucked behind one button: keys a phone keyboard cannot
 * send, each with what it does. A light popover rather than a modal dialog, so
 * it can stay open while you press several keys, and every key keeps focus in
 * the terminal (on a phone, blurring would dismiss the on-screen keyboard). */
function ShortcutsMenu({ disabled, onSend }: { disabled: boolean; onSend: (seq: string) => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        aria-haspopup="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
      >
        <Keyboard className="size-3.5" />
        Shortcuts
      </Button>
      {open && (
        <div
          role="group"
          aria-label="Keyboard shortcuts"
          className={cn(
            'absolute right-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border',
            'bg-popover p-1.5 text-popover-foreground shadow-xl',
          )}
        >
          <p className="px-2 pb-1.5 pt-1 text-xs font-medium text-muted-foreground">Keyboard shortcuts</p>
          <ul className="max-h-80 overflow-y-auto">
            {TERMINAL_KEYS.map((key) => {
              const action = key.title.split(' — ')[1] ?? key.title;
              return (
                <li key={key.label}>
                  <button
                    type="button"
                    title={key.title}
                    aria-label={key.title}
                    disabled={disabled}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onSend(key.seq)}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm',
                      'hover:bg-accent active:bg-accent disabled:opacity-40 max-sm:py-2.5',
                    )}
                  >
                    <kbd className="min-w-14 shrink-0 rounded border border-border bg-card px-1.5 py-0.5 text-center font-sans text-[11px] font-medium">
                      {key.label}
                    </kbd>
                    <span className="truncate text-muted-foreground first-letter:uppercase">{action}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
