# ADR-0085 — Atelier: Openverse complement for web images, illustrated answers by default, generation on explicit request only

- Status: accepted
- Date: 2026-12-24
- Release: 0.20.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0083, ADR-0084

## Context

The user decision of 2026-12-24 changes the family `atelier` agent's image
policy: an answer from `atelier` must be **illustrated by default** (3 web
images, maximum 4, one single `image` call with `max` 1–4, default 3), a
second free web image source is added (Openverse), and image **generation**
(`/etc/atelier-image.sh`) becomes **strictly explicit-request only**. The two
earlier ADRs left a single source (Wikimedia Commons, `image` with `max` 1–2,
ADR-0083) and an implicit choice rule that could generate an image when no
suitable free image existed (ADR-0084). Bing/Google image search are
retired/closed to anonymous scripted use, and Brave Search requires a paid
key; Openverse is the remaining free, no-key image search API.

### Real measurement of Openverse (2026-12-24, from the container, no key)

- `GET https://api.openverse.org/v1/images/?q=mountain&page_size=3` returned
  **HTTP 200** `application/json` (server: cloudflare).
- Quota headers on the search response:
  `x-ratelimit-limit-anon_burst: 100/min`,
  `x-ratelimit-limit-anon_sustained: 1000/day`,
  **`x-ratelimit-limit-anon_search: 10/day`** (after three measurement
  searches the header showed `x-ratelimit-available-anon_search: 7`).
- Parameters accepted (HTTP 200): `q`, `page_size`, `mature=false`,
  `license=by,cc0`, `size=large`.
- Response JSON: `{page, page_count, page_size, result_count, results}`;
  each item exposes `id`, `title`, `foreign_landing_url`, `url`, `thumbnail`,
  `creator`, `license`, `license_version`, `license_url`, `source`, `provider`,
  `width`, `height`, `filesize`, `filetype`, `mature`, `tags`, `attribution`,
  `detail_url`. Observed `license` values: `by-sa` (2.0), `by` (4.0),
  `by-nc-nd` (2.0), `cc0` (1.0).
- **Thumbnail Accept quirk**: the thumbnail endpoint answers **HTTP 406**
  (`{"detail":"Could not satisfy the request Accept header."}`) for
  `Accept: image/jpeg,image/png,image/webp` (comma-separated, no spaces) on
  2026-12-24, while `Accept: image/jpeg, image/png, image/webp` (spaces) or
  `Accept: image/jpeg` returns 200. The wrapper therefore sends the spaced
  list for Openverse thumbnails (`OPENVERSE_IMAGE_ACCEPT`,
  `opencode_vscode/atelier-web.mjs:1234-1248`).
- **Thumbnail host and path**: `thumbnail` is
  exactly `https://api.openverse.org/v1/images/<id>/thumb/` — on
  `api.openverse.org`, the same host as the API, with the item's own `id`.
  Observed IDs are lowercase UUIDs, 36 characters
  (`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`). The
  original `url` points to third-party hosts (e.g.
  `https://live.staticflickr.com/...`) and is never downloaded.
- Two real thumbnails downloaded: 46 580 bytes, 600×398 px and 44 735 bytes,
  600×399 px; `content-type: image/jpeg`, magic bytes `FF D8 FF E0` (JPEG),
  CSP `default-src 'none'; ... sandbox`, quota header
  `x-ratelimit-limit-anon_thumbnail: 20000/day`. They are ≥ 200 px wide.
- HTTP 429/403 was not triggered (the anonymous search quota is 10/day and
  was kept for the end-to-end run); the wrapper handles any non-2xx status as
  a degradation described below. The family wrapper re-checks that
  `api.openverse.org` resolves to a public address through Cloudflare for
  Families (`1.1.1.3`/`1.0.0.3`), like every other host.

## Decision

### Wrapper: `max` 1–4, Commons then Openverse

