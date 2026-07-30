import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import type { SessionRecord } from '@/api';
import { StatusDot } from '@/components/StatusDot';
import { Skeleton } from '@/components/ui/skeleton';
import { groupByProject, sessionLabel } from '@/lib/grouping';
import { formatRelative } from '@/lib/paths';
import { cn } from '@/lib/utils';

interface Props {
  sessions: SessionRecord[];
  selectedId: string | null;
  error: string | null;
  loading: boolean;
  filters: { agentType: string; status: string };
  onFiltersChange: (filters: { agentType: string; status: string }) => void;
  onSelect: (id: string) => void;
  /** Spawn a session already pointed at this project. */
  onNewSessionIn: (projectRoot: string) => void;
}

const selectClass =
  'h-7 rounded-md border border-border bg-background px-1.5 text-xs text-muted-foreground ' +
  'focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2';

const COLLAPSED_KEY = 'asr.collapsedProjects';

/** Collapsed groups persist across reloads — a project you have folded away
 * should stay folded, otherwise it silently unfolds itself and the control
 * feels broken. */
function useCollapsedProjects() {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_KEY);
      return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set<string>();
    }
  });

  function write(next: Set<string>) {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      // Private mode / storage disabled: collapsing still works for this
      // page view, it just doesn't persist. Not worth surfacing.
    }
  }

  function toggle(root: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(root)) next.delete(root);
      else next.add(root);
      write(next);
      return next;
    });
  }

  function expand(root: string) {
    setCollapsed((prev) => {
      if (!prev.has(root)) return prev; // no state change, no re-render
      const next = new Set(prev);
      next.delete(root);
      write(next);
      return next;
    });
  }

  return { collapsed, toggle, expand };
}

export function SessionRail({
  sessions,
  selectedId,
  error,
  loading,
  filters,
  onFiltersChange,
  onSelect,
  onNewSessionIn,
}: Props) {
  const filtered = filters.agentType || filters.status;
  const groups = groupByProject(sessions);
  const { collapsed, toggle, expand } = useCollapsedProjects();
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  // A session selected from elsewhere (the command palette, a fresh create)
  // may sit inside a folded group or below the fold. Reveal it.
  const selectedRoot = selectedId
    ? groups.find((g) => g.sessions.some((s) => s.id === selectedId))?.root
    : undefined;

  useEffect(() => {
    if (selectedRoot) expand(selectedRoot);
    // In an effect, not the click handler: querying inline runs before React
    // has applied the new selection, so it scrolls to the *previous* row —
    // the same trap documented for the directory picker.
    selectedRef.current?.scrollIntoView?.({ block: 'nearest' });
    // `expand` is stable enough for this purpose and including it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selectedRoot]);

  return (
    <>
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
        <span className="label-eyebrow">Sessions</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {groups.length > 1 ? `${groups.length} projects · ${sessions.length}` : sessions.length}
        </span>
      </div>

      <div className="flex shrink-0 gap-1.5 border-b border-border px-3 py-2">
        <select
          aria-label="Filter by agent"
          className={cn(selectClass, 'flex-1')}
          value={filters.agentType}
          onChange={(e) => onFiltersChange({ ...filters, agentType: e.target.value })}
        >
          <option value="">All agents</option>
          <option value="claude">claude</option>
          <option value="codex">codex</option>
        </select>
        <select
          aria-label="Filter by status"
          className={cn(selectClass, 'flex-1')}
          value={filters.status}
          onChange={(e) => onFiltersChange({ ...filters, status: e.target.value })}
        >
          <option value="">All statuses</option>
          <option value="starting">starting</option>
          <option value="running">running</option>
          <option value="stopped">stopped</option>
          <option value="error">error</option>
        </select>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && (
          <p className="px-3 py-4 font-sans text-sm text-signal-error">
            Couldn&rsquo;t load sessions. {error}
          </p>
        )}

        {!error && loading && sessions.length === 0 && (
          <div className="space-y-2 p-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        )}

        {!error && !loading && sessions.length === 0 && (
          <p className="px-3 py-4 font-sans text-sm leading-relaxed text-muted-foreground">
            {filtered
              ? 'No sessions match these filters.'
              : 'No sessions yet. Create one to point the router at a project folder.'}
          </p>
        )}

        {groups.map((group) => {
          const isCollapsed = collapsed.has(group.root);
          return (
            <section key={group.root}>
              {/* Sticky, so the project you are scrolled inside stays named.
                  Two sibling buttons rather than one nested in the other: a
                  <button> inside a <button> is invalid HTML and browsers
                  resolve it unpredictably. */}
              <div className="sticky top-0 z-10 flex items-center gap-1 border-b border-border bg-background pr-1">
                <button
                  type="button"
                  onClick={() => toggle(group.root)}
                  aria-expanded={!isCollapsed}
                  // Named explicitly so a screen reader announces the project
                  // rather than "router 1/2", and so the control is
                  // unambiguous from the row titles below it.
                  aria-label={`${group.name} project`}
                  title={group.root}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-1.5 py-2 pl-2 text-left hover:bg-accent/40',
                    // Taller tap target on a phone: the rail is a drawer there
                    // and these are the smallest controls in it.
                    'max-sm:py-3',
                  )}
                >
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      'size-3 shrink-0 text-muted-foreground transition-transform',
                      !isCollapsed && 'rotate-90',
                    )}
                  />
                  <span className="label-eyebrow min-w-0 flex-1 truncate">{group.name}</span>
                  {/* running/total, so a folded project still reports whether
                      anything is alive inside it. */}
                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                    {group.runningCount > 0
                      ? `${group.runningCount}/${group.sessions.length}`
                      : group.sessions.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNewSessionIn(group.root)}
                  aria-label={`New session in ${group.name}`}
                  title={`New session in ${group.name}`}
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-md',
                    'text-muted-foreground hover:bg-accent hover:text-foreground',
                    'max-sm:size-9',
                  )}
                >
                  <Plus className="size-3.5" />
                </button>
              </div>

              {!isCollapsed && (
                <ul>
                  {group.sessions.map((s) => {
                    const selected = s.id === selectedId;
                    return (
                      <li key={s.id}>
                        <button
                          ref={selected ? selectedRef : undefined}
                          type="button"
                          onClick={() => onSelect(s.id)}
                          aria-current={selected ? 'true' : undefined}
                          className={cn(
                            'relative w-full border-b border-border px-3 py-2.5 text-left',
                            'hover:bg-accent/60',
                            // Selection is carried by an edge marker and a
                            // surface lift, never by hue — hue belongs to
                            // status alone.
                            selected && 'bg-accent',
                          )}
                        >
                          {selected && (
                            <span
                              aria-hidden
                              className="absolute inset-y-0 left-0 w-0.5 bg-foreground"
                            />
                          )}
                          <div className="flex items-center gap-2">
                            {/* Not the folder name: inside a group that is the
                                project's own name, so every row would read
                                identically — the exact problem grouping was
                                meant to solve. */}
                            <span
                              className="min-w-0 flex-1 truncate text-sm font-medium"
                              title={s.workDir}
                            >
                              {sessionLabel(s)}
                            </span>
                            <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted-foreground">
                              {s.agentType}
                            </span>
                          </div>
                          {/* The dot carries its own visible label here rather
                              than the sr-only one, so status is announced once
                              and read in words as well as colour. Age is what
                              separates two sibling sessions at a glance. */}
                          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <StatusDot status={s.status} showLabel />
                            <span aria-hidden>·</span>
                            <span className="truncate">{formatRelative(s.createdAt)}</span>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
