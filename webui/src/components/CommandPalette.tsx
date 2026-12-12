import { useEffect } from 'react';
import { Copy, FolderGit2, LayoutGrid, Moon, Plus, Settings, Sun } from 'lucide-react';
import { toast } from 'sonner';
import type { SessionRecord } from '@/api';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { groupByProject, sessionLabel } from '@/lib/grouping';
import { basename } from '@/lib/paths';
import { statusMeta } from '@/lib/status';
import { useTheme } from '@/lib/theme';

/** Cmd/Ctrl+K palette.
 *
 * Actions are described as data so adding a verb later — "attach terminal"
 * once the pty view lands, "switch instance" once the router can run in more
 * than one place — is one entry rather than new UI. */
export function CommandPalette({
  open,
  onOpenChange,
  sessions,
  onSelectSession,
  onNewSession,
  onNewSessionIn,
  onOpenSettings,
  onOpenDashboard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: SessionRecord[];
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onNewSessionIn: (projectRoot: string) => void;
  onOpenSettings: () => void;
  onOpenDashboard: () => void;
}) {
  const { theme, toggle } = useTheme();
  const projects = groupByProject(sessions);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onOpenChange(!open);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  function run(action: () => void) {
    onOpenChange(false);
    action();
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Jump to a session, or run a command…" />
      <CommandList>
        <CommandEmpty className="font-sans">Nothing matches that.</CommandEmpty>


        <CommandGroup heading="Sessions">
          {sessions.map((s) => {
            const project = basename(s.projectRoot || s.workDir);
            return (
              <CommandItem
                key={s.id}
                // Searchable by name, folder, project, full path and id —
                // whichever the user happens to remember. The name goes first
                // because it is the one thing they chose themselves, and it is
                // what the row actually displays.
                value={`${s.name ?? ''} ${basename(s.workDir)} ${project} ${s.workDir} ${s.id}`}
                onSelect={() => run(() => onSelectSession(s.id))}
              >
                <span className={statusMeta(s.status).text}>●</span>
                {/* Same rule as the rail: the folder name alone repeats the
                    project for every session rooted at it, leaving rows
                    indistinguishable. */}
                <span className="flex-1 truncate">{sessionLabel(s)}</span>
                <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                  {project}
                </span>
                <span className="text-xs text-muted-foreground">{statusMeta(s.status).label}</span>
              </CommandItem>
            );
          })}
        </CommandGroup>

        {/* Spawning into a named project, without going via the rail — the
            same affordance as each group's "+", reachable from the keyboard. */}
        <CommandGroup heading="New session in…">
          {projects.map((p) => (
            <CommandItem
              key={p.root}
              value={`new session in ${p.name} ${p.root}`}
              onSelect={() => run(() => onNewSessionIn(p.root))}
            >
              <Plus />
              <span className="flex-1 truncate">{p.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandGroup heading="Actions">
          <CommandItem
            value="dashboard overview running everywhere across all projects railway"
            onSelect={() => run(onOpenDashboard)}
          >
            <LayoutGrid />
            Open dashboard
          </CommandItem>
          <CommandItem value="new session create elsewhere" onSelect={() => run(onNewSession)}>
            <Plus />
            New session
          </CommandItem>
          <CommandItem value="copy endpoint url webhook" onSelect={() => run(copyCurrent)}>
            <Copy />
            Copy endpoint for the open session
          </CommandItem>
          <CommandItem
            value="settings access keys api key revoke rotate auth secret token"
            onSelect={() => run(onOpenSettings)}
          >
            <Settings />
            Settings and access keys
          </CommandItem>
          <CommandItem value="theme dark light toggle" onSelect={() => run(toggle)}>
            {theme === 'dark' ? <Sun /> : <Moon />}
            Switch to {theme === 'dark' ? 'light' : 'dark'} theme
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );

  function copyCurrent() {
    const endpoint = document.querySelector<HTMLInputElement>('#endpoint')?.value;
    if (!endpoint) {
      toast.info('Open a session first.');
      return;
    }
    navigator.clipboard.writeText(endpoint).then(
      () => toast.success('Endpoint copied'),
      () => toast.error('Endpoint not copied. Clipboard is unavailable here.'),
    );
  }
}
