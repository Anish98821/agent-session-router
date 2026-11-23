import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Search, Type, X } from 'lucide-react';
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

/** FONT DEMO — temporary. A strip across the top of the app: step through the
 * sans faces with ‹ › (or the [ and ] keys), or open the full grouped list,
 * where every name is set in its own face. Picking re-renders the whole UI
 * and persists per browser. See fontDemo.ts for how to remove this. */
export function FontSwitcher() {
  const [choice, setChoice] = useState<FontChoice>(loadChoice);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);

  const index = Math.max(
    0,
    SANS_FONTS.findIndex((f) => f.id === choice.sans),
  );
  const current = SANS_FONTS[index];

  function pick(next: Partial<FontChoice>) {
    setChoice((prev) => {
      const merged = { ...prev, ...next };
      applyFonts(merged);
      saveChoice(merged);
      return merged;
    });
  }

  function step(delta: number) {
    const i = (index + delta + SANS_FONTS.length) % SANS_FONTS.length;
    pick({ sans: SANS_FONTS[i].id });
  }

  // [ and ] step through the sans list, unless the user is typing somewhere —
  // including the terminal, whose hidden textarea is an ordinary input target.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== '[' && e.key !== ']') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      step(e.key === ']' ? 1 : -1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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
    <div className="relative z-40 shrink-0 border-b border-border bg-card/60">
      <div className="flex items-center gap-3 px-3 py-1.5">
        <span className="hidden shrink-0 items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase sm:flex">
          <Type className="size-3.5" />
          Font demo
        </span>

        <div className="flex min-w-0 items-center gap-1">
          <IconButton label="Previous font  [" onClick={() => step(-1)}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 hover:bg-accent"
          >
            <span className="truncate text-sm" style={{ fontFamily: `'${current.family}'` }}>
              {current.label}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {index + 1}/{SANS_FONTS.length}
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          <IconButton label="Next font  ]" onClick={() => step(1)}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>

        <span className="hidden min-w-0 truncate text-xs text-muted-foreground lg:block">
          {current.group} · {current.note}
        </span>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <span className="mr-1 hidden text-[11px] text-muted-foreground md:inline">Mono</span>
          {MONO_FONTS.map((o) => (
            <Chip
              key={o.id}
              option={o}
              active={o.id === choice.mono}
              onPick={() => pick({ mono: o.id })}
            />
          ))}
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

      {open && (
        <FontPanel
          active={choice.sans}
          onPick={(id) => pick({ sans: id })}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function FontPanel({
  active,
  onPick,
  onClose,
}: {
  active: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      const bar = ref.current?.parentElement;
      if (bar && !bar.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, FontOption[]>();
    for (const f of SANS_FONTS) {
      if (q && !`${f.label} ${f.note} ${f.group}`.toLowerCase().includes(q)) continue;
      const g = f.group ?? 'Other';
      map.set(g, [...(map.get(g) ?? []), f]);
    }
    return [...map.entries()];
  }, [query]);

  return (
    <div
      ref={ref}
      className="absolute inset-x-0 top-full max-h-[70vh] overflow-y-auto border-b border-border bg-popover shadow-2xl"
    >
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-popover px-4 py-2">
        <Search className="size-3.5 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter fonts…"
          className="h-7 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <span className="text-[11px] text-muted-foreground">Esc to close</span>
      </div>

      <div className="space-y-5 px-4 py-4">
        {groups.map(([group, fonts]) => (
          <section key={group}>
            <h3 className="label-eyebrow mb-2">{group}</h3>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {fonts.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onPick(f.id)}
                  className={cn(
                    'rounded-md border px-3 py-2 text-left transition-colors',
                    f.id === active
                      ? 'border-foreground/60 bg-accent'
                      : 'border-border hover:border-foreground/30 hover:bg-accent/50',
                  )}
                >
                  <span
                    className="block truncate text-[15px] font-medium"
                    style={{ fontFamily: `'${f.family}'` }}
                  >
                    {f.label}
                  </span>
                  <span
                    className="mt-0.5 block truncate text-xs text-muted-foreground"
                    style={{ fontFamily: `'${f.family}'` }}
                  >
                    Running · 3 sessions · {f.note}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 && (
          <p className="text-sm text-muted-foreground">No font matches “{query}”.</p>
        )}
      </div>
    </div>
  );
}

function Chip({
  option,
  active,
  onPick,
}: {
  option: FontOption;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onPick}
      title={option.note}
      style={{ fontFamily: `'${option.family}'` }}
      className={cn(
        'shrink-0 rounded-md px-2 py-1 text-[12px] whitespace-nowrap transition-colors',
        active
          ? 'bg-primary text-primary-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      {option.label}
    </button>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  );
}
