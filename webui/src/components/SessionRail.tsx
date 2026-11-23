import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Layers, Plus, SearchX } from 'lucide-react';
import type { SessionRecord } from '@/api';
import { Empty } from '@/components/Empty';
import { AgentIcon } from '@/components/AgentIcon';
import { StatusDot } from '@/components/StatusDot';
import { ALL_PROJECTS, ProjectSwitcher, type SelectedProject } from '@/components/ProjectSwitcher';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  RECENT_INACTIVE_LIMIT,
  groupByProject,
  isActive,
  partitionByActivity,
  sessionLabel,
} from '@/lib/grouping';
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
  /** Which project the rail is scoped to; `null` shows every project grouped. */
  selectedProject: SelectedProject;
  onSelectProject: (root: SelectedProject) => void;
}

const ALL = 'all';

const COLLAPSED_KEY = 'asr.collapsedProjects';

/** Collapsed groups persist across reloads — a project you have folded away
 * should stay folded, otherwise it silently unfolds itself and the control
 * feels broken. Only consulted in the all-projects view; scoping to a single
 * project renders it flat, with nothing to fold. */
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
  selectedProject,
  onSelectProject,
}: Props) {
  const filtered = filters.agentType || filters.status;
  const groups = groupByProject(sessions);
  const { collapsed, toggle, expand } = useCollapsedProjects();
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const [showAllStopped, setShowAllStopped] = useState(false);

  // Scoping to one project renders its sessions FLAT. Inside a single project
  // the group header would repeat what the switcher above it already says, and
  // a collapse control whose only group is the one you explicitly asked for is
  // a control that can only hide what you came to see.
  // Falsy spellings all mean "all projects" — same normalisation as the
  // switcher, so an unset prop can never read as a scope that matches nothing.
  const scope: SelectedProject = selectedProject || ALL_PROJECTS;
  const scopedGroups =
    scope === ALL_PROJECTS ? groups : groups.filter((group) => group.root === scope);
  const scopedSessions = scopedGroups.flatMap((group) => group.sessions);
  const flat = scope !== ALL_PROJECTS;

  // Finished sessions accumulate forever while running ones do not, so left
  // inline they eventually bury the sessions you came to look at. The rail
  // keeps the running work plus the newest few finished ones; the rest are one
  // click away, inline.
  //
  // The exception is a status filter naming a finished status: the operator has
  // explicitly asked to see stopped or errored sessions, and capping what they
  // just asked for at three would be the interface arguing with them.
  const showingFinishedDeliberately = filters.status === 'stopped' || filters.status === 'error';
  const { active, inactive } = partitionByActivity(scopedSessions);
  const recentInactive = showingFinishedDeliberately
    ? []
    : showAllStopped
      ? inactive
      : inactive.slice(0, RECENT_INACTIVE_LIMIT);
  const hiddenCount = showingFinishedDeliberately
    ? 0
    : inactive.length - Math.min(inactive.length, RECENT_INACTIVE_LIMIT);

  // In the grouped view the sections carry only live sessions, and a project
  // with none drops out entirely rather than rendering as an empty header —
  // it is still reachable from the switcher and the Recently stopped list.
  //
  // `total` is carried alongside deliberately: the header reads "live/total",
  // and after filtering `sessions.length` is the live count, so using it for
  // both would make every project report n/n and the ratio would stop meaning
  // anything.
  const inlineGroups = (
    showingFinishedDeliberately
      ? scopedGroups.map((group) => ({ ...group, total: group.sessions.length }))
      : scopedGroups.map((group) => ({
          ...group,
          total: group.sessions.length,
          sessions: group.sessions.filter(isActive),
        }))
  ).filter((group) => group.sessions.length > 0);
  const inlineFlat = showingFinishedDeliberately ? scopedSessions : active;
  // Said whenever nothing is live but finished sessions are listed below. The
  // rail would otherwise open on a list of stopped rows and leave "is anything
  // actually running?" to be inferred from four status labels.
  const nothingLive =
    !showingFinishedDeliberately && active.length === 0 && scopedSessions.length > 0;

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

  function renderRow(session: SessionRecord) {
    const selected = session.id === selectedId;
    return (
      <li key={session.id}>
        <button
          ref={selected ? selectedRef : undefined}
          type="button"
          onClick={() => onSelect(session.id)}
          aria-current={selected ? 'true' : undefined}
          className={cn(
            'relative w-full border-b border-border px-3 py-2.5 text-left',
            'hover:bg-accent/60',
            // Selection is carried by an edge marker and a surface lift, never
            // by hue — hue belongs to status alone.
            selected && 'bg-accent',
          )}
        >
          {selected && (
            <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-foreground" />
          )}
          <div className="flex items-center gap-2">
            {/* Not the folder name: inside a project that is the project's own
                name, so every row would read identically — the exact problem
                grouping was meant to solve. */}
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={session.workDir}>
              {sessionLabel(session)}
            </span>
            <AgentIcon agentType={session.agentType} />
          </div>
          {/* The dot carries its own visible label here rather than the sr-only
              one, so status is announced once and read in words as well as
              colour. Age is what separates two sibling sessions at a glance. */}
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <StatusDot status={session.status} showLabel />
            <span aria-hidden>·</span>
            <span className="truncate">{formatRelative(session.createdAt)}</span>
          </div>
        </button>
      </li>
    );
  }

  return (
    <>
      {/* No "Sessions" heading here any more — the sidebar's nav says it one
          row above, and repeating it spent a whole row of a 320px drawer. */}
      <ProjectSwitcher
        projects={groups}
        selected={scope}
        onSelect={onSelectProject}
        totalSessions={sessions.length}
        trailing={
          // Scoped to a project, "+" means "new session in THIS project" and
          // needs no further target. Under All projects there is no one
          // project to aim at, so the control belongs to the group headers
          // below instead of pretending to a default.
          flat && scopedGroups[0] ? (
            <button
              type="button"
              onClick={() => onNewSessionIn(scopedGroups[0].root)}
              aria-label={`New session in ${scopedGroups[0].name}`}
              title={`New session in ${scopedGroups[0].name}`}
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-md',
                'text-muted-foreground hover:bg-accent hover:text-foreground',
                'max-sm:size-9',
              )}
            >
              <Plus className="size-3.5" />
            </button>
          ) : undefined
        }
      />

      <div className="flex shrink-0 gap-1.5 border-b border-border px-3 py-2">
        <Select
          value={filters.agentType || ALL}
          onValueChange={(v) => onFiltersChange({ ...filters, agentType: v === ALL ? '' : v })}
        >
          <SelectTrigger size="sm" aria-label="Filter by agent" className="h-7 min-w-0 flex-1 px-2 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={ALL}>All agents</SelectItem>
            <SelectItem value="claude">Claude Code</SelectItem>
            <SelectItem value="codex">Codex</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={filters.status || ALL}
          onValueChange={(v) => onFiltersChange({ ...filters, status: v === ALL ? '' : v })}
        >
          <SelectTrigger size="sm" aria-label="Filter by status" className="h-7 min-w-0 flex-1 px-2 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={ALL}>All statuses</SelectItem>
            {(['running', 'starting', 'stopped', 'error'] as const).map((s) => (
              <SelectItem key={s} value={s}>
                <StatusDot status={s} />
                <span className="capitalize">{s}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
          <Empty compact icon={filtered ? SearchX : Layers} title={filtered ? 'No matches' : 'No sessions yet'} />
        )}

        {!error && !loading && nothingLive && (
          <p className="px-3 pb-1 pt-4 text-xs text-muted-foreground">Nothing running</p>
        )}

        {/* Scoped to a project that has nothing left in it after filtering.
            Distinct from the message above, which is about having no sessions
            at all — being told "no sessions yet" while the switcher reports
            twelve of them reads as a bug. */}
        {!error && !loading && sessions.length > 0 && scopedSessions.length === 0 && (
          <p className="px-3 py-4 font-sans text-sm leading-relaxed text-muted-foreground">
            {filtered ? 'No matches here.' : 'Nothing here.'}{' '}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={() => onSelectProject(ALL_PROJECTS)}
            >
              Show all projects
            </button>
          </p>
        )}

        {flat && <ul>{inlineFlat.map(renderRow)}</ul>}

        {!flat &&
          inlineGroups.map((group) => {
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
                        ? `${group.runningCount}/${group.total}`
                        : group.total}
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

                {!isCollapsed && <ul>{group.sessions.map(renderRow)}</ul>}
              </section>
            );
          })}

        {/* The one separator between live work and finished work. Past the
            newest few, the rest expand in place. */}
        {recentInactive.length > 0 && (
          <section>
            <div className="flex items-center gap-2 border-b border-border px-3 py-2 pt-3">
              <span className="label-eyebrow">Recently stopped</span>
              <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
                {inactive.length}
              </span>
            </div>
            <ul>{recentInactive.map(renderRow)}</ul>
          </section>
        )}

        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setShowAllStopped((v) => !v)}
            aria-expanded={showAllStopped}
            className={cn(
              'flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs',
              'text-muted-foreground hover:bg-accent/50 hover:text-foreground max-sm:py-3',
            )}
          >
            <ChevronDown
              aria-hidden
              className={cn('size-3.5 shrink-0 transition-transform', showAllStopped && 'rotate-180')}
            />
            <span className="truncate">{showAllStopped ? 'Show less' : `Show ${hiddenCount} more`}</span>
          </button>
        )}
      </div>
    </>
  );
}
