# ADR-0055 — Family portal: attachments in a thread

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.1
- Supersedes: — · Superseded by: —

## Context

Until 0.13.0 the family portal accepted text only: a member could describe a
photo or a document but not send it, and the `atelier` agent could read only
files it had produced itself in `/data/atelier/<compte>` (ADR-0049/0053/0054).
The agent has `read` on relative paths of its session directory and the model
may read images, but the portal already serves a web surface with strict
rules: no OpenCode API relay, imposed agent and directory, per-account
isolation, CSRF/origin checks, and file downloads confined under the account
directory (ADR-0050/0054). Accepting user files therefore needs its own
validated write path, bounded in size, memory, concurrency and quota, without
turning the portal into a general file host or a relay to OpenCode.

`/app` is the only member entry point, and OpenCode's gallery previously listed
only `.pptx`, `.png`, `.svg` and `.html` (`family-portal.mjs:110-120,1851-1860`).
A file dropped into the account directory must not become an executable web
surface: SVG/HTML/PDF/Office/archives were explicitly unsupported.

## Decision

### Upload route and validation

Add `POST /api/me/threads/<id>/attachments` (`family-portal.mjs:3493-3610`,
routing `4261-4273`). It requires an authenticated session, checks `Origin` and
`X-CSRF-Token` (`guardOriginAndCsrfJson`, `2786-2800`), and restricts the thread
to the authenticated account (`findThreadById`, `2267-2271`; `404` otherwise).
The request body is the raw file; the original name comes from `?name=…`
(`URLSearchParams` decoded) or the encoded `X-File-Name` header
(`3509-3520`). It is validated as untrusted input: 1–255 characters, no
control characters, no slash/backslash, no `..`, no leading dot, basename only
(`parseUploadName`, `225-253`, `400` otherwise). Only these extensions are
accepted (`69-81`):

- images: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`;
- text documents: `.txt`, `.md`, `.csv`.

Other extensions (`.svg`, `.html`, `.pdf`, `.docx`, `.zip`, `.exe`, …) are
refused with `415` and an explicit message (`244-251`). Content is checked
against the declared kind (`validateUploadContent`, `291-313`): PNG signature
`89 50 4E 47 0D 0A 1A 0A`, JPEG `FF D8 FF`, WEBP `RIFF....WEBP`, GIF
`GIF87a`/`GIF89a` (`matchesImageMagic`, `255-278`); text files must be valid
UTF-8 and contain no NUL or forbidden control byte (`isValidTextUpload`,
`280-289`, fatal `TextDecoder`). Empty files (`400`) and mismatched content
(`415`) are refused before any write.

The body is limited to **5 Mio** (`MAX_ATTACHMENT_BYTES`, `61`): an announced
`Content-Length` above the limit is rejected immediately (`413`, `3542-3549`)
and `readBodyBuffer` enforces the same limit on the actual bytes for a missing or
understated `Content-Length` (`1174-1246`, `3562-3579`). Errors on this route are
returned as JSON `{ok:false,error:…}`; the `HttpError` raised while reading the
body is caught in the route itself (`3567-3579`) instead of falling through to
the plain-text generic handler (`4390-4400`).

`readBodyBuffer` also listens to `aborted` and `close`, rejects an incomplete
body (`400`) and enforces a per-upload global timeout
(`UPLOAD_BODY_TIMEOUT_MS = 15000`, override `uploadBodyTimeoutMs` for tests,
`65,1363,1236-1244`). All listeners and the timer are removed in every exit
(`cleanup`, `1184-1201`); on timeout the request is destroyed. The route wraps
every path after acquiring the account slot in `try … finally` so the slot is
released even on an aborted or timed-out upload (`3528-3535,3536-3609`).

### Storage, quota and concurrency

The file is written in the account directory, resolved with `realpath`
(`ensureAccountDir`, `1827-1849`), under a server-generated name
`upload-<16 hex>.<ext>` (8 random bytes, `writeAttachmentFile`, `2028-2064`),
never the client name. Creation is exclusive (`wx`), regular file checked by
`fstat`, mode `644`, with a path containment check (`2031-2053`). The response
is JSON `{ok:true,name,size,kind}` with `kind` `"image"` or `"document"`
(`3601-3606`).

Quota is per account, checked **before reading the body** and re-checked after
reading before writing (`accountAttachmentStats` / `attachmentQuotaExceeded`,
`1980-2013`, `3550-3561,3585-3589`): at most **100 `upload-*` files** or
**100 Mio** cumulated in the account directory (`62-63`); exceeding it returns
`409` JSON. At most **one upload is in flight per account**
(`MAX_CONCURRENT_UPLOADS_PER_ACCOUNT = 1`, `64`, `acquireUploadSlot` /
`releaseUploadSlot`, `2015-2026`); a concurrent attempt gets `429` JSON
(`3528-3535`), bounding memory to 5 Mio per account rather than N × 5 Mio.

`auth.log` records only `attachment` with result `uploaded` or `quota`, never the
original name or content (`3558,3586,3600`).

### Gallery and UI

Uploaded raster images are listed and served inline by the existing gallery:
`ALLOWED_FILE_EXTS` gains `.jpg/.jpeg/.webp/.gif` (`110-120`),
`rasterImageType`/`logicalFileType`/`downloadFileSpec` map them to
`image/jpeg`, `image/webp`, `image/gif` and inline disposition (`798-832`).
`.txt/.md/.csv` are intentionally absent from `ALLOWED_FILE_EXTS`: they are
readable by the agent with `read` but are not listed or downloadable through
the gallery (`1851-1860`).

`/app` adds a « Joindre » file input (`accept` images, `.txt,.md,.csv`,
`multiple`) and a list of selected files with a remove button
(`family-portal.mjs:760-769`). The client keeps at most **3** files per message
(`app.js:157,266-309`), uploads them sequentially with the session CSRF token,
appends one technical line per stored attachment to the user text
`[Pièce jointe : upload-….ext — utilise read pour la consulter]`
(`app.js:250-252,683-725`), refuses an empty text without any attachment,
checks the 4 000-character limit including those lines, disables the submit
button during the upload and displays server errors in `#error` without
clearing the message (`app.js:641-761`). All rendering uses `textContent`.

