# ADR-0093 — Family portal: download the selected files as a ZIP archive

- Status: accepted
- Date: 2026-12-26
- Release: 0.25.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0069

## Context

ADR-0069 gave `Ma galerie` (`/app/files`) and `Fichiers des comptes`
(`/admin/files`) a selection bar and batch deletion, but a selection could
only be deleted: a member wanting several produced files had to download them
one by one from the cards, and the admin had no way to retrieve a set of files
across accounts in one action. The portal is dependency-free (no npm runtime
package, no `zlib` requirement for a stored archive) and streams every file
download from an already-opened descriptor (`sendFileDownload`,
`opencode_vscode/family-portal.mjs:3948-3967`), so the batch download must
keep the same containment and streaming properties.

## Decision

**Add two POST JSON routes that stream a stored (method 0) ZIP archive of the
selection, plus one button in each selection bar, extending ADR-0069 without
changing the deletion routes or their messages.**

### Server routes (`opencode_vscode/family-portal.mjs`)

- **`POST /api/me/files/download`** (`handleMeFilesDownload`,
  `family-portal.mjs:4472-4489`; routed at `:7167-7174` after the delete route
  and before the generic GET `/api/me/files/` branch) requires an
  authenticated member (`requireAuthApi`), a JSON body bounded by
  `MAX_API_BYTES` (`:95`), Origin and CSRF (`guardOriginAndCsrfJson`), and
  `{names: string[]}` validated by the existing `validateDeleteNames`
  (`:4310-4332`): 1 to 100 unique names, each passing `isValidFileName`
  (`:3661-3669`). Any invalid shape, duplicate or name returns `400` with the
  unchanged messages; another method returns `405`. This member branch keeps
  intercepting every method: a valid file name always has a listed extension,
  so `download` (no extension) can never name a file of `/api/me/files/<nom>`
  — the single-file route is not shadowed.
- **`POST /api/admin/files/download`** (`handleAdminFilesDownload`,
  `:4491-4506`; routed at `:7037-7040` inside the existing admin gate, after
  the admin delete route and before the GET `/api/admin/files*` branch)
  accepts `{items: [{account, name}]}` validated by the existing
  `validateAdminDeleteItems` (`:4358-4394`): 1 to 100 unique account+name
  pairs, the account must exist in `accounts` and pass `isValidUsername`
  (unknown account → `400`, same as the admin deletion route), the name passes
  `isValidFileName`. The admin role gate (`401`/`403`) is the router's; CSRF
  and Origin are checked as above. **Only `POST` is intercepted**
  (`pathname === '/api/admin/files/download' && method === 'POST'`): `GET`
  falls through to the existing `/api/admin/files*` handling, which treats
  `download` as an account name (`404` « Compte introuvable. » when no such
  account exists, the file list if one is created), so `GET
  /api/admin/files/download` keeps its pre-0.25.0 behaviour; other non-`GET`
  methods on that path still return `405` from that branch.
- **One ZIP download at a time per account**
  (`MAX_CONCURRENT_DOWNLOADS_PER_ACCOUNT` `:116`, `downloadInFlight` `:2986`,
  `acquireDownloadSlot` `:3969-3974`, `releaseDownloadSlot` `:3976-3980`,
  mirroring the upload limiter): `sendZipSelection` acquires a slot for every
  distinct account of the selection before any file is opened (`:3998-4009`);
  if one account already has a ZIP in flight it releases the slots it took
  and answers `429` JSON `{ok:false, error:"Un autre téléchargement d'archive
  est déjà en cours. Réessayez dans un instant."}` (`:4001-4005`, same shape
  and status as the upload refusal). All slots are released in a `finally`
  (`:4198-4200`).
