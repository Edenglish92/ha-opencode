# ADR-0087 — Family portal: multiple thread selection and batch deletion

- Status: accepted
- Date: 2026-12-24
- Release: 0.21.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0054

## Context

ADR-0054 gave each family account a persisted list of discussion threads,
capped at **20 threads** (`MAX_THREADS_PER_ACCOUNT = 20`,
`opencode_vscode/family-portal.mjs:77`), and only one deletion path:
`DELETE /api/me/threads/<id>` (`handleMeThreadDelete`,
`opencode_vscode/family-portal.mjs:5224-5255`, routed at `:6000-6011`), one
confirmation and one round trip per thread. Reaching the cap therefore meant
repeating the single deletion many times from the « Mes discussions »
sidebar. The member gallery already had a proven motif for this problem
(ADR-0069): a persistent checkbox on every item, a selection bar with a
counter and a batch delete button, a shared confirmation modal with focus
trap/`inert`/Escape/backdrop/focus restoration, and a bounded JSON batch route
(`POST /api/me/files/delete`, `handleMeFilesDelete`,
`opencode_vscode/family-portal.mjs:3275-3302`, `validateDeleteNames`,
`:3189-3211`). The portal still keeps its rules: CSP `script-src 'self'`, DOM
/ `textContent` only (no `innerHTML`, no inline script), Origin and CSRF checks
on every state-changing POST, account isolation, one active turn per account
(`409` while a thread is busy), and one live region per announcement.

## Decision

### Server: bounded batch route

- **`POST /api/me/threads/delete`** is routed exactly before the
  `/api/me/threads/` prefix (`opencode_vscode/family-portal.mjs:5923-5930`);
  any other method returns `405` so the batch path never resolves as a thread
  id. `handleMeThreadsDelete` (`:5257-5320`) requires an authenticated member
  (`requireAuthApi`, `401`), reads a JSON body bounded by `MAX_API_BYTES`
  (64 KiB, `:66`) and checks Origin/CSRF (`guardOriginAndCsrfJson`, `403`).
- The body is `{ids: string[]}` validated by `validateThreadDeleteIds`
  (`:3213-3235`): 1 to `MAX_THREADS_PER_ACCOUNT` (`:77`) entries, each a
  string matching `THREAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/` (`:81`) and unique;
  any invalid shape, type, count or duplicate returns `400` before any
  deletion and logs `thread_delete` with `result: 'error'` (`:5265-5269`). The
  batch fails closed like the gallery route.
- Each id is resolved inside the authenticated account only through
  `findThreadById` (`:3386-3390`, same helper as the single route): a foreign
  or unknown id is reported in `errors` as
  `{id, error: 'Discussion introuvable.'}` (`:5275-5278`) and nothing outside
  the account can be touched. A thread whose turn is active
  (`isThreadBusy`, `:3539-3542`) is reported per entry with the single route's
  rule (`409` there, `:5239-5245`; here
  `{id, error: 'Une réponse est déjà en cours dans cette discussion.'}`,
  `:5280-5286`). An idle thread's OpenCode session id is collected in
  `sessionIds` (`:5273,5287-5289`) and the id in `deleted` (`:5290`). After the
  loop, when at least one thread was deleted, the account's `threads` is
  replaced by the filtered list, `updatedAt`/the mirror are updated and
  `saveAccounts()` runs **once** (`:5292-5303`); if that save throws, the
  previous `threads` array, `updatedAt` and mirror are restored in the `catch`
  (`:5304-5309`) and the error is rethrown before any runtime drop or session
  deletion. Only after a successful save are the deleted runtimes dropped
  (`dropThreadRuntime`, `:3521-3525`, at `:5310`) and each collected session
  deleted best effort (`deleteOpencodeSessionBestEffort`, `:3590-3601`, at
  `:5311`), so a failed save leaves the API, the memory state and
  `accounts.json` listing the thread and deletes no OpenCode session. One
  `thread_delete` record is logged
  per request (`ok` when `errors` is empty, `error` otherwise, `:5313-5318`;
  no thread id or OpenCode session id is logged) and the response is
  `200 {ok: true, deleted: [ids], errors: [{id, error}]}` (`:5319`), matching
  the `{deleted, errors}` shape of `POST /api/me/files/delete`.
- The single route `DELETE /api/me/threads/<id>` is unchanged
  (`handleMeThreadDelete`, `:5224-5255`; routing `:6000-6011`): same `404`,
  `409` busy, `saveAccounts()`, best-effort session deletion and `logAuth`.

### Member markup: checkboxes and selection bar

