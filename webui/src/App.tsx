import { useCallback, useEffect, useState } from 'react';
import { authStatus, listSessions } from '@/api';
import type { SessionRecord } from '@/api';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { NewSessionDialog } from '@/components/NewSessionDialog';
import { SessionDetail } from '@/components/SessionDetail';
import { SessionRail } from '@/components/SessionRail';
import { Toaster } from '@/components/ui/sonner';
import { ThemeProvider } from '@/lib/theme';
import { usePoll } from '@/usePoll';

const POLL_MS = 3000;

export function App() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ agentType: '', status: '' });
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);

  // Fetched once: whether the router has a token configured at all, which
  // decides if a "Sign out" control would do anything.
  useEffect(() => {
    authStatus().then(
      (s) => setAuthRequired(s.required),
      () => setAuthRequired(false),
    );
  }, []);

  const refresh = useCallback(() => {
    listSessions(filters).then(
      (rows) => {
        setSessions(rows);
        setListError(null);
        setLoading(false);
      },
      (err: Error) => {
        setListError(err.message);
        setLoading(false);
      },
    );
  }, [filters]);

  // Initial load, and an immediate refetch whenever the filters change —
  // without this the list would stay stale until the next poll tick.
  useEffect(() => refresh(), [refresh]);
  usePoll(refresh, POLL_MS);

  const selectSession = useCallback((id: string) => {
    setSelectedId(id);
    setRailOpen(false);
  }, []);

  return (
    <ThemeProvider>
      <AppShell
        authRequired={authRequired}
        railOpen={railOpen}
        onToggleRail={() => setRailOpen((v) => !v)}
        onNewSession={() => setNewSessionOpen(true)}
        onOpenPalette={() => setPaletteOpen(true)}
        rail={
          <SessionRail
            sessions={sessions}
            selectedId={selectedId}
            error={listError}
            loading={loading}
            filters={filters}
            onFiltersChange={setFilters}
            onSelect={selectSession}
          />
        }
      >
        {selectedId ? (
          // Keyed by session id so switching sessions remounts the pane,
          // discarding the previous session's composer state rather than
          // carrying it across.
          <SessionDetail
            key={selectedId}
            sessionId={selectedId}
            onDeleted={() => {
              setSelectedId(null);
              refresh();
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center p-8">
            <div className="max-w-sm text-center">
              <p className="font-sans text-sm leading-relaxed text-muted-foreground">
                {sessions.length === 0
                  ? 'No sessions running. Create one to point an agent at a project folder and get an endpoint you can push events to.'
                  : 'Pick a session to see its endpoint, activity and signal path.'}
              </p>
            </div>
          </div>
        )}
      </AppShell>

      <NewSessionDialog
        open={newSessionOpen}
        onClose={() => setNewSessionOpen(false)}
        onCreated={(record) => {
          setNewSessionOpen(false);
          setSelectedId(record.id);
          refresh();
        }}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        sessions={sessions}
        onSelectSession={selectSession}
        onNewSession={() => setNewSessionOpen(true)}
      />

      <Toaster />
    </ThemeProvider>
  );
}
