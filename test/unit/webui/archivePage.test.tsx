// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ArchivePage } from '../../../webui/src/components/ArchivePage.tsx';
import type { SessionRecord } from '../../../src/types.js';

function session(over: Partial<SessionRecord> & { id: string }): SessionRecord {
  return {
    agentType: 'claude',
    status: 'stopped',
    createdAt: '2026-07-28T00:00:00.000Z',
    updatedAt: '2026-07-28T00:00:00.000Z',
    workDir: 'C:\\Projects\\router',
    projectRoot: 'C:\\Projects\\router',
    metadata: {},
    adapterInfo: {},
    ...over,
  } as SessionRecord;
}

const SESSIONS = [
  session({ id: 'live', name: 'still going', status: 'running' }),
  session({ id: 'boot', name: 'coming up', status: 'starting' }),
  session({ id: 'a', name: 'nightly deploy' }),
  session({
    id: 'b',
    name: 'broken one',
    status: 'error',
    lastError: 'Channel did not become healthy within 45000ms',
  }),
  session({
    id: 'c',
    name: 'other project run',
    workDir: 'C:\\Projects\\other',
    projectRoot: 'C:\\Projects\\other',
  }),
];

function renderArchive(over: Partial<React.ComponentProps<typeof ArchivePage>> = {}) {
  const props = {
    sessions: SESSIONS,
    loading: false,
    error: null,
    onSelectSession: vi.fn(),
    onSelectProject: vi.fn(),
    ...over,
  };
  render(<ArchivePage {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
});

describe('ArchivePage', () => {
  it('holds finished sessions and never the live ones', () => {
    // Membership is derived from status, not an archived flag, so this page
    // cannot disagree with the rail about what it contains.
    renderArchive();
    expect(screen.getByText('nightly deploy')).toBeTruthy();
    expect(screen.getByText('broken one')).toBeTruthy();
    expect(screen.queryByText('still going')).toBeNull();
    expect(screen.queryByText('coming up')).toBeNull();
  });

  it('groups by project and can scope the rail to one', async () => {
    const user = userEvent.setup();
    const props = renderArchive();
    await user.click(screen.getByRole('button', { name: 'Show other in the rail' }));
    expect(props.onSelectProject).toHaveBeenCalledWith('C:\\Projects\\other');
  });

  it('opens a session', async () => {
    const user = userEvent.setup();
    const props = renderArchive();
    await user.click(screen.getByText('nightly deploy'));
    expect(props.onSelectSession).toHaveBeenCalledWith('a');
  });

  it('shows why an errored session is here without needing a click', () => {
    // Chasing a failure is the main reason to open this page at all.
    renderArchive();
    expect(screen.getByText(/did not become healthy/)).toBeTruthy();
  });

  it('filters, and says so when nothing matches', async () => {
    const user = userEvent.setup();
    renderArchive();
    const box = screen.getByRole('textbox', { name: 'Filter archived sessions' });

    await user.type(box, 'nightly');
    expect(screen.getByText('nightly deploy')).toBeTruthy();
    expect(screen.queryByText('broken one')).toBeNull();

    await user.clear(box);
    await user.type(box, 'zzz');
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it('distinguishes an empty archive from a filtered-out one', () => {
    renderArchive({ sessions: [SESSIONS[0]] });
    expect(screen.getByText(/Sessions arrive when they stop/)).toBeTruthy();
    // No filter box to offer when there is nothing to filter.
    expect(screen.queryByRole('textbox', { name: 'Filter archived sessions' })).toBeNull();
  });

  it('surfaces a list error rather than claiming the archive is empty', () => {
    renderArchive({ error: 'connection refused', sessions: [] });
    expect(screen.getByText(/connection refused/)).toBeTruthy();
  });
});
