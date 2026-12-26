# ADR-0096 — Family portal: navigable folders; Atelier: batch file operations and 90-step budget

- Status: accepted
- Date: 2026-12-26
- Release: 0.28.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0057, ADR-0058, ADR-0094

## Context

The 0.26.0 gallery (`Ma galerie`, `/app/files`) and account files
(`Fichiers des comptes`, `/admin/files`) list nested files as flat relative
paths (`dossier/sous-dossier/fichier.ext`) from `listAccountFiles`, but no
folder is shown: empty folders are invisible and a family member cannot open a
folder to see its own files. The listing already walks up to 4 segments and
caps files/entries (ADR-0094); it must keep that containment and caps while
exposing a folder view.

Separately, the `atelier` agent had `steps: 45` before this change (it is
now `steps: 90` in `opencode_vscode/config/atelier-agent.json:4`, amending
ADR-0058) and `/etc/atelier-files.sh` accepted one operation per request:
organising 103 files took about two steps per file (write request + wrapper),
roughly 206 steps and three to five “continue” turns. Folding a batch of
operations into one validated request plus raising the budget removes that
friction without widening the shell allowlist.

## Decision

**Add a folder view to both file pages (server folder listing, client
navigation, breadcrumb, counters) and add a bounded `batch` operation type to
the atelier files wrapper, raising the agent budget to 90 steps and the turn
timeouts accordingly.**

### 1. Server: bounded folder listing exposed to API and pages

- `MAX_LISTED_FOLDERS = 200` is added next to `MAX_LISTED_FILES = 500` and
  `MAX_LIST_ENTRIES_VISITED = 2000`
  (`opencode_vscode/family-portal.mjs:103-107`), with test option
  `options.maxListedFolders` (`:3057-3061`).
- `listAccountFiles` returns `{ files, folders }` instead of an array
  (`:4147-4256`). `files` is unchanged (relative file paths, sorted). `folders`
  is the sorted list of every real folder path encountered at 1 to 4 valid
  segments: hidden segments, invalid names and symlinks are skipped, empty
  folders are included, a 4-segment folder is listed but not traversed, folders
  beyond 4 segments are ignored, and reaching `maxListedFolders` stops the
  walk immediately like the file cap. Enumeration stays descriptor-based
  (`opendirSync` on `/proc/self/fd/<dirfd>`, bounded `readSync`, `Dir` and
  sub-folder descriptors closed in `finally`, one `lstat` per entry).
- Routes expose `folders`: `GET /api/me/files` returns
  `{ok:true, account, files, folders}` (`handleMeFilesList`, `:4532-4542`);
  `GET /api/admin/files/<compte>` returns
  `{ok:true, account, files, folders}` (`handleAdminFilesApi`, `:4609-4632`).
  File/ZIP/delete routes and their validation are unchanged; `files` stays an
  array of file objects.
- `renderFilesPage` receives `files` and `folders` (`handleFilesPageGet`,
  `:4516-4530`, renderer `:1940-2019`) and renders the breadcrumb nav,
  `ul#gallery-folders.folders` and root-level `li.folder` entries
  (`renderFolderItem`, `:1925-1933`), with listed-file counters computed
  recursively (`countListedFilesUnder`, `:1912-1919`; label `N fichier(s)`,
  no “Dossier vide” wording because only listed files are counted).
  `renderAdminFilesPage` receives per-account `files` and `folders`
  (`handleAdminFilesPage`, `:4592-4607`, renderer `:2181-2276`) and renders,
  per account, a breadcrumb nav, `ul.folders[data-account]` with all
  `li.folder[data-account][data-path]` entries (root visible, deeper hidden),
  the files list with nested `li.file` rows carrying `hidden` initially (only
  root files are visible in the root view until client navigation removes
  `hidden`), and the empty state `Aucun fichier listé dans ce dossier.`;
  every value goes through `escapeHtml` (`renderFolderItem`,
  `folderBaseName`, `:1896-1933`).

### 2. Client: folder navigation, breadcrumb and current-view semantics

- Helpers in `opencode_vscode/family-portal/app.js` (`:467-627`) derive
  parent/name, direct children, files in a folder, recursive folder counters
  (`folderCountText`, `N fichier(s)` without any “Dossier vide” claim, since
  only listed files are counted), build
  `li.folder > button.folder-open[data-path][aria-label="Ouvrir le dossier …"]`
  with `createElement`/`textContent` and keyboard activation (click and
  Enter/Space), and build the `nav.folder-breadcrumb` (`Tous les fichiers`,
  separator, clickable ancestors, non-clickable current segment).
- **Ma galerie** (`initGallery`, `app.js:1112-1771`): loads `files` +
  `folders` from `/api/me/files`, keeps `currentPath` in memory (root by
  default; reset if absent after reload), renders current sub-folders above
  the files and the breadcrumb outside root; Type/Sort apply to the current
  view's files while folders remain visible; `Tout sélectionner` limits to
  current visible files; navigation, Type or Sort clears the selection; a
  current view with no folder and no listed file shows
  `Aucun fichier listé dans ce dossier.` (exact even when the folder is
  deeper than the walk or truncated by a cap); viewer
  previous/next is bounded to `visibleFiles` of the current view; ZIP and
  deletion payloads keep full relative names; URLs keep `filePathUrl`
  segment encoding; cards keep the relative path and existing markup; after
  deletion the current folder is kept and reloaded
  (`openGalleryFolder`/`renderCurrent`, `:1539-1544,1546-1573`).
