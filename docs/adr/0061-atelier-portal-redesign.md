# ADR-0061 — Family portal: visual redesign of the Atelier portal

- Status: accepted
- Date: 2026-12-19
- Release: 0.14.0
- Supersedes: — · Superseded by: —

## Context

The family portal (`/app`, `/app/files`, `/admin`) shipped in 0.13.x with a
minimal form-like layout: `<details>` for the thread list, plain text bubbles
with `white-space: pre-wrap`, `window.prompt` for manual rename and
`window.confirm` for deletion, no theme choice and a single fixed palette
(`opencode_vscode/family-portal/app.css`, `app.js`). The portal is the only
entry point of the family app on a phone and in an installed PWA, and the
messages it displays are Markdown-heavy assistant replies from OpenCode. The
history hydration work (ADR-0057) and the OpenCode 2.6.4 user-message fix
(ADR-0060) made the conversation functional; the 0.14.0 item 17 covers making
it readable and usable on both phone and desktop without changing the server
contract.

The portal CSP is `script-src 'self'` with no inline script
(`opencode_vscode/family-portal.mjs:87-90`), the workspace has no external
network requirement for the UI, and the PWA must keep working offline for
static assets. The server-side HTML escaping and the `/api/me/*` responses are
shared with the admin pages and scripts; the redesign must not silently change
them.

## Decision

`/app` becomes a chat interface inspired by the OpenCode app, rendered by
`renderAppPage` (`opencode_vscode/family-portal.mjs:835-921`) and
`opencode_vscode/family-portal/app.js`:

- **Layout**: a left "Mes discussions" column on desktop (title, date, active
  thread, rename/delete actions, "Nouvelle discussion") and a conversation
  column; on mobile the list is an off-canvas drawer opened by a menu button
  (`opencode_vscode/family-portal.mjs:861-880`,
  `opencode_vscode/family-portal/app.css:495-560,1459-1497`). The composer is
  sticky at the bottom of the conversation.
- **Conversation**: distinct user/assistant bubbles; the role is always shown,
  while a local timestamp (`<time>`) is shown only for messages observed live:
  a sent user message is stamped from the send through `pendingSent` with its
  send base, and an assistant reply is stamped on its first live appearance
  during the current turn wait; hydrated history has no known time and shows
  no timestamp. Stamps `{role, stamp, text, live}` are reused only for the
  same role when live or with the same text
  (`opencode_vscode/family-portal/app.js:508-593,601-617,698-707,1512-1527`).
  Scrolling to the newest message happens only when the user was already near
  the bottom (less than 80 px, `app.js:380-383,519,696`). Assistant replies
  carry a copy button and each code block has its own copy button
  (`app.js:124-145,449-485,508-710`). A spinner plus "L'atelier travaille…" is
  shown only while `lastBusy` or `awaitingReply` is true — not for
  `accountBusy` alone or a bare upload (`app.js:740-743`,
  `opencode_vscode/family-portal.mjs:893`). `awaitingReply` is cleared
  (`clearAwaitingReply`, which also clears `pendingSent`) on a live assistant
  reply, `lastError`, `busy`/`accountBusy`/`recovering` seen true then false, a
  `409` response, or the `AWAITING_MAX_MS = 660000` cap (600 s server turn
  timeout plus margin; `app.js:285,487-506,943-985,1542-1552`). The composer
  and file input are disabled whenever `isBlocked()` is true (`uploading`,
  `lastBusy`, `lastAccountBusy` or `awaitingReply`,
  `app.js:727-738,943-985`).
- **Markdown**: a dependency-free parser in
  `opencode_vscode/family-portal/markdown.js` builds headings, ordered and
  unordered lists, bold/italic, inline code, fenced code blocks, blockquotes,
  horizontal rules (`hr`), line breaks (`br`) and `http(s)`-only links
  (`markdown.js:207-348,354-435`; `safeUrl`, `markdown.js:10-16`;
  `target="_blank"` and `rel="noopener noreferrer"`, `markdown.js:384-387`;
  `renderMarkdown`, `markdown.js:437-445`) exclusively with `createElement` /
  `createTextNode` / `textContent`. Model text is never parsed as HTML; raw
  HTML, `javascript:` URLs and entities stay literal text.
