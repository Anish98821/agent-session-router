// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ClustersSection } from '../../../webui/src/components/ClustersSection.tsx';
import { EventTimeline, mergeTimeline } from '../../../webui/src/components/EventTimeline.tsx';
import type { ClusterMessage, ClusterSummary, SessionRecord } from '../../../src/types.js';

function session(id: string, name: string, clusterId?: string): SessionRecord {
  return {
    id,
    agentType: 'claude',
    status: 'running',
    createdAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:00:00.000Z',
    workDir: `C:\\Projects\\${name}`,
    name,
    clusterId,
    metadata: {},
    adapterInfo: {},
  };
}

const SESSIONS = [session('sess_a', 'planner', 'clu_1'), session('sess_b', 'builder', 'clu_1'), session('sess_c', 'loner')];
const CLUSTER: ClusterSummary = {
  id: 'clu_1',
  name: 'payments',
  createdAt: '2026-11-25T00:00:00.000Z',
  memberIds: ['sess_a', 'sess_b'],
};

function stubFetch(messages: ClusterMessage[] = []) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.endsWith('/messages') ? messages : url.endsWith('/clusters') ? [CLUSTER] : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}

beforeEach(() => {
  // Radix Select measures and scrolls; jsdom implements neither.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ClustersSection', () => {
  it('draws each member around the router, and nothing outside the cluster', async () => {
    vi.stubGlobal('fetch', stubFetch());
    render(<ClustersSection sessions={SESSIONS} onSelectSession={vi.fn()} />);

    expect(await screen.findByText('payments')).toBeTruthy();
    expect(screen.getByRole('button', { name: /planner/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /builder/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /loner/ })).toBeNull();
  });

  it('lights the links of sessions that just exchanged a message, and lists it', async () => {
    const message: ClusterMessage = {
      id: 'evt_1',
      clusterId: 'clu_1',
      from: 'sess_a',
      to: 'sess_b',
      kind: 'message',
      hop: 1,
      text: 'start on the API',
      at: new Date().toISOString(),
    };
    vi.stubGlobal('fetch', stubFetch([message]));
    const { container } = render(<ClustersSection sessions={SESSIONS} onSelectSession={vi.fn()} />);

    expect(await screen.findByText('start on the API')).toBeTruthy();
    expect(screen.getByText('planner → builder')).toBeTruthy();
    await waitFor(() => expect(container.querySelectorAll('line.stroke-foreground')).toHaveLength(2));
  });

  it('shows an empty state with no clusters', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })),
    );
    render(<ClustersSection sessions={SESSIONS} onSelectSession={vi.fn()} />);
    expect(await screen.findByText('No clusters')).toBeTruthy();
  });
});

describe('EventTimeline with session messages', () => {
  it('says who a message came from and who one went to', () => {
    const items = mergeTimeline(
      [
        {
          id: 'evt_1',
          sessionId: 'sess_b',
          content: 'hello',
          meta: { source: 'session', kind: 'message', from_session: 'sess_a', from_name: 'planner' },
          receivedAt: '2026-11-25T00:00:01.000Z',
        },
        { id: 'evt_2', sessionId: 'sess_b', content: 'webhook', receivedAt: '2026-11-25T00:00:02.000Z' },
      ],
      [
        {
          id: 'rep_1',
          sessionId: 'sess_b',
          text: 'hi back',
          toSession: 'sess_a',
          toName: 'planner',
          receivedAt: '2026-11-25T00:00:03.000Z',
        },
      ],
    );
    render(<EventTimeline items={items} />);
    expect(screen.getByText('In · from planner')).toBeTruthy();
    expect(screen.getByText('In · event')).toBeTruthy();
    expect(screen.getByText('Out · to planner')).toBeTruthy();
  });
});