- **Fichiers des comptes** (`initAdminFiles`, `app.js:1773-2337`): keeps an
  independent `currentPaths` map per account (root by default); each section
  shows only direct folders and files of its own current path; global Type
  and Sort apply to each account's current view; multi-account selection is
  preserved across folder views, changing one account's folder clears only
  that account's selection (`setAccountFolder`, `:1892-1915`), while a Type or
  Sort change clears the whole selection as before ADR-0069; select-all
  covers visible files of all current views; each account has its own
  breadcrumb; existing per-account empty states are adapted to the current
  view (`Aucun fichier listé dans ce dossier.`) and
  existing ZIP/delete payloads stay unchanged (`sectionFolderNodes`,
  `:1816-1837`; `visibleItems`, `:1957-1959`; `applyView`, `:1993-2066`).
- CSS adds `.folders`, `.folder`, `.folder-open`, `.folder-icon`,
  `.folder-name`, `.folder-count`, `.folder-breadcrumb*`, `.folder-crumb*`
  with focus-visible outlines (`opencode_vscode/family-portal/app.css:1879-1994`)
  and 44 px minimum targets on mobile (`:2780-2827`).

### 3. Atelier files wrapper: `batch` operation

- `opencode_vscode/atelier-files.sh:16-36` documents the new `batch` schema and
  output. Its `jq` program validates the complete request before moving or
  executing anything: `batch` accepts only `type` and `ops`, `ops` is an array
  of 1 to 50 simple operations (`mkdir`/`move`/`delete`/`rmdir` only, no
  nested `batch`, unknown fields refused) with the same path rules anchored
  strictly with `\A…\z` (so a segment ending in a newline is refused like
  Node, which `$` in jq/Oniguruma would otherwise accept before `\n`)
  (`check_simple`, `:94-145`); the wrapper accepts `batch` as a valid type
  (`:191-198`). One invalid operation rejects the whole request, a `jq`
  refusal leaves the request file in place, and nothing is executed.
- `opencode_vscode/atelier-files.mjs` re-validates the whole request
  (`validateSimpleOperation`, `validateRequest`, `:118-158`) as defence in
  depth; `--validate` covers batch parity, including newline-terminated
  segments. `executeRequest` (`:520-563`) runs every pre-validated operation
  sequentially with the existing per-operation containment
  (`O_DIRECTORY|O_NOFOLLOW`, `/proc/self/fd`, descriptors closed in
  `finally`); an execution error is caught and does not stop the following
  operations. For a batch, `countOpenFds` (`:237-243`) reads `/proc/self/fd`
  before the batch, after each operation and at the end; if the descriptor
  count grows, the batch fails with an explicit
  `batch : fuite de descripteurs (…)` error instead of reporting success.
  Each operation prints `OK <n> <absolute path>` or `ERR <n> <message>`
  (1-based index), followed by `BATCH: <ok> ok, <erreurs> erreur(s)`; exit
  code is 0 only when all succeed, 1 otherwise. Simple operations keep their
  single absolute-path line and exit behaviour (`runOperation`, `main`,
  `:511-585`). With a non-zero exit the wrapper signals failure on stderr
  without hiding stdout.
- The agent prompt gains the `batch` schema, example, output reading and the
  advice to group up to 50 operations (e.g. all `mkdir` then all `move`, order
  respected, retry only `ERR` lines) in
  `opencode_vscode/config/atelier-agent.json:191`; `scripts/check-writer-agents.sh:1504-1522`
  asserts the new substrings.

### 4. Agent budget and turn timeouts

- `opencode_vscode/config/atelier-agent.json:4` raises `steps` from 45 to 90
  (amends ADR-0058) so a 90-step turn can combine batches with previews.
- `DEFAULT_TASK_TIMEOUT_MS` rises from 600000 to 900000 ms (15 min,
  `opencode_vscode/family-portal.mjs:36`, comment at `:34-35`) so a long
  90-step turn with creation/preview is not cut at 10 min; the client wait cap
  `AWAITING_MAX_MS` rises from 660000 to 960000 ms (15 min turn + margin,
  `opencode_vscode/family-portal/app.js:2426`, used at `:2968`). Tests assert
  both defaults (`scripts/test-family-portal.mjs:5814-5815,6937`).
- `scripts/check-writer-agents.sh:1386-1387` asserts `steps == 90`; READMEs,
  DOCS and tests citing the old 45-step / 10-minute values are updated.

### 5. Tests and documents

