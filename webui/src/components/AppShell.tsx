import {
  Archive,
  LayoutGrid,
  Layers,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Brand, BrandMark } from '@/components/Brand';
import { FontSwitcher } from '@/components/FontSwitcher';
import { logout } from '@/api';
import { useLinkProps } from '@/lib/router';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

/** Nav is described as data so a new destination is one entry, not new markup —
 * the same reasoning that keeps the command palette's actions in a list. */
const NAV = [
  { to: '/', label: 'Sessions', icon: Layers },
  { to: '/dashboard', label: 'Dashboard', icon: LayoutGrid },
  { to: '/archive', label: 'Archive', icon: Archive },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

/** The chassis: a full-height left sidebar plus the detail pane.
 *
 * Deliberately owns NO data fetching — it takes the session rail and the detail
 * as slots. That separation is what lets the remote/hosted phase wrap this in
 * an unauthenticated state later without untangling chrome from data loading,
 * and it keeps the layout testable on its own.
 *
 * **There is no desktop topbar.** Navigation, the brand, the session list and
 * the account controls all live in the one sidebar, which is what makes this
 * read like an ordinary SaaS console rather than a tool with two competing
 * chromes. The topbar that remains is `md:hidden` and exists only to carry the
 * drawer toggle on a phone, where the sidebar is an overlay.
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
}) {
  const { theme, toggle } = useTheme();

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {/* FONT DEMO — temporary, see fontDemo.ts. */}
      <FontSwitcher />
      {/* Phone-only. On desktop every one of these controls lives in the
          sidebar, which is always on screen. */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          onClick={onToggleRail}
          aria-label={railOpen ? 'Hide sessions' : 'Show sessions'}
        >
          <Menu className="size-4" />
        </Button>
        <Brand className="flex-1" />
        <Button
          size="sm"
          className="size-8 shrink-0 px-0"
          onClick={onNewSession}
          aria-label="New session"
        >
          <Plus className="size-3.5" />
        </Button>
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
          {/* Brand sits at the head of the sidebar on desktop; on a phone the
              topbar above already carries it, so showing it twice in the open
              drawer would be noise. */}
          <div className="hidden h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:flex">
            <BrandMark className="size-5" />
            <span className="truncate text-sm font-medium tracking-tight">
              agent-session-router
            </span>
          </div>

          <div className="hidden shrink-0 gap-1.5 p-2 md:flex">
            <Button size="sm" className="h-8 flex-1 gap-1.5" onClick={onNewSession}>
              <Plus className="size-3.5" />
              <span>New session</span>
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground"
              onClick={onOpenPalette}
              aria-label="Search (Command K)"
              title="Search  ⌘K"
            >
              <Search className="size-3.5" />
            </Button>
          </div>

          <nav aria-label="Main" className="shrink-0 border-b border-border px-2 pb-2 max-md:pt-2">
            <ul className="space-y-0.5">
              {NAV.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    label={item.label}
                    icon={item.icon}
                    active={
                      // '/' is the sessions view and must not light up for
                      // every route, since every path starts with it.
                      item.to === '/' ? route === '/' : route.startsWith(item.to)
                    }
                    onNavigate={onToggleRail}
                    railOpen={railOpen}
                  />
                </li>
              ))}
            </ul>
          </nav>

          {/* The session list. `min-h-0` is what lets it scroll instead of
              pushing the footer off the bottom of a short viewport. */}
          <div className="flex min-h-0 flex-1 flex-col">{rail}</div>

          <div className="flex shrink-0 items-center gap-1 border-t border-border p-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 flex-1 justify-start gap-2 px-2 text-muted-foreground"
              onClick={toggle}
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              <span className="text-xs">{theme === 'dark' ? 'Light' : 'Dark'} theme</span>
            </Button>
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
                onClick={() => void logout()}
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
    </div>
  );
}

/** A real `<a href>`, not a `<button onClick={navigate}>`: these are routes, so
 * middle-click and ctrl-click must open a tab like any other link. */
function NavLink({
  to,
  label,
  icon: Icon,
  active,
  onNavigate,
  railOpen,
}: {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  onNavigate: () => void;
  railOpen: boolean;
}) {
  const link = useLinkProps(to);
  return (
    <a
      {...link}
      aria-current={active ? 'page' : undefined}
      onClick={(e) => {
        link.onClick(e);
        // On a phone the sidebar is an overlay covering the page you just asked
        // for, so navigating has to close it. Only then — closing it on desktop
        // would hide the session list for no reason.
        if (!e.defaultPrevented) return;
        if (railOpen) onNavigate();
      }}
      className={cn(
        'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm',
        // Taller tap target on a phone, where this is a drawer.
        'max-sm:py-2.5',
        active
          ? 'bg-accent font-medium text-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{label}</span>
    </a>
  );
}
