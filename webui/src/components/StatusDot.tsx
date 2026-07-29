import type { SessionStatus } from '@/api';
import { cn } from '@/lib/utils';
import { statusMeta } from '@/lib/status';

/** The status indicator, used in the rail and the detail header.
 *
 * Colour alone never carries the meaning: `showLabel` renders the word beside
 * the dot, and when it's suppressed (the rail, where space is tight) the dot
 * still exposes an accessible name. The live pulse is a plain CSS animation,
 * so the global prefers-reduced-motion rule in index.css disables it. */
export function StatusDot({
  status,
  showLabel = false,
  className,
}: {
  status: SessionStatus;
  showLabel?: boolean;
  className?: string;
}) {
  const meta = statusMeta(status);
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <span className="relative flex size-2 shrink-0" aria-hidden={showLabel}>
        {status === 'running' && (
          <span
            className={cn(
              'absolute inline-flex size-full animate-ping rounded-full opacity-60',
              meta.bg,
            )}
          />
        )}
        <span className={cn('relative inline-flex size-2 rounded-full', meta.bg)} />
      </span>
      {showLabel ? (
        <span className={cn('text-xs font-medium tracking-wide', meta.text)}>{meta.label}</span>
      ) : (
        <span className="sr-only">{meta.label}</span>
      )}
    </span>
  );
}
