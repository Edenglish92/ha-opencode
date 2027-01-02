# ADR-0108 — Family portal and documents: self-hosted Inter and JetBrains Mono fonts

- Status: accepted
- Date: 2027-01-01
- Release: 0.37.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0066, ADR-0100, ADR-0101, ADR-0104

## Context

`PLAN-ADDON.md` §5 item 22 fixes the 2026-12-31 arbitrations for the visual
rework of the family portal: fonts **self-hosted** (no Google Fonts), scope
**portal + HTML pages + PPTX**, and the rework goes on the existing `classic`
base rather than a sixth style. Three lots, one version line; this record covers **lot 1 — the portal fonts**
and **lot 2 — the documents** (HTML pages, PPTX, the image's fonts and the
`design-ui` skill); lot 3 (the thread rework) is not covered.

Until now the portal used system fonts: `--font-sans: system-ui, …` and
`--font-mono: ui-monospace, …` (`opencode_vscode/family-portal/app.css:5-6`,
the base sheet's own stacks — ADR-0100 defines only `--fs-*`, `app.css:32-37`, ADR-0100:42-56), and the stylesheet header said « polices systeme »
(`app.css:1-2`). No font file existed in the repository. The content security
policy already allows same-origin fonts and `data:` — `font-src 'self' data:`
(`opencode_vscode/family-portal.mjs:160`, inside `CSP` at `:156-161`) — and
`script-src 'self'` stays as it is: a font needs no script. The portal is a
PWA: whatever serves the fonts must be cached for offline use.

## Decision

**Vendor Inter and JetBrains Mono (`.woff2`, OFL 1.1) inside the portal, serve
them from `/static/fonts/`, cache them cache-first, and declare them at the end
of `app.css`.**

- **Files** (`opencode_vscode/family-portal/fonts/`): `inter-variable.woff2`
  (352 240 bytes, variable weight 100–900, from the official `rsms/inter` v4.1
  release, `web/InterVariable.woff2`), `jetbrains-mono-regular.woff2` (92 164)
  and `jetbrains-mono-bold.woff2` (94 588) (official
  `JetBrains/JetBrainsMono` v2.304 release, `fonts/webfonts/`), plus the two
  licences with the files: `OFL-Inter.txt` and `OFL-JetBrainsMono.txt`
  (SIL Open Font License 1.1). The OFL texts are shipped with the fonts, as
  the licence requires.
- **Served by the portal, same origin** (`family-portal.mjs:170-183`):
  three entries appended to `STATIC_FILES` (`:180-182`, `font/woff2`), so
  `/static/fonts/<name>.woff2` answers `200` with `nosniff` and the unchanged
  CSP, and any other name is a `404` (the allowlist is the object itself).
  No external request: the browser loads the fonts from the portal's origin,
  and the CSP is untouched (`script-src 'self'`, no inline script).
- **CSS** (`opencode_vscode/family-portal/app.css`): the two stacks now start
  with the hosted families, the system stacks staying as fallbacks
  (`:5-6`). Three `@font-face` blocks with `font-display: swap` are **appended
  at the end of the sheet** (`:3429-3456`): Inter variable (`font-weight:
  100 900`), JetBrains Mono 400 and 700. Putting them at the end moves no
  existing line reference into `app.css`.
- **Offline** (`opencode_vscode/family-portal/sw.js`): the three font URLs join
  `CACHE_FIRST_ASSETS` (`:15-23`) — immutable files, like the icons — and the
  cache name goes `atelier-static-v5` → `atelier-static-v6` (`:7`), so an
  installed PWA drops the old cache and fetches the new assets.
- **Tests** (`scripts/test-family-portal.mjs`): the PWA test now checks the
  three fonts served without session (`200`, `font/woff2`, `nosniff`, CSP
  equal to `CSP`, `wOF2` magic, at `:3469-3476`), lists them in the service
  worker's `install` assets (`:3614-3616`) and in `/sw.js` (`:3487-3489`); the
  two existing `CACHE_NAME` assertions (`:7955`, `:10205`) and section 44's
  own (`:22556`) check `atelier-static-v6`; new section 44 (`:22513`) pins the CSS side: stacks, three `@font-face` with
  `font-display: swap` and woff2 same-origin URLs, placement after the
  « Arrêter » button rule, no `http(s)://`, the two OFL texts, `sw.js`
  cache-first entries and v6, and a `404` for an unknown font name.
- **Documentation**: `opencode_vscode_famille/DOCS.md:886` no longer says
  « system fonts » but the self-hosted Inter/JetBrains Mono fonts (ADR-0108);
  the PWA paragraph `:2329-2334` names the cache `atelier-static-v6`, the
  cache-first icons **and fonts**, and `sw.js:7-24`;
  `opencode_vscode_famille/README.md:122` and `opencode_vscode/DOCS.md:111`
  follow the cache name.
- **Line shifts** (documented so a later editor can shift its references):
  3 lines inserted in `family-portal.mjs` after `:179` (`STATIC_FILES`
  entries, so every `family-portal.mjs` line ≥ 180 is +3), 3 lines inserted in
  `sw.js` at `:20` (every `sw.js` line ≥ 20 is +3), `app.css` only appended
  after `:3428` and its two stacks rewritten in place (no shift). The references
  of ADR-0104 (91 numbers), ADR-0105 (31), ADR-0106 (2),
  `opencode_vscode_famille/DOCS.md` (561) and
  `opencode_vscode_famille/README.md` (31) were re-pointed by script and
  checked line by line. Older ADRs keep the line numbers of their own date.

### Lot 2 — the documents (same release)

- **Theme fonts** (`opencode_vscode/atelier-create.mjs:48`):
  `THEME_FONTS` becomes `['Inter', 'JetBrains Mono', 'DejaVu Sans', 'Liberation
  Sans', 'Liberation Serif']` — the two new families plus the three previous
  ones, so an old `theme` object still validates. The **ten sans-serif named
  themes** (`foret`, `ocean`, `nuit`, `futuriste`, `nord`, `retro`,
  `aubergine`, `moka`, `solaire`, `ardoise`, `:57-70`) take `font: 'Inter'`;
  `papier` and `sable` keep `Liberation Serif`. A custom object without
  `font` now defaults to `Inter` (`:1657`). The `jq` validator of the wrapper
  carries the same list (`opencode_vscode/atelier-create.sh:116`), parity
  jq↔Node kept.
- **CSP `font-src data:`** (`:106-107`): `PAGE_CSP` and `DOC_CSP` stop
  refusing fonts (`font-src 'none'` → `font-src data:`). Nothing else in the
  CSP changes: no `'self'`, no network, `script-src 'none'`; the Chromium
  preview keeps its local-only filter — `data:`, `blob:`, `about:blank`, and `file:` under the session directory only (`installLocalOnlyRoutes`, `atelier-create.mjs:1412-1453,1514`).
- **HTML fiche — what is guaranteed**: `inlineFontFace`
  (`atelier-create.mjs:2790-2806`, called at `:2348`, emitted first in the
  `<style>` at `:2361`) embeds the **variable Inter** (weight 100–900,
  `family-portal/fonts/inter-variable.woff2`, 352 240 bytes) as a base64
  `@font-face` **only when `theme.font === 'Inter'`** — the guard
  `if (font !== 'Inter') return '';` is the whole rule. That is the case for
  the ten sans-serif named themes: **+469 954 bytes (≈ +459 KiB) per page**
  (~3 kB → ~473 kB). `THEME_FONTS` also admits `JetBrains Mono`, `DejaVu
  Sans`, `Liberation Sans` and `Liberation Serif`: a fiche asked with one of
  them — including the serif themes `papier` and `sable` — embeds **no**
  `@font-face`; the requested family stays first in the CSS stack —
  `'X', 'DejaVu Sans', Arial, sans-serif` for the sans-serif families,
  `'Liberation Serif', 'DejaVu Serif', Georgia, serif` for `Liberation Serif`
  (`/Serif$/` picks the serif fallbacks) — and is used if the reader has it,
  otherwise the next fallback. So the **self-contained promise** (no network,
  opens anywhere) holds for every fiche, while the **typography** is guaranteed
  for Inter only; embedding the others would add ≈ +250 KiB (JetBrains Mono,
  not inlined: the HTML template has no code block) to ≈ +1 MiB (DejaVu /
  Liberation, absent from the repository) per page. Asserted by
  `scripts/test-atelier-create.sh` section (i): a `foret`/`Inter` fiche has
  one `@font-face`, a `papier`, `JetBrains Mono`, `DejaVu Sans` or
  `Liberation Sans` fiche has none and names the family in its stack. This is
  a deliberate, measured cost: subsetting would need a font toolchain in the
  image (see Rejected alternatives).
- **PPTX**: `fontFace` is already `theme.font` in every `addText` call
  (`:1743,1765,1814,1891,2001,2031,…`), so a `pptx` declares `Inter` (or
  `JetBrains Mono`, or `Liberation Serif`) in the slide XML; the preview
  renders it with LibreOffice only if the face is installed in the image.
- **Image fonts** (`opencode_vscode/Dockerfile:41-45`): the Debian packages
  `fonts-inter` and `fonts-jetbrains-mono` (bookworm, like
  `fonts-dejavu-core`) join the Poppler/LibreOffice block, and `fc-cache -f`
  runs at build before the apt lists are dropped: `.woff2` files are invisible
  to fontconfig, the `.ttf` shipped by the packages are what LibreOffice
  (PPTX/ODP preview) and Chromium (PNG rendering) resolve. No `.ttf` is
  vendored in the repository.
- **Skill `design-ui`** (workspace, `/share/opencode/skills/design-ui/`):
  `SKILL.md:37-42` replaces « polices système » with the self-hosted Inter /
  JetBrains Mono inlined as `data:`, adds `font-src data:` to the quoted CSP,
  and fixes the stale `atelier-create.mjs:79` reference to the real `:107`
  (`DOC_CSP`); `templates/theme.css` gives `--police: "Inter"` to the ten
  sans-serif themes and keeps `"Liberation Serif"`; `references/themes.md`
  table and `references/direction-visuelle.md:50-51` say the same.
- **Agent prompt** (`opencode_vscode/config/atelier-agent.json`, the `system`
  string on line 191): the allowed `font` list gains `Inter` and
  `JetBrains Mono`; the visual-direction bullet says `papier`/`sable` are
  serif (Liberation Serif) and the others Inter, self-hosted and inlined in
  HTML. JSON valid, line count unchanged.
- **Tests** (`scripts/test-atelier-create.sh`, sections h and i): the
  `--themes` check asserts each theme's font (Inter, or Liberation Serif for
  `papier`/`sable`); parity adds `Inter` and `JetBrains Mono` as accepted;
  section (i) checks `THEME_FONTS`, both CSP constants and the `jq` list, then
  generates real files with Node (no Chromium): a `foret` HTML fiche carries
  `font-src data:`, one `@font-face` with `url(data:font/woff2;base64,`, the
  `'Inter'` stack and weighs > 400 kB, a `papier` fiche carries **no**
  `@font-face`, keeps `'Liberation Serif'` and stays < 20 kB, and a `foret`
  PPTX has `typeface="Inter"` only in its slide XML (when `pptxgenjs` is
  importable); the same section checks the guard `if (font !== 'Inter') return '';`
  and generates `JetBrains Mono`, `DejaVu Sans` and `Liberation Sans` fiches:
  no `@font-face`, family first in the stack, while an `Inter` object theme
  carries one.
