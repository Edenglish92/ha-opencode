# ADR-0088 — Atelier: lively family replies and strict plain-text exception

- Status: accepted
- Date: 2026-12-24
- Release: 0.22.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0085, ADR-0086

## Context

User decision of 2026-12-24: responses of the `atelier` agent must be **more
lively** — rich Markdown layout, relevant emojis, web images unchanged
(ADR-0085/ADR-0086), and a discreet arrival animation for new replies — with
one exception: when the user explicitly asks for a **simple text / copy-paste**
answer (no formatting, no emoji, no image), the answer is **strict raw text**.

Facts read in the repository before the change:

- The family portal renders assistant replies through the local parser
  `opencode_vscode/family-portal/markdown.js` (`renderMarkdown`, headings,
  lists, bold/italic, inline and fenced code, blockquotes, `hr`/`---`, `br`,
  pipe tables bounded to 8 columns, `~~del~~`, `http(s)` links, local
  `![](/api/me/files/…)` images, `markdown.js:289-456,462-576`) with DOM
  nodes only (`createElement`/`textContent`, no `innerHTML`). The
  `.markdown-body` CSS block was flat: no heading accent, a plain blockquote,
  a bare table header, no transition on links or images.
- `renderMessages` (currently `opencode_vscode/family-portal/app.js:2471-2711`)
  rebuilds the whole `#messages` DOM (`messagesEl.replaceChildren()` then
  appends freshly created `<article>` nodes) on every render, and the portal
  polls the thread state every 1.2–4 s. Any CSS animation put on a class of
  `.msg-assistant` would therefore replay on every poll for the entire
  history, not only on a new reply.
- The live draft bubble (`.msg-draft`) is raw `textContent` without the
  Markdown parser and without copy button (ADR-0075, ADR-0080, ADR-0082); it
  must stay that way.
- Motion is already neutralised under `@media (prefers-reduced-motion: reduce)`
  (`app.css:2824-2841`).

## Decision

Three coordinated changes, version 0.22.0:

1. **Prompt style section** — in `opencode_vscode/config/atelier-agent.json`,
   the single `system` string (line `190`; `description` at `:2`,
   permissions, `steps: 45` unchanged), a new section « Style de la réponse »
   added between « Question simple ou création » and « Protocole de création »:
   - **Par défaut — réponse vivante** : warm family tone, clear and varied
     Markdown layout (short hook line, short `##`/`###` sections, 1–3 sentence
     paragraphs, bullet lists with keywords in **bold**, `>` quote for a tip
     or « à retenir », table for a comparison, `---` sparingly for long
     answers only, code only when useful), no walls of text and no excess
     decoration, one idea per block;
   - **Émoticônes** : a few relevant, varied emojis suited to the context (one
     per title or key point, never spam, never in code, a command or an
     identifier);
   - **Exception texte simple** : when the user explicitly asks for a
     **simple text**, **without formatting**, « à copier-coller », or without
     emoji/image, the answer is **strict raw text** — no Markdown syntax
     (`#`, `*`, `_`, `-`/`1.` lists, `>`, `|`, backticks, `~~`, links), **no
     emoji**, **no image** (hence no call to the web wrapper for the `image`
     type), no decorative title; simple sentences and line breaks only;
   - **Rendu supporté** : headings, bold/italic/strikethrough, lists, quotes,
     `---`, tables, code blocks, `http(s)` links, local images
     `![](/api/me/files/…)` (no HTML); readable for a child as for an adult.

   All existing rules are kept: simple words, 3 relevant web images by default
   (maximum 4), one single `image` call, placement after the paragraph they
   illustrate, credits, generation only on explicit request, adult-content and
   prompt-injection rules. The plain-text exception is **explicitly recalled**
   in « Question simple ou création » and in the « Images du web » default
   rule (which previously only cited « sans image » and « chaque réponse »
   illustrated), both pointing to « Style de la réponse »: the sections no
   longer contradict each other. The heading separations are clean
   (`\n\n## Style de la réponse\n\n…`, `…\n\n## Protocole…`, no glued
   heading, no triple blank line).

   `scripts/check-writer-agents.sh:1447-1473` adds exact `contains`
   assertions for the new section (style, emojis, plain-text exception →
   « texte brut strict », « aucune syntaxe Markdown », « aucun émoji »,
   « aucune image », supported rendering); `:1474-1482` asserts the heading
   layout (`\n\n## Style de la réponse\n\n`, clean separation before
   `## Protocole`, no glued heading, no triple blank line) and
   `:1483-1503` asserts the scope coherence **inside the extracted
   sections** (not isolated substrings): « Question simple ou création » and
   « Images du web » each cite the plain-text exception (texte brut strict,
   no web `image` call) and point to « Style de la réponse », and the style
   section carries the strict exception itself; the existing assertions are
   kept unchanged.

