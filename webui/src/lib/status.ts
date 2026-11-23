import type { SessionStatus } from '@/api';

/** Status is the one thing this interface spends color on, so its presentation
 * lives in exactly one place. `label` is not optional decoration — the design
 * puts all of its color into status, which makes a text label the difference
 * between "readable" and "unreadable to anyone who can't separate green from
 * amber". Never render the dot without it (or an aria-label).
 *
 * `border` tints the WHOLE outline; `edge` tints only the left one. They are
 * separate because a card that carries its status as a full coloured outline
 * turns a list of errored sessions into a wall of rose — the dashboard's
 * stations want a single signal edge against chrome on the other three sides,
 * which `border-*` cannot express on its own. */
export const STATUS_META: Record<
  SessionStatus,
  { label: string; text: string; bg: string; border: string; edge: string; hint: string }
> = {
  running: {
    label: 'Running',
    text: 'text-signal-running',
    bg: 'bg-signal-running',
    border: 'border-signal-running',
    edge: 'border-l-signal-running',
    hint: 'Connected and accepting events.',
  },
  starting: {
    label: 'Starting',
    text: 'text-signal-starting',
    bg: 'bg-signal-starting',
    border: 'border-signal-starting',
    edge: 'border-l-signal-starting',
    hint: 'Waiting for the agent to come up.',
  },
  error: {
    label: 'Error',
    text: 'text-signal-error',
    bg: 'bg-signal-error',
    border: 'border-signal-error',
    edge: 'border-l-signal-error',
    hint: 'The agent failed to start or stopped unexpectedly.',
  },
  stopped: {
    label: 'Stopped',
    text: 'text-signal-stopped',
    bg: 'bg-signal-stopped',
    edge: 'border-l-signal-stopped',
    border: 'border-signal-stopped',
    hint: 'No process attached.',
  },
};

export function statusMeta(status: SessionStatus) {
  return STATUS_META[status] ?? STATUS_META.stopped;
}
