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
  // Running, so it renders INSIDE its project group. The rail only lists live
  // sessions inline now; finished ones go under "Recently stopped".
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
    filters: { agentType: '', status: '' },
    onFiltersChange: vi.fn(),
    onSelect: vi.fn(),
    onNewSessionIn: vi.fn(),
    // null is "all projects" — the grouped view these tests were written
    // against, which is still what the rail shows until a project is picked.
    selectedProject: null,
    onSelectProject: vi.fn(),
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
    // router holds 3 sessions, 2 of them running; other holds 1, running. The
    // ratio counts the group's WHOLE membership, not just the rows rendered
    // inline — otherwise every project reports n/n and it stops meaning
    // anything now that finished sessions are listed separately.
    renderRail();
    const routerHeader = screen.getByRole('button', { name: 'router project' });
    expect(within(routerHeader).getByText('router')).toBeTruthy();
    expect(within(routerHeader).getByText('2/3')).toBeTruthy();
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

  it('shows only live sessions in the groups, finished ones under one separator', () => {
    // The complaint this fixes: stopped and errored sessions accumulate
    // forever while running ones do not, so inline they bury the live work.
    renderRail();

    const routerGroup = screen
      .getByRole('button', { name: 'router project' })
      .closest('section')!;
    expect(within(routerGroup).queryByText('finished one')).toBeNull();

    // It is still on screen — just below the one separator, not in the project.
    expect(screen.getByText('Recently stopped')).toBeTruthy();
    expect(screen.getByText('finished one')).toBeTruthy();
  });

  it('keeps three finished sessions inline and expands the rest in place', async () => {
    const user = userEvent.setup();
    const finished = [0, 1, 2, 3, 4].map((i) =>
      session({
        id: `f${i}`,
        name: `finished ${i}`,
        status: 'stopped',
        createdAt: `2026-07-2${5 - i}T00:00:00.000Z`,
      }),
    );
    renderRail({ sessions: [SESSIONS[0], ...finished] });

    // Newest three, by createdAt — the same ordering as everywhere else.
    expect(screen.getByText('finished 0')).toBeTruthy();
    expect(screen.getByText('finished 2')).toBeTruthy();
    expect(screen.queryByText('finished 3')).toBeNull();

    await user.click(screen.getByRole('button', { name: /show 2 more/i }));
    expect(screen.getByText('finished 4')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /show less/i }));
    expect(screen.queryByText('finished 4')).toBeNull();
  });

  it('does not cap finished sessions when the operator filtered FOR them', () => {
    // Asking to see stopped sessions and being shown three of nine would be
    // the interface arguing with an explicit instruction.
    const finished = [0, 1, 2, 3, 4].map((i) =>
      session({ id: `f${i}`, name: `finished ${i}`, status: 'stopped' }),
    );
    renderRail({ sessions: finished, filters: { agentType: '', status: 'stopped' } });

    expect(screen.getByText('finished 4')).toBeTruthy();
    expect(screen.queryByText('Recently stopped')).toBeNull();
    expect(screen.queryByRole('button', { name: /more$/i })).toBeNull();
  });

  it('says nothing is running when only finished sessions exist', () => {
    renderRail({
      sessions: [session({ id: 'z', status: 'stopped', workDir: 'C:\\Projects\\router' })],
    });
    expect(screen.getByText('Nothing running')).toBeTruthy();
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

describe('SessionRail scoped to one project', () => {
  it('shows only that project, flat, with no group headers', () => {
    renderRail({ selectedProject: 'C:\\Projects\\router' });

    // Its two sessions are there...
    expect(screen.getByText('webui')).toBeTruthy();
    expect(screen.getByText('a')).toBeTruthy();
    // ...the other project's is not...
    expect(screen.queryByText('c')).toBeNull();
    // ...and the group header is gone: inside a single project it would only
    // repeat what the switcher above it already says, and its collapse control
    // could then hide the very rows the operator asked to see.
    expect(screen.queryByRole('button', { name: 'router project' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'other project' })).toBeNull();
  });

  it('aims the "+" at the scoped project without needing a group header', () => {
    const props = renderRail({ selectedProject: 'C:\\Projects\\router' });
    screen.getByRole('button', { name: 'New session in router' }).click();
    expect(props.onNewSessionIn).toHaveBeenCalledWith('C:\\Projects\\router');
  });

  it('keeps the scope when a filter hides the project, and names it from the path', () => {
    // A scoped project absent from the list means either "its last session was
    // removed" or "the status filter excluded all of them" — indistinguishable
    // from the client. Auto-resetting would silently discard the operator's
    // choice every time they filtered by a status that project lacks, so the
    // scope survives and the switcher still names it.
    const props = renderRail({
      selectedProject: 'C:\\Projects\\router',
      sessions: [SESSIONS[2]], // only the 'other' project came back
    });

    expect(props.onSelectProject).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Switch project/ }).textContent).toContain('router');
  });

  it('offers a way back instead of claiming there are no sessions', async () => {
    const user = userEvent.setup();
    // Saying "no sessions yet" — the unscoped empty message — reads as a bug
    // when the switcher above it is counting sessions. The scoped case gets its
    // own message, and an exit.
    const props = renderRail({
      selectedProject: 'C:\\Projects\\router',
      sessions: [SESSIONS[2]],
    });

    expect(screen.queryByText(/No sessions yet/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show all projects' }));
    expect(props.onSelectProject).toHaveBeenCalledWith(null);
  });

  it('treats an unset scope as all projects rather than a match-nothing filter', () => {
    // undefined compares unequal to the null sentinel, so an unset prop used to
    // read as "a project is selected" and emptied the rail.
    renderRail({ selectedProject: undefined as unknown as null });
    expect(screen.getByRole('button', { name: 'router project' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'other project' })).toBeTruthy();
  });
});

describe('ProjectSwitcher', () => {
  it('names the current scope and switches to another project', async () => {
    const user = userEvent.setup();
    const props = renderRail({ selectedProject: 'C:\\Projects\\router' });

    const trigger = screen.getByRole('button', { name: /Switch project/ });
    expect(trigger.textContent).toContain('router');

    await user.click(trigger);
    await user.click(within(screen.getByRole('listbox')).getByText('other'));
    expect(props.onSelectProject).toHaveBeenCalledWith('C:\\Projects\\other');
  });

  it('offers an explicit All projects entry, so grouping stays reachable', async () => {
    const user = userEvent.setup();
    const props = renderRail({ selectedProject: 'C:\\Projects\\router' });

    await user.click(screen.getByRole('button', { name: /Switch project/ }));
    await user.click(within(screen.getByRole('listbox')).getByText('All projects'));
    expect(props.onSelectProject).toHaveBeenCalledWith(null);
  });
});
