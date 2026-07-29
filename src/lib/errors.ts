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
  if (err instanceof SessionNotRunningError) return 409;
  if (err instanceof NotImplementedError) return 501;
  return 500;
}
