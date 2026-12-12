import { useEffect, useRef, useState } from 'react';
import { ChevronRight, History } from 'lucide-react';
import type { SessionRecord } from '@/api';
import { AgentIcon } from '@/components/AgentIcon';
import { StatusDot } from '@/components/StatusDot';
import { Skeleton } from '@/components/ui/skeleton';
import { partitionByActivity, sessionLabel } from '@/lib/grouping';
import { formatRelative } from '@/lib/paths';
import { cn } from '@/lib/utils';

interface Props {
  sessions: SessionRecord[];
  selectedId: string | null;
  error: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  /** Open the All sessions page. */
  onViewAll: () => void;
}

/** How many sessions the list shows before "View all". */
export const RECENT_LIMIT = 3;

const COLLAPSED_KEY = 'asr.recentCollapsed';

function useCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  function toggle() {
    setCollapsed((prev) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, prev ? '0' : '1');
      } catch {
        // Storage disabled: still works for this page view.
      }
      return !prev;
    });
  }
  return [collapsed, toggle] as const;
}

/**
 * "Recent sessions": a sidebar nav item with every session nested under it as
 * a sub-item. Live sessions first, then finished ones, each newest first (the
 * order the API returns), so nothing reshuffles under the cursor on a poll.
 */
export function SessionRail({ sessions, selectedId, error, loading, onSelect, onViewAll }: Props) {
  const [collapsed, toggle] = useCollapsed();
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  const { active, inactive } = partitionByActivity(sessions);
  const ordered = [...active, ...inactive];
  // The top few, plus the open session if it isn't among them: the session you
  // are looking at is never hidden behind "View all".
  const top = ordered.slice(0, RECENT_LIMIT);
  const selected = selectedId ? ordered.find((s) => s.id === selectedId) : undefined;
  const shown = selected && !top.includes(selected) ? [...top, selected] : top;
  const hidden = ordered.length - shown.length;

  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col px-2">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        className={cn(
          'flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm',
          'text-muted-foreground hover:bg-accent/50 hover:text-foreground max-sm:h-10',
        )}
      >
        <History className="size-4 shrink-0" />
        <span className="flex-1 truncate">Recent sessions</span>
        {active.length > 0 && (
          <span
            title={`${active.length} running`}
            className="flex shrink-0 items-center gap-1 rounded-full bg-accent px-1.5 py-0.5 text-[10px] leading-none tabular-nums text-foreground"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-signal-running" />
            {active.length}
          </span>
        )}
        <ChevronRight
          aria-hidden
          className={cn('size-3.5 shrink-0 transition-transform', !collapsed && 'rotate-90')}
        />
      </button>

      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          {error && (
            <p className="px-2 py-3 font-sans text-xs text-signal-error">
              Couldn&rsquo;t load sessions. {error}
            </p>
          )}

          {!error && loading && sessions.length === 0 && (
            <div className="space-y-1.5 py-1">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-7 w-full" />
              ))}
            </div>
          )}

          {!error && !loading && sessions.length === 0 && (
            <p className="py-1.5 pl-8 text-xs text-muted-foreground">
              No sessions yet
            </p>
          )}

          {shown.length > 0 && (
            <ul className="space-y-0.5 py-0.5">
              {shown.map((session) => {
                const isSelected = session.id === selectedId;
                return (
                  <li key={session.id}>
                    <button
                      ref={isSelected ? selectedRef : undefined}
                      type="button"
                      onClick={() => onSelect(session.id)}
                      aria-current={isSelected ? 'page' : undefined}
                      title={session.workDir}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                        'max-sm:py-2.5',
                        isSelected ? 'bg-accent' : 'hover:bg-accent/50',
                      )}
                    >
                      {/* The agent's logo, with status as a badge on its corner. */}
                      <span className="relative flex w-4 shrink-0 justify-center">
                        <AgentIcon agentType={session.agentType} className="size-4" />
                        <span
                          className={cn(
                            'absolute -bottom-1 -right-1 flex rounded-full p-[2px]',
                            isSelected ? 'bg-accent' : 'bg-background',
                          )}
                        >
                          <StatusDot status={session.status} />
                        </span>
                      </span>
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate text-sm',
                          isSelected ? 'font-medium text-foreground' : 'text-foreground/90',
                        )}
                      >
                        {sessionLabel(session)}
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                        {formatRelative(session.createdAt)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {hidden > 0 && (
            <button
              type="button"
              onClick={onViewAll}
              className={cn(
                'mt-0.5 flex w-full items-center gap-1.5 rounded-md py-1.5 pl-8 pr-2 text-left text-xs',
                'text-muted-foreground hover:bg-accent/50 hover:text-foreground max-sm:py-2.5',
              )}
            >
              <span className="flex-1">View all</span>
              <ChevronRight aria-hidden className="size-3.5 shrink-0" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