- **Documentation**: `opencode_vscode_famille/DOCS.md:1157-1160` (allowed
  `font` list, named themes), the theme table `:1259-1270` (font column
  `Inter` or `Liberation Serif`), the HTML page paragraph
  `:1203-1209` (`font-src data:`, the inlined Inter and its +459 KiB, the
  image packages).

## Consequences

- The portal renders Inter and JetBrains Mono on every device, offline
  included; the first load fetches 539 kB of woff2 once, then the service
  worker serves them cache-first.
- A font file change now requires bumping `CACHE_NAME` again (immutable
  cache-first entries), and the licence files travel with the image
  (`opencode_vscode/Dockerfile:179` copies `family-portal/`, `fonts/`
  included).
- CSP and `script-src 'self'` are unchanged; nothing is fetched outside the
  portal's origin.
- The fallback stacks stay: an old browser or a missing font degrades to the
  system list, as before.
- Lot 2 puts Inter into every sans-serif document: PPTX slides declare
  `fontFace: Inter` and the preview renders it (image packages); HTML fiches
  carry the variable Inter inlined.
- An HTML fiche with a sans-serif theme grows by **469 954 bytes** (≈ 459 KiB)
  for a 3 kB document — accepted for a self-contained, offline file; a serif
  theme (`papier`, `sable`) adds nothing.
