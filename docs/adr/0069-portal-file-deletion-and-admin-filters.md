# ADR-0069 — Family portal: file deletion, selection and admin file filters

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.6
- Supersedes: — · Superseded by: —

## Context

The family portal could list, preview and download files, but a member had no
way to remove a produced file from their own `/data/atelier/<compte>` directory,
and the admin view `/admin/files` showed every account's files in server order
with no filter, sort or deletion action. Attachments and generated files
accumulate (uploads, decks, pages), so the gallery needed a bounded deletion
path that never leaves the account directory, a selection workflow with explicit
confirmation, and the same filter/sort controls in both views.

## Decision

### Server-side deletion routes

Two authenticated JSON routes delete files, both bounded to 100 entries per
request (`MAX_DELETE_BATCH`, `opencode_vscode/family-portal.mjs:2819`) and a
64 KiB JSON body (`MAX_API_BYTES`, `:60`), with the existing Origin and CSRF
checks (`guardOriginAndCsrfJson`).

- **`POST /api/me/files/delete`** (`handleMeFilesDelete`,
  `opencode_vscode/family-portal.mjs:2883-2910`; routed at `:5371-5378` before
  the GET `/api/me/files/` download route) requires an authenticated member
  (`requireAuthApi`). The body is `{names: string[]}`: 1 to 100 unique names,
  each validated by `isValidFileName` (`:2406-2414`: at most 120 characters, no
  leading dot, `..`, slash, backslash or control characters, extension in
  `ALLOWED_FILE_EXTS` `:128-138`). Any invalid entry, duplicate name or wrong
  shape returns `400` before any deletion (`validateDeleteNames`,
  `:2821-2843`, fail closed). Valid names are deleted only inside the connected
  account's directory; a valid name that is missing, a symlink, a directory or
  another non-regular type yields a per-entry error while the other valid names
  are still deleted; the response is `200 {ok:true, deleted:[...], errors:[{name,error}]}`.
  `logAuth` records `file_delete` (`:1990-2010`, `ok` or `error`, no content).
- **`POST /api/admin/files/delete`** (`handleAdminFilesDelete`, `:2912-2954`;
  routed at `:5246-5253` after the existing admin 401/403 gate and before the
  GET `/api/admin/files*` branch) accepts
  `{items:[{account: string, name: string}]}`: 1 to 100 entries, each account
  must exist in `accounts` (`validateAdminDeleteItems`, `:2845-2881`), each name
  passes the same `isValidFileName` check, duplicate account+name pairs are
  refused. Invalid input returns `400` without deleting anything; per-entry
  results are `200 {ok:true, deleted:[{account,name}], errors:[{account,name,error}]}`.
  `logAuth` records `admin_file_delete` with the admin actor and target account.
- **Containment**: `deleteAccountFile` (`:2540-2568`) opens the account
  directory by descriptor with `O_DIRECTORY|O_NOFOLLOW` (`openAccountDirFd`,
  `:2456-2499`), inspects the final component through
  `/proc/self/fd/<dirfd>/<name>` with `lstat` (symlink, directory and other
  non-regular types refused) and calls `unlink` on that same path, whose final
  component is not followed. No traversal outside the account directory is
  possible; only regular files are removed.
- Both routes answer `405` for any other method; the POST checks run before the
  existing GET file routes so `/api/me/files/delete` and
  `/api/admin/files/delete` are never captured as file names or account names.

### `Ma galerie` (`/app/files`) selection and deletion

