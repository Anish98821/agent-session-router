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

**The two desktop captures are stale as of the sidebar redesign** (`4e23c58`,
"move navigation into a sidebar, and finished sessions into an archive"). Both
show the chrome that commit replaced: a topbar carrying Search / theme /
settings / New session, with the rail beside it under a `SESSIONS` heading and
two filter dropdowns. The current app has no desktop topbar — brand, New
session, search, the nav group and the rail all live in one full-height left
sidebar.

What they show *inside* the detail pane — the signal path, the activity
timeline, the terminal and its on-screen key bar — is unchanged and still
accurate, which is why they are still on the page. The alt text describes each
image as it is, so nothing on the page is currently false. But a recapture is
owed, and it needs a live router with real sessions in two projects:

- `shot-activity.png` — a session's **Activity** tab mid-exchange: an inbound
  event and the agent's reply.
- `shot-terminal.png` — the same session's **Terminal** tab, key bar visible.
- `shot-mobile.png` — 390px wide, at 1x. **Already current** (it shows the
  drawer toggle, which is the post-redesign mobile chrome). Do not upscale it;
  `.shot-narrow` in `index.html` caps it at 330px for exactly this reason.

Both desktop shots are 1568×688; the `width`/`height` attributes in
`index.html` must be updated with them if that changes, or the page will reflow
as they load.
