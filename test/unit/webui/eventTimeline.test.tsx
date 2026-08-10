// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { EventTimeline, mergeTimeline } from '../../../webui/src/components/EventTimeline.tsx';
import type { AdapterEvent, EventContent, ReplyEvent } from '../../../src/types.js';

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function event(content: EventContent, id = 'evt_1'): AdapterEvent {
  return { id, sessionId: 'sess_1', content, receivedAt: '2026-08-10T00:00:00.000Z' };
}

function reply(text: string, id = 'rep_1'): ReplyEvent {
  return { id, sessionId: 'sess_1', text, receivedAt: '2026-08-10T00:00:01.000Z' };
}

function renderTimeline(events: AdapterEvent[], replies: ReplyEvent[] = []) {
  render(<EventTimeline items={mergeTimeline(events, replies)} />);
}

describe('EventTimeline content blocks (task 0061)', () => {
  afterEach(cleanup);

  it('renders a bare string, which is still the common case', () => {
    // Not a legacy path: every plain-text sender and the lenient raw-body route
    // produce a string. If this branch ever goes away, most traffic goes with it.
    renderTimeline([event('build #42 failed on main')]);
    expect(screen.getByText('build #42 failed on main')).toBeTruthy();
  });

  it('renders a text block identically to a bare string', () => {
    renderTimeline([event([{ type: 'text', text: 'build #42 failed on main' }])]);
    expect(screen.getByText('build #42 failed on main')).toBeTruthy();
  });

  it('renders an image block as a data URL built from its mimeType and data', () => {
    renderTimeline([
      event([
        { type: 'text', text: 'here is the annotated screenshot' },
        { type: 'image', data: PNG_1X1, mimeType: 'image/png' },
      ]),
    ]);

    expect(screen.getByText('here is the annotated screenshot')).toBeTruthy();
    const img = screen.getByRole('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`data:image/png;base64,${PNG_1X1}`);
  });

  it('shows an unrecognised block instead of rendering nothing', () => {
    // A silently blank timeline row is the worst way to discover the contract
    // moved. Showing the raw block makes a drift visible.
    renderTimeline([event([{ type: 'video', src: 'x' }] as unknown as EventContent)]);
    expect(screen.getByText(/"type": "video"/)).toBeTruthy();
  });

  it('keeps replies on the text path', () => {
    // ReplyEvent.text is a string by contract; only AdapterEvent.content was
    // widened. If replies ever start arriving as blocks, this is the test that
    // should be updated rather than the component quietly coping.
    renderTimeline([], [reply('most likely src/routes/terminal.ts')]);
    expect(screen.getByText('most likely src/routes/terminal.ts')).toBeTruthy();
  });
});
