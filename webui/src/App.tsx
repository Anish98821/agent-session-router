import { useCallback, useEffect, useState } from 'react';
import { authStatus, listSessions, onLocked } from '@/api';
import type { SessionRecord } from '@/api';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { DashboardPage } from '@/components/DashboardPage';
import { LockScreen } from '@/components/LockScreen';
import { NewSessionDialog } from '@/components/NewSessionDialog';
import { SessionDetail } from '@/components/SessionDetail';
import { SessionRail } from '@/components/SessionRail';
import { PinSetupScreen } from '@/components/PinSetupScreen';
import { SettingsPage } from '@/components/SettingsPage';
import { HistoryPage } from '@/components/HistoryPage';
import { ROUTES, navigate, sessionIdFrom, sessionPath, useRoute } from '@/lib/router';
import { Toaster } from '@/components/ui/sonner';
import { ThemeProvider } from '@/lib/theme';
import { usePoll } from '@/usePoll';
import { useFeatures } from '@/lib/features';

const POLL_MS = 3000;
// Set once this browser has been offered a PIN after signing in, so declining
// is remembered rather than asked again on every sign-in.
const PIN_PROMPTED_KEY = 'asr.pinPrompted';

/** Reads and strips the `?signedIn=1` marker POST /login redirects with. */
function takeSignedInMarker(): boolean {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('signedIn')) return false;
  url.searchParams.delete('signedIn');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  return true;
}

function pinPrompted(): boolean {
  try {
    return localStorage.getItem(PIN_PROMPTED_KEY) === '1';
  } catch {
    return true; // storage blocked: don't nag on every sign-in
  }
}

export function App() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  // Which directory a pending "new session" is aimed at. Recomputed on every
  // open, so the dialog never inherits a directory from an earlier spawn.
  const [newSessionDir, setNewSessionDir] = useState<string | undefined>(undefined);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [pinRequired, setPinRequired] = useState(false);
  const [locked, setLocked] = useState(false);
  const [justSignedIn] = useState(takeSignedInMarker);
  const [pinPromptOpen, setPinPromptOpen] = useState(false);
  const route = useRoute();
  const features = useFeatures();
  const onSettings = route === ROUTES.settings;
  // The open session lives in the URL, so refresh, Back and links all work.
  const selectedId = sessionIdFrom(route);
  const onHistory = route === ROUTES.history;
  const onDashboard = !onSettings && !onHistory && !selectedId;

  // Anything else (old `/dashboard` bookmarks, a bare `/session`, typos) lands
  // on the dashboard with the address corrected.
  useEffect(() => {
    if (onDashboard && route !== ROUTES.dashboard) navigate(ROUTES.dashboard, { replace: true });
  }, [onDashboard, route]);

  // Fetched once: whether the router has a token configured at all, which
  // decides if a "Sign out" control would do anything. Settings pushes an
  // update back through onAuthChanged rather than this being re-polled —
  // generating the first token must make Sign out appear immediately.
  useEffect(() => {
    authStatus().then(
      (s) => {
        setAuthRequired(s.required);
        setPinRequired(s.pinRequired);
        if (s.pinRequired && !s.pinUnlocked) setLocked(true);
        if (justSignedIn && s.required && !s.pinRequired && !pinPrompted()) setPinPromptOpen(true);
      },
      () => setAuthRequired(false),
    );
  }, [justSignedIn]);

  // Any call — including a background poll tick — can come back 423 when the
  // idle window expires, so the lock is subscribed globally rather than handled
  // per request.
  useEffect(() => onLocked(() => setLocked(true)), []);

  const refresh = useCallback(() => {
    listSessions({ agentType: '', status: '' }).then(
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
  }, []);

  useEffect(() => refresh(), [refresh]);
  usePoll(refresh, POLL_MS);

  // Selecting a session from the rail, the palette or the dashboard while on
  // another route has to take you back to the sessions view, or the click
  // appears to do nothing.
  const selectSession = useCallback(
    (id: string) => {
      setRailOpen(false);
      navigate(sessionPath(id));
    },
    [],
  );

  // Prefill with where you are: the open session's directory, else wherever
  // you last started a session, else the folder the router was started from.
  const newSessionAnywhere = useCallback(() => {
    const current = selectedId ? sessions.find((s) => s.id === selectedId) : undefined;
    const latest = sessions.reduce<SessionRecord | undefined>(
      (best, s) => (!best || s.createdAt > best.createdAt ? s : best),
      undefined,
    );
    setNewSessionDir(current?.workDir ?? latest?.workDir ?? features.defaultWorkDir ?? undefined);
    setNewSessionOpen(true);
  }, [selectedId, sessions, features.defaultWorkDir]);

  const newSessionIn = useCallback((projectRoot: string) => {
    setNewSessionDir(projectRoot);
    setNewSessionOpen(true);
    // On a phone the rail is an overlay drawer; leaving it up would cover the
    // dialog that just opened.
    setRailOpen(false);
  }, []);


  return (
    <ThemeProvider>
      <AppShell
        authRequired={authRequired}
        pinRequired={pinRequired}
        onLock={() => setLocked(true)}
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
            onSelect={selectSession}
            onViewAll={() => {
              setRailOpen(false);
              navigate(ROUTES.history);
            }}
          />
        }
      >
        {onSettings ? (
          <SettingsPage onAuthChanged={(status) => {
            setAuthRequired(status.required);
            setPinRequired(status.pinRequired);
          }} />
        ) : onHistory ? (
          <HistoryPage
            sessions={sessions}
            loading={loading}
            error={listError}
            onSelectSession={selectSession}
          />
        ) : selectedId ? (
          // Keyed by session id so switching sessions remounts the pane,
          // discarding the previous session's composer state rather than
          // carrying it across.
          <SessionDetail
            key={selectedId}
            sessionId={selectedId}
            onDeleted={() => {
              navigate(ROUTES.dashboard, { replace: true });
              refresh();
            }}
          />
        ) : (
          <DashboardPage
            sessions={sessions}
            loading={loading}
            error={listError}
            onSelectSession={selectSession}
          />
        )}
      </AppShell>

      <NewSessionDialog
        open={newSessionOpen}
        defaultWorkDir={newSessionDir}
        onClose={() => setNewSessionOpen(false)}
        onCreated={(record) => {
          setNewSessionOpen(false);
          navigate(sessionPath(record.id));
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

      {pinPromptOpen && (
        <PinSetupScreen
          onDone={() => {
            setPinRequired(true);
            setPinPromptOpen(false);
          }}
          onSkip={() => {
            try {
              localStorage.setItem(PIN_PROMPTED_KEY, '1');
            } catch {
              // storage blocked; the page may show again next sign-in
            }
            setPinPromptOpen(false);
          }}
        />
      )}

      <Toaster />
    </ThemeProvider>
  );
}
