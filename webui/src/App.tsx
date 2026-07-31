import { useCallback, useEffect, useState } from 'react';
import { authStatus, listSessions, onLocked } from '@/api';
import type { SessionRecord } from '@/api';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { LockScreen } from '@/components/LockScreen';
import { NewSessionDialog } from '@/components/NewSessionDialog';
import { SessionDetail } from '@/components/SessionDetail';
import { SessionRail } from '@/components/SessionRail';
import { SettingsPage } from '@/components/SettingsPage';
import { navigate, useRoute } from '@/lib/router';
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
  // Which project a pending "new session" is aimed at. Cleared when the dialog
  // opens from the generic topbar button, so that one never inherits the
  // directory of a project you happened to spawn into earlier.
  const [newSessionDir, setNewSessionDir] = useState<string | undefined>(undefined);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [locked, setLocked] = useState(false);
  const route = useRoute();
  const onSettings = route === '/settings';

  // Fetched once: whether the router has a token configured at all, which
  // decides if a "Sign out" control would do anything. Settings pushes an
  // update back through onAuthChanged rather than this being re-polled —
  // generating the first token must make Sign out appear immediately.
  useEffect(() => {
    authStatus().then(
      (s) => {
        setAuthRequired(s.required);
        if (s.pinRequired && !s.pinUnlocked) setLocked(true);
      },
      () => setAuthRequired(false),
    );
  }, []);

  // Any call — including a background poll tick — can come back 423 when the
  // idle window expires, so the lock is subscribed globally rather than handled
  // per request.
  useEffect(() => onLocked(() => setLocked(true)), []);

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

  // Selecting a session from the rail or the palette while on /settings has to
  // take you back to the sessions view, or the click appears to do nothing.
  const selectSession = useCallback((id: string) => {
    setSelectedId(id);
    setRailOpen(false);
    navigate('/');
  }, []);

  const newSessionAnywhere = useCallback(() => {
    setNewSessionDir(undefined);
    setNewSessionOpen(true);
    navigate('/');
  }, []);

  const newSessionIn = useCallback((projectRoot: string) => {
    setNewSessionDir(projectRoot);
    setNewSessionOpen(true);
    navigate('/');
    // On a phone the rail is an overlay drawer; leaving it up would cover the
    // dialog that just opened.
    setRailOpen(false);
  }, []);

  return (
    <ThemeProvider>
      <AppShell
        authRequired={authRequired}
        railOpen={railOpen}
        onToggleRail={() => setRailOpen((v) => !v)}
        onNewSession={newSessionAnywhere}
        onOpenPalette={() => setPaletteOpen(true)}
        settingsActive={onSettings}
        rail={
          <SessionRail
            sessions={sessions}
            selectedId={selectedId}
            error={listError}
            loading={loading}
            filters={filters}
            onFiltersChange={setFilters}
            onSelect={selectSession}
            onNewSessionIn={newSessionIn}
          />
        }
      >
        {onSettings ? (
          <SettingsPage onAuthChanged={(status) => setAuthRequired(status.required)} />
        ) : selectedId ? (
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
        defaultWorkDir={newSessionDir}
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
        onNewSession={newSessionAnywhere}
        onNewSessionIn={newSessionIn}
        onOpenSettings={() => navigate('/settings')}
      />

      {/* Rendered over the app rather than replacing it: the lock can appear on
          any poll tick, and the operator should find their place again after
          unlocking rather than a reset UI. */}
      {locked && (
        <LockScreen
          onUnlocked={() => {
            setLocked(false);
            refresh();
          }}
        />
      )}

      <Toaster />
    </ThemeProvider>
  );
}