- `{"type":"image","query":"…","max":3}`: `max` is now an integer 1–4,
  default **3** in both validators (`jq` and Node) and the Node limit is
  `MAX_IMAGE_COUNT = 4`, `DEFAULT_IMAGE_COUNT = 3`
  (`opencode_vscode/atelier-web.sh:20-23,32-47,116-123`,
  `opencode_vscode/atelier-web.mjs:68-72,204-229,1667`). Unknown fields and
  any agent-supplied `url` remain refused.
- Allowed hosts: `commons.wikimedia.org` and `upload.wikimedia.org` are
  unchanged; **`api.openverse.org`** is added for the Openverse API and its
  thumbnails, and every redirect is revalidated against the same allowlist
  (`opencode_vscode/atelier-web.mjs:86-102,588-663,1149-1177,1585-1623`).
  `setOffline(true)`, the in-memory `context.route`/`route.fulfill` handler
  and the absence of data URLs are unchanged (`:1424-1447`).
- **Flow** (`opencode_vscode/atelier-web.mjs:1625-1651`): Wikimedia Commons
  is queried first with the existing code and up to `max` images. If and
  only if Commons produced fewer than `max` valid images
  (`openverseNeeded`, `:1179-1181`), Openverse is queried once
  (`https://api.openverse.org/v1/images/?q=…&page_size=12&mature=false`, no
  retry loop, at most 12 candidates, `:1082-1090,1149-1177,1234-1248`) to
  complete up to `max` images in total. Openverse thumbnails are requested
  with `Accept: image/jpeg, image/png, image/webp` (spaces): measured
  2026-12-24, the endpoint answered HTTP 406 for the same list without
  spaces (`OPENVERSE_IMAGE_ACCEPT`, `:1234-1248`). The Openverse `thumbnail`
  (never `url`) is downloaded from `api.openverse.org`; its URL is kept only
  when it is exactly `https://api.openverse.org/v1/images/<id>/thumb/` for
  the item's own strict UUID `id` (36 characters, no query or fragment),
  and the same guard is re-applied to that URL and to every redirect target
  (`openverseThumbnailGuard`, `enforceUrlGuard`,
  `opencode_vscode/atelier-web.mjs:594-598,603,639,1100-1107`).
- **Metadata per image** stays `file`, `source`, `author`, `license` in the
  final `IMAGES: {"images":[…]}` line (`atelier-web.mjs:1625-1651`):
  `source` = `foreign_landing_url` (fallback `detail_url`),
  `author` = `creator` cleaned (fallback `auteur inconnu`), `license` =
  code + version formatted (`CC BY-SA 2.0`, `CC BY 4.0`, `CC0`, `PDM`…;
  the code is cleaned and bounded to 40 characters and the version to 20 by
  `cleanMetadata`; `formatOpenverseLicense`, `:1068-1080`). `mature: true`
  items and thumbnails whose host or path is not the exact item URL are
  rejected (`openverseCandidate`, `:1109-1147`). Files remain `image-web.png`,
  `image-web-2.png`… with the same bounds (body ≤ 2 MiB, ≤ 2048 px per side,
  JPEG/PNG/WebP magic checked, 8-bit PNG conversion, 30 s deadline, 5 s
  closures, 45 s hard external timeout; `:1585-1623`,
  `atelier-web.sh:75-76,219-229`).
- **Clean Openverse degradation**: any Openverse failure (network, HTTP
  403/429/quota, unreadable response, no usable candidate) is caught inside
  `supplementFromOpenverse`; a clear `[atelier-web] Openverse ignore: …`
  message is written on stderr, no retry loop is attempted, the Commons
  images already acquired are kept and stdout is produced normally when at
  least one image exists; zero total images still fails clearly
  (`opencode_vscode/atelier-web.mjs:1187-1232,1625-1651`). A Commons API
  failure itself remains fatal as before (`commonsCandidates`, `:955-1003`):
  Openverse is a complement for insufficient quantity, not a replacement for
  a Commons outage.
