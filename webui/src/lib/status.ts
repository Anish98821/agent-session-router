import type { SessionStatus } from '@/api';

/** Status is the one thing this interface spends color on, so its presentation
 * lives in exactly one place. `label` is not optional decoration — the design
 * puts all of its color into status, which makes a text label the difference
 * between "readable" and "unreadable to anyone who can't separate teal from
 * amber". Never render the dot without it (or an aria-label). */
export const STATUS_META: Record<
  SessionStatus,
  { label: string; text: string; bg: string; border: string; hint: string }
> = {
  running: {
    label: 'Running',
    text: 'text-signal-running',
    bg: 'bg-signal-running',
    border: 'border-signal-running',
    hint: 'Connected and accepting events.',
  },
  starting: {
    label: 'Starting',
    text: 'text-signal-starting',
    bg: 'bg-signal-starting',
    border: 'border-signal-starting',
    hint: 'Waiting for the agent to come up.',
  },
  error: {
    label: 'Error',
    text: 'text-signal-error',
    bg: 'bg-signal-error',
    border: 'border-signal-error',
    hint: 'The agent failed to start or stopped unexpectedly.',
  },
  stopped: {
    label: 'Stopped',
    text: 'text-signal-stopped',
    bg: 'bg-signal-stopped',
    border: 'border-signal-stopped',
    hint: 'No process attached.',
  },
};

export function statusMeta(status: SessionStatus) {
  return STATUS_META[status] ?? STATUS_META.stopped;
}
