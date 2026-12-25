# ADR-0089 — Atelier: hiding a thread keeps its OpenCode session

- Status: accepted
- Date: 2026-12-24
- Release: 0.22.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0054, ADR-0087

## Context

ADR-0087 (0.21.0) deleted a family thread by removing it from
`account.threads` and then calling `deleteOpencodeSessionBestEffort` on its
OpenCode session: both the single route `DELETE /api/me/threads/<id>` and the
batch route `POST /api/me/threads/delete` issued `DELETE /api/session/<id>`.

The upcoming 0.23.0 needs to display **session and token consumption per
user** in the Administration. The user decision of 2026-12-24 is therefore:
« il ne faut rien supprimer, juste cacher les sessions dans l'atelier ».
Deleting a discussion from « Mes discussions » must only hide it from the
family portal; the OpenCode session, its history and `opencode.db` are kept
for usage statistics.

## Decision

**Hiding instead of deleting** in `opencode_vscode/family-portal.mjs`:

- a hidden thread is moved from `account.threads` to a per-account
  `account.hiddenThreads` array (created when absent), keeping the **complete
  object** — `id`, `title`, `opencodeSessionId`, `createdAt`, `lastAt` (and
  `titleManual` when set) — and gaining `hiddenAt` (ISO timestamp);
- `handleMeThreadDelete` (`:6098-6155`): saves the previous
  `threads` / `hiddenThreads` / `updatedAt` / mirror (`:6120-6125`), filters
  the thread out of the visible list (`:6126-6128`), pushes the same object
  into `account.hiddenThreads` with `hiddenAt` (`:6129-6134`), calls
  `syncLegacyMirror` (`:6135`) and saves once (`:6136-6137`); on save failure
  it restores the previous in-memory state (`threads`, `hiddenThreads`
  including its absence, `hiddenAt`, `updatedAt`, mirror, `:6138-6146`) and
  rethrows, so the route answers `500` with no persisted mutation; after
  success it drops the thread runtime (`dropThreadRuntime`, `:6151`) and
  forgets the local caches (`forgetOpencodeSessionCaches`, `:6152`), logs
  `thread_delete` and answers `200 {ok:true}` (`:6153-6154`);
- `handleMeThreadsDelete` (`:6157-6235`): same model for the batch —
  `removedThreads` (`:6195-6197`), visible list filtered (`:6198-6200`),
  objects moved into `account.hiddenThreads` with `hiddenAt` (`:6201-6207`),
  single `saveAccounts()` (`:6210-6211`) with the same full rollback
  (`:6212-6220`), then `dropThreadRuntime` (`:6221`) and
  `forgetOpencodeSessionCaches` for each hidden thread (`:6224-6226`),
  `logAuth('thread_delete')` (`:6228-6233`) and
  `200 {ok:true, deleted, errors}` (`:6234`); per-entry unknown/busy errors
  are unchanged (`:6175-6186`);
- **no `DELETE /api/session/…`** is emitted by either route, and
  `deleteOpencodeSessionBestEffort` is not called; a new local helper
  `forgetOpencodeSessionCaches` (`:4411-4416`) deletes only `activityCache`,
  `activityInFlight` and `draftAccumulators` for the session, and
  `deleteOpencodeSessionBestEffort` (`:4418-4427`) now reuses it for its
  remaining, unchanged callers:
  - `:4654` hydration `404`/`sessionGone` (session disappeared);
  - `:4906` and `:4911` prompt `404`/`sessionGone` (recreation, then failure);
  - `:4994` `runPromptTask` `gone` cleanup;
  - `:5745` account `new-session` replacing the former session;
  - `:5802` new-thread creation above the 20-thread cap;
  - via `clearAccountThreadSessions` (`:4432-4447`), which walks **both**
    `account.threads` and `account.hiddenThreads`, sets every
    `opencodeSessionId = null` and calls `deleteOpencodeSessionBestEffort`
    (`:4442`): account disable (`:6377`) and admin reset/new-session
    (`:6409`).