- `scripts/test-atelier-files.sh` adds batch `jq` refusals (empty ops, non
  array, 51 ops, unknown top-level/op fields, nested batch, one invalid
  operation rejected without creating anything and leaving the request), a
  newline-terminated segment refused by `jq` with the request left in place
  (`scripts/test-atelier-files.sh:208-209`), Node `--validate` parity for
  batch and newline accept/refuse, a real batch
  (mkdir+move+delete in order, `OK` lines and `BATCH` summary, exit 0, no
  descriptor-leak error), a partial batch (one error continues following
  operations, `ERR`/`OK` lines, exit 1, request consumed), symlink/`..`
  confinement inside a batch, and keeps simple operation tests unchanged
  (`scripts/test-atelier-files.sh:219-240,316-343,495-592`).
- `scripts/test-family-portal.mjs` adds server folder-list tests (empty,
  nested, depth 4 not traversed with a non-misleading `0 fichier` counter,
  hidden/symlink excluded, exact capped folder set, API and page exposure
  with escaping, nested admin files `hidden` initially), a gallery VM test
  (counters, click and keyboard Enter/Space, breadcrumb, empty folder,
  Type/Sort current view, select-all limited, selection cleared, ZIP/delete
  full relative paths, bounded viewer, reload/return to root, hostile name
  textContent), an admin VM test (independent per-account navigation,
  filters/sort, selection kept when another account navigates, Type/Sort
  clearing all selection, empty states, escaping), and updates the flat 0.26
  tests to the folder view.
- Version 0.28.0 in the three `config.yaml`, `integrations/opencode_assist/
  manifest.json` and the four identical `CHANGELOG.md`; DOCS updated in
  `opencode_vscode/DOCS.md` and `opencode_vscode_famille/DOCS.md` with line
  references to the final files.

## Consequences

- Family members can browse folders (including empty ones) in both the
  gallery and the admin files page; files keep their relative paths for
  preview/download/ZIP/deletion, and folder actions remain only on files
  (no folder deletion/ZIP).
- Listing folders is bounded by `MAX_LISTED_FOLDERS = 200`; beyond the cap
  folders are not listed (and the walk stops) but remain on disk and their
  files can still be served by relative path if listed before the cap.
- The agent can submit up to 50 validated simple file operations per request;
  all are validated before any execution and the order is respected, which
  reduces steps and request round-trips without widening the shell surface.
- Limits kept: no nested `batch`, no recursive deletion, no folder move into
  itself, `upload-*`/hidden/`..` rules unchanged, path depth 4/240 chars,
  symlink containment per operation; an execution error only reports `ERR`
  for that operation and the batch exits 1.
- Turn defaults increase to 15 min server-side and 16 min client wait
  (`DEFAULT_TASK_TIMEOUT_MS = 900000`, `AWAITING_MAX_MS = 960000`), which
  bounds a 90-step turn; this is a cost/UX trade-off recorded here.
- No new dependency, no external resource, CSP unchanged, no `innerHTML`, no
  persistent state added (current folder lives in memory only).

## Rejected alternatives

- **Folder metadata or virtual folders**: adds state and divergence from the
  real filesystem; real directories remain the source of truth (ADR-0094).
- **Only flattening paths with a client-side tree built from file names**:
  cannot show empty folders (the user explicitly asked for them) and loses
  the server-validated folder list; rejected.
- **Client-side URL route for folders (history/persistent path)**: adds
  state/reload semantics not requested; current folder stays in memory and
  resets to root on reload; rejected.
- **Batch executed as nested shell calls, or a generic multi-op script**:
  would bypass per-operation validation/containment or widen the shell
  allowlist; the batch stays inside the single `/etc/atelier-files.sh`
  request with complete upfront validation; rejected.
- **Leaving `steps` at 45 and relying only on batches, or vice-versa**:
  batches alone still leave long creation flows tight; steps alone still cost
  one request per file; both changes are bounded and complementary; rejected.
- **Keeping the 10-minute turn timeout**: a 90-step turn with previews can
  exceed it and be cut mid-work; raised with matching client cap instead;
  rejected.

## Rollback

- Remove the folder listing/API fields and rendering helpers from
  `opencode_vscode/family-portal.mjs` (`:103-107,1889-2019,2181-2276,3057-3061,4147-4256,4516-4542,4592-4632`),
  the folder helpers/client state from `opencode_vscode/family-portal/app.js`
  (`:467-627,1112-1771,1773-2337`), the folder CSS
  (`opencode_vscode/family-portal/app.css:1879-1994,2780-2827`) and the
  folder tests; restore `files` as the array return of `listAccountFiles`.
- Remove the `batch` type from `opencode_vscode/atelier-files.sh` and
  `atelier-files.mjs`, restore the single-operation prompt section, set
  `steps` back to 45, restore `DEFAULT_TASK_TIMEOUT_MS = 600000` and
  `AWAITING_MAX_MS = 660000`, revert `scripts/check-writer-agents.sh` and
  remove the batch/0.28.0 tests; restore 0.26.0 in the versions, CHANGELOGs
  and DOCS, remove this ADR and its README line. Folders already present on
  disk remain and keep being listed by 0.26.0 as flat relative files.
