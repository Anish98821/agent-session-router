// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from '../../../webui/src/components/SettingsPage';

/**
 * The reveal is one-shot by construction: the server returns a key's plaintext
 * exactly once and keeps only a hash. So anything that wipes it after creation
 * doesn't just look wrong — it loses the secret permanently.
 *
 * That is what happened live: `refresh` depended on the `onAuthChanged` prop,
 * App passes an inline lambda, so the load effect re-fired on the parent
 * re-render triggered by the create call and cleared `fresh` before the value
 * could be copied. Same bug class as the innerHTML rebuilds that ate the
 * composer's text.
 */

const TOKEN = 'asr_abcd1234_the-secret-value_with_underscores';

/**
 * Stateful on purpose. The wipe only fires when `authRequired` actually
 * CHANGES in the parent — i.e. on the very first key, when auth goes from off
 * to on. A mock that reports `required: true` from the start re-renders the
 * parent once on mount and then never again, so React bails out of the state
 * update and the bug hides. That is the trap this test was written around: its
 * first version passed against the broken component. Verified to fail against
 * it once the mock became stateful.
 */
const state = { hasKeys: false, primary: false };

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
            primary: state.primary,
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
}));

/** Mirrors how App actually mounts it: an inline callback that changes identity
 * on every render, and parent state that the callback updates. */
function Host() {
  const [, setAuthRequired] = useState(false);
  return <SettingsPage onAuthChanged={(status) => setAuthRequired(status.required)} />;
}

describe('SettingsPage', () => {
  beforeEach(() => {
    state.hasKeys = false;
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = () => {};
    }
  });

  // Explicit, matching the other webui tests: this project does not enable
  // vitest globals, so RTL's automatic cleanup never runs and renders pile up.
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('keeps the created key visible after the parent re-renders', async () => {
    render(<Host />);

    // No key yet: the first one is created like any other.
    fireEvent.click(await screen.findByRole('button', { name: /new key/i }));
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: 'github-actions' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    const field = (await screen.findByDisplayValue(TOKEN)) as HTMLInputElement;
    await waitFor(() => expect(screen.getByText(/won.t be shown again/i)).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.getByDisplayValue(TOKEN)).toBe(field);
  });

  it('copies to the clipboard immediately on creation', async () => {
    render(<Host />);

    // No key yet: the first one is created like any other.
    fireEvent.click(await screen.findByRole('button', { name: /new key/i }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'ci' } });
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    // The value exists for one moment only; making the operator reach for it is
    // how it gets lost.
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(TOKEN));
  });

  it('offers rotate, never revoke, on the main key', async () => {
    state.hasKeys = true;
    state.primary = true;
    try {
      render(<Host />);
      expect(await screen.findByRole('button', { name: /rotate laptop-browser/i })).toBeTruthy();
      expect(screen.getByText('Main')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /revoke laptop-browser/i })).toBeNull();
    } finally {
      state.primary = false;
    }
  });

  it('will not offer to revoke the only admin key', async () => {
    state.hasKeys = true;
    render(<Host />);
    const button = await screen.findByRole('button', { name: /cannot revoke laptop-browser/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('uses switches and dialogs, not inline forms', async () => {
    render(<Host />);
    await screen.findByRole('switch', { name: /require pin/i });
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByLabelText('PIN')).toBeNull();

    fireEvent.click(screen.getByRole('switch', { name: /require pin/i }));
    expect(await screen.findByRole('dialog', { name: /set pin/i })).toBeTruthy();
  });

  it('offers no way to turn authentication off', async () => {
    state.hasKeys = true;
    render(<Host />);
    await screen.findByRole('button', { name: /new key/i });
    expect(screen.queryByRole('switch', { name: /require a key/i })).toBeNull();
    expect(screen.queryByText(/turn off authentication/i)).toBeNull();
  });

  it('is titled like every other sidebar destination, with no back link', async () => {
    // Settings sits in the always-visible sidebar, so a "back to sessions"
    // link would be a second way to do what the nav already does.
    render(<Host />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /sessions/i })).toBeNull();
  });
});
