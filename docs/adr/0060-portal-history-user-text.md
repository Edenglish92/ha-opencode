# ADR-0060 — Family portal: OpenCode 2.6.4 user message text in history extraction

- Status: accepted
- Date: 2026-12-19
- Release: 0.14.0
- Supersedes: — · Superseded by: —

## Context

History reload and hydration from OpenCode (ADR-0057) rely on
`extractOpencodeMessages` (`opencode_vscode/family-portal.mjs:533-562`). On
OpenCode 2.6.4, a `user` message returned by
`GET /api/session/<id>/message?order=desc&limit=50` carries its text in a flat
field, `{"type":"user","text":"…"}`, with no `content` and no `parts`; an
`assistant` message still carries `content`/`parts` entries of `type: "text"`.
The extraction only read `content`/`parts` text entries, so every hydrated
`user` message was dropped: a reopened thread showed only the assistant side,
or nothing for a single-turn thread. The no-reply detection introduced in
0.13.3 (`messagesAwaitAssistantReply`, `587-591`; `NO_REPLY_WARNING`,
`583-584`) also saw no `user` message at all and could not warn about a thread
ending on an unanswered question.

## Decision

`extractOpencodeMessages` (`533-562`) determines the role from
`message.role ?? message.type ?? message.info?.role` (`543-544`), joins the
`type === "text"` parts of `content` or `parts` when one of them is an array
(`546-555`), and, when that yields no text, falls back to `message.text` if it
is a string (`family-portal.mjs:558`). The result is trimmed and empty messages are skipped
(`555,558-559`), and the `{role, text}` output in chronological order
(`order=desc` reversed, `family-portal.mjs:539`) is unchanged.

Because `messagesAwaitAssistantReply` (`587-591`) and
`messagesHaveAssistantReply` (`564-579`) work on that normalised list, a
hydrated thread whose only fetched message is a flat-text `user` message now
sets `NO_REPLY_WARNING` (`hydrateThreadHistory`, `3470-3479`; the other
branches are at `3429`, `3448` and `3464`), and a thread with an assistant
reply after the user message replaces the messages and clears
`lastError`/`recovering` (`3401-3409`).

Three tests in `scripts/test-family-portal.mjs:5158-5229` use the real 2.6.4
shapes: flat-text `user` plus `content` `assistant` hydrates to
`[user, assistant]`; flat-text `user` alone hydrates to `[user]` with the
no-reply warning; a flat-text `user` followed by an assistant reply carries no
warning.

## Consequences

- Reopened or hydrated threads show the user messages again, in order, and
  keep working with the existing `content`/`parts` assistant shape.
- The no-reply warning and recovery paths (ADR-0058) now detect a thread ending
  on an unanswered flat-text `user` message.
- Admin thread views reading through `fetchOpencodeMessages` (`5136-5140`)
  benefit from the same extraction.
- No API, schema or persisted-state change: the extraction remains server-side.

## Rejected alternatives

- **Read only `message.text`** — would drop every assistant message, which
  carries its text in `content`/`parts`.
- **Concatenate `parts` and `message.text` unconditionally** — a future shape
  carrying both would duplicate the text; the flat field is used only when the
  parts yield nothing.

## Rollback

Restore `opencode_vscode/family-portal.mjs` and
`scripts/test-family-portal.mjs` to the previous version. Remove this record
and its line in `docs/adr/README.md`; no state migration is needed.
