# ADR-0092 — Family portal: mobile cards for the admin tables

- Status: accepted
- Date: 2026-12-25
- Release: 0.24.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0064, ADR-0069, ADR-0090

## Context

A user report with a mobile capture (viewport ≈390 px) showed the `/admin`
page broken on a phone: under the « Comptes » heading the account management
table was not visible at all (the page seemed to jump straight to « Usage par
compte »), and the usage table was cut on the left (header « ssions », column
« Compte » off-screen).

### Measured diagnosis (Chromium 390×844, real `/admin` HTML, fake OpenCode)

Measured with Playwright on the `/admin` page served by the portal with three
member accounts and the chart from ADR-0091 (no stylesheet override):

- `document`/`body` `scrollWidth` was already 390 (no body-level overflow):
  the clipping happened **inside** the `.table-wrap` wrappers.
- `main` is a column flex container constrained by the viewport height
  (`opencode_vscode/family-portal/app.css:245-254`: `display:flex;
  flex-direction:column; flex:1 1 auto; min-height:0`). Measured: `main`
  height 652 px (844 minus the 192 px header) against `scrollHeight` 1056 px.
  The first `.table-wrap` (Comptes) had a bounding **height of 0 px** while
  its table measured 646×1377 px: `.table-wrap { overflow-x: auto }`
  (`app.css:1683-1685`) makes the wrapper a scroll container (computed
  `overflow-y: auto`, `min-height: 0`), so as a flex item with default
  `flex-shrink: 1` it was compressed to zero height and clipped everything.
  That is why the Comptes table was **invisible** and the « Usage par compte »
  heading sat directly below the « Comptes » heading (y=522 in the measurement
  while the hidden table was 1377 px tall).
- The second `.table-wrap` (Usage) was 358×278 px with `scrollWidth` 628 px,
  i.e. a 270 px horizontal scroll (`overflow-x: auto`, `min-height: 0`). The
  left crop in the capture is that scroll container showing a 358 px window
  over a 628 px table; swiping moves the window (`scrollLeft` 0..270), which
  can hide the left columns (and shows « Sessions » cut as « ssions »). The
  Comptes table's min-content width was 646 px, widened by
  `td.actions { min-width: 220px }` (`app.css:1822-1824`) plus its columns;
  the Usage table has 8 columns.
- Confirmation of the flex-shrink cause: adding only
  `main > .table-wrap { flex-shrink: 0 }` restored the first wrapper to
  1377 px height and made the document scroll vertically (`scrollHeight`
  2625 px), while the horizontal scroll (646 and 628 px for a 358 px column)
  remained — two distinct causes (a flex collapse and wide min-content
  tables).
- After the fix below, re-measured in Chromium: at 390×844,
  `documentElement.scrollWidth` = `clientWidth` = 390, `body.scrollWidth` = 390;
  the three `.admin-table-wrap` (Comptes, Usage, chart text table) have
  `clientWidth` = `scrollWidth` = 358 and `overflow-x: visible`; Comptes
  wrapper height 2521 px (not 0); tables compute `display: block`; `thead`
  computes `position: absolute`, 1×1 px, `clip: rect(0,0,0,0)`; action inputs
  and buttons measure 332×44 px (full width, ≥44 px); the chart `<figure>` is
  358×396 with `<svg>` 358×236 (`viewBox="0 0 380 250"`), the legend fits in
  358 px and the create-member form is 358 px wide; dark theme keeps
  `scrollWidth` 390. At 1280×900 the tables stay `display: table` with static
  `thead` (wrappers 828 px, no horizontal overflow) and the SVG renders at its
  desktop max width 560×368.

## Decision

**Stack the admin tables as cards under `@media (max-width: 859px)`, with
server-provided labels, while keeping the accessible table header and a
desktop table layout unchanged.**

