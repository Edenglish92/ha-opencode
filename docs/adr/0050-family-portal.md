# ADR-0050 — Family portal: per-account sessions, TOTP and a per-person gallery

- Status: accepted
- Date: 2026-12-18
- Release: 0.12.0
- Supersedes: — · Superseded by: —

## Context

ADR-0048 removes `/config`, `/share`, the tunnel and MCP from the family app and
binds the OpenCode API to `127.0.0.1:4096`. Parents and children still need a
single browser entry point with separate accounts: one conversation per person,
one workspace directory per person, a gallery of produced files, and an
administrator view for the parents. The OpenCode API itself has one shared Basic
password and one default agent; it has no family accounts, no MFA and no
per-user file separation.

## Decision

### Server and state

`opencode_vscode/family-portal.mjs` is a dependency-free Node 22 HTTP server
copied to `/etc/family-portal.mjs` and started in a restart loop by `run.sh`
after the OpenCode server answers (`run.sh:1102-1104`). It reads the OpenCode
password from `/data/home/.config/opencode/service.json` and the portal options
from `/data/options.json` itself — no secret in `argv` or the environment
(`family-portal.mjs:3140-3200`).

Private state lives under `/data/portal/` (directory `700`, files `600`):
`accounts.json` (scrypt hashes, roles, TOTP, hashed backup codes, session epoch,
account → OpenCode session mapping), `sessions.json` (SHA-256 hashes of session
tokens, CSRF token, expiry) and `auth.log` (one JSON record per line: date,
event, account, result, client IP and optional actor; never a password, code,
secret or message body — `family-portal.mjs:14-23,1047-1199`). Writes are
atomic (temp file `O_EXCL` mode `600` then rename, `family-portal.mjs:1048-1085`).

### Accounts

The first start, with no `accounts.json`, bootstraps a single `admin` account
from the app option `portal_admin_password`, which is required and at least 16
characters (`family-portal.mjs:1132-1158`, `run.sh:114-121`; constant
`MIN_ADMIN_PASSWORD = 16` at `family-portal.mjs:39`). The administrator creates
the member accounts from `/admin` (usernames `a-z 0-9 _ -`, 2–32 characters,
password ≥ 12 characters: `family-portal.mjs:62-64,2500-2555,2527`). The
installed family uses four accounts: `lea`, `tom` and `maman` as members, plus
`admin`. `admin` is hard-coded and bootstrapped when `accounts.json` is empty
(`family-portal.mjs:1116-1158`); the `/admin` page only creates `member`
accounts (`family-portal.mjs:2498-2555`).

Passwords are stored as **scrypt** (`N=16384, r=8, p=1`, 64-byte key, random
salt, constant-time comparison: `family-portal.mjs:56,164-214`).

### TOTP and backup codes

TOTP is **mandatory** at first login: after the password, a pending session can
only reach `/setup/totp`, which shows a QR code (`qrencode`), the base32 secret
and 10 one-time backup codes. The plain codes live in the server-side
`pendingBackupPlain` Map until TOTP is confirmed (`family-portal.mjs:1028`) and
are re-displayed on every `/setup/totp` view while the account is pending
(`family-portal.mjs:2136-2157`); only their hashes are written to
`accounts.json` (`family-portal.mjs:227-258,2140`), and the Map entry is deleted at
confirmation (`family-portal.mjs:2244`). Codes are 6 digits, 30 s
step, SHA-1, verified with ±1 step tolerance and replay rejection
(`family-portal.mjs:51-53,314-329`). Backup codes are single-use; a backup code
consumes its stored hash (`family-portal.mjs:2287-2305`). The pending pre-MFA
session expires after 10 minutes and grants no application/API access
(`family-portal.mjs:46,1960-1994,2110-2120`).

Login failures are rate-limited **per account** (progressive lockout from 5
failures, base 30 s, doubling up to 15 min) and **per socket** (30 failures in
60 s, progressive lockout 60 s up to 15 min; keyed on the socket address, not
on `CF-Connecting-IP`/`X-Forwarded-For`, which are only logged and untrusted)
(`family-portal.mjs:42-53,1005-1019,1330-1409,923-953`).

### Sessions, CSRF and origin

