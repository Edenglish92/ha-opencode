# ADR-0097 — Family portal: confirmed recursive folder deletion; Atelier: recursive `rmdir`

- Status: accepted
- Date: 2026-12-26
- Release: 0.29.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0094, ADR-0096

## Context

0.28.0 made folders navigable in both file pages but explicitly left folder
actions out: ADR-0096 recorded “folder actions remain only on files (no folder
deletion/ZIP)” and the `atelier` prompt refused any recursive deletion
(`rmdir` removed one empty folder only). The user asked for **recursive folder
deletion with explicit confirmation**, both in the interface (`Ma galerie` and
`Fichiers des comptes`) and for the `atelier` agent, with the existing file
deletion protections kept.

The portal already opens the account directory and every parent by descriptor
(`O_DIRECTORY|O_NOFOLLOW`, `/proc/self/fd`, `fstat`/`readlink` verification)
and deletes regular files through `/proc/self/fd/<parent>/<base>`
(`opencode_vscode/family-portal.mjs:3967-4019,4064-4095`, ADR-0094). File
deletion is authenticated, CSRF/Origin-protected, bounded (`MAX_API_BYTES`)
and logged without name or content (`file_delete`); the files wrapper
revalidates requests and confines operations the same way
(`opencode_vscode/atelier-files.mjs`, ADR-0094). Folder deletion extends those
rules without adding a dependency, an external resource, `innerHTML`, a
change to the CSP or any persistent state; the current folder stays in memory
as in ADR-0096.

## Decision

**Delete a folder and its complete content recursively only after a complete
preflight and an explicit confirmation in the UI (member and admin), refusing
anything protected or outside a bounded subtree; expose the same recursive
`rmdir` (`recursive: true`, optional strict boolean, default `false`) to the
`atelier` agent.**

### 1. Server: dedicated validator, bounded preflight, post-order deletion

- Constants `MAX_FOLDER_DELETE_ENTRIES = 2000` and
  `MAX_FOLDER_DELETE_DEPTH = 16` live next to the listing caps
  (`opencode_vscode/family-portal.mjs:111-112`), with test options
  `options.maxFolderDeleteEntries` / `options.maxFolderDeleteDepth`
  (`:3093-3099`).