- The image gains two Debian font packages (`fonts-inter`,
  `fonts-jetbrains-mono`) and a `fc-cache -f` at build; no `.ttf` enters the
  repository, the `.woff2` remain the only vendored files.
- `opencode_vscode/atelier-create.mjs` grows 23 lines **at the end only**
  (`inlineFontFace`, `:2785-2806`, declared at `:2790`): every existing line reference into the file
  keeps its number (lines rewritten in place: `:39,48,57-70,106-107,1657,2348,2361`).
  `opencode_vscode/Dockerfile` gains 2 lines after `:40` (`fonts-inter`,
  `fonts-jetbrains-mono`); every `Dockerfile` line ≥ 41 is **+2**
  (`fc-cache` rides on the existing `rm -rf` line). References were re-pointed
  in this record, `opencode_vscode_famille/DOCS.md`, `opencode_vscode/DOCS.md`
  and `README.md`; older ADRs keep their own date's numbers.
- `opencode_vscode_famille/DOCS.md` gains 7 lines (font list, HTML paragraph):
  its own external references (ADR-0079/0083/0084) point below line 1150 and do
  not move; the lot-1 citations `:886` and `:2329-2334` are updated.
- Lot 3 (thread rework) is not part of this lot; it follows in the same 0.37.0
  line.
