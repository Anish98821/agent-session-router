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

/** The mark on a rounded navy tile — the app-icon form, same as the favicon.
 * One file in both themes: the tile is its own background, so the light-ink
 * mark always sits on dark. */
export function BrandTile({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-[22%] bg-[#0b1a33]',
        className,
      )}
    >
      <img src="/brand/icon-on-dark.png" alt="" className="size-[78%]" />
    </span>
  );
}

/** The product name, set the way the supplied lockup and the site set it:
 * Grenze 500, words spaced rather than hyphenated. Grenze is narrow with a
 * small x-height, so it runs a few px larger than the UI text around it.
 * Live text, never the banner image — crisp at any zoom, and selectable. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      // Not leading-none: with truncate's overflow:hidden it clips the g's descender.
      className={cn('truncate pb-0.5 text-[19px] leading-[1.3] font-medium', className)}
      style={{ fontFamily: "'Grenze', ui-serif, Georgia, serif" }}
    >
      agent session router
    </span>
  );
}

/** Mark plus wordmark. `min-w-0` + `truncate` are load-bearing on a phone:
 * without them the name wraps and blows out the fixed-height header. */
export function Brand({ className, markClassName }: { className?: string; markClassName?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      <BrandMark className={cn('size-5', markClassName)} />
      <Wordmark />
    </span>
  );
}

/** The supplied stacked lockup (mark + "agent / session / router"), as on the
 * README and the sign-in page. Images rather than mark + live text: the stacked
 * setting is part of the artwork. Same two-file light/dark split as the mark. */
export function BrandLockup({ className }: { className?: string }) {
  return (
    <>
      <img
        src="/brand/banner-on-dark.png"
        alt="agent session router"
        className={cn('hidden h-auto dark:block', className)}
      />
      <img
        src="/brand/banner-on-light.png"
        alt="agent session router"
        className={cn('h-auto dark:hidden', className)}
      />
    </>
  );
}
