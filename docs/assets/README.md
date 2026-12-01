# Brand assets

`icon.png` and `banner.png` are the supplied artwork, unmodified. They are
**opaque white** with pure-black ink and a `#06b5e1` circle, so neither can be
placed on the dark theme as-is.

The `-on-dark` / `-on-light` variants are generated from them rather than
redrawn. Redrawing was considered and rejected: the mark is two long diagonals,
a horizontal bar, a chevron and a circle, and tracing it from the raster left
the diagonals' slopes inconsistent by enough to be visible in a logo.

The transform, per pixel:

| source | becomes |
|---|---|
| white | transparent |
| black | the theme's `--ink`, with darkness carried into alpha so antialiased edges stay smooth |
| `#06b5e1` | untouched — the brand circle is the same in both themes |

Two variants exist rather than one plus a CSS filter because `filter: invert(1)`
— the usual trick, and what a monochrome logo would use — would also invert the
blue circle to orange.

Measured from the artwork, in case anything needs to line up with it later:

- Brand blue: **`#06b5e1`**
- Icon is 500×500; the circle is centred at **(258, 188)** with a diameter of
  **88px**, sitting on the horizontal bar rather than at the diagonals' crossing
  (they cross about 25px lower, at y≈213).
- Dark ink occupies x 72–427, y 47–452 of the icon.

To regenerate after the artwork changes, re-run the recolour script described
in this file's history, or simply reapply the table above — the ink colours it
targets are `--ink` from `docs/index.html` (`#e8ecf2` dark, `#0f141a` light).

# Screenshots

`shot-activity.png`, `shot-terminal.png` and `shot-mobile.png` are **real
captures of a running router** — the ids, ports and pids in them belong to a
live session. `docs/index.html` carries the rule in a CSS comment: they must
never be replaced with a mockup, because they are the only things on the page
that demonstrate rather than assert.

All three are current as of the sidebar redesign (`4e23c58`). The desktop pair
was recaptured for it; `shot-mobile.png` already showed the post-redesign
drawer toggle and was left alone.

- `shot-activity.png` — a session's **Activity** tab mid-exchange: a routed CI
  failure and the agent's reply.
- `shot-terminal.png` — the same session's **Terminal** tab, on-screen key bar
  visible, showing the same exchange as the agent saw it.
- `shot-mobile.png` — 390px wide, at 1x. Do not upscale it; `.shot-narrow` in
  `index.html` caps it at 330px for exactly that reason.

Both desktop shots are **1568×688**. The `width`/`height` attributes in
`index.html` must be kept in step, or the page reflows as they load.

## Recapturing the desktop pair

They must stay real captures of a running router, so this is a procedure rather
than a design job. What made the last one awkward, worth not rediscovering:

1. Start a **throwaway** router — its own port and `--data-dir`, and
   `--allowed-roots C:/Projects` since the default allowlist is the home
   directory and the sessions need to live in real repos. Don't shoot the
   operator's live instance: its sessions are whatever they happen to be
   working on, and these images go in a public repo.
2. Create three sessions so the rail shows grouping: two in one repo (`api`,
   `webui`) and one in another (`annotator`). Sequentially — CLAUDE.md explains
   why parallel cold starts make channel health timeouts compound.
3. POST the CI-failure event and let the agent answer. **The prompt must be
   read-only** ("do not change anything, and do not run any commands") — these
   sessions have Edit and Bash pointed at real repositories.
4. Drive Chrome over CDP with the viewport pinned to 1568×688 at
   `deviceScaleFactor: 1`, so the output needs no resampling. Set
   `localStorage['asr-theme'] = 'dark'` and reload **before** capturing; the
   captures are dark-theme.
5. **The tab strip is Radix, which acts on `pointerdown`.** A synthetic
   `element.click()` is ignored, silently — the first attempt captured the
   Overview pane three times while reporting success. Dispatch real
   `Input.dispatchMouseEvent` press/release, and verify the switch against text
   that ONLY the target pane renders. "EVENT" is not such a string: Overview
   has "SEND A TEST EVENT".

The port and pid are visible in the signal path and the alt text quotes them,
so **update the alt text in `index.html`** whenever these are recaptured.