- One statement of ADR-0104 is superseded as a fact: it said `CACHE_NAME`
  stays `atelier-static-v5` because it added no static file; the fonts are new
  static files, so the cache name is `atelier-static-v6` from here on.

## Rejected alternatives

- **Google Fonts or any CDN link** — an external request at first paint,
  ruled out by the 2026-12-31 arbitration and by the offline PWA; would also
  need a CSP loosening (`font-src https://…`).
- **Inlining the fonts in `app.css` in base64** — bloats the stylesheet
  (≈ 700 KiB), defeats the cache-first split, and keeps a licence notice out
  of a dedicated file.
- **A single `@font-face` per family with `font-weight: normal` only** —
  Inter variable covers 100–900 in one 352 KiB file; declaring only 400 would
  have the browser synthesise 500/600/650/700/750 (the portal uses them).
- **Declaring `@font-face` at the top of `app.css`** — would shift every line
  reference into the sheet (ADR-0100/0104/0106 citations, the type-scale
  tests); the cascade does not care about the order of a `@font-face`.
- **Serving the fonts from `PUBLIC_ROOT_FILES`** — those are the two root
  files (`manifest.webmanifest`, `sw.js`); the `/static/` allowlist is the
  documented static surface.
- **Keeping `atelier-static-v5`** — the fonts would only be cached after a
  fetch; a new cache name is the existing mechanism (ADR-0066) for shipping
  new static assets to installed PWAs.

- **Subsetting Inter for the HTML page** (Latin only, `fonttools subsample`):
  would cut the inline from ≈ 459 KiB to ≈ 60–90 KiB, but needs a font toolchain
  at build (or a checked-in pre-subset whose provenance must be tracked). Not
  measured here; the full variable font is the honest first step, and the cost
  is stated (+469 954 bytes per page).
- **Inlining JetBrains Mono as well**: the HTML template has no code block and
  the mono stack stays the system fallback; adding 92 + 95 KiB (≈ +250 KiB
  base64) would buy nothing in the current pages.
- **Vendoring the `.ttf` in the image instead of Debian packages**: Duplicate
  binaries to track and license; `fonts-inter` and `fonts-jetbrains-mono`
  (bookworm) are signed distribution packages, `fc-cache -f` indexes them, and
  the repository keeps only the `.woff2` the portal serves.
- **Keeping `font-src 'none'` and relying on locally installed fonts**: the
  fiche HTML opens on any machine, where Inter is usually absent; the whole
  point of lot 2 is the same face everywhere.

## Rollback

Delete the three `@font-face` blocks (`app.css:3429-3456`) and restore
`--font-sans`/`--font-mono` at `:5-6` and the header line `:2`; remove the three
`STATIC_FILES` entries (`family-portal.mjs:180-182`), the three cache-first
entries and put `atelier-static-v5` back (`sw.js:7,20-22`); delete
`opencode_vscode/family-portal/fonts/`; drop test section 44 and the font
assertions of the PWA test; revert the documentation sentences and ADR-0108 in
the index. References into `family-portal.mjs` go back by 3 for lines ≥ 180,
into `sw.js` by 3 for lines ≥ 20. For lot 2: remove `inlineFontFace`
(`atelier-create.mjs:2785-2806`) and its use at `:2348`/`:2361`, put
`font-src 'none'` back in `PAGE_CSP`/`DOC_CSP`, restore `THEME_FONTS`, the
twelve theme fonts, the `Inter` default and the `jq` list, drop the two Docker
packages and `fc-cache`, revert the skill, the agent prompt, the docs and the
section (i) of `scripts/test-atelier-create.sh`; references into
`Dockerfile` go back by 2 for lines ≥ 41. No data, account, route or cache
other than the static cache name is touched.
