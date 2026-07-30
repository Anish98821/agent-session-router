import { describe, expect, it } from 'vitest';
import { groupByProject } from '../../../webui/src/lib/grouping.js';
import { samePath } from '../../../webui/src/lib/paths.js';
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

describe('groupByProject', () => {
  it('collapses a repo and its subdirectories into one project', () => {
    const groups = groupByProject([
      session({ id: 'a', workDir: 'C:\\Projects\\demo', projectRoot: 'C:\\Projects\\demo' }),
      session({ id: 'b', workDir: 'C:\\Projects\\demo\\app', projectRoot: 'C:\\Projects\\demo' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].root).toBe('C:\\Projects\\demo');
    expect(groups[0].name).toBe('demo');
    expect(groups[0].sessions.map((s) => s.id).sort()).toEqual(['a', 'b']);
  });

  it('falls back to workDir for records written before grouping existed', () => {
    // projectRoot is optional on the wire; a missing one must not create an
    // "undefined" group that swallows every legacy session.
    const groups = groupByProject([
      session({ id: 'a', workDir: 'C:\\Projects\\one' }),
      session({ id: 'b', workDir: 'C:\\Projects\\two' }),
    ]);
    expect(groups.map((g) => g.name).sort()).toEqual(['one', 'two']);
  });

  it('counts running sessions per project', () => {
    const groups = groupByProject([
      session({ id: 'a', status: 'running', projectRoot: 'C:\\p' }),
      session({ id: 'b', status: 'stopped', projectRoot: 'C:\\p' }),
      session({ id: 'c', status: 'error', projectRoot: 'C:\\p' }),
    ]);
    expect(groups[0].runningCount).toBe(1);
    expect(groups[0].sessions).toHaveLength(3);
  });

  it('orders by createdAt, never updatedAt, so rows cannot move under a click', () => {
    // updatedAt changes on every status flip and every event. Ordering by it
    // would reshuffle the rail on a 3s poll tick — mid-click.
    const groups = groupByProject([
      session({
        id: 'old',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-30T23:59:00.000Z', // most recently touched
        projectRoot: 'C:\\p',
      }),
      session({
        id: 'new',
        createdAt: '2026-07-29T00:00:00.000Z',
        updatedAt: '2026-07-29T00:00:00.000Z',
        projectRoot: 'C:\\p',
      }),
    ]);
    expect(groups[0].sessions.map((s) => s.id)).toEqual(['new', 'old']);
  });

  it('orders projects by their newest session', () => {
    const groups = groupByProject([
      session({ id: 'a', createdAt: '2026-07-01T00:00:00.000Z', projectRoot: 'C:\\older' }),
      session({ id: 'b', createdAt: '2026-07-29T00:00:00.000Z', projectRoot: 'C:\\newer' }),
    ]);
    expect(groups.map((g) => g.name)).toEqual(['newer', 'older']);
  });
});

describe('samePath', () => {
  it('treats separator and case differences as the same directory', () => {
    // A real record on this machine had workDir "C:/Projects/x" while the
    // server derived projectRoot "C:\\Projects\\x" — string equality would
    // render a session at its own project root as a subdirectory.
    expect(samePath('C:/Projects/x', 'C:\\Projects\\x')).toBe(true);
    expect(samePath('C:\\Projects\\X\\', 'C:\\Projects\\x')).toBe(true);
    expect(samePath('C:\\Projects\\x', 'C:\\Projects\\xy')).toBe(false);
  });
});
