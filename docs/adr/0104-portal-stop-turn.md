# ADR-0104 — Family portal: « Arrêter » button to stop a running turn

- Status: accepted
- Date: 2027-01-01
- Release: 0.36.0
- Supersedes: — · Superseded by: —
- Amends: —

## Context

A turn started from the family portal (`POST /api/me/threads/<id>/messages`) is
one OpenCode `POST /api/session/<id>/prompt` followed by a sliced long-poll
`POST /api/experimental/session/<id>/wait`, with a 900 s budget
(`DEFAULT_TASK_TIMEOUT_MS`, `opencode_vscode/family-portal.mjs:36`) and one
active turn per account (`runtime.busyThreadId`: refusal in
`startPromptInThread`, `opencode_vscode/family-portal.mjs:6373`, taken at
`:6396`, read at the stop `:7398`, released at `:7413`); ADR-0054 and
ADR-0062 describe that turn. Nothing could stop it. `handleRequest`
(`opencode_vscode/family-portal.mjs:8083`) exposed, for a thread, `state`,
`messages`, `refresh`, `rename`, `attachments` and `DELETE`, and the composer
offered only « Joindre », the text area and « Envoyer »
(`opencode_vscode/family-portal.mjs:1884-1886` and `:1888`, stop button
excluded). A wrong question, a tool loop or a long generation therefore cost
the family the whole budget: the account stayed blocked (any other thread
answered `409`) until the turn ended by itself, and the interface had no way
out.

The public API documentation (2026-12-28, `https://opencode.ai/docs/build/api`)
exposes `post /api/session/{sessionID}/interrupt`. The route really served by
the running server was checked read-only, on the 2.7.0 binary
(`/data/bin/opencode`, `opencode version` → `v2.7.0`): its OpenAPI operation
list carries `POST /api/session/{sessionID}/interrupt` and its router
registers `session.interrupt` on `/api/session/:sessionID/interrupt` with the
optional query `resume` and the response `{interrupted: boolean}`
(`interrupted=false` when nothing was running); no `abort` route exists
anywhere in the binary. The portal keeps the slice/timeout classification of
ADR-0062 (`opencodeRequest`, `opencode_vscode/family-portal.mjs:3584-3666`):
stopping a turn adds a **third** outcome, distinct from `timeout` — a turn
stopped by the user must not be reported as a timeout and must not arm the
`recovering` hydration.

## Decision

**Add a « Arrêter » button to the family portal, a CSRF-protected stop route on
the thread owner, and an OpenCode interrupt relayed to the long-poll.**

- **Route** `POST /api/me/threads/<id>/stop`
  (`opencode_vscode/family-portal.mjs:8400-8412`) handled by
  `handleMeThreadStop` (`:7381-7434`): `requireAuthApi` (401), then `Origin` and
  CSRF through `guardOriginAndCsrfJson` (403, `:7389`), then the thread looked
  up among the caller's own threads only — `findThreadById` returns nothing for
  another account's thread → `404` (`:7390-7394`); `405` for any other method
  (`:8401-8404`). When no turn is running in that thread it answers `200`
  `{ok:true, stopped:false}` (idempotent: a click that races the end of a turn
  is not an error, `:7401-7404`).
- **Stop sequence, account freed first**: mark `turn.stopped = true` (`:7407`),
  then release the account (`runtime.turn = null`, `runtime.busyThreadId =
  null`), abort the turn's `AbortController` — which releases the long-poll
  `/wait` **and** any in-flight `POST /prompt` — and put the thread at rest
  through `resetStoppedThreadState` (`:7412-7415`). Only then, best effort and
  bounded by `DEFAULT_STOP_TIMEOUT_MS = 5000` ms (`:58`, option `:3147`,
  `interruptOpencodeSession`, `:5627-5639`), `POST
  /api/session/<id>/interrupt` (`:7416-7431`): the answer therefore arrives at
  most `stopTimeoutMs` after the click, and the account is already usable when
  it does. The response is `{ok:true, stopped:true, interrupted}` — `interrupted`
  is the OpenCode boolean, or `false` when the call failed or timed out
  (`:7433`); it is a **response field only**, the journal line is
  `thread_stop` with `result:'ok'` and no session id (`:7432`), and `logAuth`
  has no field to record an interruption failure (`:3262-3272`).
