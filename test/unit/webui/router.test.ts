import { describe, expect, it } from 'vitest';
import { sessionIdFrom, sessionPath } from '../../../webui/src/lib/router';

describe('session addresses', () => {
  it('round-trips an id through the path', () => {
    const id = 'sess_7f3c9a12-4b1e-4d2a-9c11-2f6b8e0d4a71';
    expect(sessionPath(id)).toBe(`/session/${id}`);
    expect(sessionIdFrom(sessionPath(id))).toBe(id);
  });

  it('accepts a trailing slash', () => {
    expect(sessionIdFrom('/session/abc/')).toBe('abc');
  });

  it('names no session for a bare /session or other paths', () => {
    expect(sessionIdFrom('/session')).toBeNull();
    expect(sessionIdFrom('/session/')).toBeNull();
    expect(sessionIdFrom('/sessions/abc')).toBeNull();
    expect(sessionIdFrom('/session/a/b')).toBeNull();
    expect(sessionIdFrom('/')).toBeNull();
  });

  it('does not throw on a malformed escape', () => {
    expect(sessionIdFrom('/session/%E0%A4%A')).toBeNull();
  });
});
