import { spawn, type ChildProcess, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../../lib/logger.js';

/** Same discovery strategy as claude-code-web's ClaudeBridge.findClaudeCommand()
 * (C:\Projects\claude-code-web\src\claude-bridge.js) — check common install
 * locations, fall back to relying on PATH. */
function findClaudeCommand(): string {
  const candidates = [
    'claude',
    path.join(process.env.HOME ?? process.env.USERPROFILE ?? '/', '.claude', 'local', 'claude'),
    path.join(process.env.HOME ?? process.env.USERPROFILE ?? '/', '.local', 'bin', 'claude'),
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ];

  for (const cmd of candidates) {
    try {
      if (fs.existsSync(cmd)) return cmd;
      execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
      return cmd;
    } catch {
      continue;
    }
  }

  logger.warn('Claude command not found on PATH or common locations, defaulting to "claude"');
  return 'claude';
}

export interface SpawnClaudeOptions {
  workDir: string;
  mcpConfigPath: string;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onExit?: (code: number | null) => void;
}

export function spawnClaudeSession(options: SpawnClaudeOptions): ChildProcess {
  const command = findClaudeCommand();
  const args = ['--dangerously-load-development-channels', 'server:router-channel', '--mcp-config', options.mcpConfigPath];

  logger.info('Spawning Claude Code session', { command, args, workDir: options.workDir });

  const child = spawn(command, args, {
    cwd: options.workDir,
    env: { ...process.env, FORCE_COLOR: '0' },
  });

  child.stdout?.on('data', (chunk: Buffer) => options.onStdout?.(chunk.toString('utf-8')));
  child.stderr?.on('data', (chunk: Buffer) => options.onStderr?.(chunk.toString('utf-8')));
  child.on('exit', (code) => options.onExit?.(code));

  return child;
}
