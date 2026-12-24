# ADR-0090 — Atelier admin: per-user session and token usage

- Status: proposed
- Date: 2026-12-24
- Release: 0.23.0 (planned)
- Supersedes: — · Superseded by: —

## Context

The user wants the Administration page (`/admin`) of the family portal to show
**per-account usage of the `atelier`**: how many OpenCode sessions each user
owns and how many tokens they consume (and later, if measurable, cost/model
breakdown). The aim is visibility for the admin, not policing.

The 0.22.0 change (ADR-0089) already preserves the data needed for this
attribution: hiding a discussion no longer deletes its OpenCode session, and
the thread object is kept in `account.hiddenThreads` with its full identity —
`id`, `title`, `opencodeSessionId`, `createdAt`, `lastAt` and `hiddenAt`
(`family-portal.mjs:5322-5334` for the single route,
`:5388-5426` for the batch route). Visible threads stay in `account.threads`
(`findThreadById` `:3386-3390`, `latestThreadFor` `:3376-3384`), and no
`DELETE /api/session/…` is sent when a thread is hidden (ADR-0089). The
legacy mirror `account.opencodeSessionId` only follows the latest visible
thread (`syncLegacyMirror`, `:3392-3396`) and is not a usage source.

Before implementing, what the OpenCode API exposes per session/message must be
**measured** (not assumed here): token counters (input/output/reasoning/cache),
cost, model id, session/message identifiers, pagination and retention. The
usage view must aggregate those counters without storing conversation content.

## Decision

Outline, still subject to change until this record moves to `accepted` in
0.23.0:

- add to `/admin` a **per-account consumption** panel: number of OpenCode
  sessions attached to the account and total tokens (per period and/or
  cumulative), computed from the account's sessions — visible threads
  (`account.threads`) **and hidden threads** (`account.hiddenThreads`),
  deduplicated by `opencodeSessionId`;
- aggregate **counters only** (tokens, cost/model if the API provides them);
  never expose or store conversation text, file contents or secrets; no new
  secret is introduced;
- counters or on-demand calculation (and caching/TTL) are to be decided after
  measuring the API cost and response shape; no schema is fixed by this
  outline;
- honest display of unavailable data (session gone from OpenCode, account
  with no session, partial history) rather than an invented estimate.

## Consequences

- The admin gets an approximate usage view while the family portal keeps its
  privacy rules (no conversation content in the admin view, no new token).
- Hidden threads in `account.hiddenThreads` (ADR-0089) and visible threads
  both contribute; hiding a thread therefore does not erase its usage.
- Implementation will add API reads on OpenCode (or on stored counters) and
  must keep `/admin` responsive; the exact cost and retention model is
  deferred until measurement.
- No version or behaviour changes in 0.22.0: this record is `proposed`.

## Open questions / to measure

- What OpenCode exposes per session/message: token fields (input, output,
  reasoning, cache), cost, model, timestamps, pagination/limits; how to
  aggregate one session without reading full message bodies.
- Retention bounds for hidden sessions and for stored counters; whether a
  hidden thread list could grow without bound and need a documented cap.
- Display period: day/week/month/cumulative, local timezone (Europe/Paris),
  reset semantics.
- Cost of API calls if computed on demand vs a periodic cache; quota/load on
  the local OpenCode service.
- Consistency when a session disappears on the OpenCode side (`404`), when an
  account is disabled/reset (admin actions call `clearAccountThreadSessions`
  on visible **and** hidden threads, `opencode_vscode/family-portal.mjs:3632-3647`,
  the actual session DELETE being at `:3642`; calls at `:5577,5609`), or when
  an account is deleted.
- Whether `usage` figures should be visible to the account owner or only to
  admins.

## Rejected alternatives

- **Store nothing / do not keep hidden sessions**: destroys the attribution
  source and makes per-user usage impossible; ADR-0089 deliberately keeps
  hidden threads and OpenCode sessions.
- **Count in the browser from the thread list**: the client sees only thread
  titles/dates, not tokens, and would leak quota data or make the admin UI
  depend on per-thread client queries.
- **Delete OpenCode sessions to bound storage**: contradicts the 0.23.0 goal
  (usage statistics) and ADR-0089.
- **Store conversation content or prompts for accounting**: unnecessary and
  contrary to the portal's privacy/minimisation rules.

## Rollback

No code is shipped by this record: to abandon it, delete this file and its
line in `docs/adr/README.md` when closing 0.23.0; no data migration or
version change is involved in 0.22.0.
