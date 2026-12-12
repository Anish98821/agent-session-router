// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const createSession = vi.fn();
vi.mock('../../../webui/src/api', async (orig) => ({
  ...(await orig<object>()),
  createSession: (...args: unknown[]) => createSession(...args),
}));

const { NewSessionDialog } = await import('../../../webui/src/components/NewSessionDialog.tsx');

afterEach(() => {
  cleanup();
  createSession.mockReset();
});

function renderDialog() {
  const onCreated = vi.fn();
  render(
    <NewSessionDialog open onClose={vi.fn()} onCreated={onCreated} defaultWorkDir="C:\Projects\demo" />,
  );
  return { onCreated };
}

describe('NewSessionDialog', () => {
  it('has no metadata field', () => {
    renderDialog();
    expect(screen.queryByText(/metadata/i)).toBeNull();
  });

  it('creates a named session in the prefilled directory', async () => {
    const user = userEvent.setup();
    createSession.mockResolvedValue({ id: 'x' });
    renderDialog();
    await user.type(screen.getByLabelText('Name'), 'deploy');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(createSession).toHaveBeenCalledWith({
      agentType: 'claude',
      name: 'deploy',
      workDir: 'C:\\Projects\\demo',
    });
  });

  it('refuses to create a session without a name', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(createSession).not.toHaveBeenCalled();
  });
});
