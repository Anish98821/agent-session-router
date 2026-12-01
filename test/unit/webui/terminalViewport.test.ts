import { describe, expect, it } from 'vitest';
import {
  MIN_TERMINAL_HEIGHT,
  VIEWPORT_GAP,
  clampedTerminalHeight,
} from '../../../webui/src/lib/terminalViewport.js';

/** Task 0064 — the terminal sometimes would not scroll on a phone.
 *
 * The half pinned here is the keyboard: viewport units (even `dvh`) ignore it,
 * so the terminal keeps its full height while its lower rows sit behind the
 * keyboard, and since no element changed size nothing re-measures. */
describe('clampedTerminalHeight', () => {
  it('does nothing on a desktop, where the terminal already fits', () => {
    // The most important case: this must be invisible everywhere the bug isn't.
    expect(
      clampedTerminalHeight({ viewportHeight: 1080, hostTop: 300, naturalHeight: 600 }),
    ).toBeNull();
  });

  it('shrinks the terminal to what is visible when a keyboard is up', () => {
    // 844px phone, terminal starting 300px down, keyboard taking ~300px.
    const px = clampedTerminalHeight({ viewportHeight: 544, hostTop: 300, naturalHeight: 506 });
    expect(px).toBe(544 - 300 - VIEWPORT_GAP);
  });

  it('clamps below the min-height utility, which is the whole point', () => {
    // `min-h-64` is 256px. If the answer here were floored at 256 the bottom of
    // the terminal would stay under the keyboard on a small screen — the exact
    // symptom. The component applies this to min-height as well as height so
    // the utility cannot win.
    const px = clampedTerminalHeight({ viewportHeight: 480, hostTop: 300, naturalHeight: 506 });
    expect(px).toBe(168);
    expect(px!).toBeLessThan(256);
  });

  it('never shrinks past the floor, where a terminal stops being readable', () => {
    expect(clampedTerminalHeight({ viewportHeight: 400, hostTop: 340, naturalHeight: 506 })).toBe(
      MIN_TERMINAL_HEIGHT,
    );
  });

  it('leaves the stylesheet alone when the terminal is scrolled off the top', () => {
    // hostTop below the viewport bottom yields a negative budget. Pinning a
    // height off that would collapse the terminal for a reason that has nothing
    // to do with the keyboard.
    expect(
      clampedTerminalHeight({ viewportHeight: 544, hostTop: 900, naturalHeight: 506 }),
    ).toBeNull();
  });

  it('rounds to whole pixels, since fractional heights make xterm miscount rows', () => {
    const px = clampedTerminalHeight({ viewportHeight: 544.6, hostTop: 300.2, naturalHeight: 506 });
    expect(Number.isInteger(px)).toBe(true);
  });
});
