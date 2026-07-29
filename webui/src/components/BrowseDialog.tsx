import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, CornerLeftUp, Folder, Home } from 'lucide-react';
import { browse } from '@/api';
import type { BrowseEntry, BrowseResponse } from '@/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

const EMPTY: BrowseResponse = {
  path: '',
  parent: null,
  roots: [],
  separator: '/',
  home: '',
  entries: [],
};

/** Short label for a root chip. Roots used to be drive letters ("C:\") and are
 * now configured project directories, whose absolute paths are far too long to
 * sit in a button — the full path stays in the chip's `title`. */
function rootLabel(root: string, separator: string): string {
  const parts = root.split(separator).filter((p) => p.length);
  return parts.length ? parts[parts.length - 1] : root;
}

/** Rebuild each segment's absolute path by re-joining the prefix, so clicking a
 * crumb jumps straight there instead of pressing Up N times. */
function breadcrumbs(current: string, separator: string): { label: string; path: string }[] {
  if (!current) return [];
  const parts = current.split(separator).filter((p) => p.length);
  const segments: { label: string; path: string }[] = [];
  let prefix = current.startsWith(separator) ? separator : '';
  for (const part of parts) {
    if (!prefix && /^[A-Za-z]:$/.test(part)) {
      // A bare "C:" is drive-*relative* on Windows (it means "cwd on C:"), so
      // the drive crumb has to carry the trailing separator to mean the actual
      // drive root.
      prefix = part + separator;
    } else {
      prefix =
        prefix && !prefix.endsWith(separator) ? `${prefix}${separator}${part}` : `${prefix}${part}`;
    }
    segments.push({ label: part, path: prefix });
  }
  return segments;
}

interface Props {
  open: boolean;
  initialPath: string;
  onCancel: () => void;
  onChoose: (path: string) => void;
}

