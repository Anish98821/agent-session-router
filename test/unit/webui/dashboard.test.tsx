// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DashboardPage } from '../../../webui/src/components/DashboardPage.tsx';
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
    name: 'nightly deploy',
    workDir: 'C:\\Projects\\router',
    projectRoot: 'C:\\Projects\\router',
    createdAt: '2026-07-29T00:00:00.000Z',
  }),
  session({
    id: 'b',
    name: 'spinning up',
    workDir: 'C:\\Projects\\router',
    projectRoot: 'C:\\Projects\\router',
    status: 'starting',
    createdAt: '2026-07-28T12:00:00.000Z',
  }),
  session({
    id: 'c',
    name: 'old failure',
    workDir: 'C:\\Projects\\other',
    projectRoot: 'C:\\Projects\\other',
    status: 'error',
    createdAt: '2026-07-27T00:00:00.000Z',
  }),
  session({
    id: 'd',
    name: 'finished',
    workDir: 'C:\\Projects\\other',
    projectRoot: 'C:\\Projects\\other',
    status: 'stopped',
    createdAt: '2026-07-26T00:00:00.000Z',
  }),
];

function renderDashboard(over: Partial<React.ComponentProps<typeof DashboardPage>> = {}) {
  const props = {
    sessions: SESSIONS,
    loading: false,
    error: null,
    onSelectSession: vi.fn(),
    onSelectProject: vi.fn(),
    onNewSessionIn: vi.fn(),
    ...over,
  };
  render(<DashboardPage {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
});

describe('DashboardPage', () => {
  it('counts STARTING as active, not just running', () => {
    // The most-documented failure mode in this codebase is a session that never
    // finishes starting. A dashboard that omits them from "what is alive" hides
    // exactly the sessions worth looking at.
    renderDashboard();
    const hero = screen.getByText('Active sessions').closest('div')!;
    expect(within(hero).getByText('2')).toBeTruthy();
  });

  it('breaks the counts out per status, including zeroes', () => {
    // Every tile is always present. A tile that vanishes at zero reflows the
    // row on a poll tick and makes "no errors" look like "errors aren't shown".
    renderDashboard({ sessions: [SESSIONS[0]] });
    for (const label of ['Running', 'Starting', 'Error']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it('has no Stopped tile — that number only ever grows and says nothing', () => {
    // Stopped is the resting state of every session that ever existed, so as a
    // headline figure it is noise. It lives in the archive instead: a list you
    // go to, not a number that follows you around.
    renderDashboard({ sessions: [SESSIONS[3]] }); // one stopped session
    // Active view draws no lines for it, so any "Stopped" on screen could only
    // be a tile.
    expect(screen.queryByText('Stopped')).toBeNull();
    expect(screen.getByText('Running')).toBeTruthy();
  });

  it('draws one line per project and only its active stations by default', () => {
    renderDashboard();
    // router has both active sessions; other has only an error and a stopped,
    // so it is not drawn at all while the view is scoped to Active.
    expect(screen.getByRole('button', { name: 'Show router in the rail' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show other in the rail' })).toBeNull();
    expect(screen.getByText('nightly deploy')).toBeTruthy();
    expect(screen.getByText('spinning up')).toBeTruthy();
    expect(screen.queryByText('old failure')).toBeNull();
  });

  it('shows every session once switched to All', async () => {
    const user = userEvent.setup();
    renderDashboard();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByText('old failure')).toBeTruthy();
    expect(screen.getByText('finished')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show other in the rail' })).toBeTruthy();
  });

  it('jumps to a session when its station is clicked', async () => {
    const user = userEvent.setup();
    const props = renderDashboard();
    await user.click(screen.getByText('nightly deploy'));
    expect(props.onSelectSession).toHaveBeenCalledWith('a');
  });

  it('scopes the rail to a project when its line plate is clicked', async () => {
    const user = userEvent.setup();
    const props = renderDashboard();
    await user.click(screen.getByRole('button', { name: 'Show router in the rail' }));
    expect(props.onSelectProject).toHaveBeenCalledWith('C:\\Projects\\router');
  });

  it('spawns into the project a line belongs to', async () => {
    const user = userEvent.setup();
    const props = renderDashboard();
    await user.click(screen.getByRole('button', { name: 'New session in router' }));
    expect(props.onNewSessionIn).toHaveBeenCalledWith('C:\\Projects\\router');
  });

  it('names every station status in words, never colour alone', () => {
    // The design puts all of its colour into status; the word is what makes it
    // readable to anyone who cannot separate teal from amber.
    renderDashboard();
    const line = screen.getByRole('button', { name: 'Show router in the rail' }).closest('li')!;
    expect(within(line).getAllByText('Running').length).toBeGreaterThan(0);
    expect(within(line).getAllByText('Starting').length).toBeGreaterThan(0);
  });

  it('distinguishes "nothing running" from "nothing exists"', async () => {
    const user = userEvent.setup();
    // Sessions exist, none active. Telling the operator to create one would be
    // wrong — the useful move is to widen the view.
    renderDashboard({ sessions: [SESSIONS[2], SESSIONS[3]] });
    expect(screen.getByText(/Nothing is running right now/)).toBeTruthy();

    cleanup();
    renderDashboard({ sessions: [] });
    expect(screen.getByText(/No sessions yet/)).toBeTruthy();
    // And with none at all, All is still empty rather than misleading.
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByText(/No sessions yet/)).toBeTruthy();
  });

  it('surfaces a list error instead of rendering an empty dashboard', () => {
    renderDashboard({ error: 'connection refused', sessions: [] });
    expect(screen.getByText(/connection refused/)).toBeTruthy();
  });
});
