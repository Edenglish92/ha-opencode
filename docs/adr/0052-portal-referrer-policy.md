# ADR-0052 — Family portal: `Referrer-Policy: same-origin` so form POSTs keep a real `Origin`

- Status: accepted
- Date: 2026-12-19
- Release: 0.12.1
- Supersedes: — · Superseded by: —

## Context

The family portal verifies every state-changing POST with `checkOrigin`
(`opencode_vscode/family-portal.mjs:859-871`): the request's `Origin` header
must be an `http`/`https` URL whose host equals the request's `Host` header.
Since ADR-0050, all portal responses also carry
`Referrer-Policy: no-referrer` (`opencode_vscode/family-portal.mjs:62-68`).

On `https://famille.orcel.org`, the login form POST received **403
« Origine refusée. »**. The Fetch standard defines the `Origin` header of a
navigation request (`mode: navigate`, method other than `GET`/`HEAD`) from the
referrer policy: with `no-referrer` the serialized origin is the opaque
`null`, and a Chromium test on the real route confirmed the browser sends
`Origin: null` for the form submission. The `Host` was correct
(`:authority: famille.orcel.org`; cloudflared keeps the public Host), so the
host comparison failed only because `Origin` was `null`. Accepting `Origin:
null` is not an option: sandboxed frames, `data:` documents and cross-origin
redirects also send it, which would nullify the origin check.

## Decision

Set `'Referrer-Policy': 'same-origin'` in `SECURITY_HEADERS`
(`opencode_vscode/family-portal.mjs:62-68`), the single definition spread by
`sendResponse` and the file download path. Keep `checkOrigin` unchanged
(protocol `http`/`https` and `parsed.host === Host`,
`opencode_vscode/family-portal.mjs:859-871`); no tolerance is added.

## Consequences

- A same-origin form POST (login, TOTP, admin actions) sends the real origin,
  e.g. `Origin: https://famille.orcel.org`, matching `Host`, and passes the
  origin check while still requiring the per-session CSRF token.
- Cross-origin destinations receive no `Referer`; same-origin navigations
  may now send a same-origin `Referer` (documented by the Fetch standard).
- `Origin: null` and any foreign host remain refused with 403; the tests in
  `scripts/test-family-portal.mjs` cover both and the matching-host case.
- The header remains defined once for all responses, including streamed file
  downloads.

## Rejected alternatives

- **Keep `no-referrer` and accept `Origin: null`**: defeats the origin check
  for sandboxed or redirected cross-origin requests.
- **`Referrer-Policy: origin`**: sends the origin (not the path) to external
  destinations as well, more exposure than needed.
- **`Referrer-Policy: unsafe-url`**: leaks full same-origin paths externally.
- **Remove the origin check and rely on CSRF alone**: weakens the defence in
  depth the portal documents (ADR-0050).

## Rollback

Restore `'Referrer-Policy': 'no-referrer'` in `SECURITY_HEADERS`
(`opencode_vscode/family-portal.mjs:62-68`) and update the assertions in
`scripts/test-family-portal.mjs`; this is only viable together with another
same-origin control that does not depend on a navigable `Origin` (for example
`Sec-Fetch-Site` plus the existing CSRF token). Remove this record and its line
in `docs/adr/README.md`; if 0.12.1 is not published, delete its CHANGELOG
section and downgrade the versions as stated in ADR-0048.
