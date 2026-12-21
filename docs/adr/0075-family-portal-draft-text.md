# ADR-0075 — Family portal: live draft text during a turn

- Status: accepted
- Date: 2026-12-21
- Release: 0.15.0
- Supersedes: — · Superseded by: —

## Context

While an OpenCode turn runs, the family portal waits for the end of the turn
without reloading the conversation: `POST /api/experimental/session/<id>/wait`
is long-polled in slices (`opencode_vscode/family-portal.mjs:50-51,3721-3744`)
and the messages are reloaded only when the turn ends
(`:3745-3746`). Since ADR-0065 the portal nevertheless already reads
`GET /api/session/<id>/message?order=desc&limit=3` during the turn, at most
every 2 s through the bounded, cached `fetchThreadActivity`
(`:3288-3333`), to derive the plain-language `activity` label. Only that
activity label was displayed while waiting.

That same read returns the assistant message parts, including its `text`
parts. A family member waiting for a long answer could see the text the
`atelier` agent is already writing, without a second OpenCode call and without
adding a route that relays the OpenCode API (forbidden by ADR-0050).

## Decision

### Pure extraction

`deriveDraftFromMessages` (`opencode_vscode/family-portal.mjs:794-833`) is a
pure, exported extractor that reuses the selection rules of
`deriveActivityFromMessages` (`:835-884`): it accepts `{data}`, `{messages}`
and a bare array, stops on a newer `{type:"idle"}` (`:807`), returns `null` if
a `user` message comes first (`:811`), and otherwise takes the first (newest)
assistant message with `content` or `parts` (`:813-820`). It joins the parts
whose `type === "text"` and whose `text` is a string with `\n`, trims the
result and caps it at 12 000 characters (`DRAFT_MAX_CHARS`, `:46,823-832`);
an empty result or a message without a text part yields `null`.
`deriveActivityFromMessages` is unchanged.

### Same read, same cache

`fetchThreadActivity` (`:3288-3333`) keeps its single
`GET /api/session/<id>/message?order=desc&limit=3` request, its timeout
(`activityTimeoutMs`, capped by the OpenCode request timeout), its per-session
cache (`activityCacheMs`, 2 s by default) and its in-flight sharing, and now
returns `{ activity, draft }`; both values are derived from the same response
and cached together (`:3306-3323`). The late-response guard and the cache-size
purge are unchanged (`:3315-3323`), and the cache entries are still deleted
when the session mapping is cleared or deleted (`:3213-3214,3244-3245`).

### State payloads and UI

`threadStatePayload` (`:4584-4612`), used by
`GET /api/me/threads/<id>/state` and `POST /api/me/threads/<id>/refresh`, and
`handleMeState` (`:4371-4415`) for `GET /api/me/state`, add a `draft` field
(string or `null`) under the same gate as `activity`: thread busy **and**
`state.promptAccepted === true` and a session id, `null` otherwise
(`:4389-4398,4587-4595`). A failed read returns both fields as `null`.

`app.js` keeps `lastDraft` (`opencode_vscode/family-portal/app.js:1859`),
updates it from `data.draft` in `renderState` only when `busy` is true
(`:2838-2840`), and renders a provisional bubble
`article.msg.msg-assistant.msg-draft` after the message list through
`renderDraftBubble` (`:2455-2489`): header « Atelier », raw `textContent` (no
Markdown parser on partial text, no « Copier » button, no timestamp),
`white-space: pre-wrap` and a blinking pseudo-element cursor
(`opencode_vscode/family-portal/app.css:897-920`), with the animation disabled
under `prefers-reduced-motion` (`:2463-2479`). The bubble is removed as soon
as `busy` is false or `draft` is empty (`:2459-2465`); the final reply follows
the existing path and replaces it. `announceAssistantUpdates` is unchanged —
the draft is not announced to screen readers. The draft bubble is a `.msg`
for the existing auto-scroll (< 80 px) and « Revenir en bas » logic.

`opencode_vscode_famille/DOCS.md` documents the `draft` field, its gates,
cap, 2 s cache TTL and raw rendering. `scripts/test-family-portal.mjs` adds
pure extraction cases (`:7419-7496`) and extends the prompt-acceptance state
test to check `draft` is `null` before acceptance and after the turn, and
exposed only while `busy && promptAccepted`.

## Consequences

- A waiting family member sees the answer being written, progressively, in a
  provisional bubble, with no new OpenCode request, route or state migration.
- One OpenCode read per fresh 2 s cache window still serves both `activity`
  and `draft`; the draft is bounded to 12 000 characters per state response.
- Cost: the partial model text is exposed to the authenticated account during
  the turn (same owner as the final message), and the state payload grows by
  the draft text only while a turn is busy and accepted.

## Rejected alternatives

- **Server-sent events or a proxy route to the OpenCode stream**: contradicts
  ADR-0050, which forbids any portal route relaying the OpenCode API.
- **Polling OpenCode more often for the draft**: would multiply OpenCode
  calls during a turn; the existing 2 s cached read already carries the text.
- **Reusing `activity` for the draft**: mixes a fixed, sanitized label with
  raw model output; `activity` stays a short label and `draft` is a separate
  field with its own client rendering.
- **Markdown rendering or a copy button on the draft**: partial Markdown can
  render incorrectly and would offer copy/actions on incomplete text; the
  final assistant reply keeps the Markdown renderer and copy button.

## Rollback

Remove `deriveDraftFromMessages`, the `draft` field from
`fetchThreadActivity` and both state payload paths,
`renderDraftBubble`/`lastDraft` and the `.msg-draft` styles, the new tests
and the `DOCS.md` draft section, then remove this record and its line in
`docs/adr/README.md`. Restore `fetchThreadActivity` to return the activity
string only. No persisted state or data migration is involved.