- Server markup: the Comptes table (`family-portal.mjs:2424-2427`) and the
  Usage table (`:2360-2365`), plus the chart's collapsible data table
  (`:2302-2305`), carry classes `admin-table` inside
  `div.table-wrap.admin-table-wrap`. Every **body/foot** cell has a
  `data-label` (header cells keep `scope`/`role` only): Comptes — Compte,
  Rôle, État, MFA, Discussions, Actions (`family-portal.mjs:2379-2384`);
  Usage — Compte, Sessions, Entrée, Sortie, Raisonnement, Cache lu, Cache
  écrit, Total for both account rows (`:2335-2342`) and the `tfoot` Total
  row (`:2348-2355`, `scope="row"` preserved); chart data — Date, account
  name, Total (`:2296-2299`). Explicit ARIA roles preserve table semantics
  when the mobile CSS changes `display` to `block` (Safari/WebKit otherwise
  loses `table`/`row`/`cell` and the `thead` is no longer exposed):
  `<table role="table">` on the two admin tables and the chart data table
  (`:2360`,`:2424`,`:2302`, the latter with `aria-label`), `<caption>` on
  Comptes (`:2425`) and Usage (`:2361`), `role="rowgroup"` on
  `thead`/`tbody`/`tfoot` (`:2362-2364`,`:2426-2427`,`:2303-2304`),
  `role="row"` on every `tr`, `role="columnheader"` on `th scope="col"`,
  `role="rowheader"` on `th scope="row"` (Compte `:2335`,`:2348`, Date
  `:2299`), `role="cell"` on every `td` (`:2336-2342`,`:2349-2355`,
  `:2296`,`:2379-2384`); these roles are identical to the native desktop
  semantics and never contradict `scope`. The `<thead>` and `scope="col"`
  headers are kept in the DOM (`:2362`,`:2426`). The Compte cell shows a
  small muted label above the name (accepted discreet duplicate rather than
  hiding the cell's label). All labels/names are escaped; no `innerHTML`;
  CSP unchanged; no JS change.
- CSS (`opencode_vscode/family-portal/app.css`): a global
  `main > .table-wrap { flex-shrink: 0 }` (`:1691-1693`) stops the flex
  collapse on every width. The mobile block `@media (max-width: 859px)`
  (`:2714-2822`) applies to `.admin-table`:
  - `.admin-table-wrap { overflow-x: visible; width: 100%; max-width: 100% }`;
  - `.admin-table { display: block; width: 100% }`, `tbody`/`tfoot` block,
    each `tr` a bordered card with `var(--card)` background, padding, radius
    and bottom margin;
  - `thead` visually hidden **without `display: none`** (`position: absolute;
    width/height: 1px; clip: rect(0, 0, 0, 0); overflow: hidden; white-space:
    nowrap`) so screen readers keep the header; `scope` attributes remain;
  - `td`/`th` become full-width blocks with `overflow-wrap: anywhere` and
    `data-label` rendered by `td[data-label]::before, th[data-label]::before {
    content: attr(data-label) }` as a small muted label; `tr > :last-child`
    drops the dashed separator;
  - `td.actions, th.actions { min-width: 0 }` removes the 220 px minimum;
    `.action` forms stack (`flex-direction: column; align-items: stretch;
    width: 100%`), inputs full width (`max-width: none`), buttons and
    `td.actions` links full width with `min-height: 44px`;
  - the chart block already scales via its SVG `width: 100%; height: auto;
    max-width: 560px` (`:1707-1713`), with `max-width: 100%` in the mobile
    block (`:2819-2821`), and the create-member card is a normal block.
  Desktop (`> 859px`) keeps the table layout and the 40 px base actions from
  ADR-0064; the theme variables and `prefers-color-scheme`/`data-theme` dark
  palettes are unchanged (the cards use `--card`, `--border`, `--muted`).
- Tests (`scripts/test-family-portal.mjs:15662-15777`): `/admin` HTML carries
  `admin-table-wrap`/`admin-table` on both tables, `data-label` on every
  body Comptes cell and every body/`tfoot` Usage cell, explicit ARIA roles
  on every admin table/cell (`role="table"`, `rowgroup`, `row`,
  `columnheader`, `rowheader`, `cell`, no cell without a role, no
  `th scope` without the matching role), captions on Comptes and Usage,
  `thead` and `scope="col"` still present, the Compte `scope="row"`
  `data-label` preserved; CSS static checks
  for the mobile block (`overflow-x: visible`, `position: absolute` +
  `clip: rect(0, 0, 0, 0)`, no `display: none` on the thead, `content:
  attr(data-label)`, `min-width: 0` on actions, `min-height: 44px` on action
  controls, `max-width: 100%` on the SVG), the palette variables in light and
  dark themes, the `flex-shrink: 0` rule and the desktop max-width rule.
  The Chromium 390×844/1280×900 measurements above were done in the harness
  (not part of the hermetic unit suite, which has no browser dependency).

## Consequences

- On phones both admin tables and the chart are fully usable: no horizontal
  scroll, no clipped columns, no collapsed table; fields and action buttons
  meet the 44 px target already required by ADR-0064.
- Desktop rendering is unchanged; the only global CSS change is
  `flex-shrink: 0` on direct `.table-wrap` children of `main`, which also
  prevents the same collapse on other table pages.
- The server markup grows by one `data-label` per body/foot admin cell; no client JS,
  no CSP change, no new dependency.
- A label is displayed above the Compte/Total cell even though the value is
  self-explanatory; kept for consistency and to avoid a second layout rule.

## Rejected alternatives

- **Keep only horizontal scrolling**: does not fix the height-0 flex collapse
  (the accounts table stays invisible) and leaves a 270 px sideways scroll on
  a phone; rejected.
- **`display: none` on `thead`**: removes the header from the accessibility
  tree and breaks column semantics; rejected in favour of a visual-only clip.
- **JavaScript responsive tables / toggle**: against the portal's no-JS
  server-rendered design and CSP; rejected.
- **Reduce font size or allow wrapping only**: the Comptes table's min-content
  width (646 px) comes from the actions column and many cells; wrapping alone
  still leaves a cramped multi-row table and does not fix the flex collapse;
  rejected.
- **A separate mobile admin page or route**: doubles the surface and the
  admin tests without need; one CSS block and labels suffice.

## Rollback

Remove the `admin-table`/`admin-table-wrap` classes and the `data-label`
attributes from `family-portal.mjs` (`:2335-2355`,`:2379-2388`,`:2296-2299`,
wrapper at `:2360`,`:2424`), delete the `@media (max-width: 859px)` block
`app.css:2714-2822` and the comment/rule `main > .table-wrap` (`:1688-1693`),
remove the 0.24.0 mobile test (`scripts/test-family-portal.mjs:15662-15777`)
and delete this record with its line in `docs/adr/README.md`. No data
migration; keep ADR-0090/0091 and the desktop styles intact.
