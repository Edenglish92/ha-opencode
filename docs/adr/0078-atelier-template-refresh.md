# ADR-0078 — Atelier: refreshed PPTX/HTML templates, `image-text` layout and HTML tables

- Status: accepted
- Date: 2026-12-21
- Release: 0.15.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0053 (atelier creation templates and schemas)

## Context

ADR-0053 shipped themed `pptx` and structured `html` output, but the PPTX
template still had rough edges:

- the table header/body colors were hard-coded (`111827` / `F3F4F6` / `FFFFFF`
  / `D1D5DB`, `opencode_vscode/atelier-create.mjs:1883-1904` before this
  change) instead of following the theme;
- every content slide drew its accent bar, footer rule and page number by hand,
  with a bare page number and no slide master;
- bullet levels were only indented and all used the same size/glyph
  (`:1645-1671`);
- the deck had no "image left / text right" layout;
- structured HTML had no table block (`:2202-2265`), and its print CSS lacked
  page margins, exact color printing and table pagination rules.

## Decision

### PPTX template (`opencode_vscode/atelier-create.mjs`)

- **Content master**: `defineContentMaster` (`:1811-1845`) registers a
  PptxGenJS `ATELIER_CONTENT` master with the theme background, the top accent
  bar and the footer rule; content slides are created with
  `pptx.addSlide({ masterName: CONTENT_MASTER })` (`:1976-1982`). The page
  number **« x / n »** (n = 1 cover + number of slides) is added per slide
  (`addSlideChrome`, `:1847-1861`; total passed from `writePptx`, `:2221-2250`)
  because PptxGenJS's masthead `slideNumber` cannot render the total `n`; the
  static chrome stays in the master. The cover keeps its own design.
- **Theme-derived colors**: `mixHex` (`:1633-1643`) blends theme colors. Table
  text uses `theme.text`; the header uses `contrastText(theme.primary)` on
  `theme.primary`; zebra rows use `theme.background` alternating with
  `theme.primary` at 88 % transparency; the border is derived from
  `theme.text`/`theme.background` (`addTableSlide`, `:1926-1974`).
  Two-column panels use a theme-derived border and quote/columns stay on
  theme colors (`:2047-2198`).
- **Bullet hierarchy**: `BULLET_GLYPHS` and `bulletFontSizeFor`
  (`:1645-1649`) give level 0/1/2 distinct glyphs (`2022`, `2013`, `00B7` —
  bullet, dash, dot) and decreasing sizes (base, base−2, base−4, floor 10),
  with the fit estimator and `addBulletsText` using the per-level size
  (`:1659-1714`).
- **New `image-text` layout**: image on the left at ≈ 45 % of the content
  width, bullets on the right (`:2123-2158`); it accepts `title` (optional),
  `svg` inline or `file` with the same extensions/bounds as `layout: image`,
  optional `caption`, and optional 0–12 `bullets` (same bullet forms as
  `bullets`). Validation is added in `atelier-create.mjs`
  (`SLIDE_LAYOUTS`, `validateSlide`, `:41,298-364`) and in the `jq` program of
  `atelier-create.sh` (`check_slide`, `:220-275`).

### Structured HTML (`atelier-create.mjs`, `atelier-create.sh`)

- New `table` block: `{"table":{"headers":[...],"rows":[[...]]}}` with
  `headers` 2–6 columns ≤ 120 chars and `rows` 1–20 rows of the same width,
  cells ≤ 120 (`validateHtmlBlock` / `validateTableShape`,
  `atelier-create.mjs:217-236,378-405`; `check_html_block` /
  `check_table_data` in `atelier-create.sh:157-170,297-320`). It renders an
  escaped `<table>` (`structuredBlockHtml`, `:2258-2303`) with the theme
  header color/contrast text, primary-derived zebra and borders
  (`buildStructuredHtml`, `:2305-2387`).
- Polish: `@page { margin: 15mm; }`, typographic rhythm and spacing,
  `print-color-adjust: exact` (`-webkit-` prefix too), print `break-inside:
  avoid` on tables/rows with `thead` repeated, same `default-src 'none'` CSP
  and no external resource (`:2324-2426`).

### Prompt, checks and tests

`opencode_vscode/config/atelier-agent.json:189` documents `image-text` in the
PPTX layouts and the `table` block in structured HTML (bounds included);
« Budget d'étapes » is untouched. `scripts/check-writer-agents.sh:1292-1300`
adds `contains` assertions on `image-text` and `bloc \`table\`` in addition to
the existing prompt checks. `scripts/test-atelier-create.sh` adds valid and
invalid cases for `image-text` and the HTML table block (bounds, unknown
fields, missing image, duplicate svg/file, bad extensions, bad bullet levels,
bad rows/cells) on both the `jq` wrapper and the Node `--validate` parity
path, and optional runtime render cases check that `duo.pptx` and
`tableau.html` are produced with the table escaped. `opencode_vscode_famille/DOCS.md`
documents the `image-text` layout, the `table` block and the refreshed
template.

## Consequences

- `pptx` tables, columns and quotes follow the selected theme; content slides
  share one master and show « x / n » page numbers (cover included).
- Bullets at different levels are visually distinct (size and glyph).
- A slide can put an image and bullets side by side without a two-column
  layout; structured HTML can render a themed, escaped, printable table.
- Existing requests remain valid: `image-text` and the HTML `table` block are
  additive, and old layouts/blocks keep their behavior.
- Cost: more rendering branches in `atelier-create.mjs` and a slightly larger
  `jq`/Node validation program; no new dependency, no network access.
- Limitation: the « x / n » page number is per slide rather than in the
  master, because PptxGenJS `slideNumber` does not expose the total.

## Rejected alternatives

- **Keep hard-coded table colors** — clashes with a custom theme and with the
  dark/theme backgrounds; deriving fills/borders from `theme.*` fixes both.
- **Move the page number « x / n » into `defineSlideMaster`** — the master's
  `slideNumber` only renders the current number, not the total; the master
  keeps static chrome and each content slide writes « x / n ».
- **Use a single fixed bullet style** — nested bullets were indistinguishable;
  per-level sizes and glyphs make hierarchy readable.
- **A `two-columns` image layout instead of `image-text`** — `two-columns`
  holds text columns only; a dedicated layout keeps the schema explicit for
  the agent.
- **Render HTML tables as raw `content` only** — a structured table block
  keeps escaping, theme styling and print rules with the existing block
  model.

## Rollback

Restore the previous PPTX template in `opencode_vscode/atelier-create.mjs`
(no master, hard-coded table colors, uniform bullets, no `image-text`), the
previous HTML builder (no table block, previous CSS) and `atelier-create.sh`
`jq` program, the prompt schemas and `check-writer-agents.sh` assertions, the
tests, and the `DOCS.md` paragraphs; then remove this record and its line in
`docs/adr/README.md`. Nothing persisted or produced on disk changes.
