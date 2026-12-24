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
- `handleMeThreadDelete` (`:5298-5355`): saves the previous
  `threads` / `hiddenThreads` / `updatedAt` / mirror (`:5320-5325`), filters
  the thread out of the visible list (`:5326-5328`), pushes the same object
  into `account.hiddenThreads` with `hiddenAt` (`:5329-5334`), calls
  `syncLegacyMirror` (`:5335`) and saves once (`:5336-5337`); on save failure
  it restores the previous in-memory state (`threads`, `hiddenThreads`
  including its absence, `hiddenAt`, `updatedAt`, mirror, `:5338-5346`) and
  rethrows, so the route answers `500` with no persisted mutation; after
  success it drops the thread runtime (`dropThreadRuntime`, `:5351`) and
  forgets the local caches (`forgetOpencodeSessionCaches`, `:5352`), logs
  `thread_delete` and answers `200 {ok:true}` (`:5353-5354`);
- `handleMeThreadsDelete` (`:5357-5435`): same model for the batch —
  `removedThreads` (`:5395-5397`), visible list filtered (`:5398-5400`),
  objects moved into `account.hiddenThreads` with `hiddenAt` (`:5401-5407`),
  single `saveAccounts()` (`:5410-5411`) with the same full rollback
  (`:5412-5420`), then `dropThreadRuntime` (`:5421`) and
  `forgetOpencodeSessionCaches` for each hidden thread (`:5424-5426`),
  `logAuth('thread_delete')` (`:5428-5433`) and
  `200 {ok:true, deleted, errors}` (`:5434`); per-entry unknown/busy errors
  are unchanged (`:5375-5386`);
- **no `DELETE /api/session/…`** is emitted by either route, and
  `deleteOpencodeSessionBestEffort` is not called; a new local helper
  `forgetOpencodeSessionCaches` (`:3611-3616`) deletes only `activityCache`,
  `activityInFlight` and `draftAccumulators` for the session, and
  `deleteOpencodeSessionBestEffort` (`:3618-3627`) now reuses it for its
  remaining, unchanged callers:
  - `:3854` hydration `404`/`sessionGone` (session disappeared);
  - `:4106` and `:4111` prompt `404`/`sessionGone` (recreation, then failure);
  - `:4194` `runPromptTask` `gone` cleanup;
  - `:4945` account `new-session` replacing the former session;
  - `:5002` new-thread creation above the 20-thread cap;
  - via `clearAccountThreadSessions` (`:3632-3647`), which walks **both**
    `account.threads` and `account.hiddenThreads`, sets every
    `opencodeSessionId = null` and calls `deleteOpencodeSessionBestEffort`
    (`:3642`): account disable (`:5577`) and admin reset/new-session
    (`:5609`).

Visibility: `findThreadById` (`:3386-3390`), `latestThreadFor`
(`:3376-3384`) and `sortedThreadsFor` only read `account.threads`. A hidden
thread therefore appears neither in « Mes discussions », `GET /api/me/threads`
nor the admin thread count (visible threads only), and its state, rename,
message, attachment and delete routes answer `404` as for an unknown id. A
hidden thread no longer counts toward `MAX_THREADS_PER_ACCOUNT = 20`
(`:77`, checked on `account.threads` at `:4986,5001`): hiding it frees a
visible slot while its object and session stay in `account.hiddenThreads`.
`syncLegacyMirror` (`:3392-3396`) mirrors only the latest visible thread's
session (or `null`), so no hidden session id is exposed through the legacy
field. No file or directory of the account is touched; account disable and
new-session admin actions keep their existing cleanup paths, now extended to
hidden threads through `clearAccountThreadSessions` (`:3632-3647`, called at
`:5577,5609`).

UI text (`opencode_vscode/family-portal/app.js`): the thread deletion
confirmation no longer says « Cette action est définitive. » but
« Elle n'apparaîtra plus dans vos discussions. » for the single delete
(`deleteThread`) and the batch header (`threadDeleteDialogMessage`,
`:2097-2109`); the message is followed by the first five titles as before.

Tests (`scripts/test-family-portal.mjs`, 0.22.0 tests at
`:14574-14648` and `:14650-14724` plus adapted deletion tests): the single and batch routes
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