2. **Enriched `.markdown-body` CSS and arrival animation** —
   `opencode_vscode/family-portal/app.css`:
   - headings with a discreet accent (`h1` bottom rule 2 px `--accent`
     `:1086-1090`, `h2` bottom border `--border` `:1092-1096`, `h3` left
     accent 3 px `--accent` `:1098-1102`);
   - `blockquote` tinted and framed on `--accent-soft` with a 1 px `--border`
     and 3 px accent left border (`:1125-1133`), text `--fg-soft` (same AA
     contrast in light and dark themes);
   - tables with alternating rows (`tbody tr:nth-child(even)` on `--bg`,
     `:1251-1253`), contrasted header on `--accent-soft` with `--fg` text and
     a 2 px `--border-strong` bottom border (`:1240-1245`), cells `--border`
     (`:1247-1249`);
   - `strong` in `--fg` (`:1225-1228`), links with a soft colour transition
     and `--accent-hover` on hover (`:1192-1201`), `img.markdown-image` with
     a soft transform/box-shadow transition and `scale(1.01)` + `--shadow` on
     hover (`:1203-1217`);
   - airier lists (`ul`/`ol` padding, `li` margin `0.3rem`, nested lists
     `:1110-1123`);
   - no external resource, no `@import`;
   - `@keyframes msg-enter` (`:944-953`: opacity 0 → 1 and `translateY(4px)`
     → none, `0.2s ease-out`) applied by `.msg.msg-enter` (`:940-942`),
     neutralised under `prefers-reduced-motion: reduce` by adding `.msg-enter`
     to the existing `animation: none !important` list (`:2824-2841`, at
     `:2837`); mobile/44 px rules untouched (`@media (max-width: 600px)` at
     `:2567-2583`).

3. **Animation played once per new assistant message** —
   `opencode_vscode/family-portal/app.js`:
   - per-thread registry `assistantEnterSeen` (`Set`, `:1880`) and
     `ASSISTANT_ENTER_MAX = 200` (`:1881`); helpers `resetAssistantEnter`
     (`:2450-2452`), `assistantMessageKey` (text length + djb2-style 32-bit
     hash, `:2454-2461`) and `rememberAssistantEnter` (add + bounded purge of
     the oldest keys, `:2463-2469`); client turn state `lastTurnId` /
     `lastTurnBoundary` (`:1867-1868`, refreshed from every state payload at
     `:3096-3097`);
   - **server-anchored turn boundary** (`opencode_vscode/family-portal.mjs`):
     at prompt acceptance the server saves the previous values, pushes the
     user message, then issues a unique `turnId` and sets `turnBoundary = index
     of the pushed user message` (`:5034-5059`), restoring them on failure;
     when history is replaced (end of turn, hydration/recovery) the boundary
     follows the **current turn's** user message through `setStateMessages` =
     index of the last user message (`:4282-4297`, called at `:4966` and in
     the hydration branches); the state payloads carry `turnId` and
     `turnBoundary` (`:5641-5642,5847-5848`), and the `202` response to a sent
     message returns `turnId` (`:5707-5709,5931-5933`), which the client keeps
     in `awaitingContext` (`app.js:3763-3769`);
   - in `renderMessages`: every rendered assistant key is marked seen
     (history included); an assistant message is flagged only while
     `awaitingReply` is true, when the payload's `turnId` equals
     `awaitingContext.turnId` and the index is **after** `turnBoundary`
     (`:2567-2593`). A pre-send/stale payload carries the previous turn's id
     (or none) and animates nothing, even if the history contains a homonymous
     user text (`Merci`, `Encore une blague`…) or arrives late while the list
     was empty at send; late-loaded history and existing replies stay still,
     and a **new thread** or following turn animates only its own reply once.
     The class `msg-enter` is appended to its `<article>`
     (`article.className = 'msg msg-' + role + (animateEnter[index] ? '
     msg-enter' : '')`, `:2599`); the key is marked seen in the same pass, so
     a re-render or a poll never replays the animation;
   - `resetThreadView` (`:3067`) and `renderNoThreadState` (`:2858`) reset
     the turn anchor and call `resetAssistantEnter()` (`:3076-3077,3082`,
     `:2867-2868,2873`), so a thread switch or a return to the no-thread view
     starts from a clean registry;
   - `.msg-draft` is unchanged: `renderDraftBubble` still creates
     `className = 'msg msg-assistant msg-draft'` with raw `textContent`
     (`:2713-2747`), never the animation class; no `innerHTML`, no inline
     script.

