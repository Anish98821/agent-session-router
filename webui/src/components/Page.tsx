import { useEffect } from 'react';
import { cn } from '@/lib/utils';

const WIDTHS = {
  default: 'max-w-4xl',
  wide: 'max-w-5xl',
} as const;

/** The one container every routed page sits in. Before this existed each page
 * picked its own max-width and padding, so moving between Dashboard, Archive
 * and Settings made the content column visibly jump left and right. */
export function Page({
  width = 'default',
  className,
  children,
}: {
  width?: keyof typeof WIDTHS;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('mx-auto px-4 py-6 sm:px-6 sm:py-8', WIDTHS[width], className)}>
      {children}
    </div>
  );
}

/** Title, one line of prose, and an optional slot on the right for actions.
 * Also owns `document.title`, so a tab or a history entry names the page
 * instead of every one reading "agent-session-router". */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <header className="mb-6 flex items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-medium tracking-tight">{title}</h1>
        {description && (
          <p className="mt-1 max-w-2xl font-sans text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    const previous = document.title;
    document.title = title ? `${title} · agent-session-router` : 'agent-session-router';
    return () => {
      document.title = previous;
    };
  }, [title]);
}