- No key, account, secret or new option is introduced; Openverse is used
  anonymously only.

### Agent prompt: illustrated answers, generation on explicit request

- `opencode_vscode/config/atelier-agent.json:2,190` (description and system
  string only; permissions and `steps: 45` untouched):
  - `description`: names Openverse as the complement, 3 relevant web images by
    default (maximum 4, one `image` call) and image generation only on the
    user's explicit request.
  - « Question simple ou création »: a simple question receives a text answer
    **illustrated by the web images** (3 relevant web images, maximum 4),
    **without creating a document or calling the creation wrapper**; the old
    contradictory « sans créer de fichier », « uniquement en texte » and
    « sans appeler le wrapper » wordings are gone.
  - « Images du web et affichage dans la réponse »: by default **every**
    answer (unless refusing sensitive/dangerous content or an explicit user
    request « sans image ») presents **3 relevant web images (maximum 4)**;
    **one single `image` call per answer**, `max` 3 (or 4 if useful); if
    fewer than 3 relevant images exist, only the relevant ones are shown
    without forcing off-topic images; per image: `read` re-check and refusal,
    source/author/licence citation, `![description](/api/me/files/image-web.png)`
    display (`image-web-2.png`…). The `image` request uses **subject
    keywords only**, never a name, first name or personal data (the query is
    sent to Commons and Openverse on every answer). Sources: Commons first,
    then Openverse as a complement (handled by the wrapper).
  - « Génération d'images (si demandée) »: generation is **only on the
    user's explicit request** (« génère/crée/dessine/invente une image de… »),
    **never automatic**, never a fallback when no web image is found, never
    used to illustrate an answer; without an explicit request the agent does
    not call `/etc/atelier-image.sh` and may offer « veux-tu que je génère une
    image ? » awaiting explicit agreement. The 0.19.1 clause « aucune image
    libre existante ne convient + illustration acceptée ⇒ génération » is
    removed from the prompt and from the assertions.
  - « Budget d'étapes »: the web quota remains **4 calls to
    `/etc/atelier-web.sh` per answer** (searches, fetches and images
    together), including **at most 1 `image` call** with `max` 1–4 and at
    most 4 images in total; `steps: 45` is unchanged.
- `scripts/check-writer-agents.sh:1394-1439` keeps the existing assertions
  and adds exact ones on « uniquement sur demande explicite », « Jamais
  automatique », « veux-tu que je génère une image ? », « 3 images web
  pertinentes (maximum 4) », « un seul appel `image` par réponse », Openverse,
  « mots-clés du sujet uniquement » / « jamais de nom, de prénom ni de donnée
  personnelle », plus negative checks for the removed 0.19.1 clauses.
- `scripts/test-atelier-web.sh:104-164,308,316-332,463-468,554-707` covers
  `max` 1–4 default 3 (`jq` ↔ Node parity), the Openverse host constant and
  API URL, the Openverse metadata mapping (thumbnail on `api.openverse.org`
  at the exact `/v1/images/<id>/thumb/` path, same-host other path refused,
  another id refused, non-UUID or oversized id refused, `openverseThumbnailGuard`
  direct path/query/host checks, `mature: true` refused, `creator` fallback,
  `detail_url` fallback, license formatting and cleaned/bounded code), the
  static check that `enforceUrlGuard` is called on the initial URL and on
  each redirect, the complement only when Commons produced fewer than `max`,
  and the Openverse error degradation (Commons image preserved, stderr
  message, no throw).
- `opencode_vscode_famille/DOCS.md` web, images and generation sections are
  updated with line references after this change.

## Consequences

- A family member gets an illustrated answer by default without asking for
  images; the agent makes a single web `image` call per answer, so each
  illustrated answer also sends the subject keywords to Wikimedia Commons and,
  when Commons returns fewer than `max` images, to Openverse.