Server-side sessions: random 32-byte token in an `HttpOnly`/`SameSite`/`Secure`
cookie, only its SHA-256 hash stored; 12 h lifetime, or 30 days with
"remember me" (`family-portal.mjs:46-50,1216-1312`). Account invalidation bumps
the session epoch and deletes the account's sessions; admin actions do this on
password reset, MFA reset, disable and the logout deletes the current session
(`family-portal.mjs:1265-1296,2596-2663,2357-2392`).

Every state-changing POST verifies the `Origin` header and a per-session CSRF
token (form field `_csrf` or header `X-CSRF-Token`, constant-time compare)
(`family-portal.mjs:859-897,2004-2048`). Responses carry the CSP
`default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self';
img-src 'self' data:; connect-src 'self'; form-action 'self'; manifest-src
'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'`
(`family-portal.mjs:57-60`), plus `nosniff`,
`Referrer-Policy: same-origin` (initially `no-referrer`, changed by ADR-0052),
`X-Frame-Options: DENY` and `Cache-Control: no-store`
(`family-portal.mjs:62-68`).

### One OpenCode session per account, no API relay

The portal never relays arbitrary OpenCode paths or parameters from the client:
when an account first needs a session, the server creates it with the imposed
agent `atelier` and the imposed directory `/data/atelier/<compte>`
(`family-portal.mjs:55,1790-1800,1475-1509`). The mapping is stored in
`accounts.json`; a `404`/gone on prompt recreates it, `409` busy retries with a
short delay, and the profile prompt runs asynchronously and is polled by the
page (`family-portal.mjs:1802-1952`). No route forwards to the OpenCode HTTP API:
the portal's routes are its public assets (`/static/*`, `/manifest.webmanifest`,
`/sw.js`), authentication (`/login`, `/auth/login`, `/auth/logout`,
`/setup/totp`, `/auth/totp`), app (`/`, `/app`, `/app/files`, `/api/me/*`) and
admin (`/admin*`, `/api/admin/files*`) routes (`family-portal.mjs:2800-3070`).

The portal resolves the OpenCode base `http://127.0.0.1:4096` and sends the
Basic header itself (`family-portal.mjs:1410-1471,3140-3185`); the OpenCode
service itself is bound to `127.0.0.1` in family mode (`run.sh:1019-1021`).

### Admin and gallery

- `/admin` lists all accounts (role, state, TOTP enrolled or not, OpenCode
  session id) with actions: create member, reset password (≥ 12), reset MFA,
  disable/enable (self-disable refused), new OpenCode session
  (`family-portal.mjs:667-740,2490-2680`).
- `/admin/sessions`, `/admin/sessions/<compte>` and `/api/admin/files` are
  admin-only and let the administrator read **every** account's OpenCode
  messages and files (`family-portal.mjs:2685-2736,1740-1812,2832-2855`). On
  the page routes (`/admin*`), an unauthenticated request is redirected with
  **303** to `/login` (or to the pending route) and an authenticated non-admin
  gets **403** (`family-portal.mjs:1960-1989`); on the JSON API `/api/admin/*`,
  a missing/invalid session gets **401** and a non-admin **403**
  (`family-portal.mjs:2832-2839`).
- `/app/files` (members) and `/admin/files` (admin) are the **per-person
  gallery**: only `.pptx`, `.png`, `.svg` and `.html` files, regular files,
  names ≤ 120 characters without leading dot, `..`, slash or control
  characters (`family-portal.mjs:85,1496-1509,1628-1660`). File access opens the
  account directory with `O_DIRECTORY|O_NOFOLLOW` (via `/proc/self/fd` and a
  `readlink` check) then the file with `O_NOFOLLOW`, verifies `fstat` and
  streams the download with `Content-Length` and `nosniff`
  (`family-portal.mjs:1549-1665,1665-1700`). A member can only reach its own
  directory; the admin view lists all of them.
- Accounts are kept out of the rest of the container by the agent rules
  (ADR-0048) and the absence of `/config`/`/share`; the files stay under
  `/data/atelier/<compte>`.

### PWA and port

