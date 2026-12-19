# ADR-0057 — Family portal: thread history reloaded from OpenCode and non-destructive turn timeout

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.2
- Supersedes: ADR-0054, failed-turn cleanup only (other parts remain) · Superseded by: —

## Context

The portal keeps conversation messages only in its in-memory `appStates` map
(`opencode_vscode/family-portal.mjs:1455,2455-2471`); `accounts.json` persists
the thread list (`id`, `opencodeSessionId`, `title`, `createdAt`, `lastAt`) but
not the messages. Two failures were measured in service on 0.13.1 (OpenCode
2.6.4):

- after a portal restart, old threads displayed « Aucun message. » although
  their OpenCode session still held the conversation;
- a photo-creation turn that was really working (files written during the
  wait) exceeded the fixed 180 s turn budget; the portal abandoned the `wait`,
  showed a timeout and then deleted the thread's session mapping and called
  `DELETE /api/session/<id>`, losing the correspondence while OpenCode was
  still producing the answer.

Thread sessions are mapped per thread in `accounts.json`; the browser never
sees an OpenCode session id (`serializeThread`,
`family-portal.mjs:2426-2434`). Any recovery must stay server-side, loopback
Basic auth only, and must not disturb a turn that starts while a history read
is in flight.

## Decision

### History hydration from OpenCode

`GET /api/me/threads/<id>/state` (`handleMeThreadState`,
`family-portal.mjs:3757-3782`) and `GET /api/me/state` (`handleMeState`,
`3563-3589`) call `hydrateThreadHistory` (`2595-2767`) when the thread has no
messages or is `recovering`, is not busy, and still has an `opencodeSessionId`
(`2597-2617`). The read uses the existing server-side
`GET /api/session/<id>/message?order=desc&limit=50` through
`fetchOpencodeMessages` (`2578-2590`) and the same message extraction/normalised
shape as after a turn (`extractOpencodeMessages`, `520-546`). The call is
bounded by `min(requestTimeoutMs, historyTimeoutMs)` with
`historyTimeoutMs = 4000` ms by default (`33-38,1416-1420,2662-2667`), so it
never waits the full per-call request timeout when configured differently.

To avoid hammering OpenCode on the 1.2 s/3 s UI polling, hydration keeps a
per-thread `historyAttempts` timestamp with `historyRefreshMs = 10000` ms by
default and deduplicates in-flight calls through `historyInFlight`
(`2595-2630,2633-2766`). A real empty session yields `messages: []` without
marking an error; a failed read sets `historyUnavailable: true`
(`2691-2694`). The UI shows « Historique indisponible pour le moment. » instead
of « Aucun message. » when no turn error is present (`family-portal/app.js:409-415`,
`family-portal.mjs:824-829`).

### Race guard and recovery completeness

Every thread state carries a `generation` counter (`2455-2477`). Hydration
captures it and the session id before the `await`, then applies its result only
if the thread still exists, the mapping is unchanged, the thread is not busy
and the generation did not move (`2673-2679`). A turn started or completed
during the fetch therefore keeps its pushed user message, its `messages` and
its `lastError`: the stale hydration result is dropped.

In `recovering`, `messagesHaveAssistantReply` (`548-563`) checks that the list
contains an assistant message after the last user message. A non-empty partial
list (for example only the user message) updates the messages and keeps
`recovering: true` while the session is still busy (`2709-2723`). When that
assistant reply is present, `recovering` becomes false and `lastError` is
cleared (`2700-2708`); when there is still no assistant reply and the session
probe reports the session idle (or its unknown-state bound is exhausted),
`recovering` becomes false and `lastError` is set to `NO_REPLY_WARNING` with
`warningSettled: true` instead of keeping the timeout error (`2709-2718`;
ADR-0058). A successful turn (`2945-2953`) clears `recovering` and sets
`lastError` to `null` with an assistant reply or to `NO_REPLY_WARNING` without
one.

A `404` during hydration is requested with `sessionGone: true`
(`2578-2583,2662-2667`; `opencodeRequest` maps `404 + sessionGone` to the
`gone` kind, `1848-1886`): the mapping is cleared, the session is deleted best
effort, messages become `[]`, `recovering` is cleared, `historyUnavailable` is
not looped and a non-blocking `lastError` (session disappeared) is shown
(`2682-2690`). `auth.log` continues to omit OpenCode ids.

### Non-destructive turn timeout

