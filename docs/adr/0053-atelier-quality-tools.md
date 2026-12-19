# ADR-0053 — Atelier creation: richer schemas, local previews and a quality flow

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.0
- Supersedes: — · Superseded by: —

## Context

ADR-0049 shipped the family creation wrapper `/etc/atelier-create.sh` with four
minimal types: a plain bullet-only `pptx`, a `bar`/`line`/`pie` chart, an
`image` and a raw `html` page. The result was legible but plain: no slide
layouts, no nested bullets, no theme, no tables or quotes, no axis labels, no
units, no legend control. The `atelier` agent also had no way to check what it
had produced: it cannot see, and the wrapper returned only output paths. The
agent therefore stopped at the first file written, with a single 20-step budget
and no review loop.

The image already carries Node 22, Playwright 1.66.0, Chromium,
LibreOffice Impress and Poppler (`opencode_vscode/Dockerfile:32-34`, ADR-0046,
ADR-0047), so local rendering needs no new package and no network.

## Decision

Extend `/etc/atelier-create.sh` and `/etc/atelier-create.mjs` while keeping the
argument-free protocol, the single `.atelier-request.json` file per session
directory and the `jq`-before-Node validation of ADR-0049. Old requests remain
valid.

### Enriched `pptx`

- A `theme` object (`primary`, `accent`, `background`, `text` as `#rrggbb`,
  `font` in `DejaVu Sans`, `Liberation Sans`, `Liberation Serif`) for `pptx`
  and structured `html` (`atelier-create.sh:103-114`,
  `atelier-create.mjs:169-180`).
- Eight slide layouts: `title`, `section`, `bullets` (default), `two-columns`,
  `image`, `quote`, `table`, `chart` (`atelier-create.sh:219-280`,
  `atelier-create.mjs:293-346`). Bullets accept strings or
  `{ text, level }` with levels 0–2, up to 12 per slide
  (`atelier-create.sh:141-151`, `atelier-create.mjs:198-215`); notes go up to
  500 characters (`atelier-create.sh:241`, `atelier-create.mjs:44`).
- Slide images come either from inline `svg` (≤ 131 072 bytes) or from a
  simple relative `file` in the session directory (`.png/.jpg/.jpeg/.webp/.svg`)
  (`atelier-create.sh:152-156`, `atelier-create.mjs:187-196,1801-1837`).
- Tables take 2–6 header columns, 1–20 rows and cells ≤ 120 characters
  (`atelier-create.sh:157-169`). Rendering reduces the font down to 6 pt to fit
  the slide and fails with an explicit message when the content still does not
  fit (`atelier-create.mjs:1839-1870`).
- A `chart` layout embeds a chart built from the same `chart` schema below
  (`atelier-create.sh:216-218,266-268`, `atelier-create.mjs:2101-2115`).
- Rendering adds a cover slide, slide chrome (accent bar, page number), theme
  colours, contrast-aware text and adaptive sizes (`atelier-create.mjs:1714-1812,1909-2115`).

### Enriched `chart`

Six types: `bar`, `line`, `pie`, `doughnut`, `area`, `stacked-bar`
(`atelier-create.sh:203-212`, `atelier-create.mjs:41,233-276`); `pie` and
`doughnut` require exactly one series. Options: `xLabel`, `yLabel` (≤ 100),
`unit` (≤ 20), `legend`, `palette` (1–8 `#rrggbb`), `width` 640–2048, `height`
480–1536, `scale` 1 or 2 (default 2). Labels remain 1–50 and series 1–3 with
finite values `|v| ≤ 1e12` (`atelier-create.sh:170-215`,
`atelier-create.mjs:43-69,233-290`). Every PNG output is bounded to 4096 px per
side (`atelier-create.mjs:68,1572-1589`).

### Structured `html`, raw `content` kept

The former `content` form is unchanged and exclusive
(`atelier-create.sh:312-316`, `atelier-create.mjs:392-396,2539-2547`). The new
form takes `title`, optional `subtitle`/`theme` and 1–20 `blocks` with
`heading`, `paragraphs`, `bullets`, `image` (`svg` inline or `file`) and
`callout` (`atelier-create.sh:291-325`, `atelier-create.mjs:368-406`). All text
is HTML-escaped, local images are inlined as `data:` URIs, the page embeds its
CSS and print rules, and it carries a `default-src 'none'` CSP with no script,
connect, frame or font source (`atelier-create.mjs:77-78,2152-2286`).

### `preview`: local PNG feedback and `REPORT:`

A fifth request type `preview` renders a file of the session directory to PNG:

- `source` is a simple relative name (`.html`, `.htm`, `.svg`, `.png`, `.jpg`,
  `.jpeg`, `.webp`, `.pptx`, `.odp`), resolved with the session-directory
  containment check (`atelier-create.sh:326-340`, `atelier-create.mjs:408-428,556-594,2446-2452`).
- HTML, SVG and raster images use Chromium with `javaScriptEnabled: false`,
  offline mode and local-only routes restricted to the session directory
  (`data:`, `blob:`, `about:blank` and `file:` under that directory only),
  WebSockets closed, plus a `default-src 'none'` page CSP
  (`atelier-create.mjs:77-78,1363-1454,1456-1521`).