- **A turn object per account** (`createTurn`, `:6175-6179`,
  `runtime.turn` set at `:6398`): `{seq, threadId, stopped, controller}`. Both
  `/prompt` (`submitPromptToOpencode(…, signal)`, `:6116`, call at `:6265`) and
  the long-poll `/wait` (`:6277-6285`) carry `signal`; an external abort is
  classified `OpencodeError('stopped')` in `opencodeRequest` (`onExternalAbort`,
  `:3598-3605`; throws at `:3622` and `:3652`) instead of `timeout` or
  `unavailable`. The `finally` of `runPromptTask` writes nothing unless the turn
  is still the current one — `promptAccepted` included, since the state is per
  thread (`:6359-6368`).
- **Per-thread state, monotone per-turn identity**: `state` belongs to the
  thread, not to the turn, and the early account release lets a turn B start —
  and even **finish** — on the same thread while turn A is still settling.
  `state.turnSerial` is a **per-thread** counter incremented by each `createTurn`
  (`:6176-6177`) — deliberately not the account-wide counter it replaced: a turn
  on **another** thread of the same account leaves this thread's identity
  untouched — and so "nothing since" and "a turn started and ended" can never be
  confused as they would be with `runtime.turn === null`. `settleStoppedTurn`
  (`:6209-6249`) tests `isCurrentTurn()`, i.e.
  `state.turnSerial === turn.seq` (`:6210-6211`), before its own writes
  (`:6212`), and again after the second `interrupt` (`:6236`); the state
  generation is read **before** the interruption (`:6218`) and the re-read
  applies only if generation and turn are unchanged (`:6242`). A newer turn B on
  the same thread is neither reset nor overwritten, and a turn on another thread
  does not cut A's settlement short (re-read and second interrupt still happen).
  A turn start that **fails** restores the counter (`state.turnSerial =
  prevTurnSerial`, `:6445`): without it, `createTurn` having already incremented
  it before the `try`, a failed start would invalidate `isCurrentTurn()` for a
  settlement still in flight.
- **Per-thread lock while the route's interrupt is in flight**: the OpenCode
  interrupt targets the **session**, not the turn, and the route's own call
  (`:7424-7431`) is not covered by A's identity check. `runtime.stoppingThreads`
  (a per-thread `Set`, `beginStopping`/`endStopping`/`isStopping`,
  `:6156-6166`) is held **only by the route**, around its single
  `interruptOpencodeSession` (`:7424`, `:7430`), so it lasts at most
  `stopTimeoutMs` after the click and is dropped in a `finally`. Two routes
  honour it on the stopped thread while it is held: `POST
  /api/me/threads/<id>/messages` (`:7292-7298`) and the legacy `POST
  /api/me/messages`, which targets the account's latest thread (`:7054-7061`) —
  both answer `409` "L'arrêt de l'atelier est en cours…". The settled turn's
  second `interrupt` (`family-portal.mjs:6229-6233`) is sent **only when the
  session id is known** — `settleStoppedTurn` returns at `:6215` when its
  `sessionId` is `null` (a `/prompt` cancelled before it returned) — and takes
  **no** lock, so a message sent after the stop response is accepted at once
  (see the known limits in Consequences and Known limits). Only the stopped
  thread is refused; the account's other threads stay free.
