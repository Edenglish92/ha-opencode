# ADR-0076 — Atelier: preview limited to documents, simple questions answered in text

- Status: accepted
- Date: 2026-12-21
- Release: 0.15.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0053 (atelier quality flow)

## Context

ADR-0053 made the `preview` step mandatory for every creation in the
`atelier` system prompt (`opencode_vscode/config/atelier-agent.json:189`,
quality-flow step 4): after creating a `pptx`, `html`, `svg` or `image`, the
agent was told to call `preview`, read `REPORT:`, re-read the PNGs and
correct. This is redundant when the wrapper already produces a rendered PNG:
a `chart` and an `image` are PNG outputs (or an SVG for `image`), so preview
re-renders what the agent can open directly, while previewing a `pptx` runs a
LibreOffice headless conversion (`opencode_vscode/atelier-create.mjs:2446-2584`,
soffice `--convert-to pdf` at `:2462-2476`) for pages the wrapper already
rendered.

The same prompt opens with a creation protocol but never says what to do
with a simple question. Nothing stopped the agent from writing a request file
and calling the wrapper for an explanation or a short text, creating a
document nobody asked for and spending the step budget (ADR-0058) on it.

The « Budget d'étapes » section is asserted by substring in
`scripts/check-writer-agents.sh:1286-1291` and stays untouched.

## Decision

In `opencode_vscode/config/atelier-agent.json`, the single `system` JSON string
(`:189`) gains two changes:

- a dedicated « Question simple ou création » rule: a **simple question**
  (explanation, answer, advice, help drafting a short text) gets a direct
  text answer, **without creating a file and without calling the wrapper**;
  a document is created only when the request produces one;
- in the « Flux qualité » section, `preview` is **mandatory for `pptx` and
  `html`** (structured or raw `content`), **optional for `svg`/`image`**, and
  **not needed for `chart`** (the produced PNG is read directly with `read`).
  Steps 5–7 are gated on `preview` having run: read `REPORT:` and re-read the
  PNGs only when `preview` ran, and correct only then (and if needed).

`scripts/check-writer-agents.sh:1292-1300` adds `jq -e ... contains(...)`
assertions on the new prompt phrases (simple question without a file,
mandatory preview for `pptx` and `html`, `chart` without preview); `steps ==
45` and the existing assertions are kept.
`opencode_vscode_famille/DOCS.md` (« The `atelier` agent and its two
wrappers ») describes the narrowed quality flow and the simple-question rule.

## Consequences

- A simple question is answered directly in text, with no stray file and no
  wrapper call; the step budget is spent on the answer.
- `pptx` and `html` keep the local preview feedback loop: `preview`, `REPORT:`
  and PNG re-read remain mandatory for documents whose rendering can fail.
- `chart` skips a redundant preview; `image`/`svg` may still preview when the
  agent finds it useful, without obligation.
- Cost: the prompt is slightly longer, and the quality-flow guarantee is now
  type-dependent — a malformed `chart` or `image` is checked from its produced
  file rather than a separate preview.

## Rejected alternatives

- **Keep preview mandatory for every type** — re-renders `chart`/`image` PNGs
  already produced and runs LibreOffice for a `pptx` whose slide pages are
  already rendered; costs steps for little added signal.
- **Drop `preview` entirely** — removes the only local visual check for
  `pptx`/`html`, whose layout can break in ways `REPORT:` alone does not show.
- **Let the agent call the wrapper for a simple question** — produces unwanted
  files in the session and gallery and consumes the step budget.
- **Rewrite the « Budget d'étapes » section in the same pass** — its
  substrings are asserted by `check-writer-agents.sh`; a separate decision is
  needed if the budget rules change.

## Rollback

Restore the previous `system` string in
`opencode_vscode/config/atelier-agent.json` (mandatory preview for all types,
no simple-question section), remove the new `jq -e ... contains(...)`
assertions from `scripts/check-writer-agents.sh:1292-1300`, revert the
« The `atelier` agent and its two wrappers » paragraph in
`opencode_vscode_famille/DOCS.md`, then remove this record and its line in
`docs/adr/README.md`. No data or wrapper change is involved.
