import { describe, expect, it } from 'vitest';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { NotImplementedError } from '../../src/lib/errors.js';

describe('CodexAdapter (v1 stub)', () => {
  const adapter = new CodexAdapter();
  const handle = { sessionId: 'x', info: {} };

  it('create() throws NotImplementedError', async () => {
    await expect(adapter.create({ agentType: 'codex', workDir: '/tmp' }, 'x')).rejects.toBeInstanceOf(
      NotImplementedError,
    );
  });

  it('deliver() throws NotImplementedError', async () => {
    await expect(
      adapter.deliver(handle, { id: 'e', sessionId: 'x', content: 'c', receivedAt: 'now' }),
    ).rejects.toBeInstanceOf(NotImplementedError);
  });

  it('onReply() throws NotImplementedError', () => {
    expect(() => adapter.onReply(handle, () => {})).toThrow(NotImplementedError);
  });

  it('destroy() throws NotImplementedError', async () => {
    await expect(adapter.destroy(handle)).rejects.toBeInstanceOf(NotImplementedError);
  });
});
