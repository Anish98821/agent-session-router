/** Height arithmetic for the terminal host, kept out of the component so it can
 * be tested without xterm, a socket or a real layout.
 *
 * Why any of this exists: see task 0064. `dvh` in index.css tracks the
 * browser's own chrome, but viewport units ignore the VIRTUAL KEYBOARD. With
 * the keyboard up, a 60dvh terminal keeps its full height and its lower rows
 * sit behind the keyboard — and since no element changed size, neither xterm
 * nor a ResizeObserver has any reason to react. Nothing scrolls, and the rows
 * you want are the ones you cannot see.
 */

/** Breathing space so the box never butts against the keyboard. */
export const VIEWPORT_GAP = 12;

/** Below this a terminal shows too little to be worth reading, and shrinking
 * further only hides the prompt as well. */
export const MIN_TERMINAL_HEIGHT = 120;

export interface ClampInput {
  /** `window.visualViewport.height` — the only thing that reports the keyboard. */
  viewportHeight: number;
  /** The host's `getBoundingClientRect().top`. */
  hostTop: number;
  /** The height the stylesheet gives the host, measured with no inline height
   * applied. Measuring against a previously clamped height feeds back, and the
   * box then ratchets smaller one event at a time. */
  naturalHeight: number;
}

/**
 * The height to pin the terminal host to, or `null` to leave the stylesheet
 * alone.
 *
 * ONLY EVER SHRINKS. On a desktop, and on a phone with no keyboard up, the
 * available room exceeds the natural height and this returns `null` — the CSS
 * stays in charge and nothing about the existing layout changes.
 */
export function clampedTerminalHeight({
  viewportHeight,
  hostTop,
  naturalHeight,
}: ClampInput): number | null {
  const available = viewportHeight - hostTop - VIEWPORT_GAP;
  if (available <= 0) return null;
  if (available >= naturalHeight) return null;
  return Math.max(MIN_TERMINAL_HEIGHT, Math.round(available));
}
