import { useState } from 'react';
import type { SessionRecord, SessionStatus } from '@/api';
import { AgentIcon } from '@/components/AgentIcon';
import { StatusDot } from '@/components/StatusDot';
import type { SelectedProject } from '@/components/ProjectSwitcher';
import { Empty } from '@/components/Empty';
import { ClustersSection } from '@/components/ClustersSection';
import { Layers, Moon, SearchX } from 'lucide-react';
import { Page, PageHeader } from '@/components/Page';
import { Skeleton } from '@/components/ui/skeleton';
import { groupByProject, isActive, sessionLabel, statusTotals } from '@/lib/grouping';
import { formatRelative, truncateMiddle } from '@/lib/paths';
import { statusMeta } from '@/lib/status';
import { cn } from '@/lib/utils';

interface Props {
  sessions: SessionRecord[];
  loading: boolean;
  error: string | null;
  /** Jump to a session — selects it and returns to the sessions view. */
  onSelectSession: (id: string) => void;
  /** Scope the rail to a project and return to the sessions view. */
  onSelectProject: (root: SelectedProject) => void;
  onNewSessionIn: (projectRoot: string) => void;
}

/**
 * The cross-project view: what is alive right now, everywhere.
 *
 * **Why a railway and not a chart.** Nothing here is a magnitude. The question
 * is "what exists, where, and in what state" — identity and status, which a bar
 * chart would answer worse than a diagram of the things themselves. So each
 * project is drawn as a line and each session as a station on it: the shape
 * carries the grouping, and the only ink that varies is status.
 *
 * **The one rule still holds.** Projects are NOT colour-coded — a per-project
 * hue is exactly the categorical palette this design system refuses, and it
 * would put saturated colour on something other than session state. Lines are
 * told apart by their plate and their position, never their colour. The track
 * is chrome; the stations carry the signal.
 */
