# ADR-0098 — Atelier admin: interactive usage chart and collapsible sections

- Status: accepted
- Date: 2026-12-27
- Release: 0.30.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0091

## Context

ADR-0091 rendered the `/admin` 30-day token chart as a static server-side SVG
with no JavaScript (`renderAdminUsageChart`, `opencode_vscode/family-portal.mjs:2371-2564`).
The user asked (2026-12-27) for a **redesign of the `/admin` page** (Atelier
famille) in three parts:

1. a prettier, interactive 30-day chart (stacked bars or smooth lines per
   account, clickable legend, automatic Y scale, tooltip, disabled accounts
   greyed in the legend);
2. collapsible sections for the three `/admin` blocks (accounts, usage,
   create member) with comfortable accessible summaries;
3. a general visual polish of the page, keeping the ADR-0092 mobile card
   layout, the light/dark themes, accents and `prefers-reduced-motion`.

Constraints: no route, query, budget, cache or privacy change (still no
message content, title, model or cost); the CSP stays
`script-src 'self'` with no external resource; `/admin` previously did not
load `app.js`, unlike `/admin/files` and `/app`; no dependency may be added.

## Decision

**Enrich the server SVG in the browser with `app.js`, keep the server SVG as
the no-JS fallback, and wrap the three `/admin` sections in closed
`<details class="admin-section">`.**

