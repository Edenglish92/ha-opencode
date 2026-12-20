# ADR-0066 — Family portal: selectable design styles and capture-driven layout fixes

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.3
- Supersedes: — · Superseded by: —

## Context

The portal already had light/dark/system themes and blue/violet/amber accent
palettes stored on the device (ADR-0061, ADR-0064), but only one visual
language: rounded cards with soft shadows and gradients. Family members asked
for a visual choice beyond colours (flat, relief, glass, paper) while keeping
the existing contrast guarantees and the `script-src 'self'` / no-`innerHTML`
constraints. The choice must apply before first paint, stay on the device, and
be available on every page, including the anonymous login/TOTP/setup pages.

Playwright captures of a local fixture also exposed layout defects that were
independent of the style choice: `#toasts` anchored near the bottom could
cover the composer, attachments, typing line, error or the « Revenir en bas »
button; the open theme panel escaped the viewport on 390 px screens; long
`#status` text could overflow the conversation header; and a second
`env(safe-area-inset-*)` added to measured heights double-counted the notch.
Those fixes belong to the same release and share the same CSS/JS surface.

## Decision

### Five design styles

`theme.js` (`opencode_vscode/family-portal/theme.js:10-20,51-79,109-137`)
reads the strict `atelier-style` value (`classic` default, `flat`, `3d`,
`glass`, `paper`) with `normalizeStyle`, writes it with `setStyle` and sets
`document.documentElement.dataset.style` before `app.css` through
`applyStyle`; the shared `AtelierThemeCore` exposes `STYLE_KEY`,
`STYLE_VALUES`, `normalizeStyle`, `applyStyle`, `currentStyle`, `setStyle`
and the `styles`/`courant`/`apply`/`set` aliases. `pwa.js`
(`opencode_vscode/family-portal/pwa.js:13,41-49,70-76,118-128,157-171`)
wires `[data-style-option]` buttons, their `aria-pressed` state and clicks
(invalid values ignored), and keeps `AtelierTheme.getStyle/setStyle`.
`themeMenuHtml` (`opencode_vscode/family-portal.mjs:865-893`) adds a « Design »
section with the five buttons, rendered by `layout` on every page
(`family-portal.mjs:938-940` loads `theme.js` before `app.css`).

The styles are scoped to `:root[data-style="…"]` and only change structure,
radii, shadows, decorative backgrounds and typography; they never redefine
`--fg`, `--accent`, `--on-accent`, `--muted`, `--error` or other text colour
variables (the four style blocks, `opencode_vscode/family-portal/app.css:1948-2291`,
verified by `scripts/test-family-portal.mjs:8535-8546`):

- `classic` keeps the existing base stylesheet with no dedicated CSS block.
- `flat` (`app.css:1948-2005`) uses 2 px radii, strong borders, `box-shadow:
  none`, no decorative gradient and flat buttons.
- `3d` (`:2007-2074`) adds relief shadows, subtle gradients and short
  transitions on bars/cards/composer/bubbles/buttons, with `:active`
  `translateY(1px)` and a reduced shadow.
- `glass` (`app.css:2076-2181` after the system-dark duplicates at `:144-170`)
  uses translucent `--glass-bg`/`--glass-bg-strong` surfaces with
  `backdrop-filter: blur(...) saturate(...)` and `-webkit-backdrop-filter`,
  highlight borders and a decorative radial background (`:2098-2104`);
  `@supports not (backdrop-filter: blur(1px))` (`:2183-2222`) swaps in the
  opaque `--glass-bg-opaque` fallback. The glass `.bar` is the deliberate
  exception: it keeps the translucent colour/border/shadow without
  `backdrop-filter` (`:2106-2115`) so `.theme-panel` (fixed on mobile) is not
  captured in a `.bar` containing block; `.bar` carries `z-index: 105`
  (`:266-269`) above `.toasts` (`z-index: 100`, `:1371-1377`), and neither
  `.bar` nor `body` has `transform`/`filter`/`perspective`/`contain`. Glass
  surfaces are composited over `--bg` and the two base gradient colours and
  tested for ≥ 4,5:1 in light and dark × 3 accents
  (`scripts/test-family-portal.mjs:8648-8686`), and in system-dark × 3 accents
  with style parity (`:8917-9087`).
- `paper` (`app.css:2224-2291`) uses warm CSS washes, a soft sheet shadow,
  4 px radii and system serif titles (`Georgia, "Times New Roman", Times,
  serif`), with no external image and no base text colour change.

For system dark (`@media (prefers-color-scheme: dark)` without a `data-theme`
attribute), `:root:not([data-theme])[data-style="3d"|"glass"|"paper"]`
repeats the same dark custom properties (`app.css:144-170`; `flat` has an
explicit no-op block), so the styles keep their dark surfaces and contrast
ratios on `/login`, `/setup/totp`, `/auth/totp` and `/admin*` as well.

The « Design » buttons use a three-column grid
(`.theme-options[aria-label="Design"]`, `app.css:377-380`) so five buttons
form 3 + 2 instead of stretching the fifth across a row. The existing
`prefers-reduced-motion` block (`:2438-2453`) neutralises the 3D transitions.
`sw.js` bumps the static cache name to `atelier-static-v5`
(`opencode_vscode/family-portal/sw.js:7`) so existing PWAs fetch the new
stylesheet/scripts.

