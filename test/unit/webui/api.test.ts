// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../webui/src/api.js';

/**
 * The rotation race, pinned.
 *
 * Rotating the operator token re-issues this browser's cookie, but a request
 * that was already in flight when the rotation committed still carries the old
 * credential and comes back 401. Redirecting on that first 401 signed the
 * operator out immediately after a rotation whose entire promise is "this
 * browser stays signed in" — observed live against a running router.
 */
describe('api() 401 handling', () => {
  let assign: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    assign = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { assign, pathname: '/' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function response(status: number, body: unknown) {
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
    } as Response;
  }

  it('retries once and stays put when a rotation invalidated an in-flight request', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(401, { error: 'Authentication required' }))
      .mockResolvedValueOnce(response(200, [{ id: 'sess_1' }]));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/sessions')).resolves.toEqual([{ id: 'sess_1' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it('still redirects to the login form when the credential is genuinely gone', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(401, { error: 'Authentication required' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/sessions')).rejects.toThrow(/Authentication required/);
    // Exactly one retry — not a loop that hammers the gate's failure limiter.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(assign).toHaveBeenCalledWith('/login');
  });

  it('does not retry a request that succeeded', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await api('/health');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the server error message rather than a bare status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(400, { error: 'workDir is outside' })));
    await expect(api('/sessions', { method: 'POST' })).rejects.toThrow(/workDir is outside/);
  });
});
