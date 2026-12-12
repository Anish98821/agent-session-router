// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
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
    expect(screen.queryByText('Stopped')).toBeNull();
    expect(screen.getByText('Running')).toBeTruthy();
  });

  it('has no Lines section', () => {
    renderDashboard();
    expect(screen.queryByText('Lines')).toBeNull();
    expect(screen.queryByText('nightly deploy')).toBeNull();
  });

  it('surfaces a list error instead of rendering an empty dashboard', () => {
    renderDashboard({ error: 'connection refused', sessions: [] });
    expect(screen.getByText(/connection refused/)).toBeTruthy();
  });
});
