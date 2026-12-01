import { randomUUID } from 'node:crypto';

export function newSessionId(): string {
  return `sess_${randomUUID()}`;
}

export function newEventId(): string {
  return `evt_${randomUUID()}`;
}

export function newClusterId(): string {
  return `clu_${randomUUID()}`;
}

export function newReplyId(): string {
  return `rep_${randomUUID()}`;
}
