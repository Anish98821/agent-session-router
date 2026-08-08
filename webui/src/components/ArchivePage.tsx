import { useState } from 'react';
import { Archive as ArchiveIcon, Search } from 'lucide-react';
import type { SessionRecord } from '@/api';
import { StatusDot } from '@/components/StatusDot';
import type { SelectedProject } from '@/components/ProjectSwitcher';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { groupByProject, partitionByActivity, sessionLabel } from '@/lib/grouping';
import { basename, formatAbsolute, formatRelative, truncateMiddle } from '@/lib/paths';
import { statusMeta } from '@/lib/status';
import { cn } from '@/lib/utils';

interface Props {
  sessions: SessionRecord[];
  loading: boolean;
  error: string | null;
  onSelectSession: (id: string) => void;
  onSelectProject: (root: SelectedProject) => void;
}

/**
 * Every finished session, which the rail deliberately stops listing after the
 * newest few.
 *
 * This is a **view, not a state**: nothing is "archived" by an action and there
 * is no archived flag on the record. A session is here exactly when it is not
 * running or starting, which means the page can never disagree with the rail
 * about what it contains, and a resumed session leaves on its own.
 *
 * Grouped by project and ordered by `createdAt` like everything else, so rows
 * do not move under the cursor when the 3s poll lands.
 */
export function ArchivePage({
  sessions,
  loading,
  error,
  onSelectSession,
  onSelectProject,
}: Props) {
  const [query, setQuery] = useState('');

  const { inactive } = partitionByActivity(sessions);
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? inactive.filter((session) =>
        [
          session.name ?? '',
          sessionLabel(session),
          session.workDir,
          basename(session.projectRoot || session.workDir),
          session.id,
          session.agentType,
        ]
          .join(' ')
          .toLowerCase()
          .includes(needle),
      )
    : inactive;
  const groups = groupByProject(matches);

  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-6">
      <header className="mb-5">
        <h1 className="label-eyebrow">Archive</h1>
        <p className="mt-1 font-sans text-sm leading-relaxed text-muted-foreground">
          Sessions that are stopped or errored. Nothing is filed here by hand — a session appears
          the moment it stops running, and leaves again if you resume it.
        </p>
      </header>

      {error && (
        <p className="mb-6 font-sans text-sm text-signal-error">
          Couldn&rsquo;t load sessions. {error}
        </p>
      )}

      {loading && sessions.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : inactive.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-8 text-center font-sans text-sm leading-relaxed text-muted-foreground">
          Nothing here yet. Sessions arrive when they stop.
        </p>
      ) : (
        <>
          <div className="relative mb-4">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by name, folder or id…"
              aria-label="Filter archived sessions"
              className="h-9 pl-8"
            />
          </div>

          {matches.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-8 text-center font-sans text-sm text-muted-foreground">
              Nothing matches “{query}”.
            </p>
          ) : (
            <ul className="space-y-5">
              {groups.map((group) => (
                <li key={group.root}>
                  <div className="mb-1.5 flex items-baseline gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectProject(group.root)}
                      title={group.root}
                      aria-label={`Show ${group.name} in the rail`}
                      className="min-w-0 text-left"
                    >
                      <span className="label-eyebrow hover:text-foreground">{group.name}</span>
                    </button>
                    <span className="truncate font-sans text-[10px] text-muted-foreground">
                      {truncateMiddle(group.root, 46)}
                    </span>
                    <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {group.sessions.length}
                    </span>
                  </div>

                  <ul className="overflow-hidden rounded-lg border border-border">
                    {group.sessions.map((session, index) => {
                      const meta = statusMeta(session.status);
                      return (
                        <li key={session.id}>
                          <button
                            type="button"
                            onClick={() => onSelectSession(session.id)}
                            title={session.workDir}
                            className={cn(
                              'flex w-full items-center gap-3 bg-card px-3 py-2.5 text-left',
                              'hover:bg-accent/60',
                              index > 0 && 'border-t border-border',
                              // Same signal edge as the dashboard's stations:
                              // only the left rule is tinted, so a page of
                              // errored rows does not become a wall of rose.
                              'border-l-2',
                              meta.edge,
                            )}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {sessionLabel(session)}
                              </span>
                              <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <StatusDot status={session.status} showLabel />
                                <span aria-hidden>·</span>
                                <span className="truncate">{session.agentType}</span>
                              </span>
                            </span>
                            <span
                              className="shrink-0 text-right text-[10px] text-muted-foreground"
                              title={formatAbsolute(session.createdAt)}
                            >
                              {formatRelative(session.createdAt)}
                            </span>
                          </button>
                          {/* The reason it is here, when there is one. An
                              errored session with its message hidden behind a
                              click is the main thing this page is for. */}
                          {session.lastError && (
                            <p className="border-t border-border bg-card px-3 py-1.5 font-sans text-[11px] leading-relaxed text-muted-foreground">
                              {session.lastError}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}

          <p className="mt-6 flex items-center gap-2 font-sans text-xs text-muted-foreground">
            <ArchiveIcon aria-hidden className="size-3.5" />
            {inactive.length} finished {inactive.length === 1 ? 'session' : 'sessions'}
            {needle && ` · ${matches.length} shown`}
          </p>
        </>
      )}
    </div>
  );
}