export function BrowseDialog({ open, initialPath, onCancel, onChoose }: Props) {
  const listRef = useRef<HTMLUListElement>(null);

  const [listing, setListing] = useState<BrowseResponse>(EMPTY);
  const [pathInput, setPathInput] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The error path needs the last *successfully listed* path, but `load` must
  // not depend on `listing` or it would be recreated on every navigation.
  const listedPathRef = useRef('');
  listedPathRef.current = listing.path;

  const load = useCallback(async (targetPath: string | null, hidden: boolean) => {
    setError(null);
    try {
      const result = await browse(targetPath, hidden);
      setListing(result);
      setPathInput(result.path);
      setSelected(null);
      setFilter('');
    } catch (err) {
      // Leave the previous listing on screen so a denied/typo'd path doesn't
      // strand the user on an empty dialog with no way back — and put the path
      // box back to the directory actually being listed, so the two agree.
      setPathInput(listedPathRef.current);
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFilter('');
    setError(null);
    void load(initialPath.trim() || null, showHidden);
    // Only re-run when the dialog opens; navigation inside it is explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return listing.entries;
    return listing.entries.filter((e) => e.name.toLowerCase().includes(needle));
  }, [listing.entries, filter]);

  /** The path "Use this folder" would apply: the highlighted child, else the
   * directory currently being listed. */
  const effectiveSelection = selected ?? listing.path;

  function select(entry: BrowseEntry | string) {
    setSelected(typeof entry === 'string' ? entry : entry.path);
  }

  // Scroll *after* the selection has rendered. Doing it inside select() would
  // query the DOM before React had applied the new class and therefore scroll
  // to the previously selected row. Optional-called because jsdom (used by the
  // tests) does not implement scrollIntoView.
  useEffect(() => {
    if (!selected) return;
    listRef.current
      ?.querySelector<HTMLLIElement>('li.selected')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  /** Move the highlight by `delta` rows, seeding from the top when nothing is
   * highlighted yet so the first arrow-press lands somewhere sensible. */
  function moveSelection(delta: number) {
    if (!visible.length) return;
    const currentIdx = visible.findIndex((e) => e.path === selected);
    const nextIdx =
      currentIdx === -1
        ? delta > 0
          ? 0
          : visible.length - 1
        : Math.min(Math.max(currentIdx + delta, 0), visible.length - 1);
    select(visible[nextIdx]);
  }

  function openSelected() {
    if (selected) void load(selected, showHidden);
  }

  function goUp() {
    if (listing.parent) void load(listing.parent, showHidden);
  }

  function onFilterChange(value: string) {
    setFilter(value);
    // A filtered-out highlight would leave "Use this folder" pointing at a row
    // the user can no longer see, so drop it.
    const needle = value.trim().toLowerCase();
    if (
      selected &&
      !listing.entries.some(
        (e) => e.path === selected && (!needle || e.name.toLowerCase().includes(needle)),
      )
    ) {
      setSelected(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Choose a working directory</DialogTitle>
          <DialogDescription className="font-sans">
            The agent runs with this folder as its working directory.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2.5 sm:h-7 sm:px-2"
            disabled={!listing.parent}
            onClick={goUp}
          >
            <CornerLeftUp className="size-3.5" />
            Up
          </Button>
          {/* Only when home is actually inside the permitted roots — the
              server blanks it otherwise, so this is never a button that 403s. */}
          {listing.home && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 px-2.5 sm:h-7 sm:px-2"
              onClick={() => void load(listing.home, showHidden)}
            >
              <Home className="size-3.5" />
              Home
            </Button>
          )}
          {listing.roots.map((root) => (
            <Button
              key={root}
              type="button"
              variant={listing.path.startsWith(root) ? 'secondary' : 'outline'}
              size="sm"
              // Roots are now configured directories, not one-letter drives, so
              // a full absolute path here blows the dialog out sideways. Label
              // with the last segment and keep the full path in the tooltip.
              className="h-8 max-w-[12rem] truncate px-2.5 text-xs sm:h-7 sm:px-2"
              title={root}
              onClick={() => void load(root, showHidden)}
            >
              {rootLabel(root, listing.separator)}
            </Button>
          ))}
          <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={showHidden}
              onChange={(e) => {
                setShowHidden(e.target.checked);
                void load(listing.path, e.target.checked);
              }}
            />
            Show hidden
          </label>
        </div>

        <div className="flex gap-2">
          <Input
            spellCheck={false}
            autoComplete="off"
            placeholder="Type or paste a path, then press Enter"
            value={pathInput}
            className="h-8 text-xs"
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void load(pathInput.trim() || null, showHidden);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 shrink-0"
            onClick={() => void load(pathInput.trim() || null, showHidden)}
          >
            Go
          </Button>
        </div>

        <nav className="flex flex-wrap items-center gap-0.5 text-xs">
          {breadcrumbs(listing.path, listing.separator).map((seg, i, all) => (
            <span key={seg.path} className="flex items-center gap-0.5">
              <button
                type="button"
                className="rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => void load(seg.path, showHidden)}
              >
                {seg.label}
              </button>
              {i < all.length - 1 && (
                <ChevronRight aria-hidden className="size-3 text-muted-foreground/50" />
              )}
            </span>
          ))}
        </nav>

        <Input
          spellCheck={false}
          autoComplete="off"
          placeholder="Filter folders…"
          value={filter}
          className="h-8 text-xs"
          onChange={(e) => onFilterChange(e.target.value)}
          onKeyDown={(e) => {
            // Let the filter box drive the list without leaving the keyboard.
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              moveSelection(e.key === 'ArrowDown' ? 1 : -1);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              openSelected();
            }
          }}
        />

        <ul
          ref={listRef}
          tabIndex={0}
          className="h-44 overflow-y-auto rounded-md border border-border focus-visible:outline-ring focus-visible:outline-2 sm:h-64"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              moveSelection(e.key === 'ArrowDown' ? 1 : -1);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              openSelected();
            } else if (e.key === 'Backspace') {
              e.preventDefault();
              goUp();
            }
          }}
        >
          {visible.length === 0 && (
            <li className="px-3 py-4 text-center font-sans text-xs text-muted-foreground">
              {listing.entries.length ? 'No folders match the filter' : 'No subfolders here'}
            </li>
          )}
          {/* Keyed by path so React updates class names in place. The legacy
              code had to hand-patch classes here because an innerHTML rebuild
              detached the <li> mid-double-click; keyed reconciliation keeps the
              same element, so click-then-dblclick both land on it. */}
          {visible.map((entry) => (
            <li
              key={entry.path}
              onClick={() => select(entry)}
              onDoubleClick={() => void load(entry.path, showHidden)}
              className={cn(
                'flex cursor-pointer items-center gap-2 px-3 py-2.5 text-xs sm:py-1.5',
                'hover:bg-accent/60',
                entry.path === selected && 'selected bg-accent',
                entry.hidden && 'hidden-entry text-muted-foreground',
              )}
            >
              <Folder aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              {entry.name}
            </li>
          ))}
        </ul>

        <p className="font-sans text-xs text-muted-foreground">
          Click to select · double-click or Enter to open · Backspace goes up
        </p>
        {error && <p className="font-sans text-xs text-signal-error">{error}</p>}

        <div className="truncate rounded-md border border-border bg-card px-2.5 py-1.5 text-xs">
          <span className="text-muted-foreground">Selects: </span>
          <code>{effectiveSelection}</code>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (effectiveSelection) onChoose(effectiveSelection);
            }}
          >
            Use this folder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
