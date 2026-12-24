# ADR-0083 — Atelier web: Wikimedia Commons images and inline display in the family portal

- Status: accepted
- Date: 2026-12-23
- Release: 0.19.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0049, ADR-0077 (filtered web wrapper)

## Context

The family `atelier` agent can search and fetch filtered text through
`/etc/atelier-web.sh` (ADR-0049, ADR-0077) and generate images through
`/etc/atelier-image.sh` (ADR-0079), but it cannot retrieve a real photograph,
logo or illustration from the web to illustrate an answer or a document. Its
web types were limited to `search` and `fetch`, both text-only
(`opencode_vscode/atelier-web.sh:14-43,112-136`,
`opencode_vscode/atelier-web.mjs:52-91`), and the portal Markdown parser had
only text, links and code (`opencode_vscode/family-portal/markdown.js:104-123`).

A real measurement on 2026-12-23 from the container (no API key, descriptive
User-Agent `AtelierFamilial (family portal; https://github.com/Edenglish92/ha-opencode)`, without a version number)
confirmed that Wikimedia Commons is usable without credentials:
`GET https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=…&gsrlimit=12&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiextmetadatafilter=Artist|LicenseShortName|LicenseUrl|ObjectName|Credit&format=json&formatversion=2`
returns HTTP 200 JSON with `query.pages[]` (ordered by `index`), each carrying
`title`, `imageinfo[0].url` on `upload.wikimedia.org`, `descriptionurl` on
`commons.wikimedia.org`, `size`, `width`, `height`, `mime` and
`extmetadata` (`Artist`, `LicenseShortName`, `LicenseUrl`, `ObjectName`,
`Credit`); a 12-result response was about 14 KB. Observed MIME types were
`image/jpeg`, `image/png`, `image/webp` (and `image/gif`, rejected by the
chosen scope); observed files ranged from 15 KB to 40 MB and 335 px to 16 383
px, so most search hits are too large and need bounded skipping. Direct
downloads from `upload.wikimedia.org` returned the expected `image/*`
Content-Type and magic bytes (`FF D8 FF` for JPEG, `89 50 4E 47 0D 0A 1A 0A`
for PNG, `RIFF…WEBP` for WebP); the URL carries tracking query parameters
(`utm_source=…`). Intermittently the API answered HTTP 200 with
`{"error":{"code":"cirrussearch-too-busy-error","info":"Search is currently too
busy…"}}`; a bounded retry succeeds. No key, account or paid service is
required, and the family DNS/public-address/pinned-HTTPS wrapper rules can be
kept unchanged.

## Decision

### New `image` request type in the existing wrapper

- `/etc/atelier-web.sh` keeps its argument-free protocol and
  `.atelier-web-request.json`; `image` is added to the accepted types:
  `{"type":"image","query":"…","max":2}`. `query` follows the existing 1–200
  printable-character/no-control rule, optional `max` is an integer 1–2
  (default 2), unknown fields and any agent-supplied `url` are refused. The
  `jq` validation and the Node validation stay at parity
  (`opencode_vscode/atelier-web.sh:14-43,112-136,182-187`,
  `opencode_vscode/atelier-web.mjs:52-91,189-214`); `--validate` exposes the
  Node validator for the test suite.
- The wrapper header no longer claims that the wrapper never writes files:
  `search` and `fetch` still only write stdout, while `image` writes PNGs in
  the session directory (`opencode_vscode/atelier-web.sh:27-43`).

### Network, candidate and download bounds

- Same network rules as the existing wrapper: Cloudflare for Families
  `1.1.1.3`/`1.0.0.3` (A/AAAA), public addresses only, pinned HTTPS
  connection, redirects revalidated and re-resolved, HTTPS and GET only
  (`opencode_vscode/atelier-web.mjs:71,248-410,414-425,427-561,579-640`). In addition
  the Commons search only allows `commons.wikimedia.org` and each file download
  only `upload.wikimedia.org`, including after redirects
  (`opencode_vscode/atelier-web.mjs:79-82,573-640,982-1004`).
