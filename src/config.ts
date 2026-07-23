import path from 'node:path';
import os from 'node:os';

export const config = {
  port: Number(process.env.ROUTER_PORT ?? 4500),
  dataDir: process.env.ROUTER_DATA_DIR ?? path.join(os.homedir(), '.agent-session-router'),
  get callbackBaseUrl(): string {
    return process.env.ROUTER_CALLBACK_BASE_URL ?? `http://127.0.0.1:${this.port}`;
  },
};
