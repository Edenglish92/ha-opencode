# ADR-0094 — Atelier: file organisation in account folders and portal relative paths

- Status: accepted
- Date: 2026-12-26
- Release: 0.26.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0049, ADR-0093

## Context

The `atelier` agent could create files and images only at the root of its
session directory (`/data/atelier/<compte>`): `/etc/atelier-create.sh`,
`/etc/atelier-image.sh` and `/etc/atelier-web.sh` write flat names with no
overwrite. A family session mixing several topics accumulates files in one
list, and the family portal (`Ma galerie`, `Fichiers des comptes`) listed only
regular files directly in the account root (`isValidFileName`,
`openAccountFile`, `listAccountFiles`), so it could not present or serve a
folder tree.

The agent's shell surface is a short allowlist of literal wrappers: no `mv`,
`rm`, `mkdir`, `rmdir` or free shell is possible without widening it. The
portal is dependency-free and already opens the account directory and files by
descriptor with `O_DIRECTORY|O_NOFOLLOW` and `/proc/self/fd` containment
(ADR-0049, ADR-0050, ADR-0093); any folder support must keep that containment
and work with `sendFileDownload` and the streaming ZIP writer of ADR-0093.

## Decision

**Add a fourth literal wrapper `/etc/atelier-files.sh` (Node implementation
`/etc/atelier-files.mjs`) for bounded file organisation inside the account
session directory, and extend the family portal to list and serve relative
file paths up to 4 segments deep while keeping the flat layout unchanged for
attachments and existing root files.**

### 1. Wrapper `/etc/atelier-files.sh`

- Bash `-p`, fixed `PATH`, cleared exported environment/functions, `umask 077`,
  `HOME=/data/home`, no argument, cwd required to be a direct real
  sub-directory of `/data/atelier` named `[A-Za-z0-9_-]+`
  (`opencode_vscode/atelier-files.sh:1-56,111-132`).
- Request file `./.atelier-files-request.json`, regular non-symlink file of at
  most 65 536 bytes, validated by `jq` before Node
  (`atelier-files.sh:58-110,133-150`), then moved to a private temporary name
  and consumed before Node (`:164-178`). A `jq` refusal leaves the request in
  place; once validated and moved, a Node execution refusal (existing target,
  non-empty folder, symlink, extension…) consumes it too, so a new request is
  required before retrying (`:10-14,171-178`). Errors on stderr are prefixed
  `[atelier-files]`, exit code 1 (`:111-115,179-181`).
- Accepted schemas (unknown fields refused, one operation per request):
  `{"type":"mkdir","path":"…"}`, `{"type":"move","from":"…","to":"…"}`,
  `{"type":"delete","path":"…"}`, `{"type":"rmdir","path":"…"}`
  (`atelier-files.sh:58-110`; re-validated by
  `opencode_vscode/atelier-files.mjs:48-122`).
- Path rules enforced by `jq` and again by Node: relative only, 1 to 4
  segments separated by `/`, each segment matching
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, at most 240 characters, no hidden
  segment (leading `.`), no segment containing `..`, no final `upload-*`
  component (`atelier-files.sh:65-84`; `atelier-files.mjs:82-105`).
- Operations in `atelier-files.mjs`:
  - `mkdir`: creates missing parent directories and the target; refuses when
    the final target already exists (file, directory or symlink)
    (`atelier-files.mjs:303-325`);
  - `move`: moves/renames a regular file or a real directory; destination
    parent must exist, destination checked by `lstat` then `renameSync`
    (window assumed without `RENAME_NOREPLACE`: the portal does write and
    delete in this folder (`upload-*` attachments, deletions), but no
    concurrent writer can create a valid destination, `upload-*` names being
    refused as destination), file extension preserved case-insensitively,
    directory cannot move into itself or a descendant, source = destination
    refused (`:327-390`);
  - `delete`: removes one regular file only; refuses directory, symlink,
    hidden or `upload-*` names (`:392-417`);
  - `rmdir`: removes one empty directory only (read `readdir` then `rmdir`,
    never recursive); never the account root, a symlink, a hidden or
    `upload-*` name (`:419-463`);
  - every operation returns the absolute path of the created, destination or
    removed target on stdout, one line (`:465-490`).