Visibility: `findThreadById` (`:4186-4190`), `latestThreadFor`
(`:4176-4184`) and `sortedThreadsFor` only read `account.threads`. A hidden
thread therefore appears neither in « Mes discussions », `GET /api/me/threads`
nor the admin thread count (visible threads only), and its state, rename,
message, attachment and delete routes answer `404` as for an unknown id. A
hidden thread no longer counts toward `MAX_THREADS_PER_ACCOUNT = 20`
(`:106`, checked on `account.threads` at `:5786,5801`): hiding it frees a
visible slot while its object and session stay in `account.hiddenThreads`.
`syncLegacyMirror` (`:4192-4196`) mirrors only the latest visible thread's
session (or `null`), so no hidden session id is exposed through the legacy
field. No file or directory of the account is touched; account disable and
new-session admin actions keep their existing cleanup paths, now extended to
hidden threads through `clearAccountThreadSessions` (`:4432-4447`, called at
`:6377,6409`).

UI text (`opencode_vscode/family-portal/app.js`): the thread deletion
confirmation no longer says « Cette action est définitive. » but
« Elle n'apparaîtra plus dans vos discussions. » for the single delete
(`deleteThread`) and the batch header (`threadDeleteDialogMessage`,
`:2097-2109`); the message is followed by the first five titles as before.

Tests (`scripts/test-family-portal.mjs`, 0.22.0 tests at
`:14618-14692` and `:14694-14768` plus adapted deletion tests): the single and batch routes
return `200`, hide the thread in `hiddenThreads` with its complete object,
`opencodeSessionId` and `hiddenAt`, persist it in `accounts.json`, make the
thread inaccessible (`404`), emit no `DELETE /api/session/…` (nor file
delete), free a slot for the 20-thread cap, leave attachments untouched, and
a failed save restores memory (including `hiddenThreads`) and persists
nothing. The 404 session-gone tests remain unchanged.

## Consequences

- Deleting a discussion is a **hiding** operation: the member's list gets
  shorter, `accounts.json` keeps the full hidden thread in
  `account.hiddenThreads`, and the OpenCode session, its history and
  `opencode.db` stay intact for 0.23.0 usage statistics.
- `accounts.json` grows over time (hidden threads are never purged here);
  hidden sessions remain available to administration/metrics, not to the
  member UI.
- An OpenCode session can be orphaned from the member's point of view (no
  visible thread), which is the intended behaviour; no `DELETE /api/session`
  request is sent by thread hiding.
- No file or attachment is deleted, no account directory changes; gallery and
  admin file deletion routes remain the only file deletion paths.
- The remaining session deletions (404/gone, failed creation cap, account
  session reset/disable) are unchanged.

## Rejected alternatives

- **Keep the 0.21.0 behaviour** (delete the OpenCode session best effort):
  destroys the session and its usage data, making per-user session/token
  statistics impossible later.
- **A second « delete permanently » option**: doubles the confirmation flows
  and still offers a path that erases the statistics source; not requested.
- **Deferred purge**: a scheduled deletion would still lose the history
  before the 0.23.0 metrics exist and would add a new background job with its
  own failure modes.
- **Keep hidden threads inside `account.threads` with a `hidden` flag**:
  every visibility consumer (list, state, rename, send, cap, admin counts)
  would have to filter it; a separate `hiddenThreads` array keeps the visible
  list as the single source for `findThreadById`/`latestThreadFor` and the
  cap.

## Rollback

Restore in `opencode_vscode/family-portal.mjs` the 0.21.0 deletion paths of
`handleMeThreadDelete` and `handleMeThreadsDelete` (remove the
`account.hiddenThreads` moves, collect session ids and call
`deleteOpencodeSessionBestEffort` after the successful save), keep or remove
`forgetOpencodeSessionCaches` accordingly, revert the confirmation wording in
`opencode_vscode/family-portal/app.js` and the tests/`DOCS.md` passages, then
delete this record and its line in `docs/adr/README.md`. Existing
`account.hiddenThreads` entries would need a separate migration/adoption
decision; no automatic un-hiding is done here.
