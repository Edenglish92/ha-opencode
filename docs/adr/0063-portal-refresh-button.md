# ADR-0063 — Family portal: manual history refresh button and route

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.1
- Supersedes: — · Superseded by: —

## Context

The portal reloads a thread's history from OpenCode on
`GET /api/me/threads/<id>/state` / `GET /api/me/state` when the thread is idle
with a session and either has no messages, is `recovering`, or carries the
`NO_REPLY_WARNING` with `messagesAwaitAssistantReply` and `warningSettled` not
true (the "waiting warning" path, `opencode_vscode/family-portal.mjs:3304-3314`);
reads are throttled by `historyRefreshMs` (`3326-3329`), deduplicated in
flight (`3316-3325`), and recovery/warning probes are bounded by
`recoveryMaxProbes` (`3336-3359`) (ADR-0057, ADR-0058). Three situations left
the displayed thread stale until a reload or a new message:

- a reply was produced by OpenCode during a network outage that made the
  `wait` fail with `unavailable` (not a timeout), so the thread was not
  `recovering`;
- the thread displayed a non-fatal `lastError` (timeout or transient error)
  while the answer had since arrived;
- the session was still working after an error, or had finished without any
  assistant text, and the user wanted an immediate, explicit check instead of
  waiting for the polling TTL.

There was no way to force a fresh read without posting a message, and the
portal must never expose an OpenCode session id or relay the OpenCode API
directly (`opencode_vscode/family-portal.mjs:10-12`).

## Decision

### Server route

`POST /api/me/threads/<id>/refresh` (`handleMeThreadRefresh`,
`opencode_vscode/family-portal.mjs:4573-4591`, routed at `5458-5470`) requires
an authenticated member session (`requireAuthApi`, `3866-3872`), a valid
`Origin` and CSRF token (`guardOriginAndCsrfJson`, `3908-3922`), and a thread
belonging to the authenticated account (`findThreadById`, `2994-2998`; `404`
otherwise). It calls `hydrateThreadHistory(..., { force: true })`
(`3291-3499`) and returns the same state payload as the state route
(`threadStatePayload`, `4532-4557`), with no `POST /prompt`.

`force` bypasses those guards — the early return for a non-empty
non-recovering thread, the `historyRefreshMs` TTL and `warningSettled`
(`3308-3329`) — except the local busy guard (`3298`), and otherwise always
probes the OpenCode session (`3336-3358`; still bounded by
`recoveryMaxProbes`). The existing race/busy/session guard still applies. A
thread already busy locally skips hydration and the session probe and returns
its state through `threadStatePayload` (`4532-4557`): when `promptAccepted` is
true it still performs only the bounded activity read (`fetchThreadActivity`,
`3244-3284`, cached per session), otherwise `activity` is `null`; no history
`GET /message?limit=50` or session probe is made.

- an assistant reply after the last user message replaces the messages and
  clears `lastError` and `recovering` (`3401-3409`);
- no assistant reply while the session is busy sets `recovering: true` and
  `lastError: null` (`3419-3425`);
- no assistant reply on an idle session (or exhausted probe bound) sets
  `NO_REPLY_WARNING` with `warningSettled: true` (`3426-3432`);
- an indeterminate session state keeps a bounded `recovering: true`
  (`3433-3439`).

### Client button

The `/app` header gains `#refresh-btn` with an inline SVG icon
(`opencode_vscode/family-portal.mjs:1121`, icon `855-856`), disabled while no
thread is selected or a refresh is in flight
(`opencode_vscode/family-portal/app.js:2586,2596`). `refreshThread`
(`app.js:3119-3162`, listener `3164-3166`) sends the POST with the CSRF token
and an empty JSON body, spins the icon through `is-refreshing`
(`opencode_vscode/family-portal/app.css:545-547`), re-renders the returned
state when the same thread is still selected, and shows a toast:
« Discussion actualisée. » on success, a `historyUnavailable` message, or the
network error; `lastError` is already in `#error` (`role="alert"`) and is not
duplicated as a toast (`app.js:3140-3144`). It never posts a message.

Tests in `scripts/test-family-portal.mjs:6233-6270` cover `401`, `403`
(CSRF/Origin) and `404` for another account; `6272-6323` cover recovery of a
reply after an unreachable `wait` without a new prompt; `6325-6378` cover a
busy session then an idle session without a reply; `6380-6443` cover a locally
busy thread (no hydration/session probe, only the bounded activity read when
the prompt is accepted); `6445-6476` cover the button, its SVG icon and the
`/refresh` call without `innerHTML`.

## Consequences

- A member can force a fresh OpenCode read from `/app` without sending a
  message: a reply produced during an outage appears, a stale `lastError` is
  cleared, a still-working session shows « Réponse en attente de l'agent… »
  and resumes polling recovery, and an idle session without an answer shows
  the no-reply warning once.
- The force path keeps the existing race guard and probe bound; it adds no
  relay route and exposes no OpenCode session id.
- Cost: each click performs one session probe plus one message read against
  OpenCode when the thread is idle (bounded by `min(requestTimeoutMs,
  historyTimeoutMs)`); on a locally busy thread refresh skips hydration and
  the probe, and only the bounded cached activity read can run when
  `promptAccepted` is true.

## Rejected alternatives

- **Use a mutating `GET`** — state-changing or expensive reads behind `GET`
  bypass the CSRF/Origin guard and break HTTP semantics; the refresh is a
  `POST` with the existing CSRF/Origin checks.
- **Resend the last prompt** — would start a second OpenCode turn and
  duplicate work or files; the refresh only reads the existing session.
- **Reload the whole page** — loses the composer state and still depends on
  the polling conditions (TTL, `warningSettled`); the force flag targets the
  hydration itself.
- **Drop `warningSettled` permanently** — would re-query OpenCode forever on
  every idle thread without a reply; the button forces one check on demand
  instead.

## Rollback

Restore `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`, `opencode_vscode/family-portal/app.css`
and `scripts/test-family-portal.mjs` to the previous version. Remove this
record and its line in `docs/adr/README.md`; no persisted-state change is
needed (`force` is in-memory only).