- Containment: the real session root is opened with
  `O_DIRECTORY|O_NOFOLLOW` and its `/proc/self/fd` target verified
  (`atelier-files.mjs:207-221`); intermediate directories are opened one by
  one through `/proc/self/fd/<parent>/<segment>` with
  `O_RDONLY|O_DIRECTORY|O_NOFOLLOW` and `fstat` (`:228-278`); final operations
  use `/proc/self/fd/<parentfd>/<base>` (`mkdir`, `rename`, `lstat`+`unlink`,
  directory read + `rmdir`). All descriptors are closed in `finally`, so a
  symlink at an intermediate or final component is refused and no path can
  leave `/data/atelier/<compte>`, even by race (`:228-463,486-489`).
- `Dockerfile` copies both files into `/etc`
  (`opencode_vscode/Dockerfile:174-175`), checks the `.mjs` with
  `node --check` (`:181`) and makes the `.sh` executable (`:190`). Lint runs
  `bash scripts/test-atelier-files.sh` and
  `node --check opencode_vscode/atelier-files.mjs`
  (`.github/workflows/lint.yml:159-162`).

### 2. Agent `atelier`

- `opencode_vscode/config/atelier-agent.json` adds exactly one literal shell
  allow, `/etc/atelier-files.sh` (`:187`), keeping the three previous ones;
  no other permission changes, `steps` stays 45 (`:4`).
- Its description (`:2`) and new prompt section « Ranger, déplacer,
  supprimer » (`:191`) document the same protocol as the other wrappers
  (`.atelier-files-request.json` written with `edit`, wrapper called alone
  with no argument, a `jq` refusal left in place, the request consumed before
  Node so a Node refusal also requires a new request), the exact schemas,
  examples, the 4-segment/240-character/naming rules including no segment
  containing `..`, creating destination parents with `mkdir` first, a
  destination checked by `lstat` before `renameSync` (window assumed without
  `RENAME_NOREPLACE`: the portal does write and delete in this folder
  (`upload-*` attachments, deletions), but no concurrent writer can create a
  valid destination, `upload-*` names being refused as destination),
  preserved extension, no `upload-*` or hidden names, no recursive deletion,
  and the usage rule:
  move/rename/delete only on an explicit user request or to
  reorganise/correct files the agent just created in the same exchange,
  announce each deletion, inspect with `glob`/`read` first and finish by
  listing relative paths (`:191`).
- Inline Markdown image links stay valid for root files
  `/api/me/files/<nom>`; the prompt states the nested gallery/download URL
  form `/api/me/files/dossier/image-web.png` and that Markdown inline
  rendering only accepts root images (`:191`).

### 3. Family portal relative paths

- `isValidPathSegment` keeps the existing file-name rules without the
  extension test; `isValidFileName` is unchanged for flat uploads/attachments
  (route and attachment writer untouched); `isValidFilePath` accepts 1 to 4
  valid segments with an allowed final extension and 240 characters max
  (`opencode_vscode/family-portal.mjs:94-95,3683-3713`).
- `openAccountParentDir` walks the intermediate directories by descriptor
  (`O_DIRECTORY|O_NOFOLLOW`, `fstat`, `readlink` against the expected path),
  closes all descriptors on every failure and in callers' `finally`
  (`:3811-3868`). `openAccountFile` opens the final component with
  `O_NOFOLLOW` and checks `isFile` (`:3870-3905`); `deleteAccountFile` uses
  `lstat`+`unlink` on `/proc/self/fd/<parent>/<base>`
  (`:3907-3944`). Invalid paths keep status 400 and missing/symlink/directory
  keep 404; deletion keeps `Nom de fichier invalide.`, `Fichier introuvable.`,
  `Fichier refuse.`, `Suppression impossible.` and the existing batch limits
  1–100 and duplicate checks (`:4534-4618`).