- **Composer and actions**: Enter sends and Shift+Enter inserts a newline,
  the textarea grows up to 200 px (`app.js:745-750,1377-1388`), the 0.13.1
  attachment picker is integrated, and empty threads show clickable
  suggestions (`app.js:397-447`). Rename happens in an inline form in the
  header (`opencode_vscode/family-portal.mjs:875-886`,
  `app.js:1127-1193`), deletion uses an in-page modal and feedback uses
  toasts — no `window.prompt` or `window.confirm`
  (`opencode_vscode/family-portal.mjs:906-917`,
  `app.js:292-302,1195-1293`).
- **Themes**: light / dark / system (default `prefers-color-scheme`) and
  blue / violet / amber accents are CSS custom properties
  (`opencode_vscode/family-portal/app.css:1-121`), remembered in
  `localStorage` (`atelier-theme`, `atelier-accent`) and applied by
  `pwa.js`, which also updates the `theme-color` meta and listens for system
  changes (`opencode_vscode/family-portal/pwa.js:6-131`). The layout exposes
  the menu on every signed-in page (`opencode_vscode/family-portal.mjs:647-667,669-707`).
- **Shared language**: the same variables and typography style the gallery,
  login and admin pages; the CSP is unchanged (`family-portal.mjs:87-90`),
  `markdown.js` joins `STATIC_FILES` (`family-portal.mjs:100-108`), is loaded
  before `app.js` (`family-portal.mjs:918-919`) and is served network-first by
  the service worker with `CACHE_NAME = 'atelier-static-v3'`
  (`opencode_vscode/family-portal/sw.js:7-15`).
- **Tests**: `scripts/test-family-portal.mjs` exercises hostile Markdown input
  (HTML tags, `<img onerror>`, `javascript:`, entities) and recursion depth
  (`scripts/test-family-portal.mjs:5307-5446,5448-5478`), the review-fix guard
  on live timestamps, scrolling, modal focus, URL handling, `awaitingReply` and
  the 660 s cap (`5480-5634`), and the `/app` shell (themes, accents, no inline
  script or inline handlers, unchanged CSP, `markdown.js` served and loaded
  before `app.js`, manifest/theme-color, service worker assets, no
  `innerHTML`, `confirm` or `prompt` in `app.js`) (`5636-5728`). Earlier guard
  tests keep the PWA manifest/service worker contract (`2081-2389`) and the
  escaped titles/no-`innerHTML` check (`2712-2767`).

## Consequences

- The portal is usable on a phone (44 px targets, drawer, sticky composer) and
  on desktop (thread column, wider conversation) with keyboard and focus
  affordances; themes and contrast are local, with no external font, icon or
  script request.
- Assistant answers are readable as Markdown while model text cannot inject
  DOM or links outside `http(s)`; the parser is testable in Node without a
  browser.
- The `/api/me/*` routes, the server-side `escapeHtml` output and the CSP stay
  unchanged; admin and gallery pages inherit the shared CSS variables.
- Cost: one additional static file (`markdown.js`, network-first in the SW),
  a larger stylesheet and a rewritten client; the cache name bump forces the
  new static set on existing PWAs.

## Rejected alternatives

- **A third-party Markdown library or CDN** — would add an external dependency
  or break offline/CSP; the needed subset is small and kept in the repository.
- **`innerHTML` plus a sanitizer** — the project already forbids `innerHTML`
  for rendered model text; building DOM nodes with `textContent` removes the
  sanitizer as a failure point.
- **A front-end framework or build step** — the portal is a set of static
  files served directly with no bundler; the chat needs no component runtime.
- **Keeping a fixed light palette** — phones and desktops use dark mode and
  the family uses the portal in the evening; CSS variables plus `localStorage`
  cover it without server state.

## Rollback

Restore the previous `opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css`, `pwa.js`, `sw.js`,
`manifest.webmanifest` and the `/app` markup / `STATIC_FILES` in
`opencode_vscode/family-portal.mjs`; remove
`opencode_vscode/family-portal/markdown.js` and the added tests in
`scripts/test-family-portal.mjs` (preserving the item 18 / ADR-0060 changes),
then remove this record and its line in `docs/adr/README.md`. No data
migration is needed: `/data/portal/` and discussion threads are unchanged.