`manifest.webmanifest`, a minimal service worker (static assets only; API and
pages always network-first/no-cache) and 192/512 icons are served without a
session; pages register the service worker (`family-portal.mjs:70-85,2812-2829`,
`family-portal/sw.js`, `family-portal/pwa.js`, `family-portal/manifest.webmanifest`).
The portal listens on `portal_port` (default `4097`, `config.yaml:32`; valid
1024–65535, `family-portal.mjs:33-35,985-990,3098-3108`) on `0.0.0.0`, with
`secureCookies: true` (`family-portal.mjs:3176-3177`): `fp_session` and
`fp_csrf` are `Secure` cookies (`family-portal.mjs:1303-1306,1316-1327`).
Browser access is therefore **HTTPS only**, through a Cloudflare route (e.g.
`famille.orcel.org`) pointing to the internal target
`http://<conteneur>:4097` (`run.sh:1102-1104`, `family-portal.mjs:3140-3200`);
the HTTP target is internal to the tunnel, not a browser URL, and direct HTTP
or LAN access is not supported (the browser refuses the cookies and the login
fails with a CSRF 403).

### Limits and residual risks

- All family accounts share the same `atelier` agent and the same container
  identity (root); separation is by directory under `/data/atelier` and by the
  portal, not by OS users. The portal's `O_NOFOLLOW`/`fstat` protects its own
  reads against symlinks in account directories, but an agent tool rule is a
  guardrail, not a sandbox (ADR-0048).
- No content filtering: the gallery allowlist filters extensions, not what is in
  the files or what a child asks the model.
- The portal is a **single-user-at-a-time per account**: one prompt in flight
  per account; concurrent prompts get `409` (busy).
- The admin account depends on its 10 backup codes and the portal's own reset
  forms; `portal_admin_password` is only used to bootstrap the first start — if
  the admin password is lost and no session is available, the recovery is a
  backup restore of `/data/portal/` (the accounts file stores the scrypt hash),
  not editing an option.
- No audit trail of message contents (`auth.log` records events and results,
  never messages or secrets).

## Consequences

- Children and parents each get a named login with TOTP and backup codes; no
  shared password is exposed to them; the OpenCode API stays loopback-only.
- The parents can follow conversations and files from `/admin`, and each child
  sees only its own gallery and files.
- Cost: one more Node process per family container, private state under
  `/data/portal/` (included in HA backups) and a manual bootstrap of member
  accounts.
- Browser access is **HTTPS only** (the portal's cookies are `Secure`,
  `secureCookies: true` at `family-portal.mjs:3177`): a Cloudflare route to the
  container on port `4097` is required, e.g. `famille.orcel.org` →
  `http://<conteneur>:4097` (internal target); no HTTP LAN access is supported.

## Rejected alternatives

- **Expose the OpenCode web/API with the shared password**: no per-person
  accounts, no MFA, one directory, and the API allows arbitrary session/directory
  selection.
- **Decode a JWT or store sessions in a cookie only**: server-side sessions
  allow instant invalidation (epoch, disable, reset); cookie-signed state would
  survive a password reset.
- **Per-account OS users**: the container runs as root and the OpenCode service
  is shared; splitting processes would require a supervisor and a second image
  design for little gain.
- **Let the portal proxy arbitrary OpenCode calls**: an open relay would defeat
  the imposed agent and directory; the portal only exposes its own routes.
- **Store backup codes in clear**: only hashes are stored (`accounts.json`);
  the plain codes live in the server's `pendingBackupPlain` Map until TOTP
  confirmation, are re-displayed on every `/setup/totp` page while pending and
  are deleted from the Map at confirmation (`family-portal.mjs:1028,2136-2157,2244`).

## Rollback

Remove `opencode_vscode/family-portal.mjs`, `opencode_vscode/family-portal/`,
their `COPY`/`node --check` lines from `opencode_vscode/Dockerfile`, the portal
loop and `PORTAL_PORT`/`PORTAL_ADMIN_PASSWORD` handling from
`opencode_vscode/run.sh`, the `portal_port`/`portal_admin_password` options and
schema entries from `opencode_vscode_famille/config.yaml`, and
`scripts/test-family-portal.mjs` plus its `Lint` step. Remove `portal` from
`scripts/check-writer-agents.sh` if asserted; delete `/data/portal/` (and
`/data/atelier/`) only after a backup if accounts must be kept. Remove this
record and its line in `docs/adr/README.md`. If 0.12.0 is not published, delete
its CHANGELOG section and downgrade versions as stated in ADR-0048.
