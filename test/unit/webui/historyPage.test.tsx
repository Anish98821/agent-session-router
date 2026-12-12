// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HistoryPage } from '../../../webui/src/components/HistoryPage.tsx';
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
  session({ id: 'a', name: 'deploy bot' }),
  session({ id: 'b', name: 'old refactor', status: 'stopped' }),
  session({ id: 'c', name: 'broken spawn', status: 'error' }),
];

function renderPage() {
  const onSelectSession = vi.fn();
  render(<HistoryPage sessions={SESSIONS} loading={false} error={null} onSelectSession={onSelectSession} />);
  return { onSelectSession };
}

afterEach(() => cleanup());

describe('HistoryPage', () => {
  it('lists every session', () => {
    renderPage();
    for (const name of ['deploy bot', 'old refactor', 'broken spawn']) {
      expect(screen.getByText(name)).toBeTruthy();
    }
  });

  it('searches by name', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('Search sessions'), 'refac');
    expect(screen.getByText('old refactor')).toBeTruthy();
    expect(screen.queryByText('deploy bot')).toBeNull();
  });

  it('filters by status', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Error' }));
    expect(screen.getByText('broken spawn')).toBeTruthy();
    expect(screen.queryByText('deploy bot')).toBeNull();
  });

  it('opens a session when its row is clicked', async () => {
    const user = userEvent.setup();
    const { onSelectSession } = renderPage();
    await user.click(screen.getByText('deploy bot'));
    expect(onSelectSession).toHaveBeenCalledWith('a');
  });
});
