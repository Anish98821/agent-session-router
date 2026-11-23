import { useCallback, useEffect, useState } from 'react';
import { authStatus, listSessions, onLocked } from '@/api';
import type { SessionRecord } from '@/api';
import { AppShell } from '@/components/AppShell';
import { ArchivePage } from '@/components/ArchivePage';
import { CommandPalette } from '@/components/CommandPalette';
import { DashboardPage } from '@/components/DashboardPage';
import { LockScreen } from '@/components/LockScreen';
import { NewSessionDialog } from '@/components/NewSessionDialog';
import { ALL_PROJECTS, type SelectedProject } from '@/components/ProjectSwitcher';
import { SessionDetail } from '@/components/SessionDetail';
import { SessionRail } from '@/components/SessionRail';
import { SettingsPage } from '@/components/SettingsPage';
import { EmptyState } from '@/components/EmptyState';
import { projectRootOf } from '@/lib/grouping';
import { ROUTES, navigate, useRoute } from '@/lib/router';
import { Toaster } from '@/components/ui/sonner';
import { ThemeProvider } from '@/lib/theme';
import { usePoll } from '@/usePoll';

const POLL_MS = 3000;
const PROJECT_KEY = 'asr.selectedProject';

/** Which project the rail is scoped to, remembered across reloads.
 *
 * Persisted for the same reason collapsed groups are: coming back to a rail
 * showing every project again, after deliberately narrowing it, reads as the
 * setting having been ignored. The stored root is validated on use rather than
 * on load — the folder may be gone by the next session, and the switcher
 * already falls back to all projects when its selection stops existing. */
function useSelectedProject() {
  const [selected, setSelected] = useState<SelectedProject>(() => {
    try {
      return localStorage.getItem(PROJECT_KEY) || ALL_PROJECTS;
    } catch {
      return ALL_PROJECTS;
    }
  });

  const select = useCallback((root: SelectedProject) => {
    setSelected(root);
    try {
      if (root === ALL_PROJECTS) localStorage.removeItem(PROJECT_KEY);
      else localStorage.setItem(PROJECT_KEY, root);
    } catch {
      // Storage disabled: the scope still works for this page view.
    }
  }, []);

  return [selected, select] as const;
}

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
  const [selectedProject, setSelectedProject] = useSelectedProject();
  const route = useRoute();
  const onSettings = route === ROUTES.settings;
  // The dashboard is the landing view. `/dashboard` was its address before
  // that, so old bookmarks are redirected rather than broken.
  const onDashboard = route === ROUTES.dashboard || route === '/dashboard';
  const onArchive = route === ROUTES.archive;

  useEffect(() => {
    if (route === '/dashboard') navigate(ROUTES.dashboard, { replace: true });
  }, [route]);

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

  // Selecting a session from the rail, the palette or the dashboard while on
  // another route has to take you back to the sessions view, or the click
  // appears to do nothing.
  const selectSession = useCallback(
    (id: string) => {
      setSelectedId(id);
      setRailOpen(false);
      navigate(ROUTES.sessions);
      // A jump must never land on a row the rail is not showing. Selecting a
      // session from the dashboard or the palette can name one in a different
      // project than the rail is scoped to, which would leave the detail pane
      // describing a session with no corresponding row — the same rule that
      // makes a palette jump expand a collapsed group.
      if (selectedProject !== ALL_PROJECTS) {
        const root = projectRootOf(sessions, id);
        if (root && root !== selectedProject) setSelectedProject(root);
      }
    },
    [sessions, selectedProject, setSelectedProject],
  );

  const newSessionAnywhere = useCallback(() => {
    setNewSessionDir(undefined);
    setNewSessionOpen(true);
    navigate(ROUTES.sessions);
  }, []);

  const newSessionIn = useCallback((projectRoot: string) => {
    setNewSessionDir(projectRoot);
    setNewSessionOpen(true);
    navigate(ROUTES.sessions);
    // On a phone the rail is an overlay drawer; leaving it up would cover the
    // dialog that just opened.
    setRailOpen(false);
  }, []);

  // Scoping the rail is a navigation act: from the dashboard or the palette it
  // means "show me this project", which is useless if you are left looking at
  // a different page.
  const selectProject = useCallback(
    (root: SelectedProject) => {
      setSelectedProject(root);
      navigate(ROUTES.sessions);
    },
    [setSelectedProject],
  );

  return (
    <ThemeProvider>
      <AppShell
        authRequired={authRequired}
        railOpen={railOpen}
        onToggleRail={() => setRailOpen((v) => !v)}
        onNewSession={newSessionAnywhere}
        onOpenPalette={() => setPaletteOpen(true)}
        route={route}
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
            selectedProject={selectedProject}
            onSelectProject={setSelectedProject}
            onOpenArchive={() => {
              navigate(ROUTES.archive);
              setRailOpen(false);
            }}
          />
        }
      >
        {onSettings ? (
          <SettingsPage onAuthChanged={(status) => setAuthRequired(status.required)} />
        ) : onArchive ? (
          <ArchivePage
            sessions={sessions}
            loading={loading}
            error={listError}
            onSelectSession={selectSession}
            onSelectProject={selectProject}
          />
        ) : onDashboard ? (
          <DashboardPage
            sessions={sessions}
            loading={loading}
            error={listError}
            onSelectSession={selectSession}
            onSelectProject={selectProject}
            onNewSessionIn={newSessionIn}
          />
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
          <EmptyState
            hasSessions={sessions.length > 0}
            onNewSession={newSessionAnywhere}
            onOpenPalette={() => setPaletteOpen(true)}
          />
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
        onOpenSettings={() => navigate(ROUTES.settings)}
        onSelectProject={selectProject}
        onOpenDashboard={() => navigate(ROUTES.dashboard)}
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
