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
 *
 * **Labels are spelled out, not notated.** They used to read `^C`, `⌥P`,
 * `⇧⇥`, `⏎`. Two things were wrong with that:
 *
 * 1. `⌥` is the macOS Option key. This is a Windows-first tool and the
 *    sequence is Alt — the entry's own `title` already said "Alt+P", so the cap
 *    and its tooltip disagreed with each other.
 * 2. `^C` for Ctrl+C is Unix caret notation. It is idiomatic in a terminal and
 *    still unreadable to most people looking at a keycap.
 *
 * The deciding argument is that **`title` does not exist on a phone** — there
 * is no hover, so the label is the entire interface. A cap has to say what it
 * is without help. Arrows stay as glyphs because ↑/↓ are genuinely universal
 * and "Up" on a keycap reads worse, not better.
 *
 * The strip scrolls (`overflow-x-auto` in SessionTerminal), so wider caps cost
 * a little scrolling and nothing else. That is the right trade for a bar whose
 * whole job is reaching keys you cannot otherwise type.
 */
export interface TerminalKey {
  /** Keycap face. */
  label: string;
  /** Accessible name and tooltip — says what the key does, not just its name. */
  title: string;
  /** Bytes written to the pty. */
  seq: string;
  /** Emphasised cap for the key people reach for most. (Named `wide` because
   * it started as a width; it renders as weight — the label carries the width
   * on its own now.) */
  wide?: boolean;
}

const ESC = '\x1b';

export const TERMINAL_KEYS: TerminalKey[] = [
  // The reason this bar exists — and the one cap that also names its purpose,
  // since "Shift+Tab" alone tells a phone user nothing about what it is for.
  { label: 'Shift+Tab · Mode', title: 'Shift+Tab — cycle permission mode', seq: `${ESC}[Z`, wide: true },
  { label: 'Esc', title: 'Escape — cancel', seq: ESC },
  { label: 'Esc Esc', title: 'Double Escape — clear the input', seq: `${ESC}${ESC}` },
  { label: 'Ctrl+C', title: 'Ctrl+C — interrupt', seq: '\x03' },
  { label: 'Enter', title: 'Enter — submit', seq: '\r' },
  { label: 'Tab', title: 'Tab — autocomplete', seq: '\t' },
  { label: '↑', title: 'Up — previous history', seq: `${ESC}[A` },
  { label: '↓', title: 'Down — next history', seq: `${ESC}[B` },
  { label: 'Ctrl+O', title: 'Ctrl+O — verbose output', seq: '\x0f' },
  { label: 'Ctrl+T', title: 'Ctrl+T — toggle tasks', seq: '\x14' },
  { label: 'Ctrl+S', title: 'Ctrl+S — stash prompt', seq: '\x13' },
  { label: 'Alt+P', title: 'Alt+P — switch model', seq: `${ESC}p` },
  { label: 'Alt+O', title: 'Alt+O — toggle fast mode', seq: `${ESC}o` },
  { label: 'Alt+V', title: 'Alt+V — paste image', seq: `${ESC}v` },
  // Plain characters, but awkward to reach behind a phone keyboard's symbol
  // layer — and they're how the three main input modes are started.
  { label: '/', title: 'Slash commands', seq: '/' },
  { label: '@', title: 'File paths', seq: '@' },
  { label: '!', title: 'Shell mode', seq: '!' },
];
