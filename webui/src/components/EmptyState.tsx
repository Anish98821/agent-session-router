import { Layers, MousePointerClick, Plus } from 'lucide-react';
import { Empty } from '@/components/Empty';
import { useDocumentTitle } from '@/components/Page';
import { Button } from '@/components/ui/button';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The sessions view with nothing selected. First run offers New session;
 * after that, the palette. */
export function EmptyState({
  hasSessions,
  onNewSession,
  onOpenPalette,
}: {
  hasSessions: boolean;
  onNewSession: () => void;
  onOpenPalette: () => void;
}) {
  useDocumentTitle('Sessions');

  return (
    <div className="flex h-full items-center justify-center">
      {hasSessions ? (
        <Empty icon={MousePointerClick} title="No session selected">
          <Button variant="outline" size="sm" className="mt-1 h-8 gap-2" onClick={onOpenPalette}>
            Jump to a session
            <Kbd>{IS_MAC ? '⌘K' : 'Ctrl K'}</Kbd>
          </Button>
        </Empty>
      ) : (
        <Empty icon={Layers} title="No sessions yet">
          <Button size="sm" className="mt-1 h-8 gap-1.5" onClick={onNewSession}>
            <Plus className="size-3.5" />
            New session
          </Button>
        </Empty>
      )}
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">
      {children}
    </kbd>
  );
}
