import { cn } from '@/lib/utils';

/**
 * The product mark.
 *
 * Served from `/brand/`, not imported through Vite. Two reasons: the same two
 * files are used by the **server-rendered** login page, which cannot reach into
 * the bundle at all, and an unhashed path means one URL works in dev, in prod
 * and in that HTML string.
 *
 * **Two files rather than one plus a CSS filter.** The mark is black ink with a
 * `#06b5e1` circle; `filter: invert(1)` — the usual monochrome-logo trick —
 * would flip the blue circle to orange. `docs/assets/README.md` records the
 * per-pixel transform that generates them.
 *
 * **Not redrawn as inline SVG.** That was tried and rejected: tracing the two
 * diagonals from the raster left their slopes inconsistent by enough to be
 * visible at logo sizes. If a vector version is ever wanted it has to come from
 * the original artwork, not from this PNG.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <>
      <img
        src="/brand/icon-on-dark.png"
        alt=""
        aria-hidden
        className={cn('hidden shrink-0 dark:block', className)}
      />
      <img
        src="/brand/icon-on-light.png"
        alt=""
        aria-hidden
        className={cn('shrink-0 dark:hidden', className)}
      />
    </>
  );
}

/** Mark plus wordmark. The name is live text, never the banner image — it stays
 * crisp at any zoom and is selectable. `min-w-0` + `truncate` are load-bearing
 * on a phone: without them the name wraps onto three lines and blows out the
 * fixed-height header it sits in. */
export function Brand({ className, markClassName }: { className?: string; markClassName?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      <BrandMark className={cn('size-5', markClassName)} />
      <span className="truncate text-sm font-medium tracking-tight">agent-session-router</span>
    </span>
  );
}
