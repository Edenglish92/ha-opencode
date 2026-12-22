# ADR-0082 — Family portal: per-turn draft accumulator

- Status: accepted
- Date: 2026-12-22
- Release: 0.18.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0080 (which amends ADR-0075)

## Context

ADR-0080 accumulates the `text` parts of all assistant messages **in the read
window** (`GET /api/session/<id>/message?order=desc&limit=10`, capped at 12 000
characters). On 2026-12-22 in the family portal (0.17.0), a long « site de
présentation » turn exceeded 10 messages of tool steps: the assistant message
that carried the text left the window, `draft` became `null` again, and the
provisional bubble disappeared for the rest of the turn, while the final
history still contained the intermediate messages.

Raising `DRAFT_READ_LIMIT` is not attractive: the window includes tool parts
that can be heavy (up to 2 MiB for a creation request), read every 2 s.

## Decision

- `DRAFT_READ_LIMIT` stays **10** (`opencode_vscode/family-portal.mjs:49`); the
  read `GET .../message?order=desc&limit=10` (`:3622-3625`), the 2 s cache,
  `inFlight` sharing, late-response guard and `busy && promptAccepted` gate
  are unchanged.
- `fetchThreadActivity` (`:3607-3676`) keeps a per-session accumulator map
  `draftAccumulators` (`:2287`), capped at 256 sessions
  (`DRAFT_ACCUMULATOR_MAX_SESSIONS`, `:901,3650-3663`) and purged when the
  session mapping is cleared or the session deleted
  (`clearThreadSessionMapping`, `:3526-3538`; `deleteOpencodeSessionBestEffort`,
  `:3559-3570`).
- The pure `accumulateDraftFromMessages(data, previousState)` (`:1099-1200`,
  helpers `:900-1092`) stores per session:
  - a turn key = identity of the last `user` message in the window
    (`message.id` / `message.info?.id`, else deterministic fallback
    `role + text` with an occurrence index `#n` when identical user messages
    coexist in the window); when the window no longer contains a user message
    but still overlaps a memorized message, the current turn key is kept;
  - an ordered list of assistant messages seen in the turn with their identity
    (same id rule, or a distinct fallback key per message) and their `text`
    parts joined by `\n`; assistant messages without text are kept as empty
    entries so their position is preserved and a later text completes the same
    entry in place.
- At each read: a new turn key resets the entry; a turn whose last `user`
  message has no assistant message newer than it (nascent turn) resets; a
  fallback user key reused with assistant messages overlapping none of the
  stored entries resets, while an occurrence index decreasing (an older
  identical user message leaving the window) is not by itself a new turn; an
  `idle` marker inside the window is a turn boundary — only assistant messages
  newer than that `idle` are kept, entries before it are never merged; a window
  with no user whose assistant messages overlap none of the stored entries (no
  id or text matching memorized entries) starts a new turn, while a sliding
  window keeping at least the last memorized message keeps accumulating.
  Assistant messages in the
  window are merged in chronological order (suffix overlap), new ones appended,
  growing text updated in place without duplication, and identical messages
  without id never merged. The stored structure is bounded to
  `DRAFT_MAX_ENTRIES = 80` entries (oldest dropped, `:900,989-1015`) and
  12 000 characters of stored text (prefix, `DRAFT_MAX_CHARS`, `:46`); the draft
  is the joined remembered texts, trimmed and capped at 12 000 characters. It
  is `null` only when no assistant text has been seen in the turn or when a
  newer `idle` marker ends the turn. A transient read error keeps the already
  accumulated draft (`:3631-3637`).
- `deriveActivityFromMessages` (`:844-893`) is unchanged. The UI is unchanged
  (`renderDraftBubble`/`renderState` in `opencode_vscode/family-portal/app.js`
  already render the `draft` field).

## Consequences

- The provisional bubble no longer disappears when the read window slides
  past the message carrying the text; a new user turn starts from zero.
- Server memory is bounded per active session (256-session map cap, 80 entries
  per turn, 12 000 characters of stored text); no additional OpenCode call is
  made.
- Tests in `scripts/test-family-portal.mjs` cover window overflow, new-turn
  reset (including same-text fallback, nascent turn, `idle` boundary and
  no-overlap window), growing text without duplication, assistant messages
  without id and empty assistant entries completed later, the entry/text caps,
  `idle`, `null` before any text, session isolation and mapping purge.

## Rejected alternatives

- **Raise `DRAFT_READ_LIMIT` to 50** — every 2 s poll would carry up to 50
  messages with potentially heavy tool parts.
- **Keep the last non-empty draft without a turn key** — leaks text from a
  previous turn into the next one.
- **Server-sent events or a proxy stream** — forbidden by ADR-0050.

## Rollback

Remove the accumulator map and `accumulateDraftFromMessages`, restore
`fetchThreadActivity` to `deriveDraftFromMessages` (ADR-0080) and remove the
new tests and documentation; no persisted data is migrated.
