import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import type { AdapterEvent, ReplyEvent } from '@/api';
import { formatRelative, formatTime } from '@/lib/paths';
import { cn } from '@/lib/utils';

export type TimelineItem =
  | ({ kind: 'event' } & AdapterEvent)
  | ({ kind: 'reply' } & ReplyEvent);

export function mergeTimeline(events: AdapterEvent[], replies: ReplyEvent[]): TimelineItem[] {
  return [
    ...events.map((e): TimelineItem => ({ ...e, kind: 'event' })),
    ...replies.map((r): TimelineItem => ({ ...r, kind: 'reply' })),
  ].sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime());
}

/** Content blocks are dispatched through here rather than rendered inline as a
 * string. `AdapterEvent.content` is text-only today, but backlog item 3 extends
 * it to carry image blocks for the screenshot-annotation workflow — routing
 * through a dispatcher now means that lands as one extra branch instead of a
 * timeline rewrite. */
function EventContent({ content }: { content: unknown }) {
  if (typeof content === 'string') {
    return (
      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">{content}</p>
    );
  }
  // Unknown block shape — show it rather than swallowing it, so a contract
  // change is visible instead of silently rendering nothing.
  return (
    <pre className="overflow-x-auto text-xs leading-relaxed text-muted-foreground">
      {JSON.stringify(content, null, 2)}
    </pre>
  );
}

/** The activity log, read as a signal log with direction.
 *
 * Direction is the structural device — inbound events versus outbound replies —
 * because it encodes something true about which way the message travelled.
 * Deliberately no 01/02/03 numbering: the ordering carries no meaning a reader
 * needs beyond time, which the timestamps already give. */
export function EventTimeline({ items }: { items: TimelineItem[] }) {
  if (items.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-border px-4 py-8 text-center">
        <p className="text-sm font-medium">No events yet</p>
        {/* This renders on the Activity tab, where the endpoint is not on
            screen — so it names the Overview tab rather than pointing "above". */}
        <p className="mt-1 font-sans text-sm text-muted-foreground">
          Events sent to this session, and the agent&rsquo;s replies, appear here. Send a test
          event from the Overview tab to try it.
        </p>
      </div>
    );
  }

  return (
    <ul className="space-y-px">
      {items.map((item) => {
        const inbound = item.kind === 'event';
        return (
          <li
            key={`${item.kind}-${item.id}`}
            className="flex gap-3 rounded-md px-2 py-2 hover:bg-accent/40"
          >
            <span
              className={cn(
                'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded',
                inbound ? 'bg-accent text-foreground' : 'bg-transparent text-muted-foreground',
              )}
              aria-hidden
            >
              {inbound ? (
                <ArrowDownLeft className="size-3" />
              ) : (
                <ArrowUpRight className="size-3" />
              )}
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  {inbound ? 'In · event' : 'Out · reply'}
                </span>
                <span
                  className="text-[11px] tabular-nums text-muted-foreground"
                  title={formatTime(item.receivedAt)}
                >
                  {formatRelative(item.receivedAt)}
                </span>
              </div>
              <div className={cn('mt-1', !inbound && 'text-muted-foreground')}>
                <EventContent content={item.kind === 'reply' ? item.text : item.content} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
