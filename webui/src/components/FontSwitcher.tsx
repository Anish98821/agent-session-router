import { useState } from 'react';
import { Type, X } from 'lucide-react';
import {
  MONO_FONTS,
  SANS_FONTS,
  applyFonts,
  loadChoice,
  saveChoice,
  type FontChoice,
  type FontOption,
} from '@/fontDemo';
import { cn } from '@/lib/utils';

/** FONT DEMO — temporary. A strip across the top of the app; each chip is set
 * in its own typeface, and picking one re-renders the whole UI in it. The
 * choice persists per browser. See fontDemo.ts for how to remove this. */
export function FontSwitcher() {
  const [choice, setChoice] = useState<FontChoice>(loadChoice);
  const [hidden, setHidden] = useState(false);

  function pick(next: Partial<FontChoice>) {
    const merged = { ...choice, ...next };
    setChoice(merged);
    applyFonts(merged);
    saveChoice(merged);
  }

  if (hidden) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        className="fixed right-3 bottom-3 z-50 flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-lg hover:text-foreground"
      >
        <Type className="size-3.5" />
        Fonts
      </button>
    );
  }

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border bg-card/60 px-3 py-1.5">
      <span className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <Type className="size-3.5" />
        Font demo
      </span>

      <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-3 overflow-x-auto">
        <Group
          label="Sans"
          options={SANS_FONTS}
          active={choice.sans}
          onPick={(id) => pick({ sans: id })}
        />
        <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
        <Group
          label="Mono"
          options={MONO_FONTS}
          active={choice.mono}
          onPick={(id) => pick({ mono: id })}
        />
      </div>

      <button
        type="button"
        onClick={() => setHidden(true)}
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        aria-label="Hide font demo"
        title="Hide (reopen from the bottom-right corner)"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

function Group({
  label,
  options,
  active,
  onPick,
}: {
  label: string;
  options: FontOption[];
  active: string;
  onPick: (id: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={`${label} typeface`} className="flex shrink-0 items-center gap-1">
      <span className="mr-1 text-[11px] text-muted-foreground">{label}</span>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === active}
          onClick={() => onPick(o.id)}
          title={o.note}
          style={{ fontFamily: `'${o.family}'` }}
          className={cn(
            'shrink-0 rounded-md px-2 py-1 text-[13px] whitespace-nowrap transition-colors',
            o.id === active
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