Tests (`scripts/test-family-portal.mjs:14218-14616`): markup/CSS checks
(enriched rules, `@keyframes msg-enter`, `.msg-enter` in the reduced-motion
block, no external resource/`@import`, 44 px mobile targets) and a VM harness
of `resetAssistantEnter`/`rememberAssistantEnter`/`renderMessages` proving:
history at first render not animated, no replay on a history re-render, an
existing thread's history arriving after an empty render not animated, the
**first reply of a new thread** animated exactly once (both after a user-only
render and in a single render), a following reply animated once, no replay
after re-render/poll, a pre-send poll with a previous `turnId` or no boundary
not animated, a thread empty at send whose complete history plus new reply
arrive during `awaitingReply` animating only the current turn's reply,
**homonymous** user texts (`Merci`) with history-only during the wait
animating nothing and with full history + new send + new reply animating only
the new reply (two renders and one render), draft never marked, registry reset
on thread change, bounded purge at 200 entries.
`opencode_vscode_famille/DOCS.md` documents the reply style, the plain-text
exception and the styles/animation with recomputed line references.

## Consequences

- By default, `atelier` answers are warmer and easier to scan for a family;
  images and their placement/credits rules are unchanged.
- An explicit request for a simple/copy-paste text produces strict raw text,
  without Markdown, emoji or images — the prompt is behaviour-only, so a model
  that ignores the instruction would still produce readable Markdown (no
  code-level enforcement).
- Only a newly appearing assistant reply gets the discreet arrival animation;
  history never animates and polling never replays it; motion-sensitive users
  get no animation at all (`prefers-reduced-motion`).
- The bounded `Set` (200 keys per thread) avoids unbounded memory growth in a
  long-lived page; keys are a length + 32-bit hash of the message text, so two
  identical assistant texts share one key (the second identical reply is not
  animated) and a changed text would be treated as a new key (accepted: the
  portal only receives finished assistant messages through history hydration,
  the live draft is a separate bubble).
- Contrasts rely only on existing theme variables (`--accent`,
  `--accent-soft`, `--accent-hover`, `--fg`, `--fg-soft`, `--border`,
  `--border-strong`, `--bg`), so the light/dark and accent themes stay AA.

## Rejected alternatives

- **Animate every `.msg-assistant` in CSS only** — `renderMessages` rebuilds
  all nodes on every poll, so the animation would replay on the whole history
  every 1.2–4 s.
- **Animate in JS with a timer or Web Animations API** — more code and state
  for the same visual result; a keyframe class neutralised by the existing
  `prefers-reduced-motion` block is simpler and already tested.
- **Track messages by index** — the history list is capped at the 50 latest
  OpenCode messages, so dropping the oldest shifts every index and would
  re-animate already displayed replies.
- **Put the style rules into the portal CSS via an extra variant class** — the
  plain-text exception is a content decision (no Markdown syntax, no emoji, no
  image call), so it belongs in the prompt; a single `.markdown-body` style
  keeps one readable identity for child and adult.
- **Keep the plain-text draft animated** — the draft is raw `textContent`
  (ADR-0075/ADR-0080/ADR-0082); adding an arrival animation there would
  flicker on every live draft update.

## Rollback

Remove the « Style de la réponse » section from the `system` string in
`opencode_vscode/config/atelier-agent.json:190` (restore the 0.21.0 wording),
remove the style, heading-layout and coherence assertions in
`scripts/check-writer-agents.sh:1447-1503`,
revert the `.markdown-body` and `.msg-enter` changes in
`opencode_vscode/family-portal/app.css`, revert `assistantEnterSeen` /
`ASSISTANT_ENTER_MAX` / `lastTurnId` / `lastTurnBoundary`, the helpers, the
`awaitingContext.turnId` plumbing and the `msg-enter` class logic in
`opencode_vscode/family-portal/app.js`, remove the `turnId`/`turnBoundary`
turn anchor (`lastUserMessageIndex`, `setStateMessages`, state fields, payload
fields and `202` response) from `opencode_vscode/family-portal.mjs`, remove the
0.22.0 test in `scripts/test-family-portal.mjs`, revert the DOCS passage and
the version to 0.21.0 in the three `config.yaml` files,
`integrations/opencode_assist/manifest.json` and the four CHANGELOG copies,
then delete this record and its line in `docs/adr/README.md`.
