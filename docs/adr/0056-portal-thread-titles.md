# ADR-0056 — Family portal: discussion titles from OpenCode and manual rename

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.1
- Supersedes: — · Superseded by: —

## Context

ADR-0054 gave the portal persisted threads whose title was derived from the
first message (control characters replaced by spaces, whitespace collapsed,
60 characters maximum, ellipsis included, `family-portal.mjs:57-58,192-201,2667-2669`). The OpenCode server
keeps its own agent-generated `title` for each session, exposed by
`GET /api/session/<id>`, which better summarises a whole conversation. The
portal may read it only server-side, through the existing `opencodeSessionId`
mapping: ADR-0050/0054 forbid relaying the OpenCode API and never expose an
OpenCode session id to the browser.

Two constraints shape the change. First, listing threads or loading `/app`
must not become slow or hang when OpenCode is slow or unreachable: there can be
up to 20 threads per account and a synchronous title fetch per thread would
chain up to 20 network timeouts before rendering. Second, a member needs to
choose a lasting title for a thread (a school subject, a project name) that the
OpenCode title must not overwrite on the next refresh.

## Decision

### Reading and cleaning the OpenCode title

`fetchOpencodeTitle(sessionId, timeoutMs)` calls
`GET /api/session/<id>` with the existing Basic auth and
`Accept: application/json` headers, capped by
`min(opencodeRequestTimeoutMs, 3000, remaining budget)`, and returns `{ok,title}`
(`family-portal.mjs:2448-2465`). `extractOpencodeTitle` accepts the field under
`title`, `data.title`, `data.info.title`, `info.title` or `session.title` and
cleans it through `cleanThreadTitle` (control characters replaced by spaces,
whitespace collapsed, empty fallback, 60 characters maximum, ellipsis
included, `543-557,203-212`). The stored thread keeps `title`; `serializeThread` still
exposes only `id`, `title`, `createdAt`, `lastAt`, `busy` (`2344-2351`), so no
OpenCode id is exposed by any route or HTML page.

`syncThreadTitle` does nothing when `titleManual === true`, when the thread has
no `opencodeSessionId`, when OpenCode fails or returns no title, or when the
thread is no longer in the account; otherwise it updates `thread.title`,
`updatedAt`, the legacy mirror and saves `accounts.json` (`2467-2486`). Errors
are swallowed: the previous title (derived or stored) stays as fallback.

### When titles are refreshed

- After each completed turn: `runPromptTask` awaits `syncThreadTitle` once the
  OpenCode wait and message fetch succeeded, inside a `try/catch` that never
  turns a title failure into a turn failure (`2602-2635`, call at `2627`).
- On load and list: `GET /app` (`handleAppGet`, `3161-3196`) and
  `GET /api/me/threads` (`handleMeThreadsList`, `3319-3336`) call
  `syncMissingThreadTitles` for non-manual threads whose title is empty,
  `Nouvelle discussion` or the migrated `Discussion`
  (`threadNeedsTitleSync`, `2488-2496`). Existing threads without
  `titleManual` are eligible: the migrated title and the default title are
  picked up immediately, and a legacy derived title is replaced after the
  thread's next completed turn.
- First-message fallback is unchanged: `startPromptInThread` derives a title
  from the first user message only when the thread is not manual and still has
  the default title (`2650-2669`).

### Bounded sync and per-thread backoff

`syncMissingThreadTitles` has a short budget per request: at most
`TITLE_SYNC_MAX_CALLS = 2` OpenCode title calls and
`TITLE_SYNC_BUDGET_MS = 800 ms` in total (`66-68,2511-2545`). Each call gets the
remaining budget as its timeout (`2520,2534`). A failed or empty fetch is
remembered per thread for `TITLE_SYNC_FAILURE_TTL_MS = 60 s` under the key
`username:thread.id` in `titleSyncFailures` (`2522-2544`); `pruneTitleSyncFailures`
removes expired entries on every call (`2498-2509`) so the map does not grow
indefinitely. The backoff is strictly per thread: an error on one thread does
not prevent another thread of the same account or another account from
syncing (no global error timer). A manual title is not affected.
`GET /app` and `GET /api/me/threads` therefore answer in bounded
time even when OpenCode accepts connections and never responds.

