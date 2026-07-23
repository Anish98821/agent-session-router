import type { AgentType } from '../types.js';
import type { SessionAdapter } from './SessionAdapter.js';
import { ClaudeAdapter } from './claude/ClaudeAdapter.js';
import { CodexAdapter } from './codex/CodexAdapter.js';

export function buildAdapterRegistry(dataDir: string, callbackBaseUrl: string): Record<AgentType, SessionAdapter> {
  return {
    claude: new ClaudeAdapter(dataDir, callbackBaseUrl),
    codex: new CodexAdapter(),
  };
}
