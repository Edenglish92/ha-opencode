# ADR-0084 — Atelier: explicit choice between a real web image and a generated image

- Status: accepted
- Date: 2026-12-23
- Release: 0.19.1
- Supersedes: — · Superseded by: —
- Amends: ADR-0083 (Wikimedia Commons images and inline display)

## Context

The family `atelier` prompt gained two image paths in the previous release:
`/etc/atelier-image.sh` (Cloudflare Workers AI generation, ADR-0079) and the
`image` type of `/etc/atelier-web.sh` (Wikimedia Commons, ADR-0083). Both
sections triggered on the same wording — the user "demande une image, une
photo ou une illustration" — with no criterion telling the agent which path to
use (`opencode_vscode/config/atelier-agent.json:190` before this change,
decoded prompt sections « Génération d'images (si demandée) » and « Images du
web et affichage dans la réponse »). A model could therefore generate an image
for a request that wanted a real photograph, or search Commons for a drawing
that had to be invented, with no documented rule for the ambiguous cases
(requested image unavailable on Commons, generation unavailable because the
token/account is unset, the daily quota is reached or the provider fails).

## Decision

Add an explicit choice rule to the prompt only; no code, permission, bound or
quota changes (the three shell allows stay
`/etc/atelier-create.sh`, `/etc/atelier-image.sh`, `/etc/atelier-web.sh`;
`opencode_vscode/config/atelier-agent.json:184-186`):

- **Generation (`/etc/atelier-image.sh`)** creates a **new or imagined**
  image from a description: when the user wants a created, invented or drawn
  image (« crée », « génère », « dessine », « invente une image… »), or when
  no suitable free existing image exists and an illustration is acceptable;
  schemas, icons and charts stay SVG/`chart`
  (`opencode_vscode/config/atelier-agent.json:190`).
- **Web `image` (`/etc/atelier-web.sh`)** is for finding an **existing and
  real** image (person, place, object, work, news) or to illustrate a document
  with real images, never for a simple question
  (`opencode_vscode/config/atelier-agent.json:190`).
- **Tie-break rule** in the prompt: the complete rule sits in the
  « Génération d'images (si demandée) » section
  (`opencode_vscode/config/atelier-agent.json:190`): a real or existing image
  requested goes to Commons first (source, author, licence cited); a created
  or imagined image goes to generation; when Commons gives nothing suitable
  and the user accepts an illustration, generation. If generation is
  unavailable (unconfigured, quota reached, service failing), the agent does
  not loop, says so simply and falls back on a Commons image, an SVG/`chart`
  drawing or a text answer. Examples: « trouve une photo du mont Blanc » ⇒
  Commons; « dessine un dragon qui lit » ⇒ generation
  (`opencode_vscode/config/atelier-agent.json:190`). The « Images du web et
  affichage dans la réponse » section only repeats « image réelle ou existante
  demandée ⇒ Commons d'abord (source, auteur, licence cités) ; image à créer
  ou imaginée demandée ⇒ génération (voir « Génération d'images ») », without
  the "Commons gives nothing suitable" clause;
  `opencode_vscode_famille/DOCS.md:886-891` says the same (Commons first for a
  real image, generation for a created or imagined one, without that clause).

`scripts/check-writer-agents.sh:1404-1409,1421-1422` adds eight `contains`
assertions on the full `system` prompt — six at `:1404-1409` (generation
criterion, no-suitable-existing-image clause, Commons first, generation
unavailable, fallback on a Commons image, dragon example) and two at
`:1421-1422` (existing-and-real web criterion, created-or-imagined →
generation) — in addition to the existing assertions, which are all kept.
Because each `contains` matches anywhere in the whole prompt (globals, not
anchored by section), they guarantee the substrings are present but not that
a given rule appears in a specific section.
`opencode_vscode_famille/DOCS.md:734-753,883-891,978-991` documents the rule,
and the release is 0.19.1 across the four version sources and the changelog
copies.

## Consequences

- The two image paths no longer trigger on the same wording: an invented
  image is generated, a real subject is searched on Commons, and an ambiguous
  request has a documented order (Commons first, then generation only if the
  user accepts an illustration).
- Generation failure or absence now has an explicit fallback instead of a
  retry loop or a silent failure: the agent says it plainly and uses Commons,
  an SVG/`chart` drawing or text.
- No code, permission, schema, quota or bound changes: the wrappers and
  `atelier-web.mjs` are untouched. The cost is a slightly longer prompt section
  and eight extra `contains` assertions in the check script (global matches,
  not anchored to a section).

## Rejected alternatives

- **Merge the two sections into one** — would hide two distinct wrappers and
  two distinct network surfaces: generation via `/etc/atelier-image.sh` makes a
  fixed outbound HTTPS POST to `api.cloudflare.com` (description only sent;
  token and account id read from `/data/options.json`;
  `opencode_vscode/atelier-image.mjs:45,235-265,303-319`, documented in
  `opencode_vscode/atelier-image.sh:27-30`), while the web `image` type via
  `/etc/atelier-web.sh` reaches `commons.wikimedia.org` and
  `upload.wikimedia.org` through the family filter; their protocols, quotas
  and metadata also differ (source/author/licence).
- **Leave the choice to the model's judgement without a rule** — the status
  quo: both sections triggered on the same phrase, so the same request could
  generate or search depending on the turn; the failure and fallback paths
  were unspecified.
- **Remove generation** — would lose the ability to produce an invented
  illustration (a dragon reading, a scene) that Commons cannot supply; ADR-0079
  and ADR-0081 remain in force.
- **Remove the web `image` type** — would lose real photographs with
  verifiable source, author and licence; ADR-0083 remains in force.
- **Change code or quotas to enforce the choice** — the ambiguity is in the
  prompt wording, not in the wrappers' validation; the wrappers already enforce
  their own bounds and quotas unchanged.

## Rollback

Restore the two prompt paragraphs in
`opencode_vscode/config/atelier-agent.json` (line 190) to their previous
wording ("uniquement quand l'utilisateur demande une image, une photo ou une
illustration" and "N'appelle le type `image` que si l'utilisateur demande une
image, une photo ou une illustration…"), remove the added assertion lines in
`scripts/check-writer-agents.sh`, revert the documentation changes in
`opencode_vscode_famille/DOCS.md`, restore version 0.19.0 in the four version
sources and the changelog copies, then delete this record and its line in
`docs/adr/README.md`. No code, permission, schema, quota or bound needs to be
touched.
