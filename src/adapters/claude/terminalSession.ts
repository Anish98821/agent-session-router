import type { IPty } from 'node-pty';
import type { TerminalAttachment, TerminalListener } from '../SessionAdapter.js';

/** How much raw pty output to retain for replay when a client attaches
 * mid-session. Raw output includes ANSI escapes, so this is smaller in
 * visible text than it looks.
 *
 * Distinct from the 4KB `outputTail` in ClaudeAdapter: that exists to put the
 * last CLI output into a *spawn failure* message and is deliberately tiny.
 * Conflating them would either blow memory on the error path or leave a
 * freshly attached terminal blank. */
const SCROLLBACK_BYTES = 96 * 1024;

/** Fan-out wrapper around a session's pty.
 *
 * The pty has one producer but several consumers: the ClaudeAdapter (watching
 * for spawn failures), the auto-dialog responder inside processManager, and
 * zero or more attached browser terminals. Every listener sees all output, and
 * any of them may write.
 */
export class TerminalSession {
  private readonly listeners = new Set<TerminalListener>();
  private buffer = '';
  private exitCode: number | null = null;

  /** Last size requested by any client. The pty has a single size, so with
   * several terminals open the most recent resize wins — a client that shrinks
   * its window shrinks the view for everyone else. Acceptable for a
   * single-operator tool, and surfaced in the docs rather than left to
   * surprise someone. */
  private currentCols: number;
  private currentRows: number;

  constructor(
    private readonly pty: IPty,
    cols: number,
    rows: number,
  ) {
    this.currentCols = cols;
    this.currentRows = rows;
  }

  /** Called by the owner for every chunk the pty produces. */
  push(chunk: string): void {
    this.buffer = (this.buffer + chunk).slice(-SCROLLBACK_BYTES);
    for (const listener of this.listeners) {
      try {
        listener.onData(chunk);
      } catch {
        // A single misbehaving consumer must not stop the others from
        // receiving output, nor bubble into the pty's data handler.
      }
    }
  }

  markExited(code: number): void {
    this.exitCode = code;
    for (const listener of this.listeners) {
      try {
        listener.onExit?.(code);
      } catch {
        // As above.
      }
    }
    this.listeners.clear();
  }

  get hasExited(): boolean {
    return this.exitCode !== null;
  }

  attach(listener: TerminalListener): TerminalAttachment {
    this.listeners.add(listener);

    return {
      scrollback: this.buffer,
      cols: this.currentCols,
      rows: this.currentRows,
      write: (data: string) => {
        if (this.exitCode !== null) return;
        this.pty.write(data);
      },
      resize: (cols: number, rows: number) => {
        if (this.exitCode !== null) return;
        if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
        const nextCols = Math.floor(cols);
        const nextRows = Math.floor(rows);
        // A hidden or not-yet-laid-out terminal legitimately measures 0.
        // Ignore that rather than clamping it up — clamping would shrink the
        // pty (and therefore everyone else's view) to a 2x2 window.
        if (nextCols < 2 || nextRows < 2) return;
        if (nextCols === this.currentCols && nextRows === this.currentRows) return;
        this.currentCols = nextCols;
        this.currentRows = nextRows;
        this.pty.resize(nextCols, nextRows);
      },
      // Detaching removes this consumer and nothing else. The pty keeps
      // running — closing a browser tab must never stop the agent.
      detach: () => {
        this.listeners.delete(listener);
      },
    };
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}
