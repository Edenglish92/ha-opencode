# ADR-0099 — Atelier: 8-axis visual review grid in the agent prompt

- Status: accepted
- Date: 2026-12-27
- Release: 0.31.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0078

## Context

The `atelier` agent reviews its own `preview` PNGs: its quality flow step 6
asked it to « Relire » and « vérifie : texte coupé, chevauchement, lisibilité,
contraste, ordre des éléments, images visibles »
(`opencode_vscode/config/atelier-agent.json`, `system` field, step 6 of the
`## Flux qualité` section before this change), and the `## Règles de design
simples` section added a handful of one-line rules — one idea per slide, short
titles, readable contrast « vérifie avec `preview` », sparse tables, image
format, clear HTML title.

The `design-ui` method validated in the workspace (outside this repository)
carries a review grid of 8 axes (readability and contrast ratios, hierarchy,
grid and alignment, overflows, states and focus, motion, consistency, export
and print) plus a **proof rule**: an axis is judged only on evidence seen in
the rendered image, never on an assumed defect, and never corrected for taste.

Measured on the family workspace deck `presentations/cyber-2026-12` (outside
the repository), the short « Règles de design simples » were not enough: text
sitting under the navigation bar, a missing keyboard focus ring and touch
targets of 22–34 px were not seen without an explicit grid — no rule in the
prompt named those criteria or the 40×40 px floor.

The `atelier` agent is the **only** agent of the family profile
(`opencode_vscode_famille/config.yaml:19-32`: `builtin_agents: read_only`,
every shipped agent but `atelier` disabled, then `atelier_agent_enabled:
true`; ADR-0048); it has no `skill`
and no `subagent` permission
(`scripts/check-writer-agents.sh:1550-1551`), no MCP tool, no `playwright`
tool, and only four shell wrappers
(`opencode_vscode/config/atelier-agent.json:184-187`). It re-reads its own
`preview` PNGs with `read`, so any review method reaches it through its own
system prompt.

## Decision

**Carry the 8-axis review grid in the `system` prompt of the `atelier` agent,
with the proof rule, and assert its presence in the gate script.**

- **New section before `## Génération d'images (si demandée)`** in
  `opencode_vscode/config/atelier-agent.json` (`system` field, single JSON
  string at raw line 191; decoded prompt lines 102-112):
  `## Grille de relecture visuelle (8 axes)` — « Applique cette grille à
  chaque aperçu relu (`preview`). Un axe n'est jugé que sur une preuve vue dans
  le PNG : pas de défaut supposé, pas de correction de goût. » followed by the
  eight numbered axes:
  1. **Lisibilité et contraste** — body text ≥ 4,5:1, large text and UI
     elements ≥ 3:1, no pale text on a light background or the reverse;
  2. **Hiérarchie** — title first, then the focal point, in one second; one
     focal point per slide or page;
  3. **Grille et alignements** — edges aligned on one column, even spacing,
     stable margins;
  4. **Débordements** — no clipped text, no covered image or label, no
     horizontal scrollbar;
  5. **États et focus** (interactive HTML only; PPTX and document: not
     applicable) — hover, visible keyboard focus, active, disabled, loading,
     empty, error; any touch target ≥ 40×40 px (clickable area included);
  6. **Mouvement** — no animation under `prefers-reduced-motion`, never
     `transition: all`, 150–250 ms micro-interactions;
  7. **Cohérence** — same colour roles and same type scale across slides,
     pages and documents;
  8. **Export et impression** — stable margins, clean pagination, nothing
     clipped.
  Closing rule: « Un FAIL = une correction localisée, puis une nouvelle
  demande et un nouvel aperçu ; recapture avant de déclarer PASS. Ne corrige
  jamais pour du goût : on juge un critère mesuré (contraste, alignement,
  débordement, état manquant). »
- **Step 6 « Relire » of the `## Flux qualité` section** (decoded prompt line
  30) now sends the agent to the grid instead of the former loose list:
  « ouvre les PNG produits (chemins imprimés) et applique la grille des 8 axes
  ci-dessous ; note pour chaque axe PASS, FAIL ou s.o., et la correction
  localisée s'il y a FAIL. »