- `renderThreadsListHtml` (`opencode_vscode/family-portal.mjs:1415-1436`)
  prepends to each `li.thread-item` a
  `<label class="thread-select-label" title="Sélectionner <titre>">` wrapping
  `<input type="checkbox" class="thread-select" data-thread-id="…"
  aria-label="Sélectionner <titre>">` (`:1424`), next to the existing
  `.thread-open`, `.thread-actions`, rename and delete controls; the title and
  id go through `escapeHtml` as before.
- `renderAppPage` (`:1438-1534`) inserts `#threads-selection` in
  `#threads-panel` between `#threads-error` and `#threads-list` (`:1474-1479`):
  `button#threads-select-all` (« Tout sélectionner »),
  `span#threads-selected-count.selection-count[aria-live="polite"]`
  (« 0 sélectionné »), `button#threads-delete-selected.danger[disabled]`
  (« Supprimer la sélection ») and
  `span#threads-action-status.status[role="status"]`; `#threads-error`
  (`role="alert"`) stays the single error channel, as in the gallery.

### Client: selection, confirmation and request

- `initChat` holds `selectedThreads = new Set()` (`app.js:1859`). `renderThreads`
  (`app.js:2835-2922`) rebuilds the list and renders every checkbox from that
  `Set` (checked, `disabled = Boolean(thread.busy)` at `:2862`, same rule as
  the `.thread-delete` button), so the selection survives polling and
  re-renders; `updateThreadSelectionUI` (`:2055-2091`) purges ids that
  disappeared or became busy, syncs the boxes, sets the counter
  `n sélectionné(s)`, disables the delete button at zero or while a request
  is in flight, and toggles the select-all label between « Tout sélectionner »
  and « Tout désélectionner » when every selectable (non-busy) thread is
  selected. The select-all button and delete button listeners are at
  `:3424-3446`; select-all only affects non-busy threads.
- Clicking « Supprimer la sélection » calls `deleteSelectedThreads`
  (`app.js:2125-2229`). It builds the comma-separated title list (first five,
  then `…`) with `threadDeleteDialogMessage` (`:2093-2105`); the modal title
  (`#confirm-title`, referenced by `aria-labelledby`) is set from the count by
  `threadDeleteConfirmTitle` (`:2107-2109`): « Supprimer N discussions ? » for
  N > 1, « Supprimer cette discussion ? » otherwise. It confirms through the
  existing `#confirm-dialog` modal via `askConfirm`
  (`:3307-3329`, focus on `#confirm-cancel` at `:3322`), with the `inert`
  background and `body.modal-open` lock in `syncOverlayInert`
  (`:1911-1918`; `setInert` `:1905-1909`), `trapConfirmFocus` for Tab
  (`:3331-3334`), confirm/cancel/backdrop clicks (`:3499-3516`), Tab/Escape
  handling (`:3518-3531`) and focus restoration in `settleConfirm`
  (`:3289-3305`). Confirmation posts JSON `{ids}` to
  `POST /api/me/threads/delete` with `X-CSRF-Token`, `Content-Type:
  application/json`, `Accept: application/json` and
  `credentials: 'same-origin'` (`:2149-2158`); `401` redirects to `/login` via
  `requestJson`, and `400`/`403`/`405`/network errors are written to
  `#threads-error` (`role="alert"`) (`:2217-2223`).
- On `200 {deleted, errors}` (`:2159-2215`) the deleted ids leave `threads`
  and `selectedThreads`, `#threads-action-status` selects
  `N discussion(s) supprimée(s).` plus `X erreur(s).` when `errors` is
  non-empty, and per-entry errors (labelled by the thread title) are written
  in `#threads-error` after the refresh (the refresh clears it first). If the
  active thread was deleted, the client clears `selectedThreadId`, resets the
  view and calls `setLocationThread('')` before `refreshThreads`, so no dead
  `#thread=` remains: the next surviving thread is selected, or the existing
  empty state is rendered. Focus moves to `#threads-select-all` when it is
  enabled, else `#new-thread` (`focusThreadsAfterDelete`, `:2111-2123`).
- Styles live in `opencode_vscode/family-portal/app.css:667-699`
  (`.threads-selection` flex-wrap, `.threads-selection button`,
  `.thread-select-label`, `.thread-select`, `.thread-select:disabled`); the
  mobile block keeps 44 px targets for `.thread-select-label` and
  `.threads-selection button` (`:2450-2451,2469,2495`). No external resource,
  no inline script, no `innerHTML`.

### Tests