`runPromptTask` (`2923-2993`) keeps the session mapping and the messages on a
timeout or transient error; only an explicit `gone`/`sessionGone` outcome
clears the mapping and calls `DELETE /api/session/<id>` best effort
(`2960-2992`). The thread records a non-fatal `lastError` (« La réponse met
plus de temps que prévu. Réessayez ou rouvrez la discussion dans un instant. »
for a timeout, `2869-2887,2988`) and releases the busy flag in `finally`
(`2990-2992`). Only a timeout (`err.kind === 'timeout'`) sets
`recovering: true` (`2980-2985`) and arms the hydration recovery; a
non-timeout transient error (`unavailable`/`http`/`409`) keeps the
session/mapping/messages and sets `lastError` but does not arm automatic
recovery (an already-`recovering` thread keeps it because `startPromptInThread`
does not clear it at turn start, `3015-3019`). The existing bounded `409` retry
on prompt remains (`2913-2916`); a resend while OpenCode is still busy keeps
`recovering` when the thread was already recovering, so the initial answer is
hydrated once available. The UI shows a discreet « Réponse en attente de
l'agent… » label while `recovering` (`family-portal/app.js:422-427`,
`family-portal.mjs:801-804`), without changing the busy-submit rule.

The default turn budget rises from 180 s to `DEFAULT_TASK_TIMEOUT_MS = 600000`
ms (10 min), still overridable by `options.taskTimeoutMs`
(`33-35,1416,2936-2943`); `requestTimeoutMs` stays 15 s per OpenCode call and
the `wait` remains bounded by the remaining turn budget (`2936-2943`). Beyond
that delay, the same non-destructive timeout and hydration recovery apply.

### Admin views

`/admin/sessions/<compte>/<fil>` already reads OpenCode directly with
`fetchOpencodeMessages` (not from `appStates`); it now uses the same bounded
`min(requestTimeoutMs, historyTimeoutMs)` timeout and still exposes no OpenCode
id (`4288-4346`).

## Consequences

- Reopening a thread or polling its state after a portal restart reloads the
  conversation from OpenCode instead of showing an empty thread; a genuinely
  empty session stays empty, and a broken read shows a clear, temporary
  message.
- A slow turn no longer destroys its session or mapping; the user can leave
  the screen open or reopen the thread and see the reply arrive without
  resending it. Up to 10 min are allowed for a vision/preview turn.
- Only a session explicitly reported gone (`404`) clears the mapping and
  deletes the OpenCode session best effort; deleting a thread still deletes its
  OpenCode session best effort as before (`handleMeThreadDelete`,
  `3986-4017`).
- Costs and limits accepted: messages are still not persisted on disk, so each
  portal restart needs one hydration call per viewed thread; while `recovering`
  the portal keeps polling OpenCode every `historyRefreshMs` (10 s) as long as
  the UI polls the state; a session deleted best effort cannot be recovered;
  the TTL uses wall-clock `Date.now()` and a clock jump can shift the retry
  delay; a partial OpenCode list replaces the local messages; with no assistant
  reply after the last user message it keeps `recovering` while the session is
  still busy, then when the session probe reports idle (or its unknown-state
  bound is exhausted) `lastError` becomes `NO_REPLY_WARNING` and the warning is
  settled; when an assistant reply is present the messages are replaced and
  `lastError` is cleared (`2700-2723`; ADR-0058).
- The status payloads gain the booleans `recovering` and `historyUnavailable`
  only; no OpenCode session id is added to any response or page.

## Rejected alternatives

- **Persist messages in `accounts.json`** — duplicates OpenCode's own history,
  grows the private state file and risks divergence; hydration from the
  mapped session is sufficient.
- **Hydrate on `/app` rendering only** — a reload would work but an open page
  polling state after a restart or timeout would stay empty; hydrating on the
  state routes covers both polling and reopening.
- **Unbounded or unthrottled hydration** — a 1.2 s poll on an empty/broken
  session would flood the loopback API; the short timeout, TTL and in-flight
  dedup bound it.
- **Apply the fetched history unconditionally** — a turn started during the
  fetch would lose its user message or error; the generation/busy/session
  guard prevents that.
- **Clear `recovering` on any non-empty list** — a partial `[user]` answer
  would stop recovery before the assistant reply arrives.
- **Keep deleting the session on timeout** — loses a working answer and the
  OpenCode session mapping; only `404`/`sessionGone` justifies cleanup.
- **Raise only the timeout without recovery** — still loses the answer when a
  genuinely longer turn exceeds any fixed budget; the non-destructive path is
  what makes the delay a safety net rather than a data-loss trigger.

## Rollback

Restore `opencode_vscode/family-portal.mjs`, `opencode_vscode/family-portal/app.js`
and `scripts/test-family-portal.mjs` to the previous version. No `accounts.json`
schema change is needed (`generation`, `recovering`, `historyUnavailable` are
in-memory only), and the previous portal simply resumes showing messages only
after a turn. Remove this record and its line in `docs/adr/README.md`; if
0.13.2 is not published, delete its CHANGELOG section and downgrade the versions
as stated in ADR-0048.
