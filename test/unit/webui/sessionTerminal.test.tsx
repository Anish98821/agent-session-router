// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

/** Task 0064, the half that is a race rather than arithmetic.
 *
 * `sendResize` used to open with `if (ws.readyState !== OPEN) return;` — BEFORE
 * calling `fit.fit()`. So every resize that arrived while the socket was still
 * connecting (web fonts finishing, the tab laying out, a phone rotating during
 * connect) was dropped entirely rather than merely not reported, and the
 * terminal kept whatever row count it measured in its very first frame. If that
 * was more rows than actually fit, xterm believed all of them were visible and
 * offered nothing to scroll.
 *
 * xterm needs real layout, so it and the fit addon are mocked: what is under
 * test is this component's ORDERING, not xterm's rendering. */

const fitSpy = vi.fn();
const disposeSpy = vi.fn();
const sendSpy = vi.fn();

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    loadAddon() {}
    open() {}
    write() {}
    focus() {}
    onData() {
      return { dispose: () => {} };
    }
    dispose = disposeSpy;
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = fitSpy;
  },
}));

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

/** Captures the ResizeObserver callback so a test can fire a resize by hand.
 * jsdom implements neither ResizeObserver nor layout. */
let resizeCallback: (() => void) | undefined;

class FakeResizeObserver {
  constructor(cb: () => void) {
    resizeCallback = cb;
  }
  observe() {}
  disconnect() {}
}

/** A socket stuck in CONNECTING — the state the old code silently discarded
 * resizes in. It never opens, so nothing here can pass by accident. */
class NeverOpeningWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readonly readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send = sendSpy;
  close() {}
}

describe('SessionTerminal resize handling (task 0064)', () => {
  beforeEach(() => {
    fitSpy.mockClear();
    sendSpy.mockClear();
    resizeCallback = undefined;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('WebSocket', NeverOpeningWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('re-fits on resize even while the socket is still connecting', async () => {
    const { SessionTerminal } = await import('../../../webui/src/components/SessionTerminal.tsx');
    render(<SessionTerminal sessionId="sess_1" />);

    expect(resizeCallback).toBeTypeOf('function');
    const fitsAfterMount = fitSpy.mock.calls.length;

    resizeCallback!();

    // The measurement must happen regardless of the socket. This is the
    // assertion that fails against the version where the readyState check came
    // first — there, the count would not move.
    expect(fitSpy.mock.calls.length).toBeGreaterThan(fitsAfterMount);
    // ...and the REPORT is still correctly withheld, since there is nothing
    // open to report it to.
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('does not throw when the host has no layout, which is normal in jsdom', async () => {
    // fit() throws on an unlaid-out host during mount and teardown. That is a
    // normal state, not an error worth surfacing, so it is swallowed.
    fitSpy.mockImplementation(() => {
      throw new Error('could not determine dimensions');
    });

    const { SessionTerminal } = await import('../../../webui/src/components/SessionTerminal.tsx');
    expect(() => render(<SessionTerminal sessionId="sess_1" />)).not.toThrow();
    expect(() => resizeCallback!()).not.toThrow();
  });
});