- **Nothing else changes**: `steps: 90`, the rest of the prompt, the
  `permissions` list (no new `skill`, `subagent`, `playwright` or MCP allow),
  the four shell wrappers, the PPTX/HTML templates of ADR-0078.
- **Gate** — `scripts/check-writer-agents.sh:1483-1488` (inside the `atelier`
  block) asserts on `.system`: `## Grille de relecture visuelle`,
  `applique la grille des 8 axes ci-dessous` (step 6 link) and `40×40`.
- **Documentation** — `opencode_vscode_famille/DOCS.md` states the grid at
  the re-read step of the described quality flow, describes the new prompt
  section with its 8 axes, and updates the assertion line ranges
  (`:1483-1488`, and `:1510-1537` for the block shifted by 6 lines, in
  `scripts/check-writer-agents.sh`). `opencode_vscode/DOCS.md` only receives
  the shifted assertion range (`:736`, ADR-0097 paragraph); its profile
  content is unchanged (the family profile only, ADR-0048).

## Consequences

- The agent checks its own previews against named, measurable criteria
  (contrast ratios, alignment, overflow, missing states, 40×40 px targets,
  reduced motion) instead of the six loose words of the former step 6; the
  proof rule forbids cosmetic rewrites that no criterion justifies.
- A FAIL costs one extra creation request and one extra `preview` (a handful
  of the 90 steps), which the existing step 7 « Corriger » and step 8 « Lister »
  already handle.
- No new permission, no new wrapper, no new file in the image, no new
  dependency, no cost per app start beyond a few hundred characters in the
  prompt.
- Tests: `bash scripts/check-writer-agents.sh` green (new `atelier`
  assertion); `jq -e . opencode_vscode/config/atelier-agent.json` valid and
  `.steps == 90`.

## Rejected alternatives

- **Ship the `design-ui` skill to `atelier`**: the agent has no `skill`
  permission (asserted at `scripts/check-writer-agents.sh:1550-1551`), the
  family image carries no OpenCode skill for it, and enabling `skill` would
  open a tool the family profile deliberately closes at every app start with
  a per-call cost; the grid is a few hundred characters that must be applied
  unconditionally on every preview. Rejected.
- **Create a design sub-agent**: the family profile is a single agent by
  construction (ADR-0048 — `builtin_agents: read_only`, only `atelier`
  enabled, the sub-agent would need a `subagent` permission the agent does not
  have), and a sub-agent cannot create the files or call the creation wrapper
  in the session directory. Rejected.
- **Rely only on the « Règles de design simples » section**: measured on the
  workspace deck `presentations/cyber-2026-12` (outside the repository), text
  under the navigation bar, the missing focus ring and 22–34 px targets were
  not caught without a grid; that section states preferences, not criteria and
  not the proof rule. Rejected.
- **Rewrite the templates (ADR-0078) to encode the grid mechanically**: the
  defects measured were on an HTML page written by hand, not in the PptxGenJS
  master; the templates already avoid overflow, and the remaining criteria
  depend on the content the agent writes. Rejected.
- **Put the grid in `opencode_vscode/DOCS.md` only**: documentation is not
  read by the agent at runtime; the prompt is the only text the agent sees on
  every turn. Rejected.

## Rollback

Remove the `## Grille de relecture visuelle (8 axes)` section and restore the
former step 6 wording in `opencode_vscode/config/atelier-agent.json` (the
`system` string on raw line 191); remove the `atelier` assertion block at
`scripts/check-writer-agents.sh:1483-1488`; revert the grid sentences and the
assertion line ranges in `opencode_vscode_famille/DOCS.md` and the
`:1510-1537` range back to `:1504-1531` in `opencode_vscode/DOCS.md`; revert
the 0.31.0 CHANGELOG (root and the three copies) and the four version fields
back to 0.30.0; delete this record with its row in `docs/adr/README.md`. No data migration is
needed: no permission, route, schema or stored state changed.
