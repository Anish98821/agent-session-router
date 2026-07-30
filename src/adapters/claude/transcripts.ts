import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where Claude Code keeps its own conversation transcripts.
 *
 * This layout is an *undocumented implementation detail* of the CLI, not a
 * contract. Everything here is therefore a best-effort hint used to decide
 * whether to offer a Resume action — never a gate that blocks one on its own.
 * If the layout changes, the worst outcome should be a Resume button that is
 * missing (and a resume attempt that fails with a real error), not a router
 * that refuses to work. */
function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
}

/** Claude Code names a project directory after its cwd with every
 * non-alphanumeric character replaced by a dash, so
 * `C:\Projects\agent-session-router` becomes
 * `C--Projects-agent-session-router`. */
export function projectSlug(workDir: string): string {
  return workDir.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Absolute path of the transcript for `claudeSessionId`, or undefined if no
 * such file can be found.
 *
 * Tries the slug directory first, then falls back to scanning the projects
 * directory for the uuid. The fallback exists because the slug rule is
 * inferred from observed directory names rather than documented: a transcript
 * found under an unexpected slug is still a resumable transcript, and the scan
 * is over a couple of dozen directories, not a filesystem walk.
 */
export function findTranscript(workDir: string, claudeSessionId: string): string | undefined {
  const projectsDir = path.join(claudeConfigDir(), 'projects');
  const fileName = `${claudeSessionId}.jsonl`;

  const direct = path.join(projectsDir, projectSlug(workDir), fileName);
  if (fs.existsSync(direct)) return direct;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return undefined;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(projectsDir, entry.name, fileName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function hasTranscript(workDir: string, claudeSessionId: string): boolean {
  return findTranscript(workDir, claudeSessionId) !== undefined;
}
