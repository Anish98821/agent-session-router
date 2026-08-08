import { ValidationError } from './errors.js';

/** Long enough for "nightly deploy — staging", short enough that the rail and
 * the palette can show one without truncating it to uselessness. The cap is
 * about the record too: a name is persisted into every snapshot for as long as
 * the session exists. */
export const MAX_SESSION_NAME_LENGTH = 80;

/**
 * Normalises an operator-supplied session name, or throws a `ValidationError`
 * the routes turn into a 400.
 *
 * `undefined`, `null` and a whitespace-only string all normalise to
 * `undefined`, which is what *clears* a name — so `PATCH {"name":""}` and
 * `PATCH {"name":null}` mean the same thing and neither is a special case at
 * the call site.
 *
 * Control and format characters are **rejected rather than stripped**. Two
 * reasons, and the second is the load-bearing one:
 *
 * 1. A name is echoed back into the rail, the command palette and the delete
 *    confirmation. A stray `\n` or `\x1b` there is at best a broken row.
 * 2. `\p{Cf}` covers the bidi overrides (U+202E and friends), which re-order
 *    the *rendering* of everything after them. A session called
 *    `api‮gnitset` reads as something else entirely in the list, and the
 *    one control this UI guards with a confirmation dialog — delete — names
 *    the session in its prose. Silently stripping would leave the operator
 *    with a name they did not type and no idea why; refusing says so.
 */
export function normalizeSessionName(raw: string | null | undefined): string | undefined {
  if (raw == null) return undefined;

  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (trimmed.length > MAX_SESSION_NAME_LENGTH) {
    throw new ValidationError(
      `Session name must be ${MAX_SESSION_NAME_LENGTH} characters or fewer (got ${trimmed.length})`,
    );
  }

  if (/[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    throw new ValidationError('Session name must not contain control characters');
  }

  return trimmed;
}

/**
 * The name to record for a newly created session.
 *
 * Before names were first-class the only way to label a session was a `name`
 * key in the free-form metadata bag, which is what the web UI's rail has always
 * read. Honouring it here keeps every existing caller — and the operator's
 * muscle memory — working, while leaving exactly one field that anything
 * downstream has to look at.
 *
 * The metadata entry is deliberately **not** deleted: `metadata` is a
 * passthrough bag whose other keys may matter to whoever set them, and quietly
 * removing a key the caller sent is worse than carrying a redundant one. It is
 * an input alias, not a second source of truth — nothing reads it after this.
 */
export function initialSessionName(
  name: string | null | undefined,
  metadata: Record<string, string> | undefined,
): string | undefined {
  return normalizeSessionName(name ?? metadata?.name);
}