- **Progressive enhancement, server fallback preserved**:
  `renderAdminUsageChart` (`opencode_vscode/family-portal.mjs:2371-2564`)
  still emits the same server `<svg class="admin-usage-svg" viewBox="0 0 380
  250" role="img" aria-labelledby="usage-chart-title usage-chart-desc">`
  with `<title>/<desc>`, `<g class="usage-chart-day">` columns, stacked
  `<rect class="usage-chart-seg chart-cN">` segments, 5 grid ticks, palette
  `--chart-1..8`, hatch patterns beyond 8 accounts, legend and the
  collapsible `<details class="admin-chart-data">` table; each positive
  segment keeps a **0.4 px floor** (`h = roundChart(Math.max(0.4, value * ratio))` and stacks on the **rendered
  heights**: `y = roundChart(baseY - cumulativePx - h)`,
  `cumulativePx = roundChart(cumulativePx + h)` (`:2446-2467`), each overlay
  reusing the segment's `y`/`h` (`:2462-2465`). A 1-token account stays
  visible under a huge `maxDay`, the bottom of the pile stays on `baseY`, and
  the segment above touches (never covers) the top of the segment below;
  without the 0.4 px floor the geometry is unchanged (100/25 fixtures). It also embeds the series in a
  non-executed `<script type="application/json"
  id="admin-usage-chart-data">` block (`:2528-2556`). The JSON is produced by
  `escapeJsonForScript` (`:247-255`): `<`, `>`, `&`, U+2028/U+2029 are
  replaced by `\uXXXX` sequences so no raw character can close the block;
  `JSON.parse` restores the original account names (including quotes,
  angle brackets or `</script>`). `renderAdminPage` adds
  `<script src="/static/app.js" defer></script>` (`:2709`), matching
  `/admin/files`; CSP is unchanged.
- **Client module** `initAdminUsageChart` (`opencode_vscode/family-portal/app.js:2876-3713`,
  helpers/comment from `:2808`, called at `:5745`): exits immediately when
  `#admin-usage-chart-data` is absent (`:2876-2878`), parses the payload,
  and rebuilds the figure with `createElement`/`createElementNS` and
  `textContent` only — **no `innerHTML` anywhere**. One shared geometry
  (380×250, same margins) and `viewBox`; CSS keeps `max-width: 560px`
  desktop and `100%` mobile (`app.css:1707-1713`, mobile block
  `app.css:3233-3354`).
  - **Mode selector** (`app.js:3046-3078`, `setMode` `:3281-3289`): two
    native `button type="button"` with `aria-pressed`, in a `role="group"
    aria-label="Type de graphique"`; **Barres** (stacked per day, default)
    and **Courbes** (smooth per-account lines). Buttons get visible focus
    from the shared `button:focus-visible` rule (`app.css:541-548`).
  - **Clickable legend** (`app.js:3111-3155`, `updateLegendStates`
    `:3147-3155`, `toggleAccount` `:3298-3311`): each account becomes a
    `button` with `aria-pressed="true"` (swatch, name, 30-day total); a
    click toggles visibility in both modes, greys the entry through
    `.is-hidden`/`[aria-pressed="false"]` (`app.css:1993-2025`) and announces
    « Compte X masqué/affiché » through a `.sr-only` `aria-live="polite"`
    region (`app.js:3090-3109`). Account names wrap instead of overflowing:
    `button.usage-chart-legend-item` sets `min-width: 0; max-width: 100%`
    (`app.css:1993-2008`), `.usage-chart-legend-name` adds
    `overflow-wrap: anywhere` (`:2027-2031`), the total wraps too
    (`flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere`,
    `app.css:2033-2039`), and `.admin-chart-legend li` is capped at
    `max-width: 100%` (`app.css:1761-1767`). All hidden shows
    « Aucun compte sélectionné. » (`app.js:3437-3441`) and hides the SVG
    with the **attribute** `hidden` (`setAttribute('hidden','')` /
    `removeAttribute('hidden')`, `:3438,3443` — `svg.hidden` is not an
    SVGElement property), while the legend can re-enable accounts.
  - **Automatic Y scale** (`usageScaleMax`, `:2846-2858`; recomputed in
    `renderChart`, `:3379-3401`): bars use the daily maximum of the sum of
    visible accounts, lines use the daily maximum of a single visible
    account; floor 4, 5 strictly increasing integer ticks aligned on the
    grid lines, compact format (`formatCompactTokenCount`, `:2833-2844`,
    `1,5 k`, `2 M`, same rules as the server `formatCompactTokens`).
  - **SVG rendering**: bars get a rounded top path (`roundedBarPath`,
    `:3313-3324`) and a vertical `<defs><linearGradient>` per visible
    account whose `<stop>` classes `.chart-stop-N` map to `--chart-N`
    (`app.js:3448-3471`, `app.css:2041-2048`); bars stack on rendered heights: `segH = chartRound(Math.max(0.4,
    segValue * ratio))`, `segY = chartRound(baseY - cumulativePx - segH)`,
    `cumulativePx = chartRound(cumulativePx + segH)` (`:3548-3563`), the
    overlay reusing the same `itemSeg.y`/`itemSeg.h` (`:3588-3606`, tests
    assert overlay x/y/width/height equality); lines are monotone cubic
    paths (`monotonePath`, Fritsch-Carlson slopes with a 3×delta limiter,
    no overshoot, `:3326-3377`, used at `:3637-3649`) with subtle points
    (`:3651-3663`), an accent focus circle on hover (`:3664-3677`) and
    per-day hover zones (`:3608-3619` bars, `:3678-3691` lines). Hover
    calls `showDay` (`:3238-3264`), which fills an HTML
    `.usage-chart-tooltip` (`aria-hidden="true"`, `textContent` only,
    creation `:3081-3088`, hiding `hideTooltip` `:3172-3177`) with date,
    each visible account value and the total. `renderChart` calls
    `hideTooltip()` first (`:3379-3380`), so a mode or legend change never
    leaves a stale tooltip. `placeTooltip` (`:3179-3236`) targets the real column centre
    (`x = left + dayIndex * column + column / 2`, `pct = x / width * 100`).
    In a real browser it anchors on the SVG's own rect
    (`svg.getBoundingClientRect()` / `figure.getBoundingClientRect()`):
    `center = svgRect.left - figRect.left + (x / width) * svgRect.width`
    with clamp width `figRect.width`, falling back to `figure.clientWidth`,
    then to `left: pct%` + `transform: translateX(-pct%)` clamped 0..100 when
    no measurements exist (simulated DOM). With measurements it centres in px
    clamped to `[tipW/2 + 4, figW - tipW/2 - 4]` with `translateX(-50%)`; if
    `tipW + 8 > figW` it sets `left: 0; transform: none` (CSS caps it at
    100 %). This keeps the tooltip on its column even when the centred SVG
    (`max-width: 560px`) is narrower than a wide figure; CSS defaults to
    `left: 50%; transform: translateX(-50%)`. CSS leaves the box at
    `left: 50%; transform: translateX(-50%); min-width: 0; max-width:
    min(250px, 100%); overflow-wrap: anywhere` (`app.css:2136-2155`) so a
    32-character account name wraps instead of causing horizontal scroll.
    `prefers-reduced-motion` is handled in CSS (`app.css:2162-2172` and the global `@media` at `:3356-3373`) and
    in JS via `usage-chart-reduced` (`app.js:2942-2948`, `:3383-3384`).
  - **Hatches beyond 8 accounts**: bars keep the server-style `<pattern>`
    definitions (`USAGE_PATTERN_SHAPES`, `:2812-2820`) and an overlay
    (`:3588-3606`); for lines the same `pattern` index maps to a distinct
    `stroke-dasharray` (`USAGE_LINE_DASHES`, `:2822`, `:3637-3648`), so two
    accounts sharing a colour remain distinguishable in both modes. The
    legend swatch also carries the pattern (`buildSwatch`, `:2999-3031`).
  - **Accessibility**: `<title>`/`<desc>` regenerated on every mode/selection
    change with the visible accounts, total and selection maximum
    (`:3415-3432`); `role="img"` and `aria-labelledby` kept; the server data
    table `.admin-chart-data` is untouched (all values). On the client side,
    `initAdminUsageChart` creates or updates the `.usage-chart-toolbar` mode
    bar and its Barres/Courbes buttons (`app.js:3046-3078`), the
    `aria-live` `.usage-chart-announce` region (`:3090-3097`), the
    `.usage-chart-tooltip` tooltip and `.usage-chart-empty` message, rebuilds
    the SVG and the interactive legend, and toggles the `usage-chart-reduced`
    class on the figure (`:3384`).
- **Collapsible sections** (`family-portal.mjs:2566-2624`, `:2679-2709`):
  the three blocks are wrapped in `<details class="admin-section">` +
  `<summary>` with an `<h2 class="admin-section-title">` heading and a light
  badge (account count, « 30 jours », « Accès membre »). All are closed by
  default (no `open` attribute). `#admin-usage-title` stays on the usage
  heading so `aria-labelledby` resolves. Notice/error messages and the
  « Voir les sessions OpenCode » link stay above the sections (the link is
  styled as a discreet pill via `.admin-sessions-link`, `app.css:1922-1945`).
  CSS adds card relief (`--shadow`, border, radius), animated chevron
  (`app.css:1809-1920`), reveal animation and `prefers-reduced-motion`
  handling. Because `<details class="admin-section">` are direct flex
  children of `main`, `.admin-section` and `main > .admin-section` carry
  `flex-shrink: 0` (`app.css:1810-1823`): the admin tables are nested inside
  `.admin-section` (a direct flex child of `main` that no longer shrinks), so
  they are not compressed even though `.table-wrap` is not a direct child of
  `main`; `main > .table-wrap { flex-shrink: 0 }` (`app.css:1691-1693`) stays
  for pages with a direct table wrapper of `main`. There is **no
  `overflow: hidden`** on `.admin-section` (so a tall open section is not
  clipped, focus outlines and the tooltip are not cut). The summary keeps a visible
  keyboard focus with `outline-offset: -2px` (`app.css:1848-1850`).
- **Design polish** (`opencode_vscode/family-portal/app.css:1809-2172`):
  all colours come from the existing variables (`--card`, `--border`,
  `--shadow`, `--accent-soft`, `--chart-1..8`), so light, dark, system and
  `data-accent` variants follow automatically; buttons/legend/toolbar have
  hover/focus transitions. The ADR-0092 block (`@media (max-width: 859px)`,
  `app.css:3233-3354`) is kept: tables become cards, `data-label` labels,
  clipped `thead` without `display:none`, ARIA roles, `min-height: 44px` on
  action buttons and on the new chart controls (`app.css:3342-3345`,
  `.admin-usage-svg { max-width: 100%; }` at `:3338-3340`, session link
  `min-height: 44px` at `:3351-3353`), no horizontal overflow at 390 px.

## Consequences

- Without JavaScript the page still shows the complete server SVG and the
  data table; with JavaScript the same figure becomes interactive (mode,
  legend, scale, tooltip, hover points) without any new resource or CSP
  change.
- The client duplicates the small axis/compact-format logic from the server
  (`formatCompactTokenCount`, `usageScaleMax`) to stay dependency-free; the
  server remains the single source of the series and of the fallback.
- `/admin` now loads `app.js` (defer), which is a small cached file already
  served on `/app` and `/admin/files`; no route, query, budget, cache or
  privacy change, no persistent state, no schema change.
- Collapsed-by-default sections shorten the page but require one click to
  see the accounts table, the usage table/chart or the create form; the
  server-rendered markup is still complete in the HTML (search, no-JS).
- Tests: `scripts/test-family-portal.mjs:20330-20991` adds 4 tests (JSON
  escaping/structure with hostile names, `/admin` three closed sections +
  `app.js` + JSON + CSS/JS guarantees including flex/focus/wrap static
  checks, VM client bars/lines/legend/scale/tooltip-hiding/empty state with
  SVG `hidden` attribute and zero/huge values, patterns/reduced motion/guard);
  existing markup assertions were adapted (section headings); full suite
  green.

## Rejected alternatives

- **Replace the server SVG with a client-only chart**: would break the
  no-JS fallback and make `/admin` empty or degraded without `app.js`;
  ADR-0091 deliberately kept a server-rendered figure. Rejected.
- **Chart library (Chart.js, D3, etc.) or external font/script**: forbidden
  by the CSP (`script-src 'self'`, `style-src 'self' 'unsafe-inline'`) and
  by the portal's no-dependency design; a local bundle would add weight and
  upgrade surface for a single chart. Rejected.
- **Second JSON endpoint or fetch from the client**: would add a route,
  another OpenCode/portal round trip and an auth surface; the series is
  already computed for the server render, so embedding it costs a few kB of
  escaped JSON. Rejected.
- **`innerHTML` templating**: contradicts the portal rule and its XSS
  guarantees; DOM construction with `createElement*`/`textContent` is
  slightly more verbose but keeps account names inert. Rejected.
- **Always-open sections or client-only accordions**: native `<details>` is
  keyboard-accessible, works without JavaScript and needs no ARIA
  `aria-expanded` management. Rejected alternatives (custom JS panels,
  tabs) would duplicate native behaviour.
- **Keep lines distinguishable only by colour beyond 8 accounts**: two
  accounts would share a colour; dashed strokes (`USAGE_LINE_DASHES`) reuse
  the existing pattern index at no extra cost. Rejected.

## Rollback

In `opencode_vscode/family-portal.mjs`: remove `escapeJsonForScript`
(`:247-255`), the `chartDays`/`chartAccounts`/`chartPayload`/`chartJson`
block and its interpolation in `renderAdminUsageChart` (`:2528-2563`), the
`<details class="admin-section">` wrappers and summaries in
`renderAdminUsageSection`/`renderAdminPage` (`:2566-2624`, `:2679-2709`),
restore `<h2>Comptes</h2>`, `<h2>Créer un compte membre</h2>` and the plain
session link paragraph, and remove the `<script src="/static/app.js"
defer></script>` line. In `opencode_vscode/family-portal/app.js`: remove
`initAdminUsageChart` and its helpers (`:2808-3713`) and the call at
`:5745`. In `opencode_vscode/family-portal/app.css`: remove the 0.30.0
block (`:1809-2172`) and the mobile additions inside the ADR-0092 block
(`:3334-3353`). Remove the 4 new tests
(`scripts/test-family-portal.mjs:20330-20991`) and restore the two adapted
heading-index assertions; delete this record with its row in
`docs/adr/README.md`, and revert the 0.30.0 CHANGELOG/DOCS/version changes.
No data migration is needed: no stored state, no schema, no new route.