### Manual rename

Add `POST /api/me/threads/<id>/rename` (`family-portal.mjs:3451-3491`, routing
`4248-4260`): authenticated, `Origin` and CSRF checked, thread lookup restricted
to the authenticated account (`404` otherwise). The JSON body carries `title`;
`normalizeManualThreadTitle` converts non-strings to invalid, replaces control
characters with spaces, collapses whitespace, trims, and requires 1–60
characters (`214-223`); an invalid or empty title returns `400` with a clear
message (`3465-3472`). On success it stores `title`, sets `titleManual: true`,
saves `accounts.json`, logs `thread_rename` without the title, and returns
`{ok:true,thread}` with the serialized thread (`3473-3490`).
`normalizeAccountThreads` preserves `titleManual: true` on reload (`2313`), and
every later OpenCode sync skips the thread (`2468-2475,2489-2491`).

### UI and admin views

The thread list renders a « Renommer » button per thread
(`family-portal/app.js:366-374`); a simple `window.prompt` proposes the current
title, the client posts it with the CSRF token, updates the displayed title and
refreshes the list, showing errors in `#threads-error` (`app.js:563-596`). No
HTML is built with `innerHTML`: thread names, titles and errors go through
`textContent`/`escapeHtml`. Admin pages (`/admin/sessions`,
`/admin/sessions/<compte>`, `/admin/sessions/<compte>/<fil>`) keep displaying
the stored titles, read-only, with no rename control
(`family-portal.mjs:967-1056,3873-3965`).

## Consequences

- Threads follow the OpenCode agent-generated title after a completed turn,
  and the default/migrated titles are filled at load/list without extra polls.
- A member can force a lasting title; OpenCode never overwrites it afterwards.
- Loading `/app` or listing threads costs at most 2 title calls and 800 ms of
  title work per request; a per-thread failure is not retried for 60 s, and an
  error on one thread does not block other threads or accounts.
- Existing installations need no migration: `titleManual` is optional (absent
  means not manual) and old threads without it can pick up the OpenCode title;
  the first-message derivation remains the fallback when OpenCode returns
  nothing or fails.
- Cost: up to two extra HTTP calls to the loopback OpenCode service per list
  or `/app` load while some threads still need a title; `auth.log` gains
  `thread_rename` events (no title, no OpenCode id).
- Limit accepted: a legacy thread whose derived title is neither empty, default
  nor `Discussion` is not refreshed on list, only after its next completed
  turn, to keep list calls bounded; a thread with `titleManual: true` never
  receives the OpenCode title again unless the flag is removed from
  `accounts.json` by hand.

## Rejected alternatives

- **Let the browser call `GET /api/session/<id>`**: would relay the OpenCode API
  and leak OpenCode session ids, forbidden by ADR-0050/0054.
- **Sync every thread on every list or poll**: up to 20 network calls per
  request; the 2-call / 800 ms budget bounds latency.
- **Global failure backoff for all accounts**: one bad thread or account would
  freeze title sync everywhere for 60 s; per-thread keys keep isolation.
- **Overwrite manual titles on the next OpenCode refresh**: loses the member's
  explicit choice; `titleManual: true` makes the manual title sticky.
- **Put the manual rename only in the browser**: lost on another device and
  not visible to admin pages; storing `titleManual` in `accounts.json` makes it
  persistent and shared.
- **Rename from the admin pages**: admin views stay read-only on conversations
  (ADR-0054).

## Rollback

Restore `opencode_vscode/family-portal.mjs`, `family-portal/app.js`,
`family-portal/app.css` and `scripts/test-family-portal.mjs`. Existing
`accounts.json` entries may keep `title` and `titleManual`: the previous
portal's `normalizeAccountThreads` ignores `titleManual` and keeps the stored
title as its starting title, so no data migration is needed (manual rename is
lost on later edits). Remove this record and its line in `docs/adr/README.md`;
if 0.13.1 is not published, delete its CHANGELOG section and downgrade the
versions as stated in ADR-0048.
