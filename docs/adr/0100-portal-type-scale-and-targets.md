# ADR-0100 — Family portal: token type scale, 40 px base targets and `.file-meta` wrapping

- Status: accepted
- Date: 2026-12-28
- Release: 0.32.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0064, ADR-0066

## Context

A `design-ui` review of the family portal (`opencode_vscode/family-portal/app.css`)
on 2026-12-28 failed two of the eight axes and one overflow case:

- **Axe 5 (états et focus) FAIL**: six interactive controls were below the
  40x40 px floor in the **base** stylesheet (the 44 px list only applies under
  `@media (max-width: 859px)`): `.theme-options button` (`min-height: 38px`),
  `.copy-btn`/`.code-copy` (`min-height: 32px`), `.attach-remove`
  (`min-height: 32px`), `.toast-close` (`32x32`), `button.usage-chart-mode`
  (`min-height: 36px`) and `button.usage-chart-legend-item`
  (`min-height: 36px`); several other actionable controls (`.file-download`,
  `.folder-open`, `.folder-crumb`, `.action button`, `.threads-panel summary`)
  had no minimum height at all.
- **Axe 7 (cohérence) FAIL**: the portal had no type scale. `font-size` values
  were one-off literals scattered from `0.72rem` (11.5 px, `pre[data-lang]::before`)
  to `1.4rem` (`h1`), including `0.75rem`, `0.78rem`, `0.82rem`, `0.85rem`,
  `0.86rem`, `0.88rem`, `0.9rem`, `0.92rem`, `0.93rem`, `1.05rem`, `1.08rem`,
  `1.15rem`, `1.2rem`, `1.25rem`, `1.35rem`, `1.4rem`: no ratio, smallest
  text at 0.72rem (below the 12.8 px meta floor), controls between 13 and
  14 px.
- **Overflow FAIL (galerie)**: `.file-meta` showed a long MIME type cut in the
  middle of a word on a narrow card. The rule already carried
  `overflow-wrap: anywhere` (`app.css:2420` before this change) but it is
  kept and pinned by a test together with the size change so a future edit
  cannot drop it silently; the wrap behaviour is now asserted.

ADR-0064 established the 44 px mobile targets and the visible focus ring;
ADR-0066 fixed the design styles and their typography scope (`paper` serif
titles). Neither set a base floor nor a scale.

## Decision

**Define one type scale as CSS tokens in `:root`, use it for every
`font-size`, raise every base control to at least 40x40 px, and keep the
44 px mobile list unchanged.**

### 1. Type scale (ratio 1,25, base 16 px)

Added in `:root` right after `--focus` (`opencode_vscode/family-portal/app.css:32-37`):

```css
--fs-meta: 0.8rem;      /* 12.8 px */
--fs-body: 1rem;        /* 16 px */
--fs-h3: 1.25rem;       /* 20 px */
--fs-h2: 1.5625rem;     /* 25 px */
--fs-h1: 1.953rem;      /* 31.25 px */
```

`html, body { font-size: 16px }` stays as the `rem` base (`app.css:225`).
Every other `font-size` declaration uses a token:

- `--fs-meta`: timestamps and metadata, badges, labels, tooltips, chart
  labels, `pre[data-lang]::before`, `.file-meta`, `.file-download`,
  `.folder-count`, `.selection-count`, `.msg-meta`, `.thread-meta`,
  `.status`, `.small`/`.muted`, `.viewer-position`, admin table
  `td[data-label]::before`.
- `--fs-body`: body text, buttons, fields, suggestions, `.thread-name`,
  `table`, `pre`, `code`, `.typing`, `.attach-*`, `.rename-form`,
  `.action button`, `.theme-options button`, `.threads-selection button`,
  `.admin-sessions-link`, markdown `h4`–`h6`.
- `--fs-h3`: `.markdown-body h3`, `.brand`, `.empty-state h3`,
  `.modal-panel h3`, decorative `.folder-icon`/`.file-icon`.
- `--fs-h2`: `.markdown-body h2`, `h2`, `.admin-section-title`.
- `--fs-h1`: page `h1`, `.markdown-body h1`.

Explicit exceptions:

- `.admin-usage-svg text` keeps `font-size: 10px` — the SVG chart geometry is
  computed against fixed text boxes, commented in the rule
  (`app.css:1739-1744`).
- `.viewer-glyph` (decorative emoji) stays at 1.5 × `--fs-h1`
  (`calc(var(--fs-h1) * 1.5)`, `app.css:2669-2673`), off the text scale.
- `pre code { font-size: inherit }` is kept as `inherit`.

`text-wrap: balance` is added to `h1, h2, h3` and `.markdown-body h1/h2/h3`
(`app.css:279-287`); `text-wrap: pretty` to `.markdown-body p` and
`.msg-bubble p` (`app.css:1093-1097`). No `[data-style]` block sets a
`font-size`; the `paper` style only changes `font-family`.

### 2. Base touch targets ≥ 40x40 px

Raised in the base stylesheet (mobile 44 px block at `app.css:3184-3262`
untouched):

