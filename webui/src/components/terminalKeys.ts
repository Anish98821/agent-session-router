/** On-screen keys for the terminal.
 *
 * A phone keyboard has no Esc, Tab, Ctrl, Alt or arrows, which makes most of
 * Claude Code's shortcuts unreachable — including Shift+Tab, the only way to
 * cycle permission mode.
 *
 * The list is taken from the TUI's own `?` panel (Claude Code v2.1.220) rather
 * than guessed, and the sequences were verified against a live session: sending
 * CSI Z (`\x1b[Z`) really does cycle the footer through
 * manual → accept edits → plan mode → auto mode.
 *
 * Ordered by how much a phone needs them — the keys you cannot otherwise type
 * come first. Described as data so adding a key is one entry.
 */
export interface TerminalKey {
  /** Keycap face. */
  label: string;
  /** Accessible name and tooltip — says what the key does, not just its name. */
  title: string;
  /** Bytes written to the pty. */
  seq: string;
  /** Wider cap for the key people reach for most. */
  wide?: boolean;
}

const ESC = '\x1b';

export const TERMINAL_KEYS: TerminalKey[] = [
  // The reason this bar exists.
  { label: '⇧⇥ Mode', title: 'Shift+Tab — cycle permission mode', seq: `${ESC}[Z`, wide: true },
  { label: 'Esc', title: 'Escape — cancel', seq: ESC },
  { label: 'Esc Esc', title: 'Double Escape — clear the input', seq: `${ESC}${ESC}` },
  { label: '^C', title: 'Ctrl+C — interrupt', seq: '\x03' },
  { label: '⏎', title: 'Enter — submit', seq: '\r' },
  { label: '⇥', title: 'Tab — autocomplete', seq: '\t' },
  { label: '↑', title: 'Up — previous history', seq: `${ESC}[A` },
  { label: '↓', title: 'Down — next history', seq: `${ESC}[B` },
  { label: '^O', title: 'Ctrl+O — verbose output', seq: '\x0f' },
  { label: '^T', title: 'Ctrl+T — toggle tasks', seq: '\x14' },
  { label: '^S', title: 'Ctrl+S — stash prompt', seq: '\x13' },
  { label: '⌥P', title: 'Alt+P — switch model', seq: `${ESC}p` },
  { label: '⌥O', title: 'Alt+O — toggle fast mode', seq: `${ESC}o` },
  { label: '⌥V', title: 'Alt+V — paste image', seq: `${ESC}v` },
  // Plain characters, but awkward to reach behind a phone keyboard's symbol
  // layer — and they're how the three main input modes are started.
  { label: '/', title: 'Slash commands', seq: '/' },
  { label: '@', title: 'File paths', seq: '@' },
  { label: '!', title: 'Shell mode', seq: '!' },
];