- **No phantom message, in both endings (and no later conclusion)**: an
  interrupted turn can end through the catch branch (`err.kind === 'stopped'`,
  `:6322-6328`) or through the **nominal** path when the interruption makes
  `/wait` answer `200` and the loop leaves by `break` (`:6286`). One tested
  checkpoint covers both: `turn.stopped` is read after the message read that
  follows the loop (`:6304-6307`), before the `NO_REPLY_WARNING` of `:6314` can
  be written (a stop arriving during that read falls there too). Both endings
  call `settleStoppedTurn`, which starts with `resetStoppedThreadState`
  (`:6188-6198`): `promptAccepted`, `recovering`, `historyUnavailable`,
  probe/warning counters and `lastError` cleared, plus the marker `stoppedTurn`
  (`:6196`). That marker makes the later re-reads of the thread — forced
  refresh, hydration — skip the `NO_REPLY_WARNING` conclusion
  (`hydrateThreadHistory`, `:5885`, `:5919`, `:5939`, `:5955`, `:5969`) and
  keeps a stopped thread at rest even when OpenCode still reports the session
  busy (`state.recovering = !stoppedByUser`, `:5910`); it is cleared by a real
  assistant reply (`:5896`), by the start of the next turn (`:6407`, restored on
  failure `:6439`) and by `resetThreadRuntimeState` (`:5499`). The history keeps
  the optimistic user message and what the agent really wrote (usually
  nothing).
- **Interface**: `#stop-turn` `.stop-btn` (« Arrêter », `aria-label` « Arrêter la
  réponse de l'atelier ») in the composer before the send button, `type="button"`
  so it never submits the form, `hidden` in the served markup
  (`opencode_vscode/family-portal.mjs:1887`); `app.js` shows it only while the
  server reports the thread `busy` (`if (stopBtn) stopBtn.hidden = lastBusy !==
  true;`, `opencode_vscode/family-portal/app.js:4697`), never for
  `awaitingReply` alone or for `accountBusy`. The click handler
  (`app.js:5425-5478`) posts the route with `X-CSRF-Token`, clears the local
  reply wait and re-polls immediately; it toasts « Atelier arrêté. » only when
  the server reports `stopped:true` — on `stopped:false` it returns before the
  toast (`app.js:5448-5451` vs `:5452`) — and disables the element while the
  request is in flight. Rendered by the server template, no inline script
  (CSP `script-src 'self'`), no `innerHTML`.
- **Styles** (`opencode_vscode/family-portal/app.css:3406-3427`, appended at
  the very end of the sheet so that it shifts no existing line reference of the
  documentation): `.stop-btn`
  reuses `button.danger` tokens (`--on-danger` on `--danger-bg`: 6,47:1 in both
  themes; hover `--error-soft` on `--error`), 44 px minimum target,
  `font-size: var(--fs-body)`; no animation of its own, the global
  `prefers-reduced-motion` block already neutralises transitions.
- **Tests** (`scripts/test-family-portal.mjs`, section 42): refusals (401,
  403 CSRF, 403 wrong token, 403 foreign `Origin`, 404 another account's thread
  with no `/interrupt` sent, 405 wrong method, `stopped:false` when idle); a
  held `/wait` aborted by the stop, at least one
  `POST /api/session/<id>/interrupt` and no `/abort` call, thread at rest with
  no `lastError`, `recovering` or phantom message, `thread_stop` journal line
  without the session id, and a following message accepted (`202`); a static
  test on the markup, the CSS target/contrast and the `app.js` wiring. On top
  of that, the cases the reviews asked for: a stop while `POST /prompt` is
  still in flight (`promptHandler` delayed, the request is aborted and no
  `/wait` is ever opened), a stop landing in the nominal path right after a
  `/wait` 200 with the message read held (no `NO_REPLY_WARNING`; red if the
  `family-portal.mjs:6304` checkpoint is removed), `/interrupt` answering HTTP
  500 then hanging past `stopTimeoutMs` (`interrupted:false`, thread and account
  freed, response bounded by `stopTimeoutMs` plus a short margin), the account
  freed **before** `/interrupt` returns while the stopped thread refuses a new
  message `409` and another thread of the account accepts `202` (red if the
  lock check is neutralised) — then `202` on the stopped thread once the
  interruption is over —, a late stop after the turn ended (`stopped:false`,
  answer kept, no `/interrupt`), a new turn B started while turn A settles (B
  neither reset nor overwritten; red if `isCurrentTurn` is neutralised), a turn
  B started **and finished** during A's settlement (B's own `NO_REPLY_WARNING`
  survives; red if `isCurrentTurn` falls back to `runtime.turn === null`), two
  concurrent `POST /stop` (one `stopped:true`, one `stopped:false`), a forced
  refresh of a stopped thread (no `NO_REPLY_WARNING`, and `recovering` stays
  false even when OpenCode reports the session busy; red if the marker is
  neutralised) followed by a new turn where the warning becomes legitimate
  again, the legacy `POST /api/me/messages` refused `409` on the stopped thread
  while the lock is held and accepted after (red if that check is removed), a
  turn started on **another** thread of the same account during A's settlement
  (A's re-read and second interrupt still happen; red if the identity falls back
  to an account-wide counter), and a message sent right after the stop response
  accepted `202` while the settled turn's second `interrupt` is still pending
  (red if that call takes the lock again).