`renderFilesPage` (`opencode_vscode/family-portal.mjs:1169-1242`) adds a
`.gallery-selection` bar between the Type/Sort controls and `#gallery`
(`:1199-1204`): `#gallery-select-all` ("Tout sélectionner"),
`#gallery-selected-count` (`aria-live="polite"`),
`#gallery-delete-selected.danger[disabled]` ("Supprimer la sélection") and
`#gallery-action-status` (`role="status"`), while `#gallery-error`
(`role="alert"`) stays in place. It also embeds the hidden confirmation modal
`#gallery-delete-dialog` (`.modal`, `role="dialog"`, `aria-modal="true"`,
`aria-labelledby`/`aria-describedby`, `#gallery-delete-backdrop`,
`.modal-panel`, `#gallery-delete-title`, `#gallery-delete-text`,
`#gallery-delete-cancel.ghost`, `#gallery-delete-confirm.danger`;
`:1210-1220`), outside `.bar` and before `app.js`.

`renderGallery` (`opencode_vscode/family-portal/app.js:532-650`) adds to each
card a `.file-select-label` wrapping an `input.file-select[type=checkbox]`
(`aria-label="Sélectionner <nom>"`, `data-name`) and a `.file-delete` trash
button (`aria-label`/`title` "Supprimer <nom>") after the direct `.file-download`
link, preserving `.file-name`, `.file-preview-link`, the preview and the meta
(`:575-590`, `:619-646`). `initGallery`
(`opencode_vscode/family-portal/app.js:815-1420`) keeps a `Set` of selected
names; checkboxes and "Tout sélectionner" apply only to the displayed
(filtered/sorted) files, the counter reads `n sélectionné(s)`, the select-all
box is `indeterminate` on a partial selection, the delete button is disabled at
zero, and selected cards carry `.selected` (`updateSelectionUI`,
`app.js:1154-1188`). The selection is cleared on any Type/Sort change and after
a reload (`renderCurrent`, `app.js:1232-1245`). The list reloads through
`loadFiles()` (`app.js:1247-1285`) with a `loadSeq` token dropping stale
responses.

The shared `createDeleteDialog` controller (`app.js:652-777`) shows
`Supprimer N fichier(s) ? Cette action est définitive.` plus up to five names
and `…` (`deleteDialogMessage`, `app.js:517-530`), as `textContent`; it focuses
Annuler first, traps Tab, marks the background `inert` and toggles
`body.modal-open`, closes on Annuler, Escape or the backdrop, and restores focus
only when the trigger is still attached to the DOM (`isNodeAttached`,
`app.js:504-515`). Confirmation (`app.js:1287-1365`) posts JSON `{names}` to
`POST /api/me/files/delete` with `X-CSRF-Token`, `Content-Type: application/json`
and `Accept: application/json`, `credentials: same-origin` (`app.js:1296-1305`);
`401` redirects to `/login`; an HTTP or network error closes the modal and
shows the message in `#gallery-error`. On success `{deleted, errors}` it closes
the modal, shows `N fichier(s) supprimé(s).` (+ `X erreur(s).` when `errors` is
non-empty) in `#gallery-action-status`, reloads the list and clears the
selection (`app.js:1324-1353`). If the viewer was open on a deleted file it is
closed (`app.js:1330`); after an individual deletion focus moves to the
`.file-name` of the next card at the same index, else the previous card, else
`#gallery-select-all` (`focusGalleryAfterDelete`, `app.js:1208-1230`). A batch
deletion keeps focus on `#gallery-delete-selected`.

### `Fichiers des comptes` (`/admin/files`) filters, selection and deletion

`renderAdminFilesPage` (`opencode_vscode/family-portal.mjs:1312-1400`) now
renders the same Type/Sort controls (`#admin-files-type`,
`#admin-files-sort`, same options and defaults; `:1354-1375`), a selection bar
(`#admin-files-select-all`, `#admin-files-selected-count`,
`#admin-files-delete-selected`, `#admin-files-action-status`; `:1376-1381`),
`#admin-files-status` (`role="status"`), `#admin-files-error` (`role="alert"`),
the `#admin-files` container with `data-delete-url="/api/admin/files/delete"`
(`:1382-1386`), the confirmation modal `#admin-files-delete-dialog` with the
same fields/ids prefixed `admin-files-` (`:1387-1397`), and loads
`/static/app.js` (`:1398`). Each `section.card.admin-files-account` carries
`data-account`; each `li.file` carries `data-account`, `data-name`, numeric
`data-size`, machine `data-modified`, a `.file-select` checkbox and a
`.file-delete` button (`:1326-1345`); each account also has
`.admin-files-empty` messages for the empty account (`Aucun fichier.`) and for
an active filter that hides all its files (`Aucun fichier pour ce filtre.`).

