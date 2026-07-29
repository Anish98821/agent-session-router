// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowseDialog } from '../../../webui/src/components/BrowseDialog.tsx';

/** The second bug this rewrite exists to kill:
 *
 * The legacy picker's selectBrowseEntry() had to hand-patch each row's class
 * list instead of re-rendering, because a full innerHTML rebuild detached the
 * <li> the user had just pressed — so the second half of a double-click landed
 * on a replaced element and "open" never fired. CLAUDE.md warns against
 * "simplifying" it back into a re-render.
 *
 * With keyed rows, React updates the class in place and the element survives,
 * so the interaction works without any special-casing. Pinned here. */

const HOME = {
  path: 'C:\\Users\\anish',
  parent: 'C:\\Users',
  roots: ['C:\\'],
  separator: '\\',
  home: 'C:\\Users\\anish',
  entries: [
    { name: 'Projects', path: 'C:\\Users\\anish\\Projects', hidden: false },
    { name: 'Documents', path: 'C:\\Users\\anish\\Documents', hidden: false },
  ],
};

const PROJECTS = {
  ...HOME,
  path: 'C:\\Users\\anish\\Projects',
  parent: 'C:\\Users\\anish',
  entries: [{ name: 'agent-session-router', path: 'C:\\Users\\anish\\Projects\\asr', hidden: false }],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  // The picker moved from native <dialog> to Radix, which renders plain
  // divs — no showModal/close stubs needed any more.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const requested = new URL(url, 'http://localhost').searchParams.get('path');
      if (requested && requested.includes('Projects')) return jsonResponse(PROJECTS);
      if (requested && requested.includes('denied')) {
        return jsonResponse({ error: 'Permission denied: C:\\denied' }, 403);
      }
      return jsonResponse(HOME);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BrowseDialog', () => {
  it('click selects without navigating, and the row element survives the click', async () => {
    const user = userEvent.setup();
    render(
      <BrowseDialog open initialPath="" onCancel={() => {}} onChoose={() => {}} />,
    );

    const row = await screen.findByText('Projects');
    await user.click(row);

    expect(row.className).toContain('selected');
    // Still listing the home directory — a click must not navigate.
    expect(screen.getByText('Documents')).toBeTruthy();
    // The same node the user pressed is still in the document, which is what
    // lets the second half of a double-click land on it.
    expect(screen.getByText('Projects')).toBe(row);
    expect(row.isConnected).toBe(true);
  });

  it('double-click opens the folder', async () => {
    const user = userEvent.setup();
    render(
      <BrowseDialog open initialPath="" onCancel={() => {}} onChoose={() => {}} />,
    );

    const row = await screen.findByText('Projects');
    await user.dblClick(row);

    await waitFor(() => expect(screen.getByText('agent-session-router')).toBeTruthy());
  });

  it('"Use this folder" returns the highlighted child, else the listed directory', async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    render(
      <BrowseDialog open initialPath="" onCancel={() => {}} onChoose={(p) => chosen.push(p)} />,
    );

    await screen.findByText('Projects');
    // Nothing highlighted yet -> the directory being listed.
    await user.click(screen.getByText('Use this folder'));
    expect(chosen).toEqual(['C:\\Users\\anish']);

    await user.click(screen.getByText('Projects'));
    await user.click(screen.getByText('Use this folder'));
    expect(chosen[1]).toBe('C:\\Users\\anish\\Projects');
  });

  it('keeps the previous listing on screen when a path is denied', async () => {
    const user = userEvent.setup();
    render(
      <BrowseDialog open initialPath="" onCancel={() => {}} onChoose={() => {}} />,
    );
    await screen.findByText('Projects');

    const pathBox = screen.getByPlaceholderText('Type or paste a path, then press Enter');
    await user.clear(pathBox);
    await user.type(pathBox, 'C:\\denied{Enter}');

    await waitFor(() => expect(screen.getByText(/Permission denied/)).toBeTruthy());
    // Not stranded on an empty dialog: the old listing is still usable...
    expect(screen.getByText('Projects')).toBeTruthy();
    // ...and the path box agrees with what is actually listed.
    expect((pathBox as HTMLInputElement).value).toBe('C:\\Users\\anish');
  });

  it('filters rows and drops a highlight that the filter hides', async () => {
    const user = userEvent.setup();
    render(
      <BrowseDialog open initialPath="" onCancel={() => {}} onChoose={() => {}} />,
    );

    await user.click(await screen.findByText('Documents'));
    expect(screen.getByText('Documents').className).toContain('selected');

    await user.type(screen.getByPlaceholderText('Filter folders…'), 'Proj');

    expect(screen.queryByText('Documents')).toBeNull();
    expect(screen.getByText('Projects')).toBeTruthy();
    // The hidden highlight was dropped, so "Use this folder" falls back to the
    // directory being listed rather than pointing at an invisible row.
    expect(screen.getByText('C:\\Users\\anish')).toBeTruthy();
  });
});
