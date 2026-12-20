# ADR-0060 — Family portal: OpenCode 2.6.4 user message text in history extraction

- Status: accepted
- Date: 2026-12-19
- Release: 0.14.0
- Supersedes: — · Superseded by: —

## Context

History reload and hydration from OpenCode (ADR-0057) rely on
`extractOpencodeMessages` (`opencode_vscode/family-portal.mjs:526-555`). On
OpenCode 2.6.4, a `user` message returned by
`GET /api/session/<id>/message?order=desc&limit=50` carries its text in a flat
field, `{"type":"user","text":"…"}`, with no `content` and no `parts`; an
`assistant` message still carries `content`/`parts` entries of `type: "text"`.
The extraction only read `content`/`parts` text entries, so every hydrated
`user` message was dropped: a reopened thread showed only the assistant side,
or nothing for a single-turn thread. The no-reply detection introduced in
0.13.3 (`messagesAwaitAssistantReply`, `580-584`; `NO_REPLY_WARNING`,
`576-577`) also saw no `user` message at all and could not warn about a thread
ending on an unanswered question.

## Decision

`extractOpencodeMessages` (`526-555`) determines the role from
`message.role ?? message.type ?? message.info?.role` (`536-537`), joins the
`type === "text"` parts of `content` or `parts` when one of them is an array
(`539-548`), and, when that yields no text, falls back to `message.text` if it
is a string (`551`). The result is trimmed and empty messages are skipped
(`548,551-552`), and the `{role, text}` output in chronological order
(`order=desc` reversed, `532`) is unchanged.

Because `messagesAwaitAssistantReply` (`580-584`) and
`messagesHaveAssistantReply` (`557-572`) work on that normalised list, a
hydrated thread whose only fetched message is a flat-text `user` message now
sets `NO_REPLY_WARNING` (`hydrateThreadHistory`, `2876-2885`), and a thread with
an assistant reply after the user message sets no warning (`2807-2815`).

Three tests in `scripts/test-family-portal.mjs:4794-4865` use the real 2.6.4
shapes: flat-text `user` plus `content` `assistant` hydrates to
`[user, assistant]`; flat-text `user` alone hydrates to `[user]` with the
no-reply warning; a flat-text `user` followed by an assistant reply carries no
warning.

## Consequences

- Reopened or hydrated threads show the user messages again, in order, and
  keep working with the existing `content`/`parts` assistant shape.
- The no-reply warning and recovery paths (ADR-0058) now detect a thread ending
  on an unanswered flat-text `user` message.
- Admin thread views reading through `fetchOpencodeMessages` (`4504-4508`)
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