`initAdminFiles` (`opencode_vscode/family-portal/app.js:1422-1807`) executes on
`/admin/files` because `#admin-files` is present (`app.js:1422-1424`); the chat
and member gallery are untouched on that page because `initChat` returns
without `#chat` (`opencode_vscode/family-portal/app.js:1809-1811`; `#chat-form`
is only read afterwards, `:1815`) and `initGallery` returns without `#gallery`
(`app.js:815-817`), and the admin markup contains neither `#chat` nor
`#chat-form` nor `#gallery` (`opencode_vscode/family-portal.mjs:1312-1400`). It collects the `li.file` items per
account (`:1447-1474`), applies the shared `galleryCategory` / sort helpers in
place per account (`applyView`, `app.js:1527-1570`), reorders the visible `li`
in each `ul.files`, hides filtered-out items, toggles the per-account empty
messages, and updates the global counter through `galleryStatusText` (`N
fichier(s).` / `n fichier(s) affiché(s) sur N.`). Selection is multi-account,
keyed by account+name, limited to displayed files, with the same counter,
`indeterminate` state and clearing on Type/Sort change (`updateSelection`,
`app.js:1498-1525`). Individual and batch deletions use the shared modal
(`openAdminDelete`, `app.js:1572-1604`) and post JSON
`{items:[{account,name}]}` to `/api/admin/files/delete` with the same CSRF
headers (`app.js:1654-1663`). `401` redirects to `/login`; `403`/HTTP/network
errors show in `#admin-files-error`. On success the deleted `li` nodes are
removed from the DOM, selection and totals are recalculated, filter/sort is
reapplied and the status shows `N fichier(s) supprimé(s).` (+ errors)
(`app.js:1682-1726`). After an individual deletion focus moves to the
`.file-name` of the next (or previous) visible file in the same section, else
`#admin-files-select-all` (`focusAdminAfterDelete`, `app.js:1606-1640`); a
batch deletion returns focus to `#admin-files-delete-selected`.

### Styling and accessibility

`opencode_vscode/family-portal/app.css:1693-1776` adds `.gallery-selection`,
`.selection-count`, `.file-select-label`, `.file-select`, `.file-delete`,
`.file.selected`, `.modal-text`, `.admin-files-account`,
`.admin-files-controls` and `.admin-files-empty`. The existing `.modal` /
`.modal-panel` styles are reused; `.modal-text` keeps line breaks for the file
list. No style block redefines base text colours, no external resource is
added, and the mobile rule keeps 44 px targets for `.file-delete` (`:2396`),
`.file-select-label` (`:2397`) and `.gallery-selection label` (`:2398`) with
`min-height`/`min-width: 44px` (`app.css:2405-2406`).

### Tests

`scripts/test-family-portal.mjs` adds seven tests: two route tests for
`POST /api/me/files/delete` (`:2108-2277`) and
`POST /api/admin/files/delete` (`:2283-2438`), then five UI tests. The first UI
test (`:11409-11483`) checks the member markup and verifies that `/admin/files`
lacks the member-only elements (`viewer-dialog`, `gallery`, `chat-form`,
`gallery-delete-dialog`) and loads `app.js` (`:11463-11469`); the second
(`:11485-11581`) validates the new admin controls, data attributes, buttons and
`app.js`. The gallery VM test (`:11583-11927`) covers selection,
select-all/indeterminate/counter, clearing on filter/sort, modal
text/focus/inert/Escape/backdrop, delete requests and headers, `{deleted,errors}`,
reload, viewer closure, focus after individual deletion and 401/403/network
errors; `buildAdminFixture` (`:11929-12063`) and `visibleFileNames`
(`:12065-12072`) support the admin VM test (`:12074-12352`) for per-account
filter/sort, counters, multi-account selection, batch/individual DOM removal,
empty messages and focus fallback; the last test (`:12354-12399`) covers static
CSS/44 px/no-`innerHTML` checks. The suite has 108 tests, all green.