## Consequences

- A member can stop their own turn; the account is free at once and the thread
  returns to rest without waiting for the 900 s budget. The partial text the
  agent had already produced stays in the OpenCode session and is re-read when
  it is available.
- One more member write route and one more journal event (`thread_stop`); the
  audit journal still carries no message body and no OpenCode session id.
- `opencodeRequest` gains an optional external `signal` and a `stopped` error
  kind; existing callers (which pass no signal) are unchanged. The turn signal
  now also covers `POST /prompt`, so a stop during the send cancels the request.
- Only `busy` shows the button: when another thread of the same account is
  running (`accountBusy`), the thread on screen offers no « Arrêter » — the
  running thread carries its own button when it is opened.
- The stop interrupts the agent in the OpenCode server process
  (`interrupted=true`); if the server answers `interrupted=false` (nothing was
  running any more) the portal still releases its own wait and the thread. A
  stop that OpenCode refuses (HTTP error, timeout) still frees the portal — it
  never stays blocked on a dead call — and the response carries
  `interrupted:false`; **that failure is not recorded in the journal**: the
  `thread_stop` record is written with `result:'ok'` and `logAuth` has no field
  for an interruption outcome (`family-portal.mjs:3262-3272`, `:7432`).
- The account is released before the interrupt call, so the response to the
  click is bounded by `stopTimeoutMs` (5 s) and new turns are accepted on the
  other threads while the call is still pending. On the stopped thread itself,
  both write routes answer `409` for the duration of that call
  (`stoppingThreads`, `:7292-7298` and the legacy route `:7054-7061`): the
  interrupt targets the session, so a new turn started there in that window
  would see its `/prompt` killed by it. The lock lasts at most `stopTimeoutMs`,
  is dropped in a `finally`, and **is not taken** by the settled turn's second
  `interrupt` (`:6229-6233`), so a message sent after the stop response is
  accepted immediately.
- `threadStatePayload` is unchanged: the `stoppedTurn` marker stays internal to
  the portal (no API field). A stopped thread therefore reports
  `lastError: null` after a forced refresh, where the same refresh before this
  change printed « L'agent s'est arrêté sans répondre… ». **The marker lives in
  memory only** (`state.stoppedTurn`, `:6196`): after a portal restart, a forced
  refresh of a thread whose last turn was stopped concludes « sans réponse »
  again. No format of `/data/portal/accounts.json` is touched to persist it.
- `state.turnSerial`, `state.stoppedTurn` and `runtime.stoppingThreads` are
  in-memory, as `runtime.turn` and `runtime.busyThreadId` already were: a
  restart loses them with the running turns (no turn survives a restart).
- No new static file: the button lives in the server-rendered page and the
  behaviour in the existing `app.js`/`app.css`, which the service worker serves
  **network-first** (`opencode_vscode/family-portal/sw.js:4-14`), so a deployed
  portal picks the new interface up without a cache-name bump; `CACHE_NAME`
  stays `atelier-static-v5` (`sw.js:7`, ADR-0066).