- `listAccountFiles` recursively lists up to 4 segments, skips symlinks,
  hidden/invalid names and files without an allowed final extension: each
  folder is opened by descriptor (`O_DIRECTORY|O_NOFOLLOW`) and enumerated in
  bounded fashion with `opendirSync` on `/proc/self/fd/<dirfd>` then a
  `readSync` loop entry by entry (no `readdirSync` materialising the folder
  before the cap check; the `Dir` is closed in `finally`, as are the
  sub-folder descriptors), and each entry is inspected by a single `lstat`
  through `/proc/self/fd/<dirfd>/<name>` (no `openAccountFile` per file),
  returning `{name, size, modified, type}` with relative names sorted by name
  (`:4032-4148`). Two explicit caps bound the listing:
  `MAX_LISTED_FILES = 500` collected files and
  `MAX_LIST_ENTRIES_VISITED = 2000` visited entries; the visited-entries cap
  is checked before each `readSync` (`:4064-4067`) and the collected-files
  cap just after `out.push(...)` (`:4120-4123`; options for tests
  `:94-99,2986-2991`), so enumeration stops without reading another entry
  after either cap (`:4055-4123`); files beyond a cap are not listed but stay
  on disk and are served by their relative path.
- Routes: `GET /api/me/files/<chemin>` decodes each URL segment before
  validation and rejects decoded `/`, `\` or NUL
  (`decodeFilePath`, `:4438-4456`; route `:7397-7404`); `GET
  /api/admin/files/<compte>[/<chemin>]` splits before decoding (first segment
  account, rest relative path) and treats `download` as an account name on
  `GET` as before (`:4492-4530`; routing `:7251-7273`). Member and admin
  deletion and selection-ZIP routes keep their bodies `{names}` and
  `{items:[{account,name}]}`; ZIP entries are the relative member path and
  `<compte>/<chemin>` for admin, still checked by `isSafeZipEntryName`
  (`:4696-4730`, `sendZipSelection` `:4196-4405`). Existing
  `/api/me/files/download` and admin `POST /api/admin/files/download` stay
  routed before the generic file branches (`:7388-7395`, `:7258-7261`).
  Only POST is intercepted on the admin delete/download routes:
  `GET /api/admin/files/delete` falls back to `/api/admin/files*` (list of the
  account named `delete`, or 404 `Compte introuvable.`), and another method
  answers 405 (`:7251-7273`); `GET /api/me/files/delete` has no collision
  with a gallery file name because a valid file keeps an allowed extension
  (`:7379-7386`, `:7397-7404`).
- Markup/client: `encodeFilePath` encodes a relative path segment by segment
  (`family-portal.mjs:2025-2033`) and is used for admin card links
  (`:2124`); `data-name` attributes carry the escaped relative path as before
  (`:2131-2142`). `opencode_vscode/family-portal/app.js` adds `filePathUrl`
  (`:532-542`) used for card links/previews/downloads (`:549`) and the viewer
  (`:1173`); filters, sorting, selection, counters, dialogs, deletion and ZIP
  keep using the relative `name` strings unchanged, with `createElement`/
  `textContent` and no `innerHTML` (`app.js:544-662`).

### 4. Documents, versions and tests

- `opencode_vscode/DOCS.md` and `opencode_vscode_famille/DOCS.md` document the
  wrapper, folder organisation, relative paths and the nested gallery rules;
  new test `scripts/test-atelier-files.sh` covers wrapper `jq` validation,
  request file, environment, `mkdir`/`move`/`delete`/`rmdir`, symlink
  containment, `..` segment refusals and Node parity with `--validate`; new
  tests in `scripts/test-family-portal.mjs` cover recursive listing, downloads,
  encoded URLs, ZIP and deletion on nested member/admin paths (`:17279-17550`),
  the POST-only admin delete route (`:2559-2583`), both listing caps with
  member/admin fd checks and the `opendirSync`/`readSync` stop proof
  (`:17552-17665`), the admin markup (`:17667-17711`) and the gallery/admin UI
  VM (`:17713-17967`).
- Version 0.26.0 in the three `config.yaml`, `integrations/opencode_assist/
  manifest.json` and the four identical `CHANGELOG.md`.

## Consequences

- The agent can create folders, move/rename files and directories and delete
  one regular file or remove an empty folder, using only four bounded
  operations on relative paths inside its own account directory.
- The family gallery and admin file list show nested files as
  `dossier/sous-dossier/fichier.ext`; preview, download, selection ZIP and
  deletion work on these relative paths while root-only names (and flat
  `upload-*` attachments) keep their previous behaviour.
- Limits assumed: depth 4 segments (3 folder levels), 240 characters total,
  every segment refuses `..` (no hidden segment, no `upload-*` final), no
  recursive deletion, `move` checks the destination by `lstat` then
  `renameSync` (race window assumed without `RENAME_NOREPLACE`: the portal
  does write and delete in this folder (`upload-*` attachments, deletions),
  but no concurrent writer can create a valid destination, `upload-*` names
  being refused as destination), no cross-account move, no
  symlink traversal, no folder browsing view (the gallery is still a flat list
  of relative paths), recursive listing capped at 500 files and 2000 visited
  entries (files beyond stay on disk, reachable by relative path but absent
  from the lists), `upload-*` files cannot be moved/deleted by the agent
  (portal deletion of an attachment remains possible as before), no new npm
  or system dependency, no database of folders, and flat storage on disk is
  unchanged.
- Inline Markdown images in the chat remain limited to root files
  `/api/me/files/<nom>` (the existing `markdown.js` guard accepts a single
  segment only); nested files are reachable in the gallery and by download.
  This is recorded as a limit rather than widening Markdown rendering.

## Rejected alternatives

- **Free shell (`mv`, `rm`, `mkdir`) or a generic filesystem MCP tool**: wide
  surface, path traversal and symlink risks, breaks the literal-allowlist
  model of ADR-0049; rejected.
- **Recursive deletion (`rm -rf`)**: unbounded destructive power for a child
  account; rejected in favour of file-by-file deletion then empty `rmdir`.
- **Tree outside the portal (nested folders hidden from gallery, separate
  browser)**: the family would lose sight of produced files and the portal
  download/admin deletion/audit paths; rejected.
- **Folder metadata database or virtual folders**: adds state, migration and
  divergence from the real filesystem; the real directories under
  `/data/atelier/<compte>` are the source of truth; rejected.
- **Let the agent write absolute paths or parameterise the wrapper**: absolute
  paths and arguments would break cwd confinement; the wrapper takes no
  argument and the request carries relative paths only; rejected.

## Rollback

Remove `opencode_vscode/atelier-files.sh` and `atelier-files.mjs` (and their
`Dockerfile` copies/check/chmod lines `:174-190`), the `/etc/atelier-files.sh`
allow and the prompt section in `opencode_vscode/config/atelier-agent.json`
(`:2,187,191`), the `scripts/test-atelier-files.sh` step in
`.github/workflows/lint.yml`, and revert `family-portal.mjs` to the flat
validators and open/list/delete helpers (`:3683-3713,3811-4148,4438-4530`),
the admin `encodeFilePath` link (`:2025-2033,2124`) and `filePathUrl` in
`app.js` (`:532-542,549,1173`); remove the 0.26.0 tests from
`scripts/test-family-portal.mjs`, this ADR and its README line, restore the
DOCS and version 0.25.0 files. Files already placed in subfolders stay on disk
but would no longer be listed until moved back to the account root.