- `.theme-options button`: `min-height: 38px` → `40px` (`app.css:424-434`)
- `.copy-btn`, `.code-copy`: `32px` → `40px` (`app.css:1057-1070`)
- `.attach-remove`: `32px` → `40px` (`app.css:1522-1530`)
- `.toast-close`: `32x32` → `40x40` (`app.css:1582-1596`)
- `button.usage-chart-mode`: `36px` → `40px` (`app.css:1995-2005`)
- `button.usage-chart-legend-item`: `36px` → `40px` (`app.css:2018-2033`)
- added `min-height: 40px` to `.file-download` (`app.css:2470-2481`),
  `.attach-label` (`app.css:1454-1459`), `.folder-open` (`app.css:2290-2305`),
  `.folder-crumb` (`app.css:2380-2392`), `.action button`
  (`app.css:2228-2231`), `.threads-panel summary` (`app.css:2736-2742`) and
  `button.linklike` (`app.css:538-549`, natural text width).

Only the square icon/checkbox containers declare a width floor: `.toast-close`
(`min-width: 40px`) and `.thread-select-label` (`min-width: 40px`); text
buttons keep their natural width. The `.thread-select` checkbox itself is
**not** enlarged: the enclosing `.thread-select-label` already provides the
40x40 target (`app.css:723-743`), commented in the CSS.

### 3. `.file-meta` wrapping

`.file-meta` keeps `overflow-wrap: anywhere` with `font-size: var(--fs-meta)`
(`app.css:2445-2449`), so a long MIME type breaks inside the card.

### 4. Tests and gate

New test `design-ui 0.32.0 (statique)` in
`scripts/test-family-portal.mjs` asserts: the five `--fs-*` tokens with their
exact values; no literal `font-size` outside the tokens except the
`html, body` 16px base and the `.admin-usage-svg text` 10px exception
(`inherit` and `calc(var(--fs-h1) * 1.5)` allowed); every selector of §2 has
`min-height` or `height` ≥ 40px in the base rules (media blocks stripped),
`min-width` ≥ 40px only for the square controls that declare it
(`.toast-close`, `.thread-select-label`; the other controls keep their
natural text width) and `.thread-select` stays below 40px;
`.file-meta` carries `overflow-wrap: anywhere`; `text-wrap: balance` and
`pretty` are present. Full suite: 168 tests green.

## Consequences

- **Visible sizes change**: page `h1` 22.4 px → 31.25 px, `h2` 18.4 px → 25 px,
  markdown `h1` 21.6 px → 31.25 px, `h2` 19.2 px → 25 px, `h3` 17.3 px → 20 px,
  `.brand` 16.8 px → 20 px, `.admin-section-title` 17.3 px → 25 px; metadata
  moves from 11.5–14.4 px to 12.8 px and controls/body/buttons from
  13.1–14.4 px to 16 px. `.file-icon`/`.folder-icon` 17.6–19.2 px → 20 px.
  `.viewer-glyph` 48 px → 46.9 px.
- Information density drops slightly on the dashboard and admin tables; the
  small-text floor rises from 11.5 px (0.72rem) to 12.8 px.
- Base controls grow by 2–8 px on desktop; the mobile 44 px list is
  unchanged, so mobile layout is unaffected.
- The portal now has a single place to change text sizing (five tokens), and
  a test prevents new literal sizes from creeping back in.
- No HTML, JavaScript, route, permission, dependency or stored state
  changes; `sw.js` assets are unchanged in name.

## Rejected alternatives

- **Raise the mobile 44 px block to cover desktop too**: it only applies
  under 860 px; widening the media query would enlarge `button`, `main p a`,
  `td.actions a`, `.file-name` and inline links on desktop, breaking dense
  tables and prose. Rejected in favour of explicit base 40px rules.
- **Keep literal sizes but bump only values below 12 px**: fails axe 7 (no
  scale, no consistency), and leaves 20+ distinct sizes; the grid asks for
  one scale. Rejected.
- **Use `clamp()` for fluid type**: adds viewport-dependent sizes that are
  harder to reason about in a dense portal, and the containers are already
  capped (`max-width: 860px`/`1180px`); a fixed 1,25 scale is enough. Rejected.
- **Enlarge `.thread-select` itself to 40x40**: the checkbox would dominate
  each thread row and visually compete with the title; the 40x40 label hit
  area already satisfies the target. Rejected.
- **Replace the 10 px SVG axis labels with `--fs-meta`**: the SVG viewBox is
  laid out in pixels (`renderAdminUsageChart` in `family-portal.mjs`) and the
  labels would overlap or clip. Rejected; documented exception.

## Rollback

In `opencode_vscode/family-portal/app.css`: remove the `--fs-*` block
(`:32-37`), restore the literal `font-size` values (previous values are in the
0.31.0 file `git show 8cb6b3f:opencode_vscode/family-portal/app.css`), restore
the `min-height`/`min-width` values of the six raised controls and remove the
added `min-height: 40px` from the six selectors, remove the `text-wrap` rules
and the comments; keep `.file-meta { overflow-wrap: anywhere }`. Remove the
new test at the end of `scripts/test-family-portal.mjs`; revert the DOCS.md
sentences and this record with its row in `docs/adr/README.md`; revert the
0.32.0 CHANGELOG (root and three copies) and the four version fields back to
0.31.0. No data migration is needed: no route, schema, permission or stored
state changed.