`scripts/test-family-portal.mjs` adds four hermetic tests at the end of the
file (`:13035-14110`): an HTTP route test (`:13053-13224`) covering `401`,
`403` (CSRF and Origin), `400` for each invalid body (empty, >20, duplicate,
wrong type, invalid id, outer non-object), `405` for GET/PUT/PATCH/DELETE,
per-entry errors for busy/unknown, best-effort OpenCode session deletion,
account isolation (Tom untouched), `accounts.json` persistence, the unchanged
single route, the 20-entry bound and the `thread_delete` journal without
session ids; a markup/static test (`:13226-13323`) checking the server-rendered
cases, bar, escaped aria-labels, `role="alert"`/`aria-live`, the client route
string, CSS and 44 px targets; a `vm` `initChat` test (`:13727-14025`, fixture
`:13325-13718`, `vmChatSource` `:13719-13726`) covering selection survival
across re-render, disabled busy case, select-all toggle, confirmation
message/count-aware title/focus/inert/Escape/backdrop, request headers/body,
`{deleted, errors}`, per-entry alert, active-thread deletion and URL, empty
state, focus fallback and `401` redirect; and a failed-save test
(`:14027-14110`) asserting that when `saveAccounts()` fails the thread stays
listed by `GET /api/me/threads` and `/api/me/threads/<id>/state` with its
mapping and mirror intact, `accounts.json` is unchanged and no OpenCode
`DELETE` is sent, then retrying the batch succeeds and deletes the session.

## Consequences

- A member can remove several discussions in one confirmed action from
  « Mes discussions », within the same 20-thread cap, while every rule of the
  single deletion stays in force per entry: account scoping, `400` fail-closed
  validation, busy threads refused with the same message per entry, and the
  OpenCode session removed best effort.
- The server still persists once per batch and never touches files in the
  account directory; deleting all threads leaves the same empty sidebar state
  as before.
- The existing `#confirm-dialog` modal and `#threads-error` alert are reused,
  so the accessibility behaviour (focus Annuler first, Tab trap, `inert`
  background, Escape/backdrop, focus restoration, 44 px mobile targets) is the
  one already tested for the portal.
- Cost: one validator, one batch handler and route, one checkbox per rendered
  thread item, one selection bar, ~40 lines of CSS and the client selection
  helpers. The single route and its tests are untouched.

### Assumed limitations

- There is no real browser or screen reader in the suite: the batch behaviour
  is checked by HTTP integration and a Node `vm` with a minimal DOM, not by an
  end-to-end browser test.
- A busy thread is refused per entry; the batch is not transactional and
  already-deleted threads stay deleted when another entry fails.
- Selection is client-side and in memory; a page reload clears it. It is
  bounded by the server's 20-thread cap, so a valid batch can never contain
  more than 20 ids.
- The selection bar selects only non-busy threads currently listed, and the
  server still refuses a busy id if another client started a turn in the
  meantime.

## Alternatives rejected

- **Looping `DELETE /api/me/threads/<id>` from the client** — one request per
  thread, no single bounded validation, partial failures only visible as
  scattered toasts; a single batch route gives one `400` fail-closed check,
  one `saveAccounts()` and one per-entry result shape aligned with ADR-0069.
- **A selection mode toggled by a button (hide checkboxes until active)** —
  the gallery already shows persistent checkboxes; hiding them adds a mode
  and an extra click, and would differ from the motif members know.
- **Delete-all without confirmation, or reusing `window.confirm`** — the
  destructive action must stay behind the explicit shared modal (focus trap,
  `inert`, Escape/backdrop, focus restoration); the portal forbids
  `window.confirm` and inline scripts.
- **Accept duplicates or silently ignore invalid ids** — fail closed with
  `400` before deleting anything, as the file routes do; deduplicating would
  hide a client bug.
- **Save `accounts.json` per deleted thread** — one write per thread costs I/O
  and can leave a half-applied batch on disk on failure; the loop mutates in
  memory and writes once, only if something was deleted.
- **Deleting the thread's files or attachments** — thread deletion never
  touches the account directory (ADR-0054/ADR-0069); only the explicit
  gallery/admin file routes can remove files.

## Rollback

Restore `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css` and
`scripts/test-family-portal.mjs` to the previous release; remove this record
and its row in `docs/adr/README.md`; restore the root `CHANGELOG.md` and its
three copies, the four version fields and the updated documentation section
of `opencode_vscode_famille/DOCS.md`. No persisted schema changes:
`accounts.json` keeps the same `threads` list and the selection state lives
only in the browser.
