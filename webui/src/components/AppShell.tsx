import {
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BrandTile, Wordmark } from '@/components/Brand';
import { SignOutDialog } from '@/components/SignOutDialog';
import { ROUTES, useLinkProps } from '@/lib/router';
import { useTheme } from '@/lib/theme';
import { useState } from 'react';
import { cn } from '@/lib/utils';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The chassis: a full-width header (brand, search, Dashboard, theme), a left
 * sidebar (new session, the session list, Settings in the footer) and the
 * detail pane.
 *
 * Owns no data fetching: the rail and the detail come in as slots, which keeps
 * the layout testable on its own.
 */
export function AppShell({
  rail,
  children,
  onNewSession,
  onOpenPalette,
  route,
  railOpen,
  onToggleRail,
  authRequired = false,
  pinRequired = false,
  onLock,
}: {
  rail: React.ReactNode;
  children: React.ReactNode;
  onNewSession: () => void;
  onOpenPalette: () => void;
  /** Current pathname, so the nav can mark its active entry. */
  route: string;
  railOpen: boolean;
  onToggleRail: () => void;
  /** Passed in rather than fetched here — this component owns no data
   * fetching, and that is what keeps the chrome testable in isolation. */
  authRequired?: boolean;
  /** Whether a PIN is set, which is what makes "Lock" an option on sign out. */
  pinRequired?: boolean;
  /** Called once this browser's unlock is dropped, to show the lock screen. */
  onLock?: () => void;
}) {
  const { theme, toggle } = useTheme();
  const [signOutOpen, setSignOutOpen] = useState(false);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 md:hidden"
          onClick={onToggleRail}
          aria-label={railOpen ? 'Hide sessions' : 'Show sessions'}
        >
          <Menu className="size-4" />
        </Button>
        <div className="flex shrink-0 items-center gap-2 md:w-[14.5rem]">
          <BrandTile className="size-7" />
          <Wordmark className="max-sm:hidden" />
        </div>

        <div className="flex min-w-0 flex-1 justify-center">
          <button
            type="button"
            onClick={onOpenPalette}
            aria-label="Search (Command K)"
            className={cn(
              'flex h-8 w-full max-w-md items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5',
              'text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            )}
          >
            <Search className="size-3.5 shrink-0" />
            <span className="flex-1 truncate text-left">Search</span>
            <kbd className="rounded border border-border bg-background px-1.5 py-px font-mono text-[10px] max-sm:hidden">
              {IS_MAC ? '⌘K' : 'Ctrl K'}
            </kbd>
          </button>
        </div>

        <nav aria-label="Header" className="flex shrink-0 items-center gap-0.5">
          <IconLink
            to={ROUTES.settings}
            label="Settings"
            icon={Settings}
            active={route.startsWith(ROUTES.settings)}
          />
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-primary hover:text-primary md:hidden"
            onClick={onNewSession}
            aria-label="New session"
            title="New session"
          >
            <Plus className="size-3.5" />
          </Button>
        </nav>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* Below md the sidebar becomes an overlay drawer rather than squeezing
            the detail pane into unusability. */}
        <aside
          className={cn(
            'z-20 flex w-64 shrink-0 flex-col border-r border-border bg-background',
            'max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:shadow-xl',
            'transition-transform duration-200',
            railOpen ? 'max-md:translate-x-0' : 'max-md:-translate-x-full',
          )}
        >
          {/* A nav row like the ones below it, not a filled button: it is used
              now and then, and a solid brand block drew the eye every time. */}
          <div className="hidden shrink-0 px-2 pt-2 md:block">
            <button
              type="button"
              onClick={onNewSession}
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors',
                'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              <Plus className="size-4 shrink-0 text-primary" strokeWidth={2.5} />
              <span className="text-foreground/90">New session</span>
            </button>
          </div>

          {/* The session list. `min-h-0` is what lets it scroll instead of
              pushing the footer off the bottom of a short viewport. */}
          <nav aria-label="Sidebar" className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-2 pb-1">
              <NavItem
                to={ROUTES.dashboard}
                label="Dashboard"
                icon={LayoutGrid}
                active={route === ROUTES.dashboard}
                onNavigate={() => railOpen && onToggleRail()}
              />
            </div>
            {rail}
          </nav>

          <div className="flex shrink-0 items-center gap-1 border-t border-border p-2">
            <Button
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={toggle}
              aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
            <span className="flex-1" />
            <a
              href={`https://github.com/Anish98821/agent-session-router/releases/tag/v${__APP_VERSION__}`}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 rounded px-1.5 py-1 text-[11px] text-muted-foreground/70 hover:text-foreground"
              title="Release notes for this version"
            >
              v{__APP_VERSION__}
            </a>
            {/* Only rendered when the router actually has a key configured —
                otherwise it would be a control that appears to do something and
                cannot. */}
            {authRequired && (
              <Button
                variant="ghost"
                size="icon"
                className="size-8 shrink-0 text-muted-foreground"
                onClick={() => setSignOutOpen(true)}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="size-4" />
              </Button>
            )}
          </div>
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

      <SignOutDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        pinRequired={pinRequired}
        onLocked={() => onLock?.()}
      />
    </div>
  );
}

/** An icon-only link; the label is its accessible name and tooltip. */
/** A full-width sidebar row: icon plus label. */
function NavItem({
  to,
  label,
  icon: Icon,
  active,
  onNavigate,
}: {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  onNavigate?: () => void;
}) {
  const link = useLinkProps(to);
  return (
    <a
      {...link}
      onClick={(e) => {
        link.onClick(e);
        if (e.defaultPrevented) onNavigate?.();
      }}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-8 items-center gap-2 rounded-md px-2 text-sm transition-colors max-sm:h-10',
        active
          ? 'bg-accent text-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{label}</span>
    </a>
  );
}

function IconLink({
  to,
  label,
  icon: Icon,
  active,
  onNavigate,
}: {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  /** Runs after a client-side navigation, e.g. to close the phone drawer. */
  onNavigate?: () => void;
}) {
  const link = useLinkProps(to);
  return (
    <a
      {...link}
      onClick={(e) => {
        link.onClick(e);
        if (e.defaultPrevented) onNavigate?.();
      }}
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex size-8 items-center justify-center rounded-md transition-colors',
        active
          ? 'bg-accent text-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
      )}
    >
      <Icon className="size-4" />
    </a>
  );
}
