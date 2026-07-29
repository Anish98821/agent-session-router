import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import { TerminalSession } from '../../src/adapters/claude/terminalSession.js';

function fakePty() {
  return {
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
  } as unknown as IPty & { write: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> };
}

describe('TerminalSession', () => {
  it('replays scrollback so a terminal opened mid-session is not blank', () => {
    const pty = fakePty();
    const session = new TerminalSession(pty, 120, 40);
    session.push('welcome\r\n');
    session.push('$ ');

    const seen: string[] = [];
    const attachment = session.attach({ onData: (c) => seen.push(c) });

    expect(attachment.scrollback).toBe('welcome\r\n$ ');
    // Scrollback is history, not a replayed live event.
    expect(seen).toEqual([]);
    expect(attachment.cols).toBe(120);
    expect(attachment.rows).toBe(40);
  });

  it('bounds the scrollback buffer instead of growing without limit', () => {
    const session = new TerminalSession(fakePty(), 120, 40);
    for (let i = 0; i < 400; i += 1) session.push('x'.repeat(1024));

    const { scrollback } = session.attach({ onData: () => {} });
    // 96KB cap; a long-running noisy session must not retain 400KB.
    expect(scrollback.length).toBe(96 * 1024);
  });

  it('broadcasts to every attached client', () => {
    const session = new TerminalSession(fakePty(), 120, 40);
    const a: string[] = [];
    const b: string[] = [];
    session.attach({ onData: (c) => a.push(c) });
    session.attach({ onData: (c) => b.push(c) });

    session.push('shared');

    expect(a).toEqual(['shared']);
    expect(b).toEqual(['shared']);
  });

  it('keeps delivering to other clients when one listener throws', () => {
    const session = new TerminalSession(fakePty(), 120, 40);
    const good: string[] = [];
    session.attach({
      onData: () => {
        throw new Error('this client is broken');
      },
    });
    session.attach({ onData: (c) => good.push(c) });

    expect(() => session.push('still flows')).not.toThrow();
    expect(good).toEqual(['still flows']);
  });

  /** The regression that would be most damaging and least obvious: closing a
   * browser tab must not stop the agent. */
  it('detach removes the listener and never touches the pty', () => {
    const pty = fakePty();
    const session = new TerminalSession(pty, 120, 40);
    const seen: string[] = [];
    const attachment = session.attach({ onData: (c) => seen.push(c) });

    session.push('before');
    attachment.detach();
    session.push('after');

    expect(seen).toEqual(['before']);
    expect(session.listenerCount).toBe(0);
    expect(pty.kill).not.toHaveBeenCalled();
  });

  it('forwards keystrokes and resizes to the pty', () => {
    const pty = fakePty();
    const session = new TerminalSession(pty, 120, 40);
    const attachment = session.attach({ onData: () => {} });

    attachment.write('ls\r');
    expect(pty.write).toHaveBeenCalledWith('ls\r');

    attachment.resize(80, 24);
    expect(pty.resize).toHaveBeenCalledWith(80, 24);
  });

  it('ignores resizes that node-pty would reject or that change nothing', () => {
    const pty = fakePty();
    const session = new TerminalSession(pty, 120, 40);
    const attachment = session.attach({ onData: () => {} });

    // A hidden or unmounted terminal legitimately reports zero.
    attachment.resize(0, 0);
    attachment.resize(Number.NaN, 24);
    // Already the current size.
    attachment.resize(120, 40);

    expect(pty.resize).not.toHaveBeenCalled();
  });

  it('stops writing once the process has exited', () => {
    const pty = fakePty();
    const session = new TerminalSession(pty, 120, 40);
    const exits: number[] = [];
    const attachment = session.attach({ onData: () => {}, onExit: (c) => exits.push(c) });

    session.markExited(0);

    expect(exits).toEqual([0]);
    expect(session.hasExited).toBe(true);

    attachment.write('too late');
    attachment.resize(80, 24);
    expect(pty.write).not.toHaveBeenCalled();
    expect(pty.resize).not.toHaveBeenCalled();
  });
});
