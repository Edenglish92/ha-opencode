# ADR-0101 — Atelier: named themes and visual direction in the agent prompt

- Status: accepted
- Date: 2026-12-28
- Release: 0.33.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0053, ADR-0099

## Context

ADR-0099 (0.31.0) gave the `atelier` agent an 8-axis review grid, applied
after `preview`. The grid **judges** a rendered image; nothing in the prompt
told the agent how to **choose** a look before producing one. The only theme
mechanism was the `theme` object of ADR-0053/ADR-0078
(`opencode_vscode/atelier-create.mjs`, `validateTheme`: `primary`, `accent`,
`background`, `text` as `#rrggbb`, `font` among three families): the agent had
to invent hex colours on every request, with no guarantee of contrast, no
stable palette from one document to the next, and no shared vocabulary between
the prompt and the schema.

The family prompt already described the theme field in one line (decoded prompt
line 36: « `theme` avec `primary`, `accent`, … ») and its `pptx` example
invented `#14532d` / `#f59e0b` (decoded line 52); the wrapper validated the
object in `jq` (`opencode_vscode/atelier-create.sh:103-120`) and Node
re-validated it (`validateTheme`, before this change), and the
PPTX/HTML renderers derive the header ink from `theme.primary` through
`contrastText` (0.299/0.587/0.114, threshold 0.6 → `#111827` else `#FFFFFF`),
so a hand-picked primary can give a low-contrast header with nobody measuring
it.

## Decision

**Add twelve named themes to the creation script and a « Direction visuelle »
section to the `atelier` prompt, keep the `theme` object for compatibility,
and verify the palettes' contrast in the test suite.**

- **Named themes** in `opencode_vscode/atelier-create.mjs:49-71`: a `THEMES`
  table `name → { primary, accent, background, text, font }` with twelve names
  (`foret`, `ocean`, `sable`, `nuit`, `futuriste`, `papier`, `nord`, `retro`,
  `aubergine`, `moka`, `solaire`, `ardoise`). Six are inspired by public
  palettes (nord: Nord; retro: Gruvbox light; aubergine: Dracula; moka:
  Catppuccin Mocha; solaire: Solarized dark; ardoise: One Dark); six are
  original. All twelve are verified for WCAG AA: text/background ≥ 4,5:1,
  primary/background ≥ 4,5:1 and the derived header ink `contrastText(primary)`
  ≥ 4,5:1 on the primary. `solaire`'s primary is lightened to `#4ec3b9`
  (Solarized's `#2aa198` gives 4,75:1 against the background but only 3,16:1
  for the derived white header ink) so the palette keeps AA on both sides.
- **`theme` accepts a string or the object** (`atelier-create.mjs:198-214`,
  `:1647-1659`): a string must be a key of `THEMES`, otherwise
  `fail('theme : theme inconnu: <nom> (…)')`; `themeOf` returns a copy of the
  named row (all five keys), otherwise the current object handling with its
  defaults is unchanged. The wrapper's `jq` program mirrors it exactly
  (`atelier-create.sh:103-120`: the same twelve names, the same object rules),
  so parity with Node `--validate` is kept.
- **`--themes` mode** (`atelier-create.mjs:2744-2748`, documented in the file
  header): prints `THEMES` as JSON on stdout with no side effect. The wrapper
  always invokes the four-argument mode, so neither `--validate` nor
  `--themes` is reachable by the agent; the mode exists for the test.
- **Prompt** (`opencode_vscode/config/atelier-agent.json`, `system` string at
  raw line 191; decoded prompt lines 94-105): new section `## Direction
  visuelle`, placed just before `## Règles de design simples`, stating a
  one-line direction first (audience, format, intention), a **named theme**
  preferred to invented hex colours (`"theme": "foret"`, the twelve names,
  `papier` and `sable` in serif) with the object kept when the user imposes
  colours, four colour roles only (background, text, primary, rare accent),
  one signature element held throughout (the template master carries the accent
  bar and footer rule), one theme per document, three looks to avoid (purple
  gradient with frosted glass, flat grey with no hierarchy, overloaded neon),
  and no invented effects or sizes since the layout comes from the templates
  (`layout`) and the 8-axis grid stays the verification after `preview`. The
  theme line of the schema section (decoded line 36) becomes « `theme` = un nom
  parmi les douze (…) ou un objet … », and the `pptx` example (decoded line 52)
  now uses `"theme":"foret"` while keeping its other fields. `steps: 90` and the
  `permissions` list are untouched.
