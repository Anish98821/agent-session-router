// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionDetail } from '../../../webui/src/components/SessionDetail.tsx';
import type { SessionRecord } from '../../../src/types.js';

/** The bug this file exists to prevent:
 *
 * The old hand-rolled UI rebuilt the whole detail pane with `innerHTML` on
 * every 3s poll tick, which destroyed the webhook <input> the user was typing
 * into — losing the value, the focus and any IME composition. It carried a
 * ~10-line workaround (capture value+focus immediately before the rebuild, and
 * bail out of rendering entirely while the user was typing) that CLAUDE.md
 * flagged as easy to reintroduce.
 *
 * The React rewrite is supposed to make that workaround unnecessary rather than
 * port it: the input stays mounted across re-renders, so a poll tick cannot
 * touch it. These tests assert that property directly, so nobody can regress it
 * back into a full-subtree rebuild. */

const RUNNING: SessionRecord = {
  id: 'sess_test',
  agentType: 'claude',
  status: 'running',
  createdAt: '2026-07-28T00:00:00.000Z',
  updatedAt: '2026-07-28T00:00:00.000Z',
  workDir: 'C:\\Projects\\demo',
  metadata: {},
  adapterInfo: { channelPort: 5001, pid: 4242, mcpConfigPath: 'C:\\x\\.mcp.json' },
};

let pollCount = 0;

