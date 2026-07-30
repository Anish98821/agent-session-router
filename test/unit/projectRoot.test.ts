import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveProjectRoot } from '../../src/lib/projectRoot.js';

describe('resolveProjectRoot', () => {
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asr-project-')));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function mkdir(...segments: string[]): string {
    const dir = path.join(root, ...segments);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  it('groups a subdirectory of a repo with the repo itself', () => {
    // The whole point: sessions at `repo/` and `repo/app/` are one project.
    const repo = mkdir('repo');
    fs.mkdirSync(path.join(repo, '.git'));
    const app = mkdir('repo', 'app');

    expect(resolveProjectRoot(app, [root])).toBe(repo);
    expect(resolveProjectRoot(repo, [root])).toBe(repo);
  });

  it('detects a worktree, whose .git is a file rather than a directory', () => {
    // Checking isDirectory() would miss worktrees — the multi-checkout case
    // grouping is most useful for.
    const worktree = mkdir('wt');
    fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: /elsewhere/.git/worktrees/wt', 'utf-8');
    const nested = mkdir('wt', 'src');

    expect(resolveProjectRoot(nested, [root])).toBe(worktree);
  });

  it('falls back to the workDir when no repository encloses it', () => {
    // Every session must have a project, so the UI never needs a null case.
    const plain = mkdir('loose', 'folder');
    expect(resolveProjectRoot(plain, [root])).toBe(plain);
  });

  it('stops at the allowlist boundary instead of walking above it', () => {
    // The resolved root is offered back as the prefilled workDir for "new
    // session in this project". A root above the permitted directories would
    // prefill a path that POST /sessions then refuses with a 403.
    const outerRepo = root;
    fs.mkdirSync(path.join(outerRepo, '.git'));
    const allowed = mkdir('allowed');
    const inner = mkdir('allowed', 'work');

    // The enclosing repo is `root`, but only `allowed` and below is permitted.
    expect(resolveProjectRoot(inner, [allowed])).toBe(inner);
  });

  it('does not treat a sibling with a similar name as a parent', () => {
    // path.relative-based containment, not string prefixes: `allowed-evil`
    // must not count as inside `allowed`.
    const allowed = mkdir('allowed');
    const evil = mkdir('allowed-evil');
    expect(resolveProjectRoot(evil, [allowed])).toBe(evil);
  });
});
