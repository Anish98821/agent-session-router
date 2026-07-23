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

export function statusCodeForError(err: unknown): number {
  if (err instanceof ValidationError) return 400;
  if (err instanceof SessionNotFoundError) return 404;
  if (err instanceof SessionNotRunningError) return 409;
  if (err instanceof NotImplementedError) return 501;
  return 500;
}
