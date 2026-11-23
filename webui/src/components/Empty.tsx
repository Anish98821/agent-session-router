import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** The one empty state: an icon, a few words, and at most one action. No
 * paragraphs. If it needs explaining, the interface is wrong, not the copy. */
export function Empty({
  icon: Icon,
  title,
  children,
  className,
  compact = false,
}: {
  icon: LucideIcon;
  title: string;
  /** An optional action — a button or a link. */
  children?: React.ReactNode;
  className?: string;
  /** Tighter, for the sidebar. */
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'gap-2 px-3 py-6' : 'gap-3 px-6 py-12',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'flex items-center justify-center rounded-full bg-muted text-muted-foreground ring-1 ring-border',
          compact ? 'size-8' : 'size-11',
        )}
      >
        <Icon className={compact ? 'size-4' : 'size-5'} strokeWidth={1.75} />
      </span>
      <p className={cn('font-medium text-muted-foreground', compact ? 'text-xs' : 'text-sm')}>
        {title}
      </p>
      {children}
    </div>
  );
}
