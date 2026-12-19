# ADR-0054 — Family portal: several discussion threads per account

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.0
- Supersedes: — · Superseded by: —

## Context

ADR-0050 gave each family account one OpenCode session, mapped in
`accounts.json` by `opencodeSessionId`, with one prompt in flight per account.
One conversation per person meant a new request mixed with all earlier ones, and
there was no way to start a clean subject without erasing the old one. The
agent works in `/data/atelier/<compte>` with a single request file
`.atelier-request.json` consumed by the creation wrapper
(`opencode_vscode/atelier-create.sh:44-48,376-458`; ADR-0049/0053): two
concurrent prompts for the same account would race on that file and on the
shared workspace. The portal must keep its rules: no OpenCode API relay, an
imposed agent and directory, per-account isolation, CSRF/origin checks and
read-only admin views.

## Decision

### Threads persisted per account

`accounts.json` gains a `threads` array per account; each thread stores an
opaque `id`, its `opencodeSessionId`, `title`, `createdAt` and `lastAt`
(`opencode_vscode/family-portal.mjs:56-60,1244-1257,1922-1936`). The portal
creates the OpenCode session with the imposed agent `atelier` and directory
`/data/atelier/<compte>`. `POST /api/me/threads` creates that session
immediately and stores the mapping (a failure returns `502`);
`ensureThreadSession` creates it lazily only when a thread has no mapping — the
default thread made by the legacy `POST /api/me/messages` on an account with no
session, or a mapping cleared after a failure or admin reset — and a `404`
recreates it once (`family-portal.mjs:55,1894-1904,2052-2063,2076-2092,2132-2164,2910-2939`).
After load, an account with no existing `opencodeSessionId` and no thread keeps
`threads: []`; an account that already has threads without a session mapping
keeps those threads (`opencodeSessionId` normalized to `null` when missing or
cleared by `clearThreadSessionMapping` or an admin session reset)
(`family-portal.mjs:1944-2004,2065-2074,3217-3225`). `normalizeAccountThreads`
migrates to a first thread titled `Discussion` (`MIGRATED_THREAD_TITLE`) only
when the normalized thread list is empty and a non-empty `opencodeSessionId`
exists: that session is reused with the account's `createdAt`/`updatedAt`, and
the account-level `opencodeSessionId` is kept as a mirror of the latest thread
(`family-portal.mjs:59,1938-2006,1272`). Reloading the same file is idempotent:
no duplicate thread and the same id are kept.

Thread ids are generated server-side with 12 random bytes in base64url
(`THREAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/`), never derived from the OpenCode
session id (`family-portal.mjs:60,1906-1920`). Serialized threads expose only
`id`, `title`, `createdAt`, `lastAt` and `busy`
(`family-portal.mjs:2008-2016`); no route and no `auth.log` entry exposes an
OpenCode session id. The title starts as `Nouvelle discussion` and is derived
from the first message (control characters stripped, 60 characters maximum plus
an ellipsis) (`family-portal.mjs:57-58,163-172,2226-2228`).

An account holds at most 20 threads (`MAX_THREADS_PER_ACCOUNT = 20`); creating
one beyond the limit returns `409` with an explicit message, before and after
the OpenCode session creation, deleting the fresh session in the race case
(`family-portal.mjs:56,2894-2941`).

### Member routes and legacy routes

The member API adds (all authenticated, CSRF/origin checked, scoped to the
authenticated account):

- `GET /api/me/threads` — list, newest activity first, with `busy` and account
  `busy` (`family-portal.mjs:2877-2892`);
- `POST /api/me/threads` — create, `201`, or `409` at the cap
  (`family-portal.mjs:2894-2941`);
- `GET /api/me/threads/<id>/state` — thread state, `busy`, `accountBusy`,
  messages, last error; `404` for an unknown or foreign id
  (`family-portal.mjs:1932-1936,2943-2965`);
- `POST /api/me/threads/<id>/messages` — send, `202` accepted, `409` when busy
  (`family-portal.mjs:2967-3006`);
- `DELETE /api/me/threads/<id>` — delete, `409` while that thread's turn is
  active (`family-portal.mjs:3008-3039`).

Routing is at `family-portal.mjs:3602-3659`. The former routes
`/api/me/state`, `/api/me/messages` and `/api/me/new-session` are kept on the
current (latest-activity) thread (`family-portal.mjs:2756-2875`), so older
clients keep working; `/app?thread=<id>` opens a given thread
(`family-portal.mjs:2720-2754`).

### One active turn per account