- The global deadline is 30 s; the Commons search makes up to four bounded
  attempts on `cirrussearch-too-busy-error` within that deadline; at most 12
  candidates are examined, in `index` order, skipping files whose declared MIME
  type, size (> 2 MiB) or dimensions (> 2048 px per side) do not fit, and
  continuing to the next candidate after a download/validation failure, until
  `max` valid images are produced
  (`opencode_vscode/atelier-web.mjs:63-88,913-1041,1378-1431`). No resizing is
  performed: an oversized file is refused. What is bounded at 30 s is precisely:
  the network calls (Commons API, downloads, redirects) and every Chromium wait
  (`import`, launch, `newContext`, `setOffline`, `route`, `newPage`,
  `setContent`, decode, `setViewportSize`, screenshot) through `withDeadline`
  (`Promise.race` on the remaining time; a function task is not started once
  expired, and an already-created promise gets a `.catch` handler so no
  unhandled rejection leaks). Local filesystem operations in `writePngExclusive`
  are **not** preempted by the 30 s race: each step (`writeFile`, `chmod`,
  `link`, `rm`) is awaited to completion. The remaining time is checked before
  `writeFile`, `chmod` and `link` only
  (`opencode_vscode/atelier-web.mjs:1347,1349,1351`); the removal of the
  temporary (`await fs.rm(tmp, { force: true })`, `:1363-1367`) is not subject
  to the deadline and always executes. That normal removal is asynchronous and
  awaited (`:1364`); only the fallback cleanup on failure (`cleanupTmp`,
  `rmSync`, `:1326-1332`) is synchronous. No temporary or unnamed
  `image-web-N.png` survives an expiry. Context/browser closures always run
  with their own fresh `SHUTDOWN_CLOSE_MS = 5000` budget each (`closeQuietly`, at most 10 s after the
  30 s deadline), even when the main deadline is expired, errors swallowed.
  The wrapper adds an external hard `timeout -k 5 45` around Node for `image`,
  the final filet for a pathological local block (30 s + 10 s < 45 s;
  `opencode_vscode/atelier-web.mjs:1121-1151,1174-1318,1320-1376`,
  `opencode_vscode/atelier-web.sh:71-72,191-198,214-225`).