export function DashboardPage({
  sessions,
  loading,
  error,
  onSelectSession,
  onSelectProject,
  onNewSessionIn,
}: Props) {
  const [activeOnly, setActiveOnly] = useState(true);

  const totals = statusTotals(sessions);
  const activeTotal = totals.running + totals.starting;
  const allGroups = groupByProject(sessions);

  // Filter the sessions *inside* each line, then drop lines left empty — a
  // project rendered as a track with no stations on it is a row that says
  // nothing and still costs a screenful on a phone.
  const lines = allGroups
    .map((group) => ({
      ...group,
      shown: activeOnly ? group.sessions.filter(isActive) : group.sessions,
    }))
    .filter((group) => group.shown.length > 0);

  return (
    <Page width="wide">
      <PageHeader title="Dashboard" />

      {error && (
        <p className="mb-6 font-sans text-sm text-signal-error">
          Couldn&rsquo;t load sessions. {error}
        </p>
      )}

      {loading && sessions.length === 0 ? (
        <div className="space-y-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <>
          <section className="mb-6 space-y-3">
            {/* The hero figure — exactly one per view. "Active" rather than
                "running" because a session mid-spawn is holding a workDir and a
                port, and the failure mode this router is most prone to is one
                that never finishes starting.

                On its own row rather than inside the tile grid: five items in a
                four-column grid leaves a half-empty second row, and the hero is
                the one number this view is built around. */}
            <div className="rounded-lg border border-border bg-card p-4">
              <p className="label-eyebrow">Active sessions</p>
              <p className="figure-display mt-1 text-5xl font-semibold leading-none">
                {activeTotal}
              </p>
              {/* Deliberately not the same sentence as the empty state below.
                  The two would sit on screen together and read as the app
                  saying the same thing twice, which is how a reader learns to
                  skip both. */}
              <p className="mt-2 font-sans text-xs text-muted-foreground">
                {activeTotal === 0
                  ? 'Nothing active.'
                  : `across ${lines.length} ${lines.length === 1 ? 'project' : 'projects'}`}
              </p>
            </div>

            {/* Running, starting, error — deliberately NOT stopped. Stopped is
                the resting state of every session that ever existed, so as a
                headline number it only ever grows and says nothing; it lives in
                the archive, which is a list you go to rather than a figure that
                follows you around. */}
            <div className="grid grid-cols-3 gap-3">
              {(['running', 'starting', 'error'] as SessionStatus[]).map((status) => (
                <StatusTile key={status} status={status} count={totals[status]} />
              ))}
            </div>
          </section>

          <ClustersSection sessions={sessions} onSelectSession={onSelectSession} />

          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="label-eyebrow">Lines</h2>
            {/* A segmented pair rather than a checkbox: both states are named,
                so the view never reads as a filtered list you forgot you
                filtered. */}
            <div
              role="group"
              aria-label="Which sessions to show"
              className="flex rounded-md border border-border p-0.5"
            >
              {[
                { label: 'Active', value: true },
                { label: 'All', value: false },
              ].map((option) => (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={activeOnly === option.value}
                  onClick={() => setActiveOnly(option.value)}
                  className={cn(
                    'rounded-sm px-2.5 py-1 text-xs',
                    // 24px is a comfortable mouse target and a poor thumb one;
                    // this is the only control on the dashboard you are meant
                    // to toggle repeatedly.
                    'max-sm:px-3 max-sm:py-2',
                    activeOnly === option.value
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {lines.length === 0 ? (
            <Empty
              icon={sessions.length === 0 ? Layers : activeOnly ? Moon : SearchX}
              title={
                sessions.length === 0
                  ? 'No sessions yet'
                  : activeOnly
                    ? 'Nothing running'
                    : 'No matches'
              }
            />
          ) : (
            <ul className="space-y-3">
              {lines.map((line) => (
                <li key={line.root} className="rounded-lg border border-border bg-card">
                  <div className="flex items-center gap-2 border-b border-border px-3 py-2">
                    {/* The line plate. A left edge marker in foreground ink,
                        not a hue — lines are told apart by name and position,
                        never by colour. */}
                    <button
                      type="button"
                      onClick={() => onSelectProject(line.root)}
                      title={line.root}
                      aria-label={`Show ${line.name} in the rail`}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span aria-hidden className="h-4 w-0.5 shrink-0 rounded-full bg-foreground" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{line.name}</span>
                        <span className="block truncate font-sans text-[10px] text-muted-foreground">
                          {truncateMiddle(line.root, 52)}
                        </span>
                      </span>
                    </button>
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {line.activeCount > 0 ? `${line.activeCount} active · ` : ''}
                      {line.sessions.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => onNewSessionIn(line.root)}
                      aria-label={`New session in ${line.name}`}
                      title={`New session in ${line.name}`}
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-md text-lg leading-none',
                        'text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-9',
                      )}
                    >
                      <span aria-hidden>＋</span>
                    </button>
                  </div>

                  {/* The track scrolls inside its own container. A long line
                      must never make the PAGE scroll sideways — that is the
                      320px check this codebase keeps re-running. */}
                  <div className="overflow-x-auto p-3">
                    <ol className="flex items-stretch">
                      {/* Line origin: what makes the row read as a route rather
                          than a row of cards. */}
                      <li aria-hidden className="flex shrink-0 items-center">
                        <span className="size-2 rounded-full bg-border" />
                        <span className="h-0.5 w-4 bg-border" />
                      </li>
                      {line.shown.map((session, index) => (
                        <li key={session.id} className="flex shrink-0 items-stretch">
                          {index > 0 && (
                            <span aria-hidden className="h-0.5 w-6 self-center bg-border sm:w-10" />
                          )}
                          <Station
                            session={session}
                            onSelect={() => onSelectSession(session.id)}
                          />
                        </li>
                      ))}
                    </ol>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Page>
  );
}

/** One count, one status. The dot and the word travel together — this is the
 * one interface where colour is meaning, so it is never the only channel. */
function StatusTile({ status, count }: { status: SessionStatus; count: number }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      {/* `showLabel`, rather than a bare dot plus our own copy of the word:
          the dot carries an sr-only name when the label is suppressed, so
          writing the label again beside it made a screen reader announce the
          status twice. */}
      <StatusDot status={status} showLabel />
      <p className="figure-display mt-1 text-2xl font-semibold leading-none">{count}</p>
    </div>
  );
}

/** A station on the line: one session, as a rounded rectangle you can click
 * through to. Fixed width so stations align down the page across lines and the
 * track reads as a track rather than a ragged row. */
function Station({ session, onSelect }: { session: SessionRecord; onSelect: () => void }) {
  const meta = statusMeta(session.status);
  return (
    <button
      type="button"
      onClick={onSelect}
      title={session.workDir}
      className={cn(
        'flex w-40 shrink-0 flex-col gap-1 rounded-md border border-border bg-background p-2.5 text-left',
        'hover:border-foreground/30 hover:bg-accent/60',
        // The status edge — `edge`, not `border`, so only the left rule is
        // tinted. A 2px rule rather than a tinted surface or a full outline:
        // the other three sides stay chrome, so a line full of errored
        // stations doesn't become a wall of rose, and the signal still reads at
        // arm's length.
        'border-l-2',
        meta.edge,
      )}
    >
      <span className="truncate text-sm font-medium">{sessionLabel(session)}</span>
      <StatusDot status={session.status} showLabel />
      <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
        <AgentIcon agentType={session.agentType} className="size-3" />
        <span className="truncate">{formatRelative(session.createdAt)}</span>
      </span>
    </button>
  );
}