function stubFetch(record: SessionRecord = RUNNING) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/events')) {
      return new Response(JSON.stringify({ events: [], replies: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    pollCount += 1;
    // Return a new object each poll, mimicking a live server whose updatedAt
    // moves — so the component genuinely re-renders on every tick.
    return new Response(
      JSON.stringify({ ...record, updatedAt: `2026-07-28T00:00:${String(pollCount).padStart(2, '0')}.000Z` }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
}

beforeEach(() => {
  pollCount = 0;
  vi.stubGlobal('fetch', stubFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SessionDetail webhook composer', () => {
  it('keeps what the user typed, and their focus, across a poll tick', async () => {
    const user = userEvent.setup();
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    const input = await screen.findByPlaceholderText('Event content...');
    await user.click(input);
    await user.type(input, 'half-typed event');

    expect(document.activeElement).toBe(input);
    const before = pollCount;

    // Let at least one 3s poll land while the field is focused and non-empty.
    await waitFor(() => expect(pollCount).toBeGreaterThan(before), { timeout: 6000 });
    // And let the resulting re-render flush.
    await waitFor(() => expect(screen.getByText(/Updated/)).toBeTruthy());

    expect((input as HTMLInputElement).value).toBe('half-typed event');
    expect(document.activeElement).toBe(input);
    // Same element instance — not replaced by a rebuild.
    expect(screen.getByPlaceholderText('Event content...')).toBe(input);
  }, 15000);

  it('leads with the folder name and keeps the id and pid available', async () => {
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    // The heading is the workDir basename — what a human recognises — not the
    // opaque session id, which moves to the details list.
    expect(await screen.findByRole('heading', { name: 'demo' })).toBeTruthy();
    expect(screen.getByText('sess_test')).toBeTruthy();
    // PID comes out of adapterInfo, which is a union type on the record.
    expect(screen.getAllByText(/4242/).length).toBeGreaterThan(0);
  });

  it('shows the activity log behind its tab', async () => {
    const user = userEvent.setup();
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    await user.click(await screen.findByRole('tab', { name: /Activity/ }));
    expect(await screen.findByText(/Nothing has come through yet/)).toBeTruthy();
  });

  it('offers the terminal for a running pty-backed session', async () => {
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);
    const tab = await screen.findByRole('tab', { name: /Terminal/ });
    expect(tab.getAttribute('data-disabled') !== null || tab.hasAttribute('disabled')).toBe(false);
  });

  it('disables the terminal when there is no live process to attach to', async () => {
    // A stopped or errored session has no pty; the server would refuse the
    // upgrade, so the tab must not offer something that can only fail.
    vi.stubGlobal('fetch', stubFetch({ ...RUNNING, status: 'stopped' }));
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);
    const tab = await screen.findByRole('tab', { name: /Terminal/ });
    expect(tab.getAttribute('data-disabled') !== null || tab.hasAttribute('disabled')).toBe(true);
  });

  it('disables the terminal for an agent with no pty', async () => {
    // Mirrors the route's 501 for adapters that do not implement the optional
    // attachTerminal capability.
    vi.stubGlobal('fetch', stubFetch({ ...RUNNING, agentType: 'codex' }));
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);
    const tab = await screen.findByRole('tab', { name: /Terminal/ });
    expect(tab.getAttribute('data-disabled') !== null || tab.hasAttribute('disabled')).toBe(true);
  });

  it('disables the composer unless the session is running', async () => {
    vi.stubGlobal('fetch', stubFetch({ ...RUNNING, status: 'starting' }));
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    const input = await screen.findByPlaceholderText('Event content...');
    expect((input as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/Session must be running to receive events/)).toBeTruthy();
  });
});

/** Details is where the process wiring is visible now that the signal-path
 * strip is gone, so it carries the same diagnostic promise: a session whose
 * channel never bound says so in words. */
describe('SessionDetail details', () => {
  it('shows the channel port and agent pid from the record', async () => {
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    const details = (await screen.findByText('Details')).closest('section')!;
    expect(details.textContent).toContain('5001');
    expect(details.textContent).toContain('4242');
  });

  it('says "not bound" when the MCP subprocess never bound a port', async () => {
    // The single most-documented failure mode in this codebase: the channel
    // never binds, so the session is useless even though a record exists.
    vi.stubGlobal(
      'fetch',
      stubFetch({ ...RUNNING, status: 'error', adapterInfo: { mcpConfigPath: 'x' } as never }),
    );
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    const details = (await screen.findByText('Details')).closest('section')!;
    expect(details.textContent).toContain('not bound');
    expect(details.textContent).toContain('no process');
  });

  it('no longer renders the signal-path strip', async () => {
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);
    await screen.findByText('Details');
    expect(screen.queryByLabelText('Signal path')).toBeNull();
  });
});

describe('SessionDetail delete flow', () => {
  it('confirms in a dialog before removing, and names what gets killed', async () => {
    const user = userEvent.setup();
    const removed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'DELETE') {
          removed.push(url);
          return new Response(null, { status: 204 });
        }
        if (url.includes('/events')) {
          return new Response(JSON.stringify({ events: [], replies: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(RUNNING), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    let deleted = false;
    render(<SessionDetail sessionId="sess_test" onDeleted={() => (deleted = true)} />);

    await user.click(await screen.findByRole('button', { name: 'Remove session' }));

    // Replaces the old blocking window.confirm(): the guard survives, the
    // blocking-ness does not.
    expect(await screen.findByText('Remove this session?')).toBeTruthy();
    expect(screen.getByText(/kills the claude process/)).toBeTruthy();
    expect(removed).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(removed).toHaveLength(1));
    expect(removed[0]).toContain('/sessions/sess_test');
    expect(deleted).toBe(true);
  }, 15000);
});

describe('SessionDetail rename', () => {
  it('shows the name instead of the folder once one is set', async () => {
    vi.stubGlobal('fetch', stubFetch({ ...RUNNING, name: 'nightly deploy' }));
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    expect(await screen.findByRole('heading', { name: 'nightly deploy' })).toBeTruthy();
    // The path is still right there underneath — a name adds a handle, it does
    // not hide which folder the agent is actually running in.
    expect(screen.getByText('C:\\Projects\\demo')).toBeTruthy();
  });

  it('keeps a half-typed name across a poll tick', async () => {
    // Same bug class as the composer above, and the reason the editor is seeded
    // once from the click rather than synced from `record`: a 3s tick landing
    // mid-rename would otherwise replace what the operator was typing with the
    // server's current name.
    const user = userEvent.setup();
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    await user.click(await screen.findByRole('button', { name: 'Name this session' }));
    const input = screen.getByLabelText('Session name');
    await user.type(input, 'half-typed name');

    const before = pollCount;
    await waitFor(() => expect(pollCount).toBeGreaterThan(before), { timeout: 6000 });

    expect((input as HTMLInputElement).value).toBe('half-typed name');
    expect(screen.getByLabelText('Session name')).toBe(input);
  }, 15000);

  it('PATCHes the new name, and sends null when cleared', async () => {
    const patched: Array<string | null> = [];
    const base = stubFetch({ ...RUNNING, name: 'old name' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patched.push((JSON.parse(String(init.body)) as { name: string | null }).name);
          return new Response(JSON.stringify(RUNNING), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return base(input);
      }),
    );

    const user = userEvent.setup();
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    await user.click(await screen.findByRole('button', { name: 'Rename session' }));
    const input = screen.getByLabelText('Session name');
    await user.clear(input);
    await user.type(input, 'renamed');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual(['renamed']));

    // Emptying the field clears the name, rather than needing a separate
    // control the server would have to understand as a third case.
    await user.click(await screen.findByRole('button', { name: 'Rename session' }));
    await user.clear(screen.getByLabelText('Session name'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual(['renamed', null]));
  }, 20000);

  it('abandons the draft on Escape without sending anything', async () => {
    const patched: string[] = [];
    const base = stubFetch();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patched.push(String(input));
          return new Response(JSON.stringify(RUNNING), { status: 200 });
        }
        return base(input);
      }),
    );

    const user = userEvent.setup();
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    await user.click(await screen.findByRole('button', { name: 'Name this session' }));
    await user.type(screen.getByLabelText('Session name'), 'never mind{Escape}');

    expect(screen.queryByLabelText('Session name')).toBeNull();
    expect(patched).toHaveLength(0);
    expect(await screen.findByRole('heading', { name: 'demo' })).toBeTruthy();
  }, 15000);
});

describe('SessionDetail resume action', () => {
  const STOPPED: SessionRecord = {
    ...RUNNING,
    status: 'stopped',
    lastError: 'Router restarted; the agent process did not survive.',
  };

  it('offers no Resume button when the server did not mark the session resumable', async () => {
    // The transcript may be gone. A button that can only 409 is worse than
    // no button, so the offer follows the server's judgement, not the status.
    vi.stubGlobal('fetch', stubFetch(STOPPED));
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    await screen.findByText(/Router restarted/);
    expect(screen.queryByRole('button', { name: /Resume/ })).toBeNull();
  });

  it('posts to the resume endpoint when the session is resumable', async () => {
    const posted: string[] = [];
    const base = stubFetch({ ...STOPPED, resumable: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push(String(input));
          return new Response(JSON.stringify({ ...STOPPED, status: 'starting' }), {
            status: 202,
            headers: { 'content-type': 'application/json' },
          });
        }
        return base(input);
      }),
    );

    const user = userEvent.setup();
    render(<SessionDetail sessionId="sess_test" onDeleted={() => {}} />);

    await user.click(await screen.findByRole('button', { name: /Resume/ }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toContain('/sessions/sess_test/resume');
  }, 15000);
});
