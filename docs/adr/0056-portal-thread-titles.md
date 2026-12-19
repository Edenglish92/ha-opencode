# ADR-0056 — Family portal: discussion titles from OpenCode and manual rename

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.1
- Supersedes: — · Superseded by: —

## Context

ADR-0054 gave the portal persisted threads whose title was derived from the
first message (control characters replaced by spaces, whitespace collapsed,
60 characters maximum, ellipsis included, `family-portal.mjs:62-63,197-206,3023-3025`). The OpenCode server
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
(`family-portal.mjs:2769-2786`). `extractOpencodeTitle` accepts the field under
`title`, `data.title`, `data.info.title`, `info.title` or `session.title` and
cleans it through `cleanThreadTitle` (control characters replaced by spaces,
whitespace collapsed, empty fallback, 60 characters maximum, ellipsis
included, `607-621,208-217`). The stored thread keeps `title`; `serializeThread` still
exposes only `id`, `title`, `createdAt`, `lastAt`, `busy` (`2426-2434`), so no
OpenCode id is exposed by any route or HTML page.

`syncThreadTitle` does nothing when `titleManual === true`, when the thread has
no `opencodeSessionId`, when OpenCode fails or returns no title, or when the
thread is no longer in the account; otherwise it updates `thread.title`,
`updatedAt`, the legacy mirror and saves `accounts.json` (`2788-2807`). Errors
are swallowed: the previous title (derived or stored) stays as fallback.

### When titles are refreshed

- After each completed turn: `runPromptTask` awaits `syncThreadTitle` once the
  OpenCode wait and message fetch succeeded, inside a `try/catch` that never
  turns a title failure into a turn failure (`2923-2993`, call at `2956`).
- On load and list: `GET /app` (`handleAppGet`, `3524-3561`) and
  `GET /api/me/threads` (`handleMeThreadsList`, `3690-3706`) call
  `syncMissingThreadTitles` for non-manual threads whose title is empty,
  `Nouvelle discussion` or the migrated `Discussion`
  (`threadNeedsTitleSync`, `2809-2817`). Existing threads without
  `titleManual` are eligible: the migrated title and the default title are
  picked up immediately, and a legacy derived title is replaced after the
  thread's next completed turn.
- First-message fallback is unchanged: `startPromptInThread` derives a title
  from the first user message only when the thread is not manual and still has
  the default title (`3023-3025`).

### Bounded sync and per-thread backoff

`syncMissingThreadTitles` has a short budget per request: at most
`TITLE_SYNC_MAX_CALLS = 2` OpenCode title calls and
`TITLE_SYNC_BUDGET_MS = 800 ms` in total (`71-73,2832-2867`). Each call gets the
remaining budget as its timeout (`2832-2867`). A failed or empty fetch is
remembered per thread for `TITLE_SYNC_FAILURE_TTL_MS = 60 s` under the key
`username:thread.id` in `titleSyncFailures` (`2850-2867`); `pruneTitleSyncFailures`
removes expired entries on every call (`2819-2830`) so the map does not grow
indefinitely. The backoff is strictly per thread: an error on one thread does
not prevent another thread of the same account or another account from
syncing (no global error timer). A manual title is not affected.
`GET /app` and `GET /api/me/threads` therefore answer in bounded
time even when OpenCode accepts connections and never responds.

### Manual rename

Add `POST /api/me/threads/<id>/rename` (`family-portal.mjs:3825-3865`, routing
`4628-4639`): authenticated, `Origin` and CSRF checked, thread lookup restricted
to the authenticated account (`404` otherwise). The JSON body carries `title`;
`normalizeManualThreadTitle` converts non-strings to invalid, replaces control
characters with spaces, collapses whitespace, trims, and requires 1–60
characters (`219-228`); an invalid or empty title returns `400` with a clear
message (`3839-3846`). On success it stores `title`, sets `titleManual: true`,
saves `accounts.json`, logs `thread_rename` without the title, and returns
`{ok:true,thread}` with the serialized thread (`3847-3864`).
`normalizeAccountThreads` preserves `titleManual: true` on reload (`2395`), and
every later OpenCode sync skips the thread (`2789-2796`).

### UI and admin views

The thread list renders a « Renommer » button per thread
(`family-portal/app.js:367-375`); a simple `window.prompt` proposes the current
title, the client posts it with the CSRF token, updates the displayed title and
refreshes the list, showing errors in `#threads-error` (`app.js:570-603`). No
HTML is built with `innerHTML`: thread names, titles and errors go through
`textContent`/`escapeHtml`. Admin pages (`/admin/sessions`,
`/admin/sessions/<compte>`, `/admin/sessions/<compte>/<fil>`) keep displaying
the stored titles, read-only, with no rename control
(`family-portal.mjs:1039-1128,4249-4286`).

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
