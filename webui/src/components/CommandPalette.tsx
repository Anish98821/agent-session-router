import { useEffect } from 'react';
import { Copy, Moon, Plus, Sun } from 'lucide-react';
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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: SessionRecord[];
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
}) {
  const { theme, toggle } = useTheme();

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
          {sessions.map((s) => (
            <CommandItem
              key={s.id}
              // Searchable by folder name, full path and id — whichever the
              // user happens to remember.
              value={`${basename(s.workDir)} ${s.workDir} ${s.id}`}
              onSelect={() => run(() => onSelectSession(s.id))}
            >
              <span className={statusMeta(s.status).text}>●</span>
              <span className="flex-1 truncate">{basename(s.workDir)}</span>
              <span className="text-xs text-muted-foreground">{statusMeta(s.status).label}</span>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandGroup heading="Actions">
          <CommandItem value="new session create" onSelect={() => run(onNewSession)}>
            <Plus />
            New session
          </CommandItem>
          <CommandItem value="copy endpoint url webhook" onSelect={() => run(copyCurrent)}>
            <Copy />
            Copy endpoint for the open session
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
