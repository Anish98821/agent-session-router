/* ─────────────────────────────────────────────────────────────────────────
   FONT DEMO — temporary. Lets the typeface be chosen live from a switcher at
   the top of the app. Once a pair is picked: keep that pair's imports in
   index.css, set it as the default below / in :root, and delete this file,
   fontDemo.css and components/FontSwitcher.tsx.
   ───────────────────────────────────────────────────────────────────────── */
import './fontDemo.css';

export interface FontOption {
  id: string;
  label: string;
  family: string;
  note: string;
}

export const SANS_FONTS: FontOption[] = [
  { id: 'inter', label: 'Inter', family: 'Inter', note: 'Linear, Vercel-era standard' },
  { id: 'mona', label: 'Mona Sans', family: 'Mona Sans', note: "GitHub's interface face" },
  { id: 'instrument', label: 'Instrument Sans', family: 'Instrument Sans', note: 'Sharp, editorial' },
  { id: 'jakarta', label: 'Plus Jakarta Sans', family: 'Plus Jakarta Sans', note: 'Friendly, rounded' },
  { id: 'manrope', label: 'Manrope', family: 'Manrope', note: 'Geometric, wide' },
  { id: 'figtree', label: 'Figtree', family: 'Figtree', note: 'Clean geometric' },
  { id: 'onest', label: 'Onest', family: 'Onest', note: 'Neutral, compact' },
  { id: 'dmsans', label: 'DM Sans', family: 'DM Sans', note: 'Low-contrast geometric' },
  { id: 'geist', label: 'Geist', family: 'Geist Sans', note: 'Current' },
];

export const MONO_FONTS: FontOption[] = [
  { id: 'jetbrains', label: 'JetBrains Mono', family: 'JetBrains Mono', note: 'Tall, very legible' },
  { id: 'geistmono', label: 'Geist Mono', family: 'Geist Mono', note: 'Current' },
  { id: 'fira', label: 'Fira Code', family: 'Fira Code', note: 'Classic' },
];

const SANS_FALLBACK = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const MONO_FALLBACK = "ui-monospace, 'Cascadia Mono', Consolas, monospace";
const KEY = 'asr.fontDemo';

export interface FontChoice {
  sans: string;
  mono: string;
}

export const DEFAULT_CHOICE: FontChoice = { sans: 'inter', mono: 'jetbrains' };

export function familyOf(options: FontOption[], id: string): string {
  return (options.find((o) => o.id === id) ?? options[0]).family;
}

export function applyFonts(choice: FontChoice) {
  const root = document.documentElement.style;
  root.setProperty('--app-font-sans', `'${familyOf(SANS_FONTS, choice.sans)}', ${SANS_FALLBACK}`);
  root.setProperty('--app-font-mono', `'${familyOf(MONO_FONTS, choice.mono)}', ${MONO_FALLBACK}`);
  window.dispatchEvent(new CustomEvent('asr:fonts-changed'));
}

export function loadChoice(): FontChoice {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULT_CHOICE, ...(JSON.parse(raw) as Partial<FontChoice>) };
  } catch {
    /* private mode or blocked storage: fall through to the default */
  }
  return DEFAULT_CHOICE;
}

export function saveChoice(choice: FontChoice) {
  try {
    localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    /* non-essential */
  }
}

/** The mono stack currently in effect, for xterm, which takes a literal
 * font-family string rather than reading CSS. */
export function currentMonoStack(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--app-font-mono').trim();
  return v || `'JetBrains Mono', ${MONO_FALLBACK}`;
}