- Openverse's anonymous quota is **very low for searches**: measured
  `x-ratelimit-limit-anon_search: 10/day` per IP (burst 100/min, sustained
  1000/day, thumbnails 20000/day). With the at-home shared IP, at most ten
  Openverse searches per day succeed; beyond that Openverse returns 429 and
  the wrapper degrades cleanly to the Commons images it already has (stderr
  message, no user-visible failure when Commons gave enough). No account or
  key is coded; raising this limit is a known limitation, not handled here.
- Openverse has **no SafeSearch equivalent**: the wrapper sends
  `mature=false` and discards items flagged `mature: true`, but a thumbnail
  not flagged may still be unsuitable; the agent's mandatory `read` re-check
  and refusal remain the last guard. Openverse thumbnails are ~600 px wide
  (measured 600×398 / 600×399 JPEG, tens of KB), smaller than the 2048 px
  bound but usable; they are converted to 8-bit PNG in the session directory
  like Commons images.
- Latency: when Commons yields fewer than `max` images, the 30 s global
  image deadline is shared between Commons and Openverse (no extra deadline);
  an Openverse timeout/slow response can leave the answer with fewer images
  than requested, with a clear stderr message.
- Storage: up to 4 PNG files `image-web.png`… per answer instead of 2; existing
  session/gallery retention is unchanged.
- Residual: Commons remains the only primary source; a Commons API outage
  (e.g. `cirrussearch-too-busy-error` after its bounded retries) still makes
  the request fail without trying Openverse, as in ADR-0083.

## Rejected alternatives

- **Use Openverse first or only** — Commons has reliable licence metadata and
  a much higher quota; Openverse anonymous search is capped at 10/day, so it
  fits as a complement and not a primary source.
- **Download the original Openverse `url`** — it points to third-party hosts
  (Flickr etc.), which would drastically widen the host allowlist; the
  thumbnail is served by `api.openverse.org`, already needed for the API.
- **A paid or keyed image API (Brave, Bing, Google)** — user decision:
  no key/secret; Bing/Google are retired/closed and Brave is paid.
- **Add an Openverse account/key** — no secret in the installation; the low
  anonymous search quota is documented as a limitation instead.
- **Let a Commons API error silently fall back to Openverse** — would hide
  Commons outages and turn Openverse into a primary source; kept as a
  documented residual limitation.
- **Generate images by default or as a fallback when no web image is found** —
  the user decision makes generation strictly explicit-request only; the
  wrapper `image` type and the prompt now direct every non-explicit request
  to web images (or text), with at most 4 web images and a single `image`
  call per answer.
- **Increase `steps` or the web-call quota** — not needed: one `image` call
  with `max` up to 4 fits the existing 4 web calls per answer and `steps: 45`.

## Rollback

Remove the Openverse constants/helpers and the complement call from
`opencode_vscode/atelier-web.mjs` (`OPENVERSE_*`, `formatOpenverseLicense`,
`openverseSearchUrl`, `openverseCandidate`, `openverseCandidates`,
`openverseNeeded`, `supplementFromOpenverse`, `processOpenverseCandidate`;
restore `MAX_IMAGE_COUNT = 2`, remove `DEFAULT_IMAGE_COUNT` and the
`fetchAndWriteImage` extraction if desired while keeping Commons), restore
`max` 1–2 default 2 in `opencode_vscode/atelier-web.sh` (`check_max`, header),
restore the 0.19.1 prompt wording in
`opencode_vscode/config/atelier-agent.json:190`, restore the previous
assertions in `scripts/check-writer-agents.sh` and the `max`/Openverse tests in
`scripts/test-atelier-web.sh`, revert the `opencode_vscode_famille/DOCS.md`
sections, restore version 0.19.1 in the three `config.yaml` files,
`integrations/opencode_assist/manifest.json` and the four CHANGELOG copies,
then delete this record and its line in `docs/adr/README.md`.