## Consequences

- Members can select files in `Ma galerie` and delete them, individually or in
  a batch, after an explicit confirmation; the server enforces the same name
  allowlist, batch bound, CSRF/Origin checks and descriptor-based containment
  for every request, and only regular files inside the account directory can
  be removed.
- Admins can filter, sort and delete files of several accounts from
  `/admin/files` with a local DOM update and a global counter; `/admin/files`
  still has no viewer.
- The confirmation dialog is shared by both views, with focus trap, `inert`
  background, scroll lock and focus restoration that never targets a removed
  node.
- Cost: two POST routes, `deleteAccountFile`, two validators, one shared modal
  controller, the admin client initializer, CSS for selection/deletion and five
  tests.

### Assumed limitations

- There is no real browser or screen reader in the suite: behaviour is checked
  by HTTP integration, static checks and a Node `vm` with a minimal DOM
  simulation, not by an end-to-end browser test; visual verification relies on
  Playwright captures of the local fixture.
- A residual TOCTOU window remains between `lstat` and `unlink`; the directory
  descriptor is pinned and `unlink` does not follow the final component, so a
  substituted symlink would be removed itself rather than its target, but the
  window is not eliminated.
- The admin view does not re-fetch after deletion: totals, counters and empty
  messages are recalculated from the local DOM; another admin's concurrent
  change is not merged until reload.
- Deleting an `upload-*` attachment removes the file but leaves conversation
  messages that reference it; no message is rewritten or deleted.
- Filtering and sorting in `/admin/files` are client-side only over the
  server-rendered `li` nodes; the server still sends every listed file.
- `deleteSingle` focus recovery is limited to the same account section; when
  that section has no remaining visible file, focus falls back to
  `#admin-files-select-all`, not to another section.
- A missing or refused entry in a batch is reported per entry in `errors`;
  the batch is not rolled back and already-deleted files stay deleted.

## Rejected alternatives

- **Delete from a GET route or accept a path parameter** — a state-changing GET
  is CSRF-prone and a path parameter invites traversal; both routes are POST
  JSON with validated names and fixed account/role checks.
- **Delete with `unlink(path.join(dir, name))` after a string check** — a
  symlink or a replaced directory could escape the account folder; opening the
  directory by descriptor and using `/proc/self/fd/<dirfd>/<name>` with
  `O_DIRECTORY|O_NOFOLLOW` and `lstat` removes that path.
- **Silently deduplicate or ignore invalid names** — a malformed batch must
  fail closed with `400` before any deletion; duplicates are refused explicitly
  rather than guessed.
- **Use `window.confirm` or `innerHTML` for the modal** — the portal CSP forbids
  inline scripts and the project forbids `innerHTML`; the shared DOM modal uses
  `textContent` and the existing focus helpers.
- **Reload the admin page after every deletion** — loses filter/sort state and
  costs a full page round trip; the admin client removes the affected `li` and
  recalculates locally, while the member gallery reloads its list through the
  existing fetch.

## Rollback

Restore `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css` and
`scripts/test-family-portal.mjs` to the previous release; remove this record
and its row in `docs/adr/README.md`; restore the root `CHANGELOG.md` and its
three copies, the four version fields and the updated documentation sections.
No persisted state or schema is involved: the new routes delete regular files
only and the selection/filter state is in memory.
