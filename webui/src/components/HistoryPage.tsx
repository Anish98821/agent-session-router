import { useState } from 'react';
import { ChevronRight, Layers, Search, SearchX } from 'lucide-react';
import type { SessionRecord, SessionStatus } from '@/api';
import { AgentIcon } from '@/components/AgentIcon';
import { Empty } from '@/components/Empty';
import { Page, PageHeader } from '@/components/Page';
import { StatusDot } from '@/components/StatusDot';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { partitionByActivity, sessionLabel } from '@/lib/grouping';
import { formatRelative } from '@/lib/paths';
import { cn } from '@/lib/utils';

interface Props {
  sessions: SessionRecord[];
  loading: boolean;
  error: string | null;
  onSelectSession: (id: string) => void;
}

const FILTERS: { label: string; match: (s: SessionStatus) => boolean }[] = [
  { label: 'All', match: () => true },
  { label: 'Running', match: (s) => s === 'running' || s === 'starting' },
  { label: 'Stopped', match: (s) => s === 'stopped' },
  { label: 'Error', match: (s) => s === 'error' },
];

/** Every session, searchable: where the sidebar's "View all" leads. */
export function HistoryPage({ sessions, loading, error, onSelectSession }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(FILTERS[0]);

  const { active, inactive } = partitionByActivity(sessions);
  const q = query.trim().toLowerCase();
  const rows = [...active, ...inactive].filter(
    (s) =>
      filter.match(s.status) &&
      (!q ||
        sessionLabel(s).toLowerCase().includes(q) ||
        s.workDir.toLowerCase().includes(q)),
  );

  return (
    <Page width="wide">
      <PageHeader title="All sessions" />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search sessions"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-8 pl-8 text-sm"
          />
        </div>
        <div role="group" aria-label="Filter by status" className="flex rounded-md border border-border p-0.5">
          {FILTERS.map((f) => (
            <button
              key={f.label}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                'rounded-sm px-2.5 py-1 text-xs max-sm:px-3 max-sm:py-1.5',
                filter === f ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="mb-4 font-sans text-sm text-signal-error">Couldn&rsquo;t load sessions. {error}</p>
      )}

      {loading && sessions.length === 0 ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <Empty
          icon={sessions.length === 0 ? Layers : SearchX}
          title={sessions.length === 0 ? 'No sessions yet' : 'No matches'}
        />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {rows.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                onClick={() => onSelectSession(session.id)}
                title={session.workDir}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
              >
                <StatusDot status={session.status} />
                <span className="min-w-0 flex-1 truncate text-sm">{sessionLabel(session)}</span>
                <span className="hidden shrink-0 text-xs capitalize text-muted-foreground sm:block">
                  {session.status}
                </span>
                <AgentIcon agentType={session.agentType} className="size-3.5 shrink-0" />
                <span className="w-16 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                  {formatRelative(session.createdAt)}
                </span>
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
