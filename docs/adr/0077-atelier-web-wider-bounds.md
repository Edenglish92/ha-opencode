# ADR-0077 — Atelier web: wider response bounds, same family filter

- Status: accepted
- Date: 2026-12-21
- Release: 0.15.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0049 (filtered web wrapper)

## Context

ADR-0049 bounded `/etc/atelier-web.sh` prudently: at most 2 calls per answer,
8 search results, 8 000 characters of search output, a 512 KiB response body,
12 000 characters of fetch text, a ~12 s deadline and 3 redirects. The family
filter is not a content filter: it is a domain/resolver filter — Cloudflare
for Families `1.1.1.3`/`1.0.0.3` for DNS, public addresses only, pinned HTTPS
connection, SafeSearch forced (`kp=1`) on DuckDuckGo Lite
(`atelier-web.mjs:19-28,240-362`). It remains the layer that blocks adult
content, and it does not depend on the request/response size limits.

In family use the bounds truncated ordinary pages and search result lists
that were already safe, forcing several calls for a single question. The
filter decision is unchanged; only the size and count bounds are widened.

## Decision

Only the bounds are raised, in `opencode_vscode/atelier-web.mjs`
(`:39-53`):

- `MAX_RESULTS` 8 → **12**;
- `MAX_FETCH_OUTPUT_CHARS` 12 000 → **20 000**;
- `MAX_SEARCH_OUTPUT_CHARS` 8 000 → **12 000**;
- `MAX_BODY_BYTES` 512 KiB → **1 MiB** (`MAX_RAW_BYTES` stays `2 ×`);
- `DEADLINE_MS` 12 000 → **15 000**;
- `MAX_REDIRECTS` 3 → **5**;
- `ALLOWED_TYPES` adds `application/xhtml+xml`; it is also requested in the
  fetch `Accept` header and converted from HTML to text like `text/html`
  (`:686-701`), with the truncation footer `[reponse tronquee a 1 Mio]`.

The header comments of `atelier-web.mjs` (`:19-28`) and `atelier-web.sh`
(`:23-28`) state the new bounds. The filter itself is untouched: same DNS
resolvers, public-address checks, pinned connection, redirect revalidation
and SafeSearch.

The `atelier` prompt (`opencode_vscode/config/atelier-agent.json:189`) allows
**4** calls to `/etc/atelier-web.sh` per answer instead of 2, with the same
rules (no repeating the same search, no identical retry after an error); its
fetch/search schema text states the new 1 MiB body, accepted content types,
20 000-character fetch output and 12 results. `scripts/check-writer-agents.sh`
asserts `au plus 4 appels` (`:1288`) and no longer cites the old limits.
`scripts/test-atelier-web.sh:100-124` checks the new constants, the accepted
`application/xhtml+xml` type, the new footer and the absence of the old
values. `opencode_vscode_famille/DOCS.md` (« Filtered web ») documents the
new numbers and line references.

## Consequences

- Searches return up to 12 filtered results (≤ 12 000 characters) and fetched
  pages up to 1 MiB body / 20 000 characters of text, with up to 5 redirects
  and a 15 s overall deadline; an answer may use up to 4 filtered web calls.
- `application/xhtml+xml` pages are accepted and converted to text.
- The filter remains a resolver/domain filter: no content inspection, no
  POST, no API key, no static domain list (ADR-0049 unchanged on that point).
- Cost: each call may read/return more text into the agent context, and the
  deadline allows a longer wait; a larger body cap increases memory per
  concurrent request only within the wrapper's existing per-call process.

## Rejected alternatives

- **Content inspection** — out of scope of ADR-0049 and of the wrapper's
  resolver/domain filter; it would need a new classification service and
  policy.
- **POST requests or API keys** — the wrapper stays a read-only GET fetcher
  through the family filter; adding write methods or credentials widens the
  attack surface and was not requested.
- **A static domain allowlist** — maintenance burden and false exclusions;
  the family DNS + public-address filter already decides reachability.
- **Removing the bounds entirely** — a 1 MiB body and 20 000-character output
  stay bounded, as do calls (4), redirects (5) and the 15 s deadline.

## Rollback

Restore the previous constants and `Accept`/content-type handling in
`opencode_vscode/atelier-web.mjs` (8 results, 8 000/12 000 characters, 512 KiB,
12 s, 3 redirects, no `application/xhtml+xml`, old footer), the « au plus 2
appels » prompt and its schema text in `atelier-agent.json`, the old
`check-writer-agents.sh` and `test-atelier-web.sh` values, the header comments
and the `DOCS.md` « Filtered web » paragraph, then remove this record and its
line in `docs/adr/README.md`. The filter itself is unchanged.
