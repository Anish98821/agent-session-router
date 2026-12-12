// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RECENT_LIMIT, SessionRail } from '../../../webui/src/components/SessionRail.tsx';
import type { SessionRecord } from '../../../src/types.js';

function session(over: Partial<SessionRecord> & { id: string }): SessionRecord {
  return {
    agentType: 'claude',
    status: 'running',
    createdAt: '2026-07-28T00:00:00.000Z',
    updatedAt: '2026-07-28T00:00:00.000Z',
    workDir: 'C:\\Projects\\demo',
    metadata: {},
    adapterInfo: {},
    ...over,
  } as SessionRecord;
}

const SESSIONS = [
  session({
    id: 'a',
    workDir: 'C:\\Projects\\router',
    projectRoot: 'C:\\Projects\\router',
    createdAt: '2026-07-29T00:00:00.000Z',
  }),
  session({
    id: 'b',
    workDir: 'C:\\Projects\\router\\webui',
    projectRoot: 'C:\\Projects\\router',
    createdAt: '2026-07-28T00:00:00.000Z',
  }),
  session({
    id: 'c',
    workDir: 'C:\\Projects\\other',
    projectRoot: 'C:\\Projects\\other',
    createdAt: '2026-07-27T00:00:00.000Z',
  }),
  session({
    id: 'd',
    name: 'finished one',
    workDir: 'C:\\Projects\\router',
    projectRoot: 'C:\\Projects\\router',
    createdAt: '2026-07-26T00:00:00.000Z',
    status: 'stopped',
  }),
];

function renderRail(over: Partial<React.ComponentProps<typeof SessionRail>> = {}) {
  const props = {
    sessions: SESSIONS,
    selectedId: null,
    error: null,
    loading: false,
    onSelect: vi.fn(),
    onViewAll: vi.fn(),
    ...over,
  };
  render(<SessionRail {...props} />);
  return props;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

const rowLabels = () =>
  screen
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.truncate')?.textContent);

describe('SessionRail (Recent sessions)', () => {
  it('shows the top 3 under Recent sessions, live ones first', () => {
    renderRail();
    expect(screen.getByRole('button', { name: /Recent sessions/ })).toBeTruthy();
    // a, b, c are running (newest first); d is stopped and sits past the cap.
    expect(rowLabels()).toEqual(['a', 'webui', 'c']);
    expect(screen.queryByText('finished one')).toBeNull();
  });

  it('has no project switcher and no agent/status filters', () => {
    renderRail();
    expect(screen.queryByLabelText('Filter by agent')).toBeNull();
    expect(screen.queryByLabelText('Filter by status')).toBeNull();
    expect(screen.queryByText('All projects')).toBeNull();
  });

  it('selects a session when its row is clicked', async () => {
    const user = userEvent.setup();
    const props = renderRail();
    await user.click(screen.getByText('webui'));
    expect(props.onSelect).toHaveBeenCalledWith('b');
  });

  it('marks the open session as the current page', () => {
    renderRail({ selectedId: 'b' });
    expect(screen.getByText('webui').closest('button')?.getAttribute('aria-current')).toBe('page');
  });

  it('collapses and stays collapsed across a remount', async () => {
    const user = userEvent.setup();
    renderRail();
    await user.click(screen.getByRole('button', { name: /Recent sessions/ }));
    expect(screen.queryByText('webui')).toBeNull();
    cleanup();
    renderRail();
    expect(screen.queryByText('webui')).toBeNull();
  });

  it('caps the list and sends View all to the All sessions page', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: RECENT_LIMIT + 3 }, (_, i) =>
      session({ id: `s${i}`, name: `job ${i}`, status: 'stopped' }),
    );
    const props = renderRail({ sessions: many });
    expect(screen.queryByText(`job ${RECENT_LIMIT}`)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'View all' }));
    expect(props.onViewAll).toHaveBeenCalled();
  });

  it('offers no View all when everything already fits', () => {
    renderRail({ sessions: SESSIONS.slice(0, 2) });
    expect(screen.queryByRole('button', { name: 'View all' })).toBeNull();
  });

  it('never hides the open session behind View all', () => {
    const many = Array.from({ length: RECENT_LIMIT + 3 }, (_, i) =>
      session({ id: `s${i}`, name: `job ${i}`, status: 'stopped' }),
    );
    renderRail({ sessions: many, selectedId: `s${RECENT_LIMIT + 1}` });
    expect(screen.getByText(`job ${RECENT_LIMIT + 1}`)).toBeTruthy();
  });

  it('prefers the name when the operator set one', () => {
    renderRail({ sessions: [session({ id: 'x', name: 'nightly build' })] });
    expect(screen.getByText('nightly build')).toBeTruthy();
  });

  it('ignores a stale metadata.name, so the rail cannot contradict the server', () => {
    renderRail({
      sessions: [session({ id: 'x', metadata: { name: 'cleared long ago' } })],
    });
    expect(screen.queryByText('cleared long ago')).toBeNull();
  });

  it('says so when there are no sessions', () => {
    renderRail({ sessions: [] });
    expect(screen.getByText('No sessions yet')).toBeTruthy();
  });
});
