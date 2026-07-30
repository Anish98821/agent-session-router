import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findTranscript, hasTranscript, projectSlug } from '../../src/adapters/claude/transcripts.js';

/**
 * Claude Code's transcript layout is an undocumented implementation detail, so
 * these tests pin our *tolerance* of it as much as the happy path: the lookup
 * decides whether the UI offers a Resume action, and it must degrade to "don't
 * offer" rather than throwing if the layout is not what we expect.
 */
describe('claude transcript lookup', () => {
  let configDir: string;
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR;

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-transcripts-'));
    process.env.CLAUDE_CONFIG_DIR = configDir;
  });

  afterEach(() => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  function writeTranscript(slug: string, uuid: string): string {
    const dir = path.join(configDir, 'projects', slug);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${uuid}.jsonl`);
    fs.writeFileSync(file, '{}\n', 'utf-8');
    return file;
  }

  it('derives the project slug by dashing out non-alphanumerics', () => {
    // Observed: C:\Projects\agent-session-router -> C--Projects-agent-session-router
    expect(projectSlug('C:\\Projects\\agent-session-router')).toBe('C--Projects-agent-session-router');
    expect(projectSlug('/home/anish/code')).toBe('-home-anish-code');
  });

  it('finds a transcript under the expected slug directory', () => {
    const file = writeTranscript('C--Projects-demo', 'uuid-1');
    expect(findTranscript('C:\\Projects\\demo', 'uuid-1')).toBe(file);
    expect(hasTranscript('C:\\Projects\\demo', 'uuid-1')).toBe(true);
  });

  it('still finds a transcript filed under an unexpected slug', () => {
    // The slug rule is inferred, not documented. If it ever changes, a
    // transcript that exists is still resumable — so the lookup falls back to
    // scanning rather than trusting the derived name.
    const file = writeTranscript('some-other-naming-scheme', 'uuid-2');
    expect(findTranscript('C:\\Projects\\demo', 'uuid-2')).toBe(file);
  });

  it('reports no transcript when the conversation was deleted', () => {
    writeTranscript('C--Projects-demo', 'uuid-1');
    expect(hasTranscript('C:\\Projects\\demo', 'uuid-gone')).toBe(false);
  });

  it('returns false rather than throwing when there is no projects directory', () => {
    // A machine that has never run Claude Code, or a relocated config dir.
    process.env.CLAUDE_CONFIG_DIR = path.join(configDir, 'does-not-exist');
    expect(hasTranscript('C:\\Projects\\demo', 'uuid-1')).toBe(false);
  });
});
