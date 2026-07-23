export type AgentType = 'claude' | 'codex';

export type SessionStatus = 'starting' | 'running' | 'stopped' | 'error';

export interface ClaudeAdapterInfo {
  channelPort: number;
  pid?: number;
  mcpConfigPath: string;
}

export type AdapterInfo = ClaudeAdapterInfo | Record<string, never>;

export interface SessionRecord {
  id: string;
  agentType: AgentType;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  workDir: string;
  metadata: Record<string, string>;
  adapterInfo: AdapterInfo;
  lastError?: string;
}

export interface CreateSessionInput {
  agentType: AgentType;
  workDir: string;
  metadata?: Record<string, string>;
}

export interface AdapterEvent {
  id: string;
  sessionId: string;
  content: string;
  meta?: Record<string, string>;
  receivedAt: string;
}

export interface ReplyEvent {
  id: string;
  sessionId: string;
  eventId?: string;
  text: string;
  receivedAt: string;
}

export interface WebhookEnvelope {
  content: string;
  callback_url?: string;
  meta?: Record<string, string>;
}