The `atelier` agent prompt gains a « Pièces jointes » section: the user may
attach `upload-*` images and text documents in the session directory; the
agent reads them with `read`, may see images, uses their content, cites the
exact file name, does not rename or delete them and keeps them in the
directory (`opencode_vscode/config/atelier-agent.json:189`); permissions are
unchanged (no new tool or path, `5-187`).

### Lifecycle of uploaded files

Uploaded files live in `/data/atelier/<compte>/` alongside the files produced
by the agent. Deleting a thread removes only its `accounts.json` record, its
in-memory state and its OpenCode session (best effort); it does **not** delete
any file of the account directory (`handleMeThreadDelete`,
`family-portal.mjs:3612-3643`). Disabling an account clears its session
mappings and invalidates sessions, without deleting files
(`3754-3798`); there is no account-deletion route. Attachments therefore
survive thread deletion and account disabling, remain in `/data` backups, and
count against the account quota until removed from the filesystem.

## Consequences

- Members can send photos and text documents to the agent in a thread; the
  agent can open them from its own session directory and mention their stored
  names.
- Upload memory is bounded by the 5 Mio limit and one in-flight upload per
  account; quota is bounded by 100 files / 100 Mio; aborted and timed-out
  uploads release the slot and cannot wedge later uploads.
- Raster images uploads appear in the per-person gallery and the admin files
  view; text attachments stay invisible to the gallery, as intended.
- Limits accepted: no PDF, Office, SVG, HTML or archive; no server-side image
  conversion or dimensions check beyond magic bytes; no vision model is forced
  by the profile (the agent may read an image only if its model supports it);
  quotas are code constants, not options; original names are not preserved
  (they appear only in the client before upload, while the message cites the
  generated `upload-<hex>.<ext>` name); files are not deleted with the thread
  or with account disabling; quota includes every file of the account
  directory, not only `upload-*`.

## Rejected alternatives

- **Send files as base64 inside the message JSON**: multiplies memory by ~4/3
  and ties file bytes to the 4 000-character message and to the OpenCode prompt
  payload; a binary body with a 5 Mio cap is simpler to bound.
- **Keep the original file name**: traversal, collisions, Unicode and shell
  quoting hazards; the generated `upload-<hex>.<ext>` name is opaque and
  confined.
- **Trust the extension or client `Content-Type`**: a `.png` can be HTML or
  script; magic bytes and UTF-8 validation close that gap.
- **Accept PDF/Office/SVG/HTML/archives**: parser attack surface and active
  content in the gallery; the family need is photos and plain text.
- **Store uploads outside the account directory** (`/tmp`, `/share`): breaks
  per-account isolation and `read`-relative agent access.
- **Serve text attachments through the gallery**: not needed for the agent and
  would expose member notes in a download surface; `.txt/.md/.csv` stay out of
  the allowlist.
- **Unbounded concurrent uploads or no body timeout**: N requests would retain
  N × 5 Mio and a stalled socket would hold the account slot forever; the
  per-account slot, abort/close listeners and 15 s timeout bound both.

## Rollback

Restore `opencode_vscode/family-portal.mjs`, `family-portal/app.js`,
`family-portal/app.css`, `opencode_vscode/config/atelier-agent.json` (prompt
without the « Pièces jointes » section) and
`scripts/test-family-portal.mjs`. Uploaded files already written under
`/data/atelier/<compte>/upload-*` can stay harmless (the previous portal does
not list them unless their extension was already allowed, and `.txt/.md/.csv`
are ignored by the gallery) or be removed manually from the account directory.
Remove this record and its line in `docs/adr/README.md`; if 0.13.1 is not
published, delete its CHANGELOG section and downgrade the versions as stated in
ADR-0048.
