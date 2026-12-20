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
true (the "waiting warning" path, `opencode_vscode/family-portal.mjs:2710-2720`);
reads are throttled by `historyRefreshMs` (`2732-2735`), deduplicated in
flight (`2722-2731`), and recovery/warning probes are bounded by
`recoveryMaxProbes` (`2742-2765`) (ADR-0057, ADR-0058). Three situations left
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
`opencode_vscode/family-portal.mjs:3945-3963`, routed at `4809-4821`) requires
an authenticated member session (`requireAuthApi`, `3263-3269`), a valid
`Origin` and CSRF token (`guardOriginAndCsrfJson`, `3305-3319`), and a thread
belonging to the authenticated account (`findThreadById`, `2449-2453`; `404`
otherwise). It calls `hydrateThreadHistory(..., { force: true })`
(`2697-2905`) and returns the same state payload as the state route
(`threadStatePayload`, `3913-3929`), with no `POST /prompt`.

`force` bypasses those guards — the early return for a non-empty
non-recovering thread, the `historyRefreshMs` TTL and `warningSettled`
(`2714-2735`) — except the local busy guard (`2704`), and always probes the
OpenCode session (`2742-2764`; still bounded by `recoveryMaxProbes`). The
existing race/busy/session guard still applies, and a thread already busy
locally returns its state without any OpenCode read (`2704`). The outcome is:

- an assistant reply after the last user message replaces the messages and
  clears `lastError` and `recovering` (`2807-2815`);
- no assistant reply while the session is busy sets `recovering: true` and
  `lastError: null` (`2825-2831`);
- no assistant reply on an idle session (or exhausted probe bound) sets
  `NO_REPLY_WARNING` with `warningSettled: true` (`2832-2838`);
- an indeterminate session state keeps a bounded `recovering: true`
  (`2839-2845`).

### Client button

The `/app` header gains `#refresh-btn` with an inline SVG icon
(`opencode_vscode/family-portal.mjs:885`, icon `645-646`), disabled while no
thread is selected or a refresh is in flight
(`opencode_vscode/family-portal/app.js:842,852`). `refreshThread`
(`app.js:1299-1342`, listener `1344-1346`) sends the POST with the CSRF token
and an empty JSON body, spins the icon through `is-refreshing`
(`opencode_vscode/family-portal/app.css:449-451`), re-renders the returned
state when the same thread is still selected, and shows a toast:
« Discussion actualisée. » on success, the `lastError` or
`historyUnavailable` message on error, or the network error. It never posts a
message.

Tests in `scripts/test-family-portal.mjs:5830-5867` cover `401`, `403`
(CSRF/Origin) and `404` for another account; `5869-5920` cover recovery of a
reply after an unreachable `wait` without a new prompt; `5922-5975` cover a
busy session then an idle session without a reply; `5977-6017` cover a locally
busy thread (no OpenCode read); `6019-6050` cover the button, its SVG icon and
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
