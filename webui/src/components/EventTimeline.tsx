import { Activity, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { Empty } from '@/components/Empty';
import type { AdapterEvent, ContentBlock, ReplyEvent } from '@/api';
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

function TextBlock({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">{text}</p>;
}

/** An image block, rebuilt into a `data:` URL for display.
 *
 * The src is assembled from `mimeType` and `data`, both of which the server
 * validated (lib/content.ts): the mime type is one of four raster formats and
 * the data is standard base64. That matters here specifically — this content
 * arrived from an external webhook sender, and `image/svg+xml` is deliberately
 * not on the allowlist because an inline SVG can carry script.
 *
 * Bounded by max-h rather than shown at natural size: a screenshot is usually
 * far taller than a timeline row, and one event pushing the rest of the
 * conversation off screen defeats the log. Click opens the full image. */
function ImageBlock({ block }: { block: Extract<ContentBlock, { type: 'image' }> }) {
  const src = `data:${block.mimeType};base64,${block.data}`;
  return (
    <a href={src} target="_blank" rel="noreferrer" className="mt-1 block w-fit">
      <img
        src={src}
        alt="Attached to this event"
        className="max-h-64 w-auto max-w-full rounded border border-border"
        loading="lazy"
      />
    </a>
  );
}

/** Content blocks are dispatched through here rather than rendered inline as a
 * string. This is the branch CLAUDE.md reserved: `AdapterEvent.content` is now
 * `string | ContentBlock[]` (task 0061), and because the timeline already went
 * through a dispatcher, carrying images cost one component rather than a
 * rewrite of the list.
 *
 * The string case is NOT legacy and is not going away — see `EventContent` in
 * src/types.ts. Every sender that posts plain text, and the lenient raw-body
 * path, produce one. */
function EventContent({ content }: { content: unknown }) {
  if (typeof content === 'string') return <TextBlock text={content} />;

  if (Array.isArray(content)) {
    return (
      <div className="space-y-1">
        {(content as ContentBlock[]).map((block, i) => {
          // Blocks have no ids — they are positional parts of one event, and the
          // list is never reordered or spliced, so the index is a stable key.
          if (block?.type === 'text') return <TextBlock key={i} text={block.text} />;
          if (block?.type === 'image') return <ImageBlock key={i} block={block} />;
          return <UnknownContent key={i} content={block} />;
        })}
      </div>
    );
  }

  return <UnknownContent content={content} />;
}

/** Show it rather than swallow it, so a contract change is visible instead of
 * silently rendering nothing. */
function UnknownContent({ content }: { content: unknown }) {
  return (
    <pre className="overflow-x-auto text-xs leading-relaxed text-muted-foreground">
      {JSON.stringify(content, null, 2)}
    </pre>
  );
}

/** Short id for a session we only know by id. */
const shortId = (id: string) => id.replace(/^sess_/, '').slice(0, 8);

/** What the row is: a webhook event, a message from another session in the
 * cluster, a reply, or a message this session sent. Names come from the
 * message itself (from_name / toName), so no session lookup is needed. */
function directionLabel(item: TimelineItem): string {
  if (item.kind === 'event') {
    if (item.meta?.source === 'router') return 'In · router';
    if (item.meta?.source !== 'session') return 'In · event';
    const who = item.meta.from_name || shortId(item.meta.from_session ?? '');
    return item.meta.kind === 'reply' ? `In · reply from ${who}` : `In · from ${who}`;
  }
  if (item.toSession) return `Out · to ${item.toName || shortId(item.toSession)}`;
  return 'Out · reply';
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
      <Empty icon={Activity} title="No activity yet" />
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
                  {directionLabel(item)}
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
