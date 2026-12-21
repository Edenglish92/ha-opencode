# ADR-0080 — Family portal: accumulate the draft across assistant messages

- Status: accepted
- Date: 2026-12-21
- Release: 0.16.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0075 (family portal live draft text)

## Context

ADR-0075 exposes a `draft` field (the assistant text written so far, capped
at 12 000 characters) while the thread is busy and `promptAccepted` is true.
At 0.15.0, `deriveDraftFromMessages` kept only the **newest assistant
message** that carries parts, and `fetchThreadActivity` read only
`GET /api/session/<id>/message?order=desc&limit=3` from the same cached 2 s
read as `activity`.

In a multi-step turn, as soon as the agent starts a tool call, OpenCode opens
a **new assistant message without a text part**. The draft therefore became
`null` and the provisional bubble `.msg-draft` (`opencode_vscode/family-portal/app.js`,
`renderDraftBubble` at `:2455-2489`; styles at
`opencode_vscode/family-portal/app.css:897-920`) disappeared for the duration
of the tool call, leaving only the activity line. A real observation on
2026-12-21 in the service portal (0.15.0, exposed « Les volcans ») showed an
intermediate text (« L'aperçu montre 8 diapositives… ») appearing and then
disappearing at the « Création du document… » step, while the final history
did show the intermediate texts again.

## Decision

- `deriveDraftFromMessages` (`opencode_vscode/family-portal.mjs:797-842`)
  **accumulates** the `type === "text"` parts of **all assistant messages of
  the current turn** — the messages after the last `user` message, or up to a
  newer `idle` marker — restores their chronological order (the API returns
  newest first), joins them with `\n`, applies `trim()` and keeps the same
  12 000-character cap (`DRAFT_MAX_CHARS`, `:46`). It returns `null` only when
  no assistant text exists yet in the turn or when a newer `idle` marker ends
  the turn.
- The `message?order=desc&limit=3` read of `fetchThreadActivity`
  (`:3297-3342`) uses `DRAFT_READ_LIMIT = 10` (`:49`) at `:3312`, so a long
  multi-step turn is covered. The existing cache, `inFlight` sharing,
  late-response guard (`:3299-3301,3324-3332`), 2 s TTL and
  `busy && promptAccepted` gate are unchanged.
- The UI does not change: same provisional `.msg-draft` bubble
  (`opencode_vscode/family-portal/app.js:2455-2489`, updated from
  `renderState` at `:2838-2840`), raw text, no Markdown, no copy button and
  no screen-reader announcement (ADR-0075).
- `deriveActivityFromMessages` (`opencode_vscode/family-portal.mjs:844-893`)
  is unchanged: the activity label still reads the newest assistant message.

## Consequences

- The bubble no longer disappears during tool calls; the draft shows all the
  text the agent has written in the turn, consistent with the final history.
- The state payload can carry up to 12 000 characters of draft; an internal
  read returns up to 10 messages instead of 3 (loopback, cached for 2 s), a
  marginal cost.
- Tests in `scripts/test-family-portal.mjs` cover multi-message accumulation,
  bounding at the last `user`/`idle` marker, the 12 000-cap and `null` before
  any assistant text.

## Rejected alternatives

- **Keep the last non-empty draft** — masks a stale step text while the tool
  is working; the previous paragraph stays visible although the turn has
  moved on.
- **Render the draft as Markdown** — partial Markdown can render incorrectly
  and would offer actions on incomplete text; the bubble stays raw text.
- **Server-sent events or a proxy stream** — forbidden by ADR-0050, which
  keeps the portal from relaying the OpenCode API.

## Rollback

Restore the `deriveDraftFromMessages` "last message" extraction and the
`limit=3` read in `fetchThreadActivity`, revert the new tests and the
documentation; no persisted data is migrated.
