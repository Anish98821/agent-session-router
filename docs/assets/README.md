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
