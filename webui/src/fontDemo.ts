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
  group?: string;
  note: string;
}

export const SANS_FONTS: FontOption[] = [
  { id: 'poppins', label: 'Poppins', family: 'Poppins', group: 'Geometric', note: 'Round geometric, very popular' },
  { id: 'outfit', label: 'Outfit', family: 'Outfit', group: 'Geometric', note: 'Clean geometric, startup feel' },
  { id: 'sora', label: 'Sora', family: 'Sora', group: 'Geometric', note: 'Wide, techy geometric' },
  { id: 'urbanist', label: 'Urbanist', family: 'Urbanist', group: 'Geometric', note: 'Low-contrast, modern' },
  { id: 'lexend', label: 'Lexend', family: 'Lexend', group: 'Geometric', note: 'Built for readability' },
  { id: 'montserrat', label: 'Montserrat', family: 'Montserrat', group: 'Geometric', note: 'Bold, wide classic' },
  { id: 'plus-jakarta-sans', label: 'Plus Jakarta Sans', family: 'Plus Jakarta Sans', group: 'Geometric', note: 'Friendly, rounded' },
  { id: 'manrope', label: 'Manrope', family: 'Manrope', group: 'Geometric', note: 'Geometric, wide' },
  { id: 'figtree', label: 'Figtree', family: 'Figtree', group: 'Geometric', note: 'Clean geometric' },
  { id: 'dm-sans', label: 'DM Sans', family: 'DM Sans', group: 'Geometric', note: 'Low-contrast geometric' },
  { id: 'gabarito', label: 'Gabarito', family: 'Gabarito', group: 'Geometric', note: 'Chunky, playful' },
  { id: 'red-hat-display', label: 'Red Hat Display', family: 'Red Hat Display', group: 'Geometric', note: 'Corporate geometric' },
  { id: 'readex-pro', label: 'Readex Pro', family: 'Readex Pro', group: 'Geometric', note: 'Soft, wide' },
  { id: 'geologica', label: 'Geologica', family: 'Geologica', group: 'Geometric', note: 'Sharp, Cyrillic-born' },
  { id: 'inter', label: 'Inter', family: 'Inter', group: 'Grotesque', note: 'Linear / Vercel-era standard' },
  { id: 'inter-tight', label: 'Inter Tight', family: 'Inter Tight', group: 'Grotesque', note: 'Inter, tighter spacing' },
  { id: 'geist-sans', label: 'Geist Sans', family: 'Geist Sans', group: 'Grotesque', note: 'Vercel' },
  { id: 'mona-sans', label: 'Mona Sans', family: 'Mona Sans', group: 'Grotesque', note: 'GitHub interface' },
  { id: 'hubot-sans', label: 'Hubot Sans', family: 'Hubot Sans', group: 'Grotesque', note: 'GitHub display' },
  { id: 'instrument-sans', label: 'Instrument Sans', family: 'Instrument Sans', group: 'Grotesque', note: 'Sharp, editorial' },
  { id: 'onest', label: 'Onest', family: 'Onest', group: 'Grotesque', note: 'Neutral, compact' },
  { id: 'hanken-grotesk', label: 'Hanken Grotesk', family: 'Hanken Grotesk', group: 'Grotesque', note: 'Crisp neo-grotesk' },
  { id: 'schibsted-grotesk', label: 'Schibsted Grotesk', family: 'Schibsted Grotesk', group: 'Grotesque', note: 'Newsroom grotesk' },
  { id: 'host-grotesk', label: 'Host Grotesk', family: 'Host Grotesk', group: 'Grotesque', note: 'Modern grotesk' },
  { id: 'funnel-sans', label: 'Funnel Sans', family: 'Funnel Sans', group: 'Grotesque', note: 'Quirky grotesk' },
  { id: 'albert-sans', label: 'Albert Sans', family: 'Albert Sans', group: 'Grotesque', note: 'Scandinavian grotesk' },
  { id: 'public-sans', label: 'Public Sans', family: 'Public Sans', group: 'Grotesque', note: 'US gov design system' },
  { id: 'work-sans', label: 'Work Sans', family: 'Work Sans', group: 'Grotesque', note: 'Wide, friendly grotesk' },
  { id: 'space-grotesk', label: 'Space Grotesk', family: 'Space Grotesk', group: 'Grotesque', note: 'Techy, quirky' },
  { id: 'bricolage-grotesque', label: 'Bricolage Grotesque', family: 'Bricolage Grotesque', group: 'Grotesque', note: 'Characterful, editorial' },
  { id: 'archivo', label: 'Archivo', family: 'Archivo', group: 'Grotesque', note: 'Sturdy grotesk' },
  { id: 'golos-text', label: 'Golos Text', family: 'Golos Text', group: 'Grotesque', note: 'Clean UI grotesk' },
  { id: 'rethink-sans', label: 'Rethink Sans', family: 'Rethink Sans', group: 'Grotesque', note: 'Modern, open' },
  { id: 'wix-madefor-text', label: 'Wix Madefor Text', family: 'Wix Madefor Text', group: 'Grotesque', note: 'Wix product UI' },
  { id: 'roboto', label: 'Roboto', family: 'Roboto', group: 'Grotesque', note: 'Android / Material' },
  { id: 'source-sans-3', label: 'Source Sans 3', family: 'Source Sans 3', group: 'Humanist', note: 'Adobe UI classic' },
  { id: 'open-sans', label: 'Open Sans', family: 'Open Sans', group: 'Humanist', note: 'Neutral, ubiquitous' },
  { id: 'nunito-sans', label: 'Nunito Sans', family: 'Nunito Sans', group: 'Humanist', note: 'Soft, friendly' },
  { id: 'ibm-plex-sans', label: 'IBM Plex Sans', family: 'IBM Plex Sans', group: 'Humanist', note: 'IBM, engineered' },
  { id: 'rubik', label: 'Rubik', family: 'Rubik', group: 'Humanist', note: 'Rounded corners' },
  { id: 'be-vietnam-pro', label: 'Be Vietnam Pro', family: 'Be Vietnam Pro', group: 'Humanist', note: 'Warm neo-grotesk' },
  { id: 'karla', label: 'Karla', family: 'Karla', group: 'Humanist', note: 'Quirky grotesk' },
  { id: 'mulish', label: 'Mulish', family: 'Mulish', group: 'Humanist', note: 'Minimal, light' },
  { id: 'red-hat-text', label: 'Red Hat Text', family: 'Red Hat Text', group: 'Humanist', note: 'Red Hat UI' },
  { id: 'atkinson-hyperlegible-next', label: 'Atkinson Hyperlegible', family: 'Atkinson Hyperlegible Next', group: 'Humanist', note: 'Max legibility' },
];

export const MONO_FONTS: FontOption[] = [
  { id: 'geistmono', label: 'Geist Mono', family: 'Geist Mono', note: 'Vercel' },
  { id: 'jetbrains', label: 'JetBrains Mono', family: 'JetBrains Mono', note: 'Tall, very legible' },
  { id: 'fira', label: 'Fira Code', family: 'Fira Code', note: 'Classic' },
];

const SANS_FALLBACK = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const MONO_FALLBACK = "ui-monospace, 'Cascadia Mono', Consolas, monospace";
const KEY = 'asr.fontDemo.v2';

export interface FontChoice {
  sans: string;
  mono: string;
}

export const DEFAULT_CHOICE: FontChoice = { sans: 'poppins', mono: 'geistmono' };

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
