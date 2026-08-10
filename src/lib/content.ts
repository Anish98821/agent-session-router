import { z } from 'zod';
import type { ContentBlock, EventContent } from '../types.js';

/** Per TEXT block, matching the cap `content` carried when it was a bare
 * string. Widening the type must not quietly widen what a text sender may
 * post. */
export const MAX_TEXT_BYTES = 64 * 1024;

/** Per IMAGE block, measured on the base64 STRING rather than the bytes it
 * decodes to (~3/4 of this). The string is what is held in memory, parsed, and
 * counted against the event store's budget, so it is the honest thing to
 * bound. ~4 MB of base64 is ~3 MB of image, which covers a full-screen PNG
 * screenshot — the workflow this whole feature exists for. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** A cap on block COUNT as well as size, so a sender cannot assemble a huge
 * payload out of many small legal blocks. */
export const MAX_BLOCKS = 16;

/** Only formats a browser renders inline, because the web UI's timeline is the
 * consumer that turns these back into a `data:` URL. Accepting `image/svg+xml`
 * would be accepting script: an inline SVG can carry <script>, and the timeline
 * renders event content that arrived from an external webhook sender. */
export const ALLOWED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/** Standard base64 with optional padding. Deliberately strict: a data: URL
 * prefix, whitespace or base64url (`-`/`_`) all fail here rather than being
 * repaired, so a sender learns its encoding is wrong at the POST instead of
 * shipping an image the agent cannot decode. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const TextBlockSchema = z.object({
  type: z.literal('text'),
  text: z.string().min(1).max(MAX_TEXT_BYTES),
});

const ImageBlockSchema = z.object({
  type: z.literal('image'),
  data: z
    .string()
    .min(1)
    .max(MAX_IMAGE_BYTES)
    .refine((v) => !v.startsWith('data:'), {
      message:
        'image data must be bare base64, not a data: URL — send the part after the comma',
    })
    .refine((v) => BASE64_RE.test(v), {
      message: 'image data must be standard base64 (no whitespace, no base64url characters)',
    }),
  mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
});

/** Discriminated on `type`, so an unrecognised block names itself in the error
 * instead of falling through to "invalid union". */
export const ContentBlockSchema = z.discriminatedUnion('type', [TextBlockSchema, ImageBlockSchema]);

/** A bare string OR an array of blocks. Both spellings are first-class; see
 * `EventContent` in types.ts for why the string is not being migrated away. */
export const EventContentSchema = z.union([
  z.string().min(1).max(MAX_TEXT_BYTES),
  z.array(ContentBlockSchema).min(1).max(MAX_BLOCKS),
]);

/** THE ONE PLACE the string/array union is collapsed.
 *
 * Consumers that branch on the union themselves are how the two spellings drift
 * — one of them ends up handling a case the other forgot, and the bug shows up
 * only for whichever sender is rarer. Everything downstream of validation
 * should take blocks. */
export function toContentBlocks(content: EventContent): ContentBlock[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content;
}

/** A text-only rendering, for the places that genuinely cannot show an image —
 * logs, and any adapter whose agent takes a plain string.
 *
 * Images become a placeholder rather than being dropped: a log line reading
 * "CI failed" when the sender also attached a screenshot describes the event
 * inaccurately, and silence is the worst way to find out a block was lost. */
export function contentToText(content: EventContent): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) => (block.type === 'text' ? block.text : `[image: ${block.mimeType}]`))
    .join('\n');
}

/** Whether anything here is not text. Cheap guard for callers that have a
 * text-only path and need to know they are about to lose something. */
export function hasNonTextContent(content: EventContent): boolean {
  return typeof content !== 'string' && content.some((block) => block.type !== 'text');
}

/** Approximate retained size, used by the event store's byte budget.
 *
 * Approximate is the right level of effort: it is spent deciding when to evict
 * from an in-memory ring buffer, not on anything a caller sees. The base64
 * string dominates an image block so completely that the surrounding keys are
 * not worth counting precisely. */
export function contentByteSize(content: EventContent): number {
  if (typeof content === 'string') return Buffer.byteLength(content, 'utf8');
  return content.reduce(
    (sum, block) =>
      sum + (block.type === 'text' ? Buffer.byteLength(block.text, 'utf8') : block.data.length),
    0,
  );
}
