// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from '../../../webui/src/components/SettingsDialog';

/**
 * The reveal is one-shot by construction: the server returns a key's plaintext
 * exactly once and keeps only a hash. So anything that wipes it after creation
 * doesn't just look wrong — it loses the secret permanently.
 *
 * That is what happened live: `refresh` depended on the `onAuthChanged` prop,
 * App passes an inline lambda, so the reset-on-open effect re-fired on the
 * parent re-render triggered by the create call and cleared `fresh` before the
 * value could be copied. Same bug class as the innerHTML rebuilds that ate the
 * composer's text.
 */

const TOKEN = 'asr_abcd1234_the-secret-value_with_underscores';

/**
 * Stateful on purpose. The wipe only fires when `authRequired` actually
 * CHANGES in the parent — i.e. on the very first key, when auth goes from off
 * to on. A mock that reports `required: true` from the start re-renders the
 * parent once on open and then never again, so React bails out of the state
 * update and the bug hides. That is the trap this test was written around, and
 * it was verified to fail against the unfixed component.
 */
const state = { hasKeys: false };

vi.mock('../../../webui/src/api', () => ({
  authStatus: vi.fn(async () => ({
    required: state.hasKeys,
    source: state.hasKeys ? 'stored' : 'none',
    canManageKeys: true,
  })),
  listKeys: vi.fn(async () => ({
    keys: state.hasKeys
      ? [
          {
            id: 'abcd1234',
            name: 'laptop-browser',
            scope: 'admin',
            createdAt: new Date().toISOString(),
            lastUsedAt: null,
          },
        ]
      : [],
    currentKeyId: 'abcd1234',
  })),
  createKey: vi.fn(async (name: string, scope: string) => {
    state.hasKeys = true;
    return {
      token: TOKEN,
      key: {
        id: 'abcd1234',
        name,
        scope,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    };
  }),
  revokeKey: vi.fn(async () => null),
  clearToken: vi.fn(async () => null),
}));

/** Mirrors how App actually mounts it: an inline callback that changes identity
 * on every render, and parent state that the callback updates. */
function Host() {
  const [, setAuthRequired] = useState(false);
  return (
    <SettingsDialog
      open
      onClose={() => {}}
      onAuthChanged={(status) => setAuthRequired(status.required)}
    />
  );
}

describe('SettingsDialog', () => {
  beforeEach(() => {
    state.hasKeys = false;
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn(async () => undefined) },
    });
    // jsdom implements neither of these on dialogs/elements.
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = () => {};
    }
  });

  afterEach(() => vi.clearAllMocks());

  it('keeps the created key visible after the parent re-renders', async () => {
    render(<Host />);

    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: 'github-actions' } });
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    const field = (await screen.findByDisplayValue(TOKEN)) as HTMLInputElement;

    // The parent's state update (and the refresh that follows creation) must
    // not take the value away again.
    await waitFor(() => expect(screen.getByText(/only time it is shown/i)).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.getByDisplayValue(TOKEN)).toBe(field);
  });

  it('copies to the clipboard immediately on creation', async () => {
    render(<Host />);

    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'ci' } });
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    // The value exists for one moment only; making the operator reach for it is
    // how it gets lost.
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(TOKEN));
  });

  it('will not offer to revoke the only admin key', async () => {
    state.hasKeys = true;
    render(<Host />);
    const button = await screen.findByRole('button', { name: /cannot revoke laptop-browser/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
