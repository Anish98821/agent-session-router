import { currentMonoStack } from '@/fontDemo';
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Button } from '@/components/ui/button';
import { TERMINAL_KEYS } from '@/components/terminalKeys';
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
    green: v('--signal-running', '#5eead4'),
    yellow: v('--signal-starting', '#f5b944'),
    red: v('--signal-error', '#fb7185'),
    brightBlack: v('--muted-foreground', '#8b94a5'),
  };
}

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
      fontFamily: currentMonoStack(),
      fontSize: 12,
      theme: themeFromTokens(),
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    // FONT DEMO — follow the switcher live instead of only at open.
    const onFonts = () => {
      term.options.fontFamily = currentMonoStack();
      fit.fit();
    };
    window.addEventListener('asr:fonts-changed', onFonts);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${proto}//${window.location.host}/sessions/${encodeURIComponent(sessionId)}/terminal`,
    );

    const sendResize = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      fit.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };

    wsRef.current = ws;
    ws.onopen = () => setStatus('connected');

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
        setStatus('closed');
      } else if (msg.type === 'error') {
        setDetail(msg.message ?? null);
        setStatus('error');
      }
    };

    ws.onerror = () => setStatus('error');
    ws.onclose = () => setStatus((s) => (s === 'error' ? s : 'closed'));

    const inputDisposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const observer = new ResizeObserver(() => sendResize());
    observer.observe(host);

    return () => {
      window.removeEventListener('asr:fonts-changed', onFonts);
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
              setDetail(null);
              setStatus('connecting');
              setAttempt((a) => a + 1);
            }}
          >
            Reconnect
          </Button>
        )}
      </div>

      {/* Keys a phone keyboard cannot send. Scrolls inside its own container
          so it never widens the page at the 320px floor. */}
      <div
        className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5"
        role="group"
        aria-label="Terminal keys"
      >
        {TERMINAL_KEYS.map((key) => (
          <button
            key={key.label}
            type="button"
            title={key.title}
            aria-label={key.title}
            // Keep focus in the terminal: on a phone, blurring dismisses the
            // on-screen keyboard, and on desktop it would swallow the next
            // keystroke.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendKey(key.seq)}
            disabled={status !== 'connected'}
            className={cn(
              'shrink-0 rounded-md border border-border bg-card px-2.5 text-xs',
              'h-9 sm:h-7 sm:px-2',
              'hover:bg-accent active:bg-accent disabled:opacity-40',
              key.wide && 'font-medium',
            )}
          >
            {key.label}
          </button>
        ))}
      </div>

      {/* The terminal is inherently wide; it scrolls inside its own box so it
          can never push the page sideways on a phone. */}
      <div className="overflow-hidden rounded-md border border-border bg-card p-2">
        <div ref={hostRef} className="h-[60vh] min-h-64 w-full" />
      </div>
    </div>
  );
}