- `isValidFolderPath` (`:3854-3864`) accepts 1–4 relative segments validated
  by `isValidPathSegment` (no empty segment, no leading `.`, no `..`, no
  `/`/`\`/control character/NUL, 120-character segment, 240-character total)
  with no final-extension requirement, and refuses any `upload-*` segment.
  The account root (`.`/empty) is never a target.
- `deleteAccountFolder(username, segments)` (`:4265-4361`):
  1. resolves the account directory and intermediate parents by descriptor
     (`openAccountParentDir`, `:3967-4019`), refusing an absent account/folder
     (404), a symlink or a non-directory (400);
  2. opens the target by descriptor (`O_DIRECTORY|O_NOFOLLOW`), verifies
     `fstat` is a directory and that `/proc/self/fd/<fd>` resolves to the
     expected real path;
  3. runs a **complete preflight before deleting anything** (`scanFolderForDeletion`,
     `:4107-4203`): every directory is enumerated by descriptor with
     `opendirSync` on `/proc/self/fd/<dirfd>` and a bounded `readSync` loop,
     each entry is inspected by one `lstat` through
     `/proc/self/fd/<dirfd>/<name>`, sub-folders are reopened by descriptor
     (`O_DIRECTORY|O_NOFOLLOW`, `fstat`, `readlink`), and `Dir`/descriptor
     handles are closed in `finally`. Any symlink (`Dossier refuse (lien
     symbolique).`), any entry that is neither regular file nor directory
     (`Dossier refuse (type de fichier inattendu).`), any name starting with
     `.` or `upload-*` at any level (`Dossier refuse (fichier protege).`), more
     than `maxEntries` entries (`Dossier trop volumineux à supprimer.`) or
     more than `maxDepth` segments from the account root (`Dossier trop
     profond à supprimer.`) refuses the whole folder with **nothing
     deleted**;
  4. deletes only after a successful preflight (`executeFolderDeletion`,
     `:4210-4257`): `unlink` of planned files through
     `/proc/self/fd/<dirfd>/<name>`, then each sub-folder is reopened by
     descriptor, emptied recursively and removed with `rmdir` in post-order,
     all descriptors closed in `finally`; finally the target itself is removed
     with `rmdir` through `/proc/self/fd/<parentfd>/<base>`;
  5. returns `{ok:true, deletedFiles, deletedFolders}` (counts include the
     target folder in `deletedFolders`); an I/O failure during deletion
     returns 500 `Suppression impossible.` and may leave a partial tree.
- Routes:
  - `POST /api/me/folders/delete` (`handleMeFoldersDelete`, `:5135-5161`;
    routed at `:7910-7917`) takes JSON `{path}` through `requireAuthApi`,
    `readBody(req, MAX_API_BYTES)`, `parseBodyData` and
    `guardOriginAndCsrfJson` (401/403), refuses invalid bodies or paths with
    400 `Dossier invalide.`, returns 404 `Dossier introuvable.` for an absent
    folder, 400 for a preflight refusal and 405 for any method other than
    POST;
  - `POST /api/admin/folders/delete` (`handleAdminFoldersDelete`,
    `:5166-5205`, routed at `:7776-7783` inside the existing admin guard) takes
    JSON `{account, path}`, requires an existing valid account (400
    `Compte introuvable.`), validates the folder path, returns the same
    statuses and `{ok:true, deletedFiles, deletedFolders}`;
  - both log `folder_delete` (member) or `admin_folder_delete` (admin, with
    `actor`) with `result: ok|error`, never in the same record as the path
    or file contents (`logAuth`, `:3192-3212`); an invalid admin body logs
    `account: '-'` like `admin_file_delete`.

### 2. Interface: `.folder-delete` button and dedicated confirmation modal

- Server folder entries gain a sibling button
  `button.folder-delete[data-path][data-account?]` with the trash SVG,
  `aria-label`/`title="Supprimer le dossier <chemin>"` (`renderFolderItem`,
  `opencode_vscode/family-portal.mjs:1930-1941`); the client folder renderer
  (`renderFolderList`, `opencode_vscode/family-portal/app.js:535-600`) creates
  the same button with `createElement`/`textContent`, click calls
  `preventDefault`/`stopPropagation` and never opens the folder. Admin folder
  nodes collect and bind it (`sectionFolderNodes` `:2079-2102`,
  `bindAdminFolderDelete` `:2307-2315`). `renderGallery` creates a single
  `.file-meta` per card (`:793`).
- `createFolderDeleteDialog` (`app.js:984-1105`) mirrors the existing
  `createDeleteDialog` contract: its own modal per view with
  `role="dialog"`, `aria-modal="true"`, `aria-labelledby`/`aria-describedby`,
  `inert` background, Tab trap (`trapFocus`), Escape/backdrop/Cancel close,
  initial focus on Cancel and restoration to an attached trigger, every string
  set with `textContent`. The message (`folderDeleteMessage`, `:524-533`)
  names the relative folder path, the recursive count of listed files when
  non-zero, and “Le dossier et tout son contenu seront supprimés
  définitivement.”.
- Markup: `#gallery-folder-delete-dialog` with
  `gallery-folder-delete-{title,text,backdrop,cancel,confirm}` in
  `renderFilesPage` (`family-portal.mjs:2006-2016`) and
  `#admin-files-folder-delete-dialog` with `admin-files-folder-delete-*` in
  `renderAdminFilesPage` (`:2293-2303`); both render before `app.js`, with no
  inline script.
- Ma galerie (`initGallery`, `app.js:1266-2032`): the delete button opens the
  modal with `folderFileCount(allFiles, path)`; confirming sends
  `POST /api/me/folders/delete` JSON `{path}` with `X-CSRF-Token` and
  `Accept: application/json` (`:1895-1955`), handles 401 by redirecting to
  `/login`, displays HTTP/network errors in `#gallery-error`
  (`Suppression impossible. …`), and on success closes the modal, closes the
  viewer if its file was under the deleted prefix, sets
  `#gallery-action-status` to `Dossier supprimé.`, reloads the list
  (`loadFiles`) staying in the current folder (the deleted folder's parent,
  selection recomputed) and focuses the next/previous folder-open button, an
  ancestor breadcrumb or select-all (`focusGalleryAfterFolderDelete`,
  `:1709-1735`). The modal is wired in `onViewerKeydown` after the folder
  dialog check (`:1572-1576`).
- Fichiers des comptes (`initAdminFiles`, `app.js:2034-2806`): the folder
  dialog messages use `adminFolderFileCount`; confirming sends
  `POST /api/admin/folders/delete` JSON `{account, path}` with CSRF
  (`:2616-2692`); on success it removes from the DOM the folder itself and
  every folder `data-path` / file `data-name` prefixed by `path + '/'` for
  that account, drops only that account's selection keys under the prefix,
  updates counters and empty states via `applyView()`, sets
  `#admin-files-action-status` to `Dossier supprimé.`, and restores focus to
  the next/previous folder-open button, breadcrumb or select-all
  (`openAdminFolderDeleteDialog` `:2217-2236`, `removeAdminFolderSubtree`
  `:2251-2273`, `focusAdminAfterFolderDelete` `:2275-2305`). Other accounts
  and their same-named folders/selection are untouched.
- CSS adds `.folder` inline layout (`opencode_vscode/family-portal/app.css:1890-1896`),
  `.folder-delete` with error colour and `:focus-visible` outline
  (`:1923-1945`) and includes `.folder-delete` in the 44 px mobile target
  rules (`:2815,2844`). No external resource, CSP unchanged, no `innerHTML`,
  no persistent state.

### 3. Agent `atelier`: `rmdir` with optional `recursive`

- Validation of every path (`check_path`, `opencode_vscode/atelier-files.sh:79-99`;
  `checkPath`, `opencode_vscode/atelier-files.mjs:102-123`) refuses **any
  `upload-*` segment at any level** for every operation (`mkdir`, `move`
  source/target, `delete`, `rmdir`, `batch`); root `upload-*.ext` attachments
  remain valid in the account but are never touched by the agent. The same
  rule applies to the portal folder path (`isValidFolderPath`, `:3854-3864`).
- `opencode_vscode/atelier-files.sh:16-36` documents
  `{"type":"rmdir","path":"exposes/abeilles","recursive":true}`; its `jq`
  validator accepts `recursive` only for `rmdir` (unknown fields still
  refused) and requires a strict boolean (`:123-129`).
- `opencode_vscode/atelier-files.mjs`: `validateSimpleOperation` (`:125-161`)
  returns `{type:'rmdir', path, recursive}` with strict boolean check and
  default `false`; constants `MAX_FOLDER_DELETE_ENTRIES = 2000` and
  `MAX_FOLDER_DELETE_DEPTH = 16` (`:73-74`). `opRmdir` (`:609-671`) keeps
  `recursive:false` behaviour (empty directory only, `rmdir : dossier non
  vide`) and for `recursive:true` reuses descriptor containment
  (`opRmdir` keeps the target `upload-*` refusal as defence in depth,
  `:651-653`), runs the same complete preflight (`scanFolderTree`, `:495-575`: bounded
  `opendirSync`/`readSync`, `lstat` per entry, descriptor reopen with
  `O_NOFOLLOW`/`fstat`/`readlink`, refusal on symlink, unexpected type,
  hidden or `upload-*` name at any level, entry or depth caps) and deletes
  post-order (`deleteFolderTree`, `:580-607`) before removing the target via
  `/proc/self/fd/<parentfd>/<base>`. A preflight refusal deletes nothing;
  `executeRequest` keeps its `/proc/self/fd` snapshot around each batch
  operation and at the end (`:682-725`), so a batch containing recursive
  `rmdir` fails explicitly on any descriptor growth.
- `opencode_vscode/config/atelier-agent.json`: the description and the
  « Ranger, déplacer, supprimer » prompt section document `recursive: true`,
  the strict boolean schema, examples, the any-level `upload-*` segment
  refusal, the warning “suppression définitive de tout le contenu ;
  uniquement sur demande explicite ; jamais `upload-*` ni fichiers cachés”
  and the preflight/caps; existing `steps: 90` and the shell allowlist (four
  wrappers) are unchanged. `scripts/check-writer-agents.sh:1504-1531` asserts
  the new prompt substrings in addition to the previous ones
  (`:1534-1537` checks the four shell allows).
- `opencode_vscode/DOCS.md` and `opencode_vscode_famille/DOCS.md` document
  the all-segment `upload-*` refusal and the single `.file-meta` card; the
  single `.file-meta` is also asserted by the gallery VM test.

### 4. Tests, documents and version

- `scripts/test-atelier-files.sh`: `jq` refusals for non-boolean `recursive`
  and `recursive` on `mkdir` (`:193-196`), intermediate `upload-*` segments
  for `mkdir`/`delete`/`move` source and target/`rmdir`/`batch` with the
  request left in place and no target created (`:223-232`), accepted simple
  cases (`:254-255`), jq/Node parity including the new segment refusals and
  recursive batch (`:332-353`), real recursive deletion of a nested tree,
  `recursive:false` non-empty refusal, preflight refusals for
  symlink/`upload-*`/hidden/parent `upload-*` (no partial deletion), depth and
  2001-entry caps (`:533-611`), and batches with recursive `rmdir` (success
  and symlink refusal, no descriptor leak) (`:695-740`).
- `scripts/test-family-portal.mjs` adds six tests (`:19319-20188`): member
  route (401/403/405/400/404, CSRF/Origin, invalid paths, traversal, symlink,
  hidden/`upload-*`, real recursive counts, `auth.log` without path/content),
  admin route (401/403/405/400/404, account isolation, same-named folder in
  another account intact, `admin_folder_delete` log), caps/options, markup
  and static CSS/JS checks, a gallery VM test (single `.file-meta` per card
  with its text, message helper, confirmation, stopPropagation,
  Cancel/Escape/backdrop without request, POST+CSRF payload, status, reload,
  selection refreshed, focus next, hostile path textContent, HTTP/network
  errors, 401) and an admin VM test (message count, Cancel/Escape/backdrop,
  POST `{account,path}`, DOM removal of folder and nested files, other
  account and selection preserved, counters/empty state, focus, errors, 401,
  hostile path). Existing 0.28 tests were adapted to the new fixture nodes
  and remain green: **163 tests** total.
- Documents: `opencode_vscode/DOCS.md`, `opencode_vscode_famille/DOCS.md`,
  `opencode_vscode_famille/README.md`; version 0.29.0 in the three
  `config.yaml`, `integrations/opencode_assist/manifest.json` and the four
  identical `CHANGELOG.md`; this ADR and its `docs/adr/README.md` line.

## Consequences

- A member or the admin can delete a whole folder in one confirmed action;
  the dialog lists the path and how many listed files are under it, and the
  server deletes recursively only after a full preflight. `atelier` can do
  the same with `rmdir` `recursive: true` (explicitly allowed in a `batch`).
- Deletion is **definitive**: no trash, no rollback and no archive is produced
  for the deleted folder. The confirmation modal and the prompt's “demande
  explicite” rule are the only guards against an unwanted click/request.
- Protections are fail-closed: a symlink, special type, hidden name or
  `upload-*` name at any level, more than 2000 entries, or a subtree deeper
  than 16 segments refuses the whole folder with **nothing** deleted.
  `upload-*` remains undeletable and untouchable; the agent's path validator
  refuses any `upload-*` segment at any level (root attachments included from
  the agent's point of view), and `MAX_LISTED_FILES`/`MAX_LISTED_FOLDERS`
  listing caps do not limit a delete preflight, which has its own explicit
  cap.
- A concurrency or I/O failure **during** the deletion phase can leave a
  partially deleted tree (preflight prevents partial deletion for all content
  refusals); the response then is 500 `Suppression impossible.`. Deleting a
  folder whose subtree is changed by another writer between preflight and
  deletion is not a supported case (single account writer model).
- Counters (`deletedFiles`, `deletedFolders`) count the target folder in
  `deletedFolders`; `auth.log` records `folder_delete`/`admin_folder_delete`
  with result only (no path, no content).
- Limits kept: no folder ZIP/download, no folder move/rename route in the
  portal, `upload-*` attachments protected, root account directory never a
  target, `atelier` path/schema rules (1–4 segments, 240 chars, no
  `upload-*` segment at any level, strict boolean `recursive`, unknown fields
  refused), CSP unchanged, no dependency, no external resource, no
  `innerHTML`, no persistent state.

## Rejected alternatives

- **Empty-folder-only deletion in the UI and agent** (the 0.28 position):
  leaves a family member unable to remove a folder that contains files except
  one file at a time; the user explicitly asked for recursive deletion with
  confirmation; rejected.
- **Client-supplied list of files to delete instead of a folder path**: the
  client cannot know unlisted files (hidden/symlink/capped/other types) and a
  list would let a caller mix arbitrary targets; the server walks the real
  subtree by descriptor after its own preflight; rejected.
- **Recursive deletion through `delete`/shell `rm -rf` or an external tool**:
  would widen the agent's shell surface and bypass descriptor containment and
  the account directory confinement; the bounded wrapper `rmdir` stays the
  only path; rejected.
- **Serving a recursive `rmdir` to the agent only with `recursive: true` but
  without `jq` strict boolean validation**: non-boolean `recursive` could be
  coerced silently and diverge between shell and Node; both validators refuse
  it (`booleen attendu`); rejected.
- **Letting the agent address intermediate `upload-*` directories**: would
  allow creating or navigating a directory that neither the agent nor the
  portal could delete and weaken the attachment protection; every path
  segment is checked by both validators; rejected.
- **Soft delete/trash or a staging folder**: adds persistent state, a new
  lifecycle and a second deletion surface; not requested and contradicts the
  no-persistent-state model; rejected.

## Rollback

- Remove `MAX_FOLDER_DELETE_ENTRIES`/`MAX_FOLDER_DELETE_DEPTH` and options
  (`opencode_vscode/family-portal.mjs:111-112,3093-3099`), `isValidFolderPath`
  (`:3854-3864`), `scanFolderForDeletion`/`executeFolderDeletion`/
  `deleteAccountFolder` (`:4107-4361`), `handleMeFoldersDelete`/
  `handleAdminFoldersDelete` (`:5135-5205`) and the route branches
  (`:7776-7783,7910-7917`), the `.folder-delete` button in `renderFolderItem`
  and the two folder modals (`:1930-1941,2006-2016,2293-2303`); in
  `opencode_vscode/family-portal/app.js` remove `folderDeleteMessage` and
  `createFolderDeleteDialog`, the folder delete button in `renderFolderList`
  and the folder-dialog code in `initGallery`/`initAdminFiles`
  (`:524-533,535-600,984-1105,1572-1576,1698-1735,1895-1955,2034-2315,2616-2692`);
  remove `.folder`/`.folder-delete` CSS
  (`opencode_vscode/family-portal/app.css:1890-1896,1923-1945,2815,2844`).
- Revert `opencode_vscode/atelier-files.sh` (`:16-36,79-99,123-129`) and
  `opencode_vscode/atelier-files.mjs` (`:102-123,125-161,495-607,609-671`),
  the agent description/prompt additions in
  `opencode_vscode/config/atelier-agent.json` and the new assertions in
  `scripts/check-writer-agents.sh:1504-1537`, restoring `rmdir` as an
  empty-folder-only operation and the final-segment-only `upload-*` rule
  (the all-segment refusal is part of this change).
- Remove the six 0.29.0 tests from `scripts/test-family-portal.mjs`
  (`:19319-20188`) and the recursive tests from
  `scripts/test-atelier-files.sh` (`:193-196,223-232,254-255,332-353,533-611,695-740`),
  restore the ADR-0096/0094 statements “no folder deletion”/“no recursive
  deletion”, remove this ADR and its `docs/adr/README.md` line, restore
  version 0.28.0 in the three `config.yaml`, the manifest and the four
  CHANGELOGs, and revert the DOCS/README sections. Folders already deleted
  cannot be restored by rollback.