- Each downloaded body is ≤ 2 MiB (rejected above, not truncated) and its
  Content-Type must be `image/jpeg`, `image/png` or `image/webp`; the actual
  bytes must parse as the matching raster format (magic bytes and dimensions,
  `opencode_vscode/atelier-web.mjs:1043-1172`). Chromium (already present in
  the image) loads the bytes without a data URL: a `context.route` handler
  intercepts the synthetic URL `https://atelier-web.invalid/image`
  (`IMAGE_ROUTE_URL`, `:70`) and serves the buffer in memory with
  `route.fulfill({ status: 200, contentType: mime, body: imageBuffer })`
  (`:1219-1246`); `data:`, `blob:` and `about:blank` continue and every other
  URL is aborted. `context.setOffline(true)` is kept: checked with Playwright
  that `route.fulfill` still delivers while offline, so no network request
  leaves the context (the router answers or aborts everything; no data URL,
  avoiding Chromium's ~2 MiB data-URL limit). JavaScript is disabled; it
  checks the real decode via `img.decode()`/`naturalWidth`/`naturalHeight`,
  screenshots to PNG and the PNG is verified as 8-bit and within 2048 px
  (`opencode_vscode/atelier-web.mjs:1174-1302`). Chromium applies EXIF
  orientation, so the stored (declared) and decoded dimensions may be swapped;
  the code does not require equality, bounds both pairs to 2048 px per side and
  captures at the decoded dimensions (WebP VP8/VP8L/VP8X dimensions are parsed
  in the same helper; `decodedDimensionsValid` is unit-tested with a swapped
  pair and WebP headers).
- Output writing is confined to the validated session directory: at most
  `max` files named `image-web.png`, then `image-web-2.png`… on collision,
  mode `644`, temporary file then atomic exclusive hard link (`fs.link`, which
  fails `EEXIST` and never overwrites an existing target, followed by
  `unlink` of the temporary). The remaining time is checked before
  `writeFile`, `chmod` and `link` only
  (`opencode_vscode/atelier-web.mjs:1347,1349,1351`); the normal temporary
  removal is awaited asynchronously (`await fs.rm(tmp, { force: true })`,
  `opencode_vscode/atelier-web.mjs:1364`), is not subject to the deadline and
  always executes, and only the failure fallback (`cleanupTmp` with
  `rmSync`, `opencode_vscode/atelier-web.mjs:1326-1332`) is synchronous; no
  partial, temporary or unnamed final file remains
  (`opencode_vscode/atelier-web.mjs:1320-1376,1444-1450`).
- stdout prints one absolute path per line and then a final line
  `IMAGES: {"images":[{"file":…,"source":…,"author":…,"license":…}]}`, where
  `source` is the Commons file page, `author` and `license` are sanitized text
  from `extmetadata` (`opencode_vscode/atelier-web.mjs:982-1041,1378-1431`).

### Portal inline display and agent prompt

- `opencode_vscode/family-portal/markdown.js:18-54,104-123,545-555` adds an
  image node for `![alt](url)` **only** when `url` is the existing gallery
  route
  `/api/me/files/<file>` (`opencode_vscode/family-portal/app.js:834,537`,
  `opencode_vscode/family-portal.mjs:5778-5785,3106-3125`), the decoded name
  has no `..`, slash, backslash, query/fragment or control character, is
  ≤ 120 characters and has a gallery raster extension
  (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`). Any other URL (`http(s)://`,
  `data:`, other path, non-raster extension, query) stays literal text. The
  image is created with `createElement`, has escaped plain-text `alt` and
  `loading="lazy"`, and the responsive `max-width: 100%; height: auto` style is
  in `opencode_vscode/family-portal/app.css:1106-1114`; CSP is unchanged,
  `img-src 'self' data:` (`family-portal.mjs:103-107`). Tests cover links,
  accepted local images, refused URLs and alt escaping
  (`scripts/test-family-portal.mjs:5845-5935`).
- The `atelier` prompt documents the `image` schema, bounds, `IMAGES:` metadata
  and inline syntax: call `image` only when the user asks for an image/photo/
  illustration or asks to illustrate a document (never for a simple question),
  at most 2 `image` calls per answer with `max` 1 or 2 and 4 images total
  (2 × 2) inside the existing 4-call web quota, re-read each PNG with `read`
  and discard an unsuitable image, cite the Commons page, author and licence,
  and display with `![description](/api/me/files/<name>)`
  (`opencode_vscode/config/atelier-agent.json:2,190`;
  `scripts/check-writer-agents.sh:1405-1416`). No permission is changed and
  the other agents are untouched.
- `opencode_vscode_famille/DOCS.md:862-959` documents the new type, the hosts
  and bounds, the `IMAGES:` output and the inline image syntax.
  `scripts/test-atelier-web.sh` covers the `jq` ↔ Node parity, the new
  bounds, the exclusive collisions, the expired-deadline paths (no unhandled
  rejection; `closeQuietly` attempted with its own budget), the missing
  `timeout` refusal and the wrapper timeout codes 124 and 137; version and
  changelog are bumped to 0.19.0 (root CHANGELOG copied to the three app
  folders).

## Consequences

- A family member asking for a photo or illustration on a topic gets a real
  Commons image converted to PNG in the session gallery, and the agent can show
  it inline in its answer with `![alt](/api/me/files/…)` while citing the
  source page, author and licence.
- Only Wikimedia Commons is reachable for this type; no key, account, paid
  service or new host is involved. Downloads stay bounded (2 MiB, 2048 px,
  12 candidates, 30 s network/Chromium budget, fresh 5 s per closure and 45 s
  hard external timeout, 1–2 files per call)
  and the existing wrapper filter and
  pinned-HTTPS rules apply unchanged.
- Content is not semantically checked: the agent re-reads each PNG when its
  model supports vision and must refuse an unsuitable image; the portal
  accepts only local gallery raster paths, never remote images or HTML.
- Cost: `atelier-web.mjs` gains image parsing/conversion/writing code, a
  `--validate` entry point for tests, one more prompt section and Markdown
  parser/CSS support; tests grow accordingly.

## Rejected alternatives

- **A general web image fetch on arbitrary hosts** — widens the network
  surface and would allow hotlinking arbitrary content; the allowlist keeps
  only Commons API and its upload host.
- **A third-party image search API or key** — not free/unattended without
  credentials; Commons needs none and was measured working without a key.
- **Rendering remote Markdown images (`https://…`, `data:`) in the portal** —
  would leak the member's IP to remote hosts and weaken the CSP; only the
  same-origin authenticated `/api/me/files/` route is rendered.
- **Resizing oversized images** — would require image processing beyond the
  existing offline Chromium conversion and silently alter files; refusing
  above 2048 px is explicit and bounded.
- **Writing directly to `/config` or an arbitrary output name/path** — the
  wrapper stays confined to the session directory and imposes `image-web*.png`.
- **Keeping the existing "no file writes" claim** — an `image` type that
  returns a usable PNG must write inside the session directory; the header and
  docs now state that only `search`/`fetch` write nothing.

## Rollback

Remove the `image` type and helpers from `opencode_vscode/atelier-web.sh` and
`opencode_vscode/atelier-web.mjs` (request branch, constants, Commons search,
download/convert/write and `--validate` mode), restore the "no file writes"
header, remove the image node/CSS from
`opencode_vscode/family-portal/markdown.js` and `app.css` (and its test), remove
the `image` paragraphs from `opencode_vscode/config/atelier-agent.json` and the
new assertions from `scripts/check-writer-agents.sh` and
`scripts/test-atelier-web.sh`, revert the `opencode_vscode_famille/DOCS.md`
sections, restore the previous version/changelog, then delete this record and
its line in `docs/adr/README.md`. The existing `search`/`fetch` behaviour and
permissions are otherwise unchanged.