The account runtime holds a single `busyThreadId` (`family-portal.mjs:2018-2050`).
`startPromptInThread` refuses to start a second turn while one is running;
`POST .../messages` returns `409` — « L'agent travaille encore. » for the busy
thread, « Une réponse est déjà en cours dans une autre discussion. » for another
one (`family-portal.mjs:2209-2260,2980-3005`). This serializes prompts because
the wrapper has one `.atelier-request.json` per account directory and one
shared workspace. Creating, listing or deleting another idle thread remains
allowed during a turn. A failed turn clears the busy flag, clears the thread's
session mapping and deletes the OpenCode session best effort
(`family-portal.mjs:2166-2207`). Deleting the busy thread is refused with `409`
(`family-portal.mjs:3023-3029`).

### Admin views and account actions

The administrator sees every account's threads:

- `/admin` shows the thread count per account and links to the account's
  discussions (`family-portal.mjs:722-793`);
- `/admin/sessions` lists every account's threads with title, creation and last
  activity, linked to the detail page (`family-portal.mjs:795-826`);
- `/admin/sessions/<compte>` lists that account's threads
  (`family-portal.mjs:828-856,3281-3306`);
- `/admin/sessions/<compte>/<fil>` is a read-only view of the thread's
  OpenCode messages (up to 100), `404` if the account, thread id or thread is
  unknown, and logs `admin_view_thread` without ids
  (`family-portal.mjs:858-884,3308-3362`).

Routes are at `family-portal.mjs:3683-3730`; admin pages require the admin role
(303 redirect to login, 403 for a member), as before
(`family-portal.mjs:2272-2301`). Disabling an account during an active turn is
refused with `409` and leaves it active; once the turn ends, disable deletes
every thread's OpenCode session mapping and the session endpoint, invalidates
sessions and clears the in-memory thread states
(`family-portal.mjs:3150-3194`). The admin `new-session` action also refuses
while a turn is active and otherwise clears every thread's session mapping
(`family-portal.mjs:3203-3231`).

### Member UI

`/app` shows a « Mes discussions » panel listing the account's threads with
title and last activity, a « Nouvelle discussion » button, selection of a
thread (also via `#thread=<id>`), and a delete button disabled while that
thread is busy (`family-portal.mjs:547-611`, `family-portal/app.js:246-296`).
Polling targets the selected thread's state; a `409`/busy status disables the
composer and displays the account-busy message; a thread selected after
creation is opened directly and deletion asks for confirmation
(`family-portal/app.js:311-360,366-502,504-542`). No HTML is built with
`innerHTML`: the list is rendered with DOM nodes and `textContent`.

## Consequences

- Each account keeps personal, persisted discussions; parents read every
  thread (and thread list per account) from `/admin/sessions*`.
- Existing installations migrate without losing the current OpenCode session;
  the legacy routes still operate on the latest thread, and the mirrored
  `opencodeSessionId` lets an older portal read the same latest session if
  rolled back.
- A member cannot open, send to, delete or learn the existence of another
  account's thread: lookup is restricted to the authenticated account
  (`family-portal.mjs:1932-1936,2946-2949,2973-2977,3017-3021`).
- Cost: up to 20 OpenCode sessions per account; one active turn per account
  (no parallel generation), and the admin view fetches messages from the
  thread's OpenCode session on demand.
- `auth.log` gains `thread_create`, `thread_delete` and `admin_view_thread`
  events, still without message bodies, thread ids or OpenCode ids
  (`family-portal.mjs:1195-1215,2939,3037,3344`).

## Rejected alternatives

- **Allow parallel turns per account**: the creation wrapper reads one
  `.atelier-request.json` from the account directory and both turns would share
  the same workspace; one active turn makes the `409` explicit.
- **Keep threads in memory only**: lost on restart and absent from HA backups;
  `accounts.json` is already written atomically (`600`) on every change.
- **Use the OpenCode session id as the thread id**: leaks an upstream
  identifier and allows probing; opaque server-generated ids scoped per account
  keep isolation.
- **One portal account per thread**: multiplies logins, TOTP enrolments and
  accounts for a family member; the account stays the person.
- **Delete only the portal record without deleting the OpenCode session**:
  leaves orphan sessions; deletion removes the record and best-effort deletes
  the OpenCode session (`family-portal.mjs:3030-3036`).
- **Let the admin write or delete member threads**: admin access stays
  read-only on conversations; ongoing account actions are the existing admin
  actions.
- **Allow deleting a thread during its active turn**: the turn would write
  into a deleted mapping; `409` keeps the running turn intact.

## Rollback

Restore the previous `family-portal.mjs`, `family-portal/app.js` and
`family-portal/app.css`, plus `scripts/test-family-portal.mjs` and the
`DOCS.md`/README sections. `accounts.json` can keep its `threads` array: the
previous portal ignores it and uses the mirrored `opencodeSessionId` of the
latest thread as the single account session; extra threads' OpenCode sessions
can be removed first with `DELETE /api/me/threads/<id>`. Remove this record and
its line in `docs/adr/README.md`; if 0.13.0 is not published, delete its
CHANGELOG section and downgrade the versions as stated in ADR-0048.
