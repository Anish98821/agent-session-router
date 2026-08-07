// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionRail } from '../../../webui/src/components/SessionRail.tsx';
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
    status: 'stopped',
  }),
  session({
    id: 'c',
    workDir: 'C:\\Projects\\other',
    projectRoot: 'C:\\Projects\\other',
    createdAt: '2026-07-27T00:00:00.000Z',
  }),
];

function renderRail(over: Partial<React.ComponentProps<typeof SessionRail>> = {}) {
  const props = {
    sessions: SESSIONS,
    selectedId: null,
    error: null,
    loading: false,
    filters: { agentType: '', status: '' },
    onFiltersChange: vi.fn(),
    onSelect: vi.fn(),
    onNewSessionIn: vi.fn(),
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

describe('SessionRail project grouping', () => {
  it('groups sessions under their project and reports running/total', () => {
    // router holds 2 sessions, 1 running; other holds 1, running.
    renderRail();
    const routerHeader = screen.getByRole('button', { name: 'router project' });
    expect(within(routerHeader).getByText('router')).toBeTruthy();
    expect(within(routerHeader).getByText('1/2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'other project' })).toBeTruthy();
  });

  it('spawns into the project the "+" belongs to', () => {
    // The whole point of the per-project button: no folder-picker round trip.
    const props = renderRail();
    screen.getByRole('button', { name: 'New session in router' }).click();
    expect(props.onNewSessionIn).toHaveBeenCalledWith('C:\\Projects\\router');
  });

  it('labels rows so siblings in one project are distinguishable', () => {
    // A row must not simply repeat its group header — that was the flaw the
    // first cut of this UI actually shipped with. 'b' lives in a
    // subdirectory so it is named by the relative path; 'a' sits at the
    // project root, so it falls back to its short id.
    renderRail();
    expect(screen.getByText('webui')).toBeTruthy();
    expect(screen.getByText('a')).toBeTruthy();
    // 'router' appears once, as the group header — not once per row.
    expect(screen.getAllByText('router')).toHaveLength(1);
  });

  it('collapses a project and keeps it collapsed across a remount', async () => {
    const user = userEvent.setup();
    renderRail();

    const toggle = screen.getByRole('button', { name: 'router project' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await user.click(toggle);
    expect(screen.queryByText('webui')).toBeNull();

    // Remount, as a reload would. A group that silently unfolds itself makes
    // the control feel broken.
    cleanup();
    renderRail();
    expect(screen.queryByText('webui')).toBeNull();
    // Collapsing one project must not fold the others.
    expect(screen.getByRole('button', { name: 'other project' })).toBeTruthy();
    expect(screen.getByText('c')).toBeTruthy();
  });

  it('reveals a selected session that sits inside a collapsed project', async () => {
    const user = userEvent.setup();
    renderRail();

    await user.click(screen.getByRole('button', { name: 'router project' }));
    expect(screen.queryByText('webui')).toBeNull();

    // Jumping from the command palette must not land on a hidden row.
    cleanup();
    renderRail({ selectedId: 'b' });
    expect(screen.getByText('webui')).toBeTruthy();
  });

  it('names status in words, not only in colour', () => {
    // The design puts all of its colour into status, which makes the text
    // label the difference between readable and unreadable.
    renderRail();
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0);
    expect(screen.getByText('Stopped')).toBeTruthy();
  });

  it('prefers the name when the operator set one', () => {
    renderRail({ sessions: [session({ id: 'x', name: 'nightly build' })] });
    expect(screen.getByText('nightly build')).toBeTruthy();
  });

  it('ignores a stale metadata.name, so the rail cannot contradict the server', () => {
    // `metadata.name` is an INPUT alias only: the server promotes it onto the
    // field when it restores a record, and strips it on any rename. A client
    // that still read the bag would resurrect a name the operator had cleared —
    // which is exactly the bug SessionRegistry.rename deletes the alias to stop.
    renderRail({
      sessions: [session({ id: 'x', metadata: { name: 'cleared long ago' } })],
    });
    expect(screen.queryByText('cleared long ago')).toBeNull();
  });

  it('still renders sessions from records with no projectRoot', () => {
    // Records written before grouping existed fall back to their workDir.
    renderRail({ sessions: [session({ id: 'old1', workDir: 'C:\\Projects\\legacy' })] });
    expect(screen.getByRole('button', { name: 'legacy project' })).toBeTruthy();
    expect(screen.getAllByText('legacy')).toHaveLength(1); // header only
    expect(screen.getByText('Running')).toBeTruthy(); // and its row rendered
  });
});
