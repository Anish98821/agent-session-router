import type { SessionRecord, SessionStatus } from '@/api';
import { StatusDot } from '@/components/StatusDot';
import { ClustersSection } from '@/components/ClustersSection';
import { useFeatures } from '@/lib/features';
import { Page, PageHeader } from '@/components/Page';
import { Skeleton } from '@/components/ui/skeleton';
import { groupByProject, statusTotals } from '@/lib/grouping';

interface Props {
  sessions: SessionRecord[];
  loading: boolean;
  error: string | null;
  /** Jump to a session — selects it and returns to the sessions view. */
  onSelectSession: (id: string) => void;
}

/** The cross-project view: headline counts and clusters. */
export function DashboardPage({
  sessions,
  loading,
  error,
  onSelectSession,
}: Props) {
  const features = useFeatures();
  const totals = statusTotals(sessions);
  const activeTotal = totals.running + totals.starting;
  const activeProjects = groupByProject(sessions).filter((g) => g.activeCount > 0).length;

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
                  : `across ${activeProjects} ${activeProjects === 1 ? 'project' : 'projects'}`}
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

          {features.clusters && (
            <ClustersSection sessions={sessions} onSelectSession={onSelectSession} />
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