- **Streaming ZIP writer** (`sendZipSelection`, `:3992-4201`; helpers
  `crc32Update` `:2040-2046`, `zipDosDateTime` `:2048-2055`,
  `isSafeZipEntryName` `:2060-2069`, `writeZipChunk` `:2072-2099`):
  - **Preflight, no descriptor kept**: each entry is checked then opened with
    `openAccountFile` (`:3756-3788`: account directory by descriptor with
    `O_DIRECTORY|O_NOFOLLOW`, file opened through `/proc/self/fd/<dirfd>/<name>`
    with `O_NOFOLLOW`, `fstat` regular-file check), its `stats` are read and
    **the descriptor is closed immediately** (`:4025-4030`), before the next
    entry: no fd is carried between entries. Missing, invalid or refused
    entries are skipped and counted in `X-Files-Skipped`; if none remains the
    response is `404` JSON `{ok:false, error:'Fichier introuvable.'}` carrying
    the `X-Files-Skipped` header (`:4039-4043`). The sum of `stats.size` is
    compared to `MAX_DOWNLOAD_TOTAL_BYTES` (`:114`, 100 MiB, like
    `MAX_UPLOAD_TOTAL_BYTES`); an excess returns `413` JSON
    `{ok:false, error:'Sélection trop volumineuse (max 100 Mo).'}` — also with
    the `X-Files-Skipped` header — before any byte is sent (`:4044-4052`).
    The total of bytes actually read is checked again during the stream
    (`:4120-4122`); if exceeded the response is destroyed.
  - **Archive**: method `store` (0), no dependency, no `zlib`. Local headers
    `0x04034b50` with flags `0x0808` (bit 3 data descriptor + bit 11 UTF-8),
    CRC and sizes zero in the local header, DOS date/time from the preflight
    `mtime`; **each file is reopened just in time** with `openAccountFile`
    for its own entry (`:4075-4080`), read with
    `fs.createReadStream(path, {fd, autoClose:true})`, closed before the next
    entry (O(1) descriptor per request: at most the account directory fd and
    the current file fd), with back-pressure (`write` false → wait for
    `drain`, `writeZipChunk`); data descriptor `0x08074b50` with the CRC and
    real sizes of the bytes actually read; central directory `0x02014b50` and
    EOCD `0x06054b50` with exact offsets/sizes. Entry names are checked again
    (`isSafeZipEntryName`: no `\`, no `:`, no NUL, no empty/`.`/`..` segment,
    no leading `/`); admin entries use the validated `<compte>/<nom>` prefix.
  - **Response headers**: `Content-Type: application/zip`,
    `Content-Disposition` via `contentDisposition('attachment', <nom>)`
    (`:2013-2017`), `X-Content-Type-Options: nosniff`,
    `Cache-Control: no-store`, `X-Files-Skipped: <n>` (on the `200` stream and
    on the `404`/`413` JSON responses), no `Content-Length` (chunked).
    Archive names: `atelier-fichiers.zip` (member),
    `atelier-fichiers-comptes.zip` (admin).
  - **Cleanup and failures**: the descriptor handed to the stream is closed by
    `autoClose` and awaited before the next entry; a stream is destroyed and
    awaited on error or response close; a closed response aborts the loop and
    destroys the current stream; an `openAccountFile` failure during the
    stream (residual race below) throws, destroys the response and releases
    the slots.
  - **Residual race (accepted)**: between the preflight and the just-in-time
    reopen, a file can be deleted or replaced in the account directory. The
    reopen then fails or returns a different file: the response is destroyed
    mid-archive, leaving a truncated ZIP for the client, never a descriptor
    leak or an out-of-directory read (the reopen goes through the same
    `openAccountFile` containment). The 100 MiB cap was computed on the
    preflight sizes; the in-stream total check bounds the bytes actually sent.
    This mirrors the single-file download, where the file can change between
    the listing and the click.
  - **Logging**: no new `auth.log` event for a download, like the single-file
    download; the deletion events are untouched.

### Markup and client

- `renderFilesPage` (`family-portal.mjs:1875-1949`) adds
  `<button type="button" id="gallery-download-selected" class="primary"
  disabled>Télécharger la sélection</button>` (`:1908`) before
  `#gallery-delete-selected` and `data-download-url="/api/me/files/download"`
  on `#gallery` (`:1912`). `renderAdminFilesPage` (`:2101-2190`) adds
  `#admin-files-download-selected` (`:2168`) before
  `#admin-files-delete-selected` and
  `data-download-url="/api/admin/files/download"` on `#admin-files` (`:2174`).
- `opencode_vscode/family-portal/app.js`: shared `triggerBlobDownload`
  (`:779-806`) creates an `<a download>` in the DOM (never `innerHTML`),
  clicks it, removes it and revokes the object URL after 1 s; shared
  `downloadSelectedFiles` (`:808-900`) posts JSON with `Content-Type:
  application/json`, `Accept: application/zip, application/json`,
  `X-CSRF-Token` and `credentials: 'same-origin'`, redirects to `/login` on
  `401`, shows `Téléchargement impossible. …` in `#gallery-error` /
  `#admin-files-error` on HTTP or network errors — an unparsable error body
  (e.g. a `500` in plain text) falls back to `HTTP <status>` instead of
  leaking a `SyntaxError`, as `requestJson` does — reads the filename from
  `Content-Disposition` (`filename="…"`, fixed fallback
  `atelier-fichiers.zip` / `atelier-fichiers-comptes.zip`), reads
  `X-Files-Skipped` and writes `N fichier(s) téléchargé(s).` plus
  ` M fichier(s) ignoré(s).` (N = selected − skipped) in
  `#gallery-action-status` / `#admin-files-action-status`, and appends
  ` M fichier(s) ignoré(s).` to the error message when the header is `> 0`
  on a `404`/`413` response; it then clears the error and restores the button.
  `initGallery` (`:938-1571`) and `initAdminFiles` (`:1573-1992`) enable the
  button with the same criterion as deletion (`updateSelectionUI`
  `:1299-1301`; `updateSelection` `:1667-1669`), disable it while preparing
  (`downloading` flag), send `{names}` (visible selected names) or
  `{items:[{account,name}]}` (visible selected items) and keep the selection
  after success (`:1525-1545`, `:1945-1971`).
- `opencode_vscode/family-portal/app.css` is unchanged: `.primary` already
  exists (`app.css:511-521`) and the mobile rule `button { min-height: 44px;
  min-width: 44px }` (`app.css:2645-2682`) already covers the new buttons.
  CSP is unchanged, no inline script, no external resource.

### Tests (`scripts/test-family-portal.mjs`)

- ZIP reader helpers `testCrc32` (`:2662-2671`), `parseZipArchive`
  (`:2675-2744`) and `assertZipEntry` (`:2746-2763`) check EOCD, central
  directory, local headers, flags, store method, zeroed local CRC/sizes, data
  descriptors, CRC32 and byte-for-byte content.
- Member route test (`:2765-2960`): 401, 405 (GET/PUT), 403 CSRF/Origin, 400
  shapes/duplicates/invalid names, 404 when nothing is found (with
  `X-Files-Skipped`), archive headers (`Transfer-Encoding: chunked`, no
  `Content-Length`) and content (accented and empty files),
  missing/symlink/directory skipped with `X-Files-Skipped`, an `a:b.png` file
  skipped and counted and absent from the archive, 413 with a sparse 100 MiB+1
  file (header kept), unchanged `auth.log`.
- Admin route test (`:2962-3158`): 401, 403 for a member, `GET` falling back
  to the account lookup (`404` « Compte introuvable. »), `PUT`/`DELETE` `405`,
  403 CSRF/Origin, 400 shapes including unknown account, 404 when nothing is
  found (with `X-Files-Skipped`), multi-account `<compte>/<nom>` archive,
  skipped missing/symlink, 413 (header kept), unchanged `auth.log`.
- Descriptor test (`:3183-3252`, helpers `selfFdCount` `:527-529` and
  `installFdWatch` `:534-596`): a member and an admin archive of 12 files never hold more than
  two descriptors at once (account directory + current file), every
  descriptor traced is closed, each file is reopened per entry, and
  `/proc/self/fd` returns to its baseline after both downloads.
- Interruption and concurrency test (`:3254-3328`): with a first ZIP response
  paused (server held in back-pressure), a second POST on the same account
  gets `429`; the client is then cut off after the first bytes of a 16 MiB
  entry, the server answers again, the slot is released and `/proc/self/fd`
  returns to its baseline.
- UI tests: markup and `data-download-url` (`:13935-13984`), gallery VM
  download (`:13986-14196`) and admin VM multi-account download
  (`:14198-14361`): disabled at zero, enabled with selection, POST URL and
  headers, anchor download and deferred revoke, `X-Files-Skipped` status,
  HTTP/network errors, non-JSON `500` body (`HTTP 500`), skipped count added
  to `404`/`413` error messages, 401 redirect, selection kept, button
  restored.

## Consequences

- Members and admins can download a selection of up to 100 files as one ZIP
  archive, streamed without buffering the files in memory, without holding
  more than O(1) descriptors and without any new dependency; containment
  stays the descriptor-based `openAccountFile` path.
- The selection is kept after a download, so the user can download and then
  delete the same selection; the deletion routes and their messages are
  unchanged.
- Limits assumed: no ZIP64 (entries and archive below 4 GiB, guaranteed by
  the 100 MiB total cap), 100 MiB total cap, one simultaneous ZIP download per
  account, store method only (no compression), no resume/range support, no
  per-download audit event, and the preflight/reopen race (a file removed
  between the two truncates that download).
- Cost: two POST routes, one streaming writer, four small helpers and two
  slot helpers, two buttons and two client helpers, seven new tests.

## Rejected alternatives

- **A ZIP npm library (`archiver`, `jszip`)**: adds a runtime dependency to a
  dependency-free portal and buffers or compresses unnecessarily; rejected.
- **Deflate via `zlib`**: compression is not needed for a local download and
  would add CPU and complexity; store keeps the writer small and exact.
- **Keep the preflight descriptors open for the whole stream**: simpler but
  holds one descriptor per selected file (up to 100 per request) for the
  duration of the archive; rejected in favour of closing after the preflight
  and reopening each file just in time, accepting the documented race.
- **Reuse the single-file GET route with a query list**: a GET with a long
  list would bypass the JSON body bound and CSRF/Origin POST guard; rejected.
- **Buffer the archive in memory before sending**: defeats the existing
  streaming download design and the 100 MiB cap; rejected.
- **Log a new `file_download` event**: the single-file download logs nothing;
  adding an event would change the audit surface without a request; rejected.

## Rollback

Remove the two routes and handlers (`family-portal.mjs:4472-4506`,
`:7037-7040`, `:7167-7174`), `sendZipSelection` (`:3992-4201`), the ZIP
helpers (`:2021-2099`), the download slot helpers (`:3969-3980`),
`MAX_DOWNLOAD_TOTAL_BYTES` (`:114`) and
`MAX_CONCURRENT_DOWNLOADS_PER_ACCOUNT` (`:116`) with `downloadInFlight`
(`:2986`); remove the two buttons and `data-download-url` attributes (`:1908`,
`:1912`, `:2168`, `:2174`); remove `triggerBlobDownload`/`downloadSelectedFiles`
and the click handlers in `app.js` (`:779-900`, `:1525-1545`, `:1945-1971`);
remove the 0.25.0 tests and their helpers
(`scripts/test-family-portal.mjs:495-596`, `:2662-3328`, `:13935-14361`);
delete this record and its line in
`docs/adr/README.md`. No data migration; ADR-0069 deletion stays intact.
