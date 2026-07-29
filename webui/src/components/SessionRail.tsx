import type { SessionRecord } from '@/api';
import { StatusDot } from '@/components/StatusDot';
import { Skeleton } from '@/components/ui/skeleton';
import { basename, truncateMiddle } from '@/lib/paths';
import { cn } from '@/lib/utils';

interface Props {
  sessions: SessionRecord[];
  selectedId: string | null;
  error: string | null;
  loading: boolean;
  filters: { agentType: string; status: string };
  onFiltersChange: (filters: { agentType: string; status: string }) => void;
  onSelect: (id: string) => void;
}

const selectClass =
  'h-7 rounded-md border border-border bg-background px-1.5 text-xs text-muted-foreground ' +
  'focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2';

export function SessionRail({
  sessions,
  selectedId,
  error,
  loading,
  filters,
  onFiltersChange,
  onSelect,
}: Props) {
  const filtered = filters.agentType || filters.status;

  return (
    <>
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
        <span className="label-eyebrow">Sessions</span>
        <span className="text-xs tabular-nums text-muted-foreground">{sessions.length}</span>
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

        <ul>
          {sessions.map((s) => {
            const selected = s.id === selectedId;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onSelect(s.id)}
                  aria-current={selected ? 'true' : undefined}
                  className={cn(
                    'relative w-full border-b border-border px-3 py-2.5 text-left',
                    'hover:bg-accent/60',
                    // Selection is carried by an edge marker and a surface
                    // lift, never by hue — hue belongs to status alone.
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
                    <StatusDot status={s.status} />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {basename(s.workDir)}
                    </span>
                    <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted-foreground">
                      {s.agentType}
                    </span>
                  </div>
                  <div
                    className="mt-1 truncate text-[11px] text-muted-foreground"
                    title={s.workDir}
                  >
                    {truncateMiddle(s.workDir, 38)}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