## Known limits (not closed by this decision)

1. **A turn started on the stopped thread while the settled turn's second
   `interrupt` is in flight can be interrupted.** That call takes no lock
   (`family-portal.mjs:6229-6233`) so the thread stays usable right after the stop response; it
   is bounded by `stopTimeoutMs` and, in practice, lasts one local HTTP round
   trip. A `/prompt` accepted by OpenCode in that window is killed by the
   session-wide interrupt; the new turn then ends with the ordinary
   `NO_REPLY_WARNING` path (or an aborted `/prompt` recognised as `stopped` only
   if the turn was itself marked stopped). The window between the route's
   release and the end of its own interrupt is closed by the lock; this later
   window is not.
2. **A `/prompt` already accepted by OpenCode before the stop cannot be
   recalled over HTTP**: cancelling works for a request still in flight (turn
   signal), not for a turn the server has already started. The old agent runs
   until it ends on its own, and a new turn on the same thread can meet the
   bounded `409 busy` retry of `submitPromptToOpencode`.
3. **The `stoppedTurn` marker and the turn/lock counters are in memory only**:
   after a portal restart, a forced refresh of a thread whose last turn was
   stopped prints « L'agent s'est arrêté sans répondre… » again (no data-format
   change).
4. **An interruption failure is not journaled**: `interrupted:false` exists
   only in the HTTP response (`logAuth` has no field for it).
5. **Blocks other than the portal**: the OpenCode session keeps whatever the
   agent had produced; the portal's history follows on the next re-read or
   refresh. Nothing is deleted.
6. **A stop while `POST /prompt` is still being sent gets no second
   `interrupt`.** `settleStoppedTurn` sends its second, idempotent `interrupt`
   only when the session id is known — it returns at
   `family-portal.mjs:6215` when its `sessionId` argument is `null`, which is
   the case when the in-flight `/prompt` was cancelled by the turn signal
   before `submitPromptToOpencode` returned. The thread's
   `opencodeSessionId` exists (it is set by `ensureThreadSession` before the
   `/prompt` is sent), but that local value is not handed to the settlement: the
   stop therefore relies on the route's single `interrupt` (`:7426`) to have
   stopped the agent. If OpenCode started the agent after that call, it runs on
   un-interrupted; the portal itself stays at rest (marker set, `lastError`
   null, account free) and the thread's next re-read shows whatever the agent
   produced. No data is lost and nothing stays blocked.

## Rollback

Remove the button from the markup (`family-portal.mjs:1887`), its `app.js`
wiring (`app.js:4697,5425-5478`), the `.stop-btn` CSS block, the route
(`family-portal.mjs:8400-8412`) and `handleMeThreadStop` (`:7381-7434`),
`interruptOpencodeSession` (`:5627-5639`), the stopping lock
(`beginStopping`/`endStopping`/`isStopping`, `:6156-6166`, the `409` of
`:7292-7298` and of the legacy route `:7054-7061`), `resetStoppedThreadState`
(`:6188-6198`), `settleStoppedTurn` (`:6209-6249`), `state.turnSerial` and the
monotone identity (`:6176-6177`, `:6210-6211`), the `turn.stopped` checkpoint
of the nominal path (`:6304-6307`), the `stoppedTurn` marker and its uses in
`hydrateThreadHistory` (`:5885`, `:5896`, `:5910`, `:5919`, `:5939`, `:5955`,
`:5969`), the `turn` object and the `signal` parameter of `/prompt`
and `/wait`; the server then behaves as in 0.35.2: a turn runs to its end or to
the 900 s budget, and a forced refresh of a thread without an answer prints
« L'agent s'est arrêté sans répondre… » again. No stored data changes:
`accounts.json`, `/data/portal` and the OpenCode sessions are untouched by a
stop, and a thread stopped mid-turn keeps its message, `lastError: null` and
rests. Reverting the branch restores all of it at once; the ADR itself is not
deleted.
