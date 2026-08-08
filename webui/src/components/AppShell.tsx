import { LayoutGrid, LogOut, Menu, Moon, Plus, Search, Settings, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { logout } from '@/api';
import { useLinkProps } from '@/lib/router';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

/** The chassis: topbar plus the two-column frame.
 *
 * Deliberately owns NO data fetching — it takes the rail and the detail pane
 * as slots. That separation is what lets the remote/hosted phase wrap this in
 * an unauthenticated state later without untangling chrome from data loading,
 * and it keeps the layout testable on its own. */
export function AppShell({
  rail,
  children,
  onNewSession,
  onOpenPalette,
  settingsActive = false,
  dashboardActive = false,
  railOpen,
  onToggleRail,
  authRequired = false,
}: {
  rail: React.ReactNode;
  children: React.ReactNode;
  onNewSession: () => void;
  onOpenPalette: () => void;
  /** Whether /settings is the current route, so the gear can show it. */
  settingsActive?: boolean;
  /** Whether /dashboard is the current route. */
  dashboardActive?: boolean;
  railOpen: boolean;
  onToggleRail: () => void;
  /** Passed in rather than fetched here — this component owns no data
   * fetching, and that is what keeps the chrome testable in isolation. */
  authRequired?: boolean;
}) {
  const { theme, toggle } = useTheme();
  const settingsLink = useLinkProps('/settings');
  const dashboardLink = useLinkProps('/dashboard');

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-3">
        <Button
          variant="ghost"
          size="icon"
          className="size-8 md:hidden"
          onClick={onToggleRail}
          aria-label={railOpen ? 'Hide sessions' : 'Show sessions'}
        >
          <Menu className="size-4" />
        </Button>

        {/* Product mark. The diamond is the router itself in the signal-path
            vocabulary used throughout the detail pane.
            `min-w-0` + `truncate` matter on a phone: without them the name
            wraps onto three lines and blows out the fixed-height topbar. */}
        <div className="flex min-w-0 shrink items-center gap-2">
          <span aria-hidden className="shrink-0 text-muted-foreground">
            ◆
          </span>
          <span className="truncate text-sm font-medium tracking-tight">
            agent-session-router
          </span>
        </div>

        {/* Reserved for the instance/host switcher once the router can run in
            more than one place (tasks 0010/0012). */}
        <div className="flex-1" />

        <Button
          variant="outline"
          size="sm"
          onClick={onOpenPalette}
          className="hidden h-8 gap-2 px-2.5 text-muted-foreground sm:inline-flex"
        >
          <Search className="size-3.5" />
          <span className="text-xs">Search</span>
          <kbd className="ml-1 rounded border border-border px-1 text-[10px] leading-4">⌘K</kbd>
        </Button>

        {/* A real anchor for the same reason as Settings: /dashboard is a
            route, so middle-click and ctrl-click must open a tab. */}
        <Button
          asChild
          variant="ghost"
          size="icon"
          className={cn('size-8', dashboardActive && 'bg-accent text-foreground')}
        >
          <a
            {...dashboardLink}
            aria-label="Dashboard"
            aria-current={dashboardActive ? 'page' : undefined}
          >
            <LayoutGrid className="size-4" />
          </a>
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={toggle}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>

        {/* Always rendered, unlike Sign out: with no key configured this is the
            only way to create the first one, so hiding it when auth is off
            would hide the control precisely when it matters most.

            A real anchor, not a button — /settings is a route, so middle-click
            and ctrl-click should open it in a tab like any other link. */}
        <Button
          asChild
          variant="ghost"
          size="icon"
          className={cn('size-8', settingsActive && 'bg-accent text-foreground')}
        >
          <a {...settingsLink} aria-label="Settings" aria-current={settingsActive ? 'page' : undefined}>
            <Settings className="size-4" />
          </a>
        </Button>

        {/* Only rendered when the router actually has a token configured —
            otherwise it would be a control that appears to do something and
            cannot. */}
        {authRequired && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            onClick={() => void logout()}
            aria-label="Sign out"
          >
            <LogOut className="size-4" />
          </Button>
        )}

        {/* Label collapses to the icon on a phone — it costs ~90px of a 390px
            bar, which is the difference between the title fitting and not. */}
        <Button
          size="sm"
          className="h-8 shrink-0 gap-1.5 max-sm:w-8 max-sm:px-0"
          onClick={onNewSession}
          aria-label="New session"
        >
          <Plus className="size-3.5" />
          <span className="max-sm:hidden">New session</span>
        </Button>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* Below md the rail becomes an overlay drawer rather than squeezing
            the detail pane into unusability. */}
        <aside
          className={cn(
            'z-20 flex w-72 shrink-0 flex-col border-r border-border bg-background',
            'max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:shadow-xl',
            'transition-transform duration-200',
            railOpen ? 'max-md:translate-x-0' : 'max-md:-translate-x-full',
          )}
        >
          {rail}
        </aside>

        {railOpen && (
          <button
            type="button"
            aria-label="Hide sessions"
            className="absolute inset-0 z-10 bg-background/70 md:hidden"
            onClick={onToggleRail}
          />
        )}

        <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