- **Tests** — `scripts/test-atelier-create.sh`: valid `pptx` and structured
  `html` requests with `"theme": "foret"` and `"theme": "nuit"` (`:390-409`),
  refusals of an unknown name and of a non-string/non-object theme
  (`:296-300`), Node parity on the same cases including a valid object
  (`:642-655`), and a contrast test (`:722-803`) reading
  `node atelier-create.mjs --themes` and computing WCAG ratios (plus the
  `contrastText` rule) for every theme, failing with the offending theme name.
- **Gate** — `scripts/check-writer-agents.sh:1489-1511` asserts on `.system`:
  `## Direction visuelle` present on its own heading line before
  `## Règles de design simples`, the exact form `"theme": "foret"`, and the
  twelve names.
- **Documentation** — `opencode_vscode_famille/DOCS.md` documents the named
  themes (string accepted for `pptx` and structured `html`, the table of twelve
  names with background/text/primary/accent/font, the object still accepted),
  describes the « Direction visuelle » prompt section, and updates the shifted
  line ranges (`atelier-create.mjs`, `atelier-create.sh`,
  `check-writer-agents.sh`, `test-atelier-create.sh`).

## Consequences

- The agent picks a named palette instead of inventing hex values: stable
  colours across documents, no contrast surprise on the derived header ink, and
  a shared vocabulary between the prompt, the wrapper and the tests.
- Existing requests with a `theme` object keep working unchanged; `theme`
  omitted keeps the previous defaults.
- A third party can read the twelve palettes without opening the script: the
  `--themes` mode and the DOCS table are the same data.
- No new permission, no new wrapper, no new dependency. The wrapper's `jq`
  program grows by six lines (`check_theme` 12 → 18 lines) and the Node table
  by twelve entries; the prompt grows by
  thirteen lines — the 12-line section plus its separating blank line
  (216 → 229 decoded lines) — for the same 90-step budget.
- Tests: `bash scripts/test-atelier-create.sh` green (named-theme cases, Node
  parity, contrast check); `bash scripts/check-writer-agents.sh` green;
  `jq -e . opencode_vscode/config/atelier-agent.json` valid with `.steps == 90`.

## Rejected alternatives

- **Ask for a direction in the prompt only, without named themes**: the agent
  would still invent hex colours on every request and nothing would measure
  their contrast; the grid would keep catching pale text only after a
  `preview` round. Rejected.
- **Impose contrast at render time (recompute colours in the script)**: the
  renderers derive zebra/border shades by mixing (`mixHex`) and expect the
  palette the user asked for; silently altering a user's hex colours changes
  their document without telling them, and the `theme` object is a public
  contract (ADR-0053). Rejected; the contrast is checked on the twelve named
  palettes and the prompt steers toward them.
- **Ship more than twelve themes**: each theme is a colour contract checked for
  two ratios plus the derived ink and documented in a table; twelve covers the
  requested moods (light/dark, serif/sans, calm/technical) without turning the
  prompt into a catalogue. Adding a theme later is one row in `THEMES`, one
  name in the wrapper list and one line in the table. Rejected for now.
- **Keep `theme` as an object only and validate contrast of user hex values**:
  that refuses legitimate palettes and forces the family user to pick new
  colours until they pass, while the real need is a ready-made palette. Rejected.

## Rollback

Delete `THEMES`, `THEME_NAMES` and the `--themes` branch in
`opencode_vscode/atelier-create.mjs` (restore `validateTheme` and `themeOf` to
the object-only forms, header comment included); restore `check_theme` in
`opencode_vscode/atelier-create.sh` to the object-only form; remove the
`## Direction visuelle` section and restore the former theme line and `pptx`
example in `opencode_vscode/config/atelier-agent.json` (`system`, raw line
191); drop the new `atelier` assertion block at
`scripts/check-writer-agents.sh:1489-1511` and the named-theme/contrast cases
in `scripts/test-atelier-create.sh`; revert the DOCS paragraphs and shifted
line ranges in `opencode_vscode_famille/DOCS.md`; revert the 0.33.0 CHANGELOG
(root and the three copies) and the five version fields back to 0.32.0; delete
this record with its row in `docs/adr/README.md`. No data migration is needed:
no permission, route, stored state or request field shape changed (the object
form stays accepted).