### Capture-driven layout fixes

Local HTML/CSS fixtures under `/share/opencode/captures/design-fixture/`
(16 HTML variants covering light/dark, blue/violet/amber, the five styles and
open menus, plus a local metrics script and an `app.css` copy) were captured
with Playwright at 1280×800 and 390×844. The following corrections came out
of those captures:

- **Measured heights**: `pwa.js` measures `.bar` (`offsetHeight`) and sets
  `--bar-h` on `documentElement` with `ResizeObserver`, `resize` and
  `DOMContentLoaded` on every page (`pwa.js:177-203`); `app.js` measures the
  visible `#chat-form`, `#typing` and `#error` heights into `--composer-h`
  (`opencode_vscode/family-portal/app.js:781-813`), no longer observing the
  bar twice. CSS fallbacks are `--bar-h: 3.5rem` and `--composer-h: 7rem`
  (`app.css:33-34`).
- **Toasts and back-to-bottom**: `#toasts` sits just above the « Revenir en
  bas » button at `bottom: calc(var(--composer-h, 7rem) + 4.25rem)` with
  `top: auto; right: 1rem; left: auto` and
  `max-width: min(420px, calc(100vw - 2rem))` (`app.css:1371-1383`);
  `.scroll-bottom` stays at
  `bottom: calc(var(--composer-h, 7rem) + 0.75rem)` (`:1106-1110`), above the
  composer, attachments, typing line and error. No `env()` is added to these
  computed positions because the measured heights already include the
  safe-area paddings.
- **Mobile theme panel**: under 600 px `.theme-panel` is fixed inside the
  viewport (`left/right: 0.5rem`, `top: calc(var(--bar-h, 3.5rem) + 0.5rem)`,
  `max-height: calc(100dvh - var(--bar-h, 3.5rem) - 1rem)`, scrollable;
  `app.css:2295-2321`); desktop keeps the right-aligned dropdown
  (`:347-359`).
- **Long status**: `.chat-header` (`app.css:786-796`) keeps `flex: 0 0 auto`
  with `min-width: 0`; `.chat-header .status` (`app.css:821-829`) carries
  `flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap` so a long activity label cannot widen the header.

Tests in `scripts/test-family-portal.mjs:8243-8686` cover `theme.js` style
validation and `data-style`, `pwa.js` button wiring, the Design menu on `/app`
and anonymous pages, the four CSS blocks/components/reduced motion/SW v5 and
the composited glass contrast; `:8687-8914` cover the measured
`--bar-h`/`--composer-h` variables, toast/back-to-bottom positions, the mobile
panel without double `env()` and the status ellipsis; `:8916-9086` cover the
system-dark style parity/contrast and the glass `.bar` containing-block and
stacking checks (91 tests in total).

## Consequences

- Users choose among five visual styles without changing colours; `classic`
  is pixel-identical to the previous appearance, and every style is applied
  before CSS (no flash) and remembered per device.
- Glass surfaces keep readable text in both themes and all accents, with a
  no-backdrop-filter opaque fallback; reduced-motion users get no added
  transitions.
- Toasts no longer cover the header, menu, composer, attachments, typing
  line, error or back-to-bottom button; the mobile theme menu stays in the
  viewport; long statuses truncate cleanly; safe-area insets are counted once.
- Cost: a larger stylesheet, one CSS custom property pair measured by client
  JS, one additional test family (design/theme/contrast/layout) and a service
  worker cache-name bump.

### Assumed limitations

- Glass contrast is checked by compositing the declared CSS variables over
  `--bg` and the two decorative gradient colours; it is not a pixel-level
  browser render and cannot account for arbitrary backdrop content behind a
  translucent panel.
- The suite has no real browser or screen reader: visual styles, the mobile
  panel, toast placement and reduced-motion rules are verified statically and
  with DOM/VM helpers plus the local Playwright captures, not in a continuous
  browser test.
- `classic` has no dedicated CSS block: it is the untouched base stylesheet,
  so future base changes also affect it.

## Rejected alternatives

- **Rebuild a full theme per style** — duplicating colour tokens would break
  contrast checks and create O(states) CSS; scoped structural overrides keep
  the established palette and WCAG verification single-sourced.
- **Make every style define text colours** — would override the tested
  `--fg`/`--accent`/`--muted`/`--error` variables and risk AA; the styles
  deliberately only change shadows, radii, decorative backgrounds and fonts.
- **Keep toasts anchored to the bar** — covered the header/status/menu on
  mobile; placing them above the measured composer/back-to-bottom stack keeps
  all controls clear.
- **Add safe-area `env()` to computed offsets** — double-counted the notch
  because the measured heights already contain the element paddings; the fix
  is to measure, not add again.

## Rollback

Restore `opencode_vscode/family-portal/app.css`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/pwa.js`,
`opencode_vscode/family-portal/theme.js`,
`opencode_vscode/family-portal/sw.js`,
`opencode_vscode/family-portal.mjs` and
`scripts/test-family-portal.mjs` to the previous version; remove this record
and its line in `docs/adr/README.md`. The `atelier-style` key is local
device state only and may simply remain or be cleared by the browser.
