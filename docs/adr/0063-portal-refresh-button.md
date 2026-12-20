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
true (the "waiting warning" path, `opencode_vscode/family-portal.mjs:2728-2738`);
reads are throttled by `historyRefreshMs` (`2750-2753`), deduplicated in
flight (`2740-2749`), and recovery/warning probes are bounded by
`recoveryMaxProbes` (`2760-2783`) (ADR-0057, ADR-0058). Three situations left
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
`opencode_vscode/family-portal.mjs:3963-3981`, routed at `4827-4839`) requires
an authenticated member session (`requireAuthApi`, `3281-3287`), a valid
`Origin` and CSRF token (`guardOriginAndCsrfJson`, `3323-3337`), and a thread
belonging to the authenticated account (`findThreadById`, `2467-2471`; `404`
otherwise). It calls `hydrateThreadHistory(..., { force: true })`
(`2715-2923`) and returns the same state payload as the state route
(`threadStatePayload`, `3931-3947`), with no `POST /prompt`.

`force` bypasses those guards — the early return for a non-empty
non-recovering thread, the `historyRefreshMs` TTL and `warningSettled`
(`2732-2753`) — except the local busy guard (`2722`), and always probes the
OpenCode session (`2760-2782`; still bounded by `recoveryMaxProbes`). The
existing race/busy/session guard still applies, and a thread already busy
locally returns its state without any OpenCode read (`2722`). The outcome is:

- an assistant reply after the last user message replaces the messages and
  clears `lastError` and `recovering` (`2825-2833`);
- no assistant reply while the session is busy sets `recovering: true` and
  `lastError: null` (`2843-2849`);
- no assistant reply on an idle session (or exhausted probe bound) sets
  `NO_REPLY_WARNING` with `warningSettled: true` (`2850-2856`);
- an indeterminate session state keeps a bounded `recovering: true`
  (`2857-2863`).

### Client button

The `/app` header gains `#refresh-btn` with an inline SVG icon
(`opencode_vscode/family-portal.mjs:893`, icon `646-648`), disabled while no
thread is selected or a refresh is in flight
(`opencode_vscode/family-portal/app.js:1011,1021`). `refreshThread`
(`app.js:1572-1615`, listener `1617-1619`) sends the POST with the CSRF token
and an empty JSON body, spins the icon through `is-refreshing`
(`opencode_vscode/family-portal/app.css:493-495`), re-renders the returned
state when the same thread is still selected, and shows a toast:
« Discussion actualisée. » on success, a `historyUnavailable` message, or the
network error; `lastError` is already in `#error` (`role="alert"`) and is not
duplicated as a toast (`app.js:1593-1597`). It never posts a message.

Tests in `scripts/test-family-portal.mjs:5893-5930` cover `401`, `403`
(CSRF/Origin) and `404` for another account; `5932-5983` cover recovery of a
reply after an unreachable `wait` without a new prompt; `5985-6038` cover a
busy session then an idle session without a reply; `6040-6080` cover a locally
busy thread (no OpenCode read); `6082-6113` cover the button, its SVG icon and
the `/refresh` call without `innerHTML`.

## Consequences

- A member can force a fresh OpenCode read from `/app` without sending a
  message: a reply produced during an outage appears, a stale `lastError` is
  cleared, a still-working session shows « Réponse en attente de l'agent… »
  and resumes polling recovery, and an idle session without an answer shows
  the no-reply warning once.
- The force path keeps the existing race guard and probe bound; it adds no
  relay route and exposes no OpenCode session id.
- Cost: each click performs one session probe plus one message read against
  OpenCode (bounded by `min(requestTimeoutMs, historyTimeoutMs)`), and a
  busy session still makes no OpenCode call from the refresh route.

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
