import { Plus } from 'lucide-react';
import { BrandMark } from '@/components/Brand';
import { useDocumentTitle } from '@/components/Page';
import { Button } from '@/components/ui/button';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** What the sessions view shows with nothing selected.
 *
 * Two cases, and they want different things. On first run there is nothing to
 * pick, so the page has to teach the whole loop — one session, one endpoint,
 * one POST — and offer the button that starts it. Once sessions exist the
 * rail already lists them; this only needs to say so, and point at search. */
export function EmptyState({
  hasSessions,
  onNewSession,
  onOpenPalette,
}: {
  hasSessions: boolean;
  onNewSession: () => void;
  onOpenPalette: () => void;
}) {
  useDocumentTitle(hasSessions ? 'Sessions' : undefined);

  return (
    <div className="flex h-full items-center justify-center p-6 sm:p-8">
      <div className="w-full max-w-md text-center">
        <BrandMark className="mx-auto size-10 opacity-90" />

        {hasSessions ? (
          <>
            <h1 className="mt-5 text-base font-medium tracking-tight">No session selected</h1>
            <p className="mt-1.5 font-sans text-sm leading-relaxed text-muted-foreground">
              Pick one from the sidebar to see its endpoint, activity and signal path.
            </p>
            <div className="mt-5 flex items-center justify-center gap-2">
              <Button variant="outline" size="sm" className="h-8 gap-2" onClick={onOpenPalette}>
                Jump to a session
                <Kbd>{IS_MAC ? '⌘K' : 'Ctrl K'}</Kbd>
              </Button>
            </div>
          </>
        ) : (
          <>
            <h1 className="mt-5 text-base font-medium tracking-tight">Route events into your agents</h1>
            <p className="mt-1.5 font-sans text-sm leading-relaxed text-muted-foreground">
              Start an agent CLI in a project folder and get a webhook endpoint for it. Anything
              that can send an HTTP POST can then talk to that session.
            </p>

            <ol className="mx-auto mt-6 max-w-xs space-y-2.5 text-left">
              <Step n={1}>Create a session in a project folder</Step>
              <Step n={2}>Copy its webhook endpoint</Step>
              <Step n={3}>POST an event, watch the agent reply</Step>
            </ol>

            <Button size="sm" className="mt-7 h-9 gap-1.5 px-4" onClick={onNewSession}>
              <Plus className="size-3.5" />
              New session
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 text-sm">
      <span className="flex size-5 shrink-0 items-center justify-center rounded border border-border text-[11px] text-muted-foreground">
        {n}
      </span>
      <span className="font-sans text-foreground/90">{children}</span>
    </li>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">
      {children}
    </kbd>
  );
}
