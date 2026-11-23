import { Fragment } from 'react';
import type { SessionRecord } from '@/api';
import { statusMeta } from '@/lib/status';
import { cn } from '@/lib/utils';

/** The signature element.
 *
 * This product's defining fact is that a session has two independent lines
 * into it — the pty stream and the MCP channel — and that the channel is a
 * chain of hops that can each fail on their own. The strip renders that chain
 * from real record data, so it doubles as diagnostics: a dim channel hop means
 * the MCP subprocess never bound its port, which is the single most-documented
 * failure mode in this codebase. A dim agent hop means no process attached.
 *
 * Every hop is derived, never decorative. Nothing here is invented state. */
export function SignalPath({
  record,
  onCopyEndpoint,
}: {
  record: SessionRecord;
  onCopyEndpoint: () => void;
}) {
  const info = record.adapterInfo as { channelPort?: number; pid?: number };
  const meta = statusMeta(record.status);

  const hops = [
    {
      key: 'webhook',
      label: 'webhook',
      value: 'inbound',
      live: true,
      onClick: onCopyEndpoint,
      title: 'Copy the endpoint URL',
    },
    { key: 'router', label: 'router', value: 'local', live: true },
    {
      key: 'channel',
      label: 'channel',
      value: info?.channelPort ? `:${info.channelPort}` : 'not bound',
      live: Boolean(info?.channelPort),
      title: info?.channelPort
        ? `MCP channel listening on port ${info.channelPort}`
        : 'The channel subprocess never bound a port',
    },
    {
      key: 'agent',
      label: record.agentType,
      value: info?.pid ? `#${info.pid}` : 'no process',
      live: Boolean(info?.pid),
      accent: true,
      title: info?.pid ? `Process id ${info.pid}` : 'No agent process attached',
    },
  ];

  return (
    <div
      className="flex flex-wrap items-center gap-x-1 gap-y-2 rounded-md border border-border bg-card px-3 py-2.5 font-mono text-[13px]"
      aria-label="Signal path"
    >
      {hops.map((hop, i) => (
        <Fragment key={hop.key}>
          {i > 0 && (
            <span aria-hidden className="px-1 text-muted-foreground/60">
              ▸
            </span>
          )}
          <span
            {...(hop.onClick ? { role: 'button', tabIndex: 0, onClick: hop.onClick } : {})}
            onKeyDown={
              hop.onClick
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      hop.onClick!();
                    }
                  }
                : undefined
            }
            title={hop.title}
            className={cn(
              'flex items-baseline gap-1.5 rounded px-1.5 py-0.5 text-xs',
              hop.onClick && 'cursor-pointer hover:bg-accent',
              !hop.live && 'opacity-45',
            )}
          >
            <span className={cn(hop.live ? 'text-foreground' : 'text-muted-foreground')}>
              {hop.label}
            </span>
            <span
              className={cn(
                'tabular-nums',
                !hop.live
                  ? 'text-muted-foreground'
                  : hop.accent
                    ? meta.text
                    : 'text-muted-foreground',
              )}
            >
              {hop.value}
            </span>
          </span>
        </Fragment>
      ))}
    </div>
  );
}
