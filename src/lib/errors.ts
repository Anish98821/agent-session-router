export class NotImplementedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotImplementedError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessDeniedError';
  }
}

export class SessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`Session not found: ${sessionId}`);
    this.name = 'SessionNotFoundError';
  }
}

export class SessionNotRunningError extends Error {
  constructor(sessionId: string, status: string) {
    super(`Session ${sessionId} is not running (status: ${status})`);
    this.name = 'SessionNotRunningError';
  }
}

/** Resume was asked for on a session that cannot be resumed — already running,
 * no recorded conversation id, or its transcript is gone. A conflict with the
 * session's current state rather than a bad request, hence 409. */
export class SessionNotResumableError extends Error {
  constructor(sessionId: string, reason: string) {
    super(`Session ${sessionId} cannot be resumed: ${reason}`);
    this.name = 'SessionNotResumableError';
  }
}

export class ClusterNotFoundError extends Error {
  constructor(clusterId: string) {
    super(`Cluster not found: ${clusterId}`);
    this.name = 'ClusterNotFoundError';
  }
}

/** A session-to-session message refused by the router's loop guards (hop
 * limit or rate limit). 429 because waiting is the remedy for the rate limit,
 * and for the hop limit it tells an agent to stop rather than to retry with
 * different input. */
export class MessageLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MessageLimitError';
  }
}

/** Startup failure, not a request failure — thrown from PersistenceStore's
 * constructor before anything is listening, so it deliberately has no entry in
 * statusCodeForError. */
export class DataDirLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataDirLockedError';
  }
}

export function statusCodeForError(err: unknown): number {
  if (err instanceof ValidationError) return 400;
  if (err instanceof AccessDeniedError) return 403;
  if (err instanceof SessionNotFoundError) return 404;
  if (err instanceof ClusterNotFoundError) return 404;
  if (err instanceof MessageLimitError) return 429;
  if (err instanceof SessionNotRunningError) return 409;
  if (err instanceof SessionNotResumableError) return 409;
  if (err instanceof NotImplementedError) return 501;
  return 500;
}
