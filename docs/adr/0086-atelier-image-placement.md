# ADR-0086 — Atelier: inline placement of web images after the paragraph they illustrate

- Status: accepted
- Date: 2026-12-24
- Release: 0.20.1
- Supersedes: — · Superseded by: —
- Amends: ADR-0085

## Context

ADR-0085 made every `atelier` answer illustrated by default (3 relevant web
images, maximum 4, one `image` call, `max` 3/4) and gave the display syntax
`![description](/api/me/files/<nom-du-fichier>)`
(`opencode_vscode/config/atelier-agent.json:190`), but it specified **no
placement**: the agent grouped all the images at the end of the answer,
away from the explanations they were supposed to illustrate. Observed
behaviour of the 0.20.0 prompt: nothing in the « Images du web et affichage
dans la réponse » section says where an image goes in the text.

The family portal parser already accepts an image anywhere between
paragraphs: a line holding only `![…](…)` becomes its own paragraph block
(`opencode_vscode/family-portal/markdown.js:493-509`), and the inline parser
recognises `![alt](url)` inside any inline content
(`markdown.js:104-123`, rendered as `<img class="markdown-image"
loading="lazy">` at `markdown.js:545-555`). No portal, CSS or wrapper change
is needed to support the placement.

## Decision

Add an explicit **placement** clause to the « Images du web et affichage dans
la réponse » section of the `atelier` system prompt, in
`opencode_vscode/config/atelier-agent.json:190` only (the `description` at
line 2, permissions, `steps: 45` and the other prompt sections are
unchanged):

- each image is placed **just after the paragraph or sentence it
  illustrates**, alone on its own line between two paragraphs, with a short
  caption — never in the middle of a sentence, never all in a block at the
  end;
- the text stays fluid and the images accompany the explanations in the
  order in which they are cited;
- credits (source page, author, licence) stay near the image or at the end
  of the answer.

The existing rules are all kept: 3 relevant web images by default, maximum 4,
one single `image` call, `max` 3 (or 4 if useful), refusal/dangerous-content
and explicit « sans image » exceptions, fewer than 3 when nothing relevant
exists, PNG re-read with `read`, `![description](/api/me/files/image-web.png)`
display, subject keywords only (no personal data), Commons first then
Openverse as a complement.

No code change: no change to `atelier-web.mjs`/`atelier-web.sh` bounds or
hosts, to the portal parser or CSS, or to any permission/steps of the agent.

Assertions in `scripts/check-writer-agents.sh:1435-1441` assert the new exact
clauses (« **Placement dans la réponse** », « juste après le paragraphe ou la
phrase qu'elle illustre », « seule sur sa propre ligne entre deux
paragraphes », « jamais au milieu d'une phrase », « jamais toutes en bloc à
la fin », « les images accompagnent les explications dans l'ordre où elles
sont citées », « à proximité de l'image ou en fin de réponse ») alongside the
existing image assertions (`:1417-1446`).

`opencode_vscode_famille/DOCS.md` documents the placement rule in the prompt
description and the parser support in the inline-images section, with line
references recomputed after the change.

## Consequences

- Text and images are coherent: each image illustrates the paragraph it
  follows instead of being relegated to the end of the answer.
- Source, author and licence citations sit near their image (or at the end of
  the answer), so credit remains visible with the illustration.
- Behaviour is prompt-only: a model that ignores the instruction would still
  produce a rendered answer (images at the end remain valid Markdown), with
  no code-level enforcement.
- No change to image count, sources, quotas, portal rendering or security
  bounds.

## Rejected alternatives

- **Force the placement through the portal/CSS** — irrelevant: the parser
  already renders an image on its own line as its own paragraph block
  (`markdown.js:493-509,104-123,545-555`); the missing piece was the prompt
  instruction, not the renderer.
- **Split the answer into machine-readable blocks so the server can reorder
  images** — unnecessary complexity for a prompt-level layout preference and
  a new format to maintain on both sides.
- **Leave the images grouped at the end of the answer** — the observed
  problem: the reader has to jump between the text and a trailing image
  block, and the images no longer accompany the explanations.

## Rollback

Remove the « Placement dans la réponse » bullet from
`opencode_vscode/config/atelier-agent.json:190` (one string, restore the
0.20.0 wording), remove the seven placement assertions from
`scripts/check-writer-agents.sh:1435-1441`, revert the placement sentences
in `opencode_vscode_famille/DOCS.md`, restore version 0.20.0 in the three
`config.yaml` files, `integrations/opencode_assist/manifest.json` and the
four CHANGELOG copies, then delete this record and its line in
`docs/adr/README.md`.