- `.pptx` and `.odp` go through LibreOffice headless in an isolated profile
  (`--headless -env:UserInstallation=...`), then `pdfinfo` and `pdftoppm`
  (`atelier-create.mjs:2306-2417`).
- Options: `pages` (1-based, 1–20, no duplicates), `dpi` 72–200 (default 110),
  `width` 320–2048 (default 1280), `fullPage`, `scale` 1 or 2. Outputs are
  bounded to 4096 px per side; an oversized page or result is refused with an
  explicit message (`atelier-create.sh:326-340`, `atelier-create.mjs:1499-1503,2460-2505`).
- Outputs stay in the session directory as `<name>-<page>.png` (default
  `apercu`, collision suffix `-2`, `-3`… on the base name); the remaining pages
  are listed up to 20 with a warning when a document is longer
  (`atelier-create.sh:406-446`, `atelier-create.mjs:2363-2417,525-543`).
- Every LibreOffice temporary (copied source, profile and conversion
  directory) is created with `mkdtemp` under `os.tmpdir()` (`/tmp`) and deleted
  in a `finally` block; Chromium is launched headless with Playwright's
  ephemeral profile and closed after the run (`atelier-create.mjs:1335-1352,2306-2444`).
  No temporary file is left in the session directory. On failure, the office
  path deletes the outputs already recorded in `produced` (previous pages and a
  page whose `pdftoppm` call returned 0 before a later check); a `pdftoppm`
  failure or timeout on the current page can leave a partial
  `<name>-<page>.png`, because `outPath` is added to `produced` only after the
  command succeeds (`atelier-create.mjs:2394-2408,2428-2432`). The non-office
  path removes its single `outPath` on failure (`atelier-create.mjs:2467-2509`).
- After the PNG paths, Node prints one final line `REPORT: {json}` with `pages`
  (number of PNGs), optional `title` and `warnings` (ignored options, truncated
  documents, cleanup warnings) (`atelier-create.mjs:2576-2582`).

### Agent prompt and quality flow

`atelier` moves from `steps: 20` to `steps: 30` and its description/prompt
describe the new layouts, charts, structured HTML, `preview` and `REPORT:`. The
system prompt states a quality flow: clarify, brief plan, create, preview, read
`REPORT:`, re-read the PNGs, correct with a new request (collision suffix), and
list the files (`opencode_vscode/config/atelier-agent.json:2-4,189`).

## Consequences

- Presentations are themed and laid out (title, section, columns, image, quote,
  table, chart), charts carry axes/units/legend/palette, pages can be structured
  without hand-written HTML, and the agent can render local PNG previews before
  answering.
- Old requests for `pptx`, `chart`, `image` and `html` still validate: absent
  `layout` defaults to `bullets`, old chart types remain, old `content` HTML is
  untouched (`atelier-create.mjs:296-299,248-252,392-396`). The prior cases in
  `scripts/test-atelier-create.sh` are kept beside the new ones.
- Limits accepted: a too-dense table fails explicitly rather than overflowing
  (`atelier-create.mjs:1869`); all PNG sides are capped at 4096 px
  (`atelier-create.mjs:68,1523-1551`); office inputs are capped at 64 MiB and
  raster assets at 5 MiB (`atelier-create.mjs:54-55,2312-2314,2460-2462`).
  Previews are written into the session directory as `<name>-<page>.png`, so
  they are listed by the per-person gallery (`.png` is an allowed extension,
  `family-portal.mjs:90,1731-1753`). Only the intermediates — copied source,
  LibreOffice profile/converted PDF and Chromium's ephemeral profile — are
  temporary under `/tmp` and removed after the run
  (`atelier-create.mjs:1335-1352,2306-2444`).
- No vision is added: the model still receives no image analysis. `REPORT:`
  gives counts, title and warnings, and the PNGs are files the agent may open
  only if the model supports images; visual checks remain limited by the model,
  not by the wrapper.
- Each preview is local and offline: no network call, no external asset, no
  JavaScript execution.
- Cost: one larger validation program and more rendering branches in the same
  two wrapper files, plus the existing LibreOffice/Poppler packages in the image.

## Rejected alternatives

- **Let the agent call Playwright, LibreOffice or Chromium directly**: adds
  shell allows and free argument/file paths, defeating the argument-free wrapper
  boundary of ADR-0049.
- **A separate preview wrapper**: a second wrapper path in the agent rules and
  a second request file; `preview` fits the existing creation wrapper and its
  single `.atelier-request.json`.
- **Render previews through a network or remote service**: contradicts the
  offline renderer and the family network model.
- **Depend on a vision model to review images**: model-dependent and costly;
  the deterministic `REPORT:` is always available, and the PNG files are for
  the user and the gallery.
- **Overwrite an existing preview on rerun**: destroys the previous feedback;
  the collision suffix keeps both files visible.
- **Only structured HTML**: keeps the raw `content` mode because existing
  requests and hand-written pages must remain valid.

## Rollback

Restore the previous `atelier-create.sh`, `atelier-create.mjs`,
`opencode_vscode/config/atelier-agent.json` (`steps: 20` and former prompt) and
`scripts/test-atelier-create.sh`, and revert the corresponding `DOCS.md`
sections. Existing produced files and `accounts.json` are unaffected. Remove
this record and its line in `docs/adr/README.md`; if 0.13.0 is not published,
delete its CHANGELOG section and downgrade the versions as stated in ADR-0048.
