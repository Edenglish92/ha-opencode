# ADR-0090 — Atelier admin: per-user session and token usage

- Status: accepted
- Date: 2026-12-24
- Release: 0.23.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0054, ADR-0089

## Context

The user wants the Administration page (`/admin`) of the family portal to show
**per-account usage of the `atelier`**: how many OpenCode sessions each user
owns and how many tokens they consume. The aim is visibility for the admin,
not policing.

The 0.22.0 change (ADR-0089) already preserves the data needed for this
attribution: hiding a discussion no longer deletes its OpenCode session, and
the thread object is kept in `account.hiddenThreads` with its full identity —
`id`, `title`, `opencodeSessionId`, `createdAt`, `lastAt` and `hiddenAt`.
Visible threads stay in `account.threads`, and no `DELETE /api/session/…` is
sent when a thread is hidden. The legacy mirror `account.opencodeSessionId`
only follows the latest visible thread and is not a usage source.

### Measurement of the OpenCode API (2026-12-24)

Measured on the local OpenCode server (v2.6.6 running before the 0.23.0 pin
bump to 2.6.7, `127.0.0.1:4096`, via `opencode api get`; no secret read or
logged):

- `GET /api/session` returns `{data:[…], cursor:{previous,next}}`; default
  page is 50 sessions, `limit` is accepted up to a large value (tested
  `limit=2000` → 1911 sessions in one response) and pages chain through
  `cursor=<cursor.next>` (base64 anchor token; `limit=1000` returned 1000 then
  911 of 1911 sessions). Each session entry carries `id`, `parentID`
  (optional), `projectID`, `agent`, `model{id,providerID,variant}`, `cost`,
  `title`, `location{directory}`, `time{created,updated,busy,idle,viewed}` and
  **`tokens:{input,output,reasoning,cache:{read,write}}`** — all five counters
  are numbers.
- `GET /api/session/<id>` returns `{data:{…same fields…}}` (same `tokens`
  shape); a missing session answers `404`.
- `GET /api/session/<id>/message?order=asc&limit=200` returns
  `{data:[…], cursor}`; `limit` above 200 is refused
  (`InvalidRequestError: Expected a value less than or equal to 200 at
  ["limit"]`). A `user` message is `{id, text, time:{created}, type:"user"}`
  with **no** `tokens`; an `assistant` message is
  `{id, type:"assistant", agent, model{id,providerID,variant},
  content:[…], time:{created,firstToken,streamed,completed}, finish, cost,
  tokens:{input,output,reasoning,cache:{read,write}}}`; an in-progress
  assistant message has no `finish`/`tokens`, and an `idle` entry may appear.
- **Equality check**: for session `ses_d55a4a6f1ffeWppnraNESyzOfh` (28 entries:
  1 user, 26 assistant with tokens, 1 idle), the sum of assistant message
  `tokens` is exactly the session `tokens`:
  `input=125906, output=4621, reasoning=8707, cache.read=1011200,
  cache.write=0`. The session summary is therefore the authoritative,
  content-free aggregate; reading message bodies is unnecessary.
- **Cost** was `0` on every session measured (provider `opencode-go`,
  `deepseek-v4.1-flash`), so cost is collected by the API but not displayed
  (no meaningful value to show, and no currency/price table is stored).
- **Latency**: via the CLI (including ~0.5 s process start), one
  `GET /api/session/<id>` took ~0.50 s and `GET /api/session?limit=2000`
  (1911 sessions) ~0.81 s. A single paginated list is therefore cheaper than
  one request per session/thread, and fits a short bounded timeout with a
  small TTL cache.
- No aggregate-usage endpoint was found beyond the per-session summary; a
  24 h / 7 day window would require paginating every message of every session
  (at most 200 per page) and filtering `time.created`, which is not trivial.

## Decision

**Administration-only, server-rendered usage table on `/admin`** (the
existing admin page with its auth/TOTP gate; no new route, no member
exposure):

- `handleAdminPage` (`opencode_vscode/family-portal.mjs:6440-6478`, awaited
  at `:6951`) calls `fetchOpencodeUsage()` and passes a `usage` object to
  `renderAdminPage` (`:2370-2445`, section inserted at `:2429`);
  `renderAdminUsageSection` (`:2314-2368`) renders a `<section
  class="admin-usage">` table with one row per account
  (`tr.admin-usage-row[data-account]`, sorted, `:2329-2345`) and a `<tfoot>`
  global `tr.admin-usage-total` row (`:2346-2356`). Columns: **Compte,
  Sessions, Entrée, Sortie, Raisonnement, Cache lu, Cache écrit, Total**
  (`:2362`); numbers are formatted with a plain space thousands separator
  (`formatUsageNumber`, `:2106-2108`). Markup uses only escaped text from
  the server, no `innerHTML`, no CSP change, no `app.js`/`app.css` change
  needed (existing `.table-wrap` table styles); the section carries
  `aria-labelledby` and `<caption>`, headers have `scope`. **Distinction
  « non fourni » / « indisponible »**: when `usage` is absent or not an
  object (`:2314-2317`) the section renders nothing — this is the case of
  the admin POST error renders (`handleAdminAccountsCreate`/`handleAdminAccountAction`
  error paths, e.g. `:6248`,`:6302`) which never call `fetchOpencodeUsage`,
  so no misleading « indisponible » appears next to « Ce compte existe
  déjà. »; the « Usage OpenCode indisponible (serveur injoignable ou réponse
  invalide). » message (`:2320-2325`) is shown only for the
  `{available:false}` object returned by a real `fetchOpencodeUsage`
  failure.
- **Sessions counted**: distinct non-empty `opencodeSessionId` values across
  the account's visible `threads` **and** `hiddenThreads`
  (`accountOpencodeSessionIds`, `:632-648`), deduplicated per account. A
  mapped id absent from the OpenCode session list (session deleted/gone) is
  ignored: it adds 0 tokens and is not counted. OpenCode sessions with no
  thread mapping cannot be attributed to an account and are ignored. An
  account with no session shows `0` sessions and `0` tokens; a disabled
  account stays listed with its counters.
- **Tokens counted**: only numeric counters extracted from the session
  summary — `input`, `output`, `reasoning`, `cache.read`, `cache.write`
  (`parseOpencodeUsageSession`, `:587-602`; `cacheRead`/`cacheWrite` internal
  names). Negative/non-numeric/missing values become `0` (`nonNegativeCount`,
  `:576-579`). `Total = input + output + reasoning + cacheRead + cacheWrite`
  (`opencodeTokensTotal`, `:651-660`). Per-account and global sums are
  computed from those counters (`summarizeAccountUsage`, `:670-698`), the
  global total deduplicating session ids across accounts. `cost`, `model`,
  session `title` and message content are never kept, displayed or logged
  (`parseOpencodeUsageSession` returns only `{id, tokens}`).
- **Period**: cumulative since the creation of each attached OpenCode
  session (the session summary is cumulative; no 24 h/7 d window, which the
  measurement showed would require full message pagination). No reset aside
  from the session disappearing (session reset/disable/account deletion clears
  thread mappings via `clearAccountThreadSessions` and deletes the sessions;
  hidden threads are included).
- **Fetch strategy / budget**: `fetchOpencodeUsage` (`:3366-3548`) calls
  `GET /api/session?limit=200`, following `cursor.next` up to **10 pages
  (2000 sessions max)** (`USAGE_PAGE_LIMIT = 200`, `USAGE_MAX_PAGES = 10`,
  `:60-61`), through the existing `opencodeRequest` (Basic auth header,
  `Accept: application/json`, GET only, no write). **Global budget**:
  `deadline = Date.now() + usageTimeoutMs` (`:3381`) is shared by all pages;
  before each page the remaining time is checked (`:3386-3387`) and
  `opencodeRequest` receives `timeoutMs = min(opencodeRequestTimeoutMs,
  remaining)` (`:3392`), so `/admin` cannot block beyond the budget even if
  OpenCode is slow (`DEFAULT_USAGE_TIMEOUT_MS = 4000`, `:58`, option
  `usageTimeoutMs`, `:2876`). Pagination stops **only** on `!cursor.next` or
  an empty page (`:3409-3412`), never on `list.length < 200` (a server
  capping a page below 200 with a `cursor.next` still has its next page
  read); an identical cursor already seen (`seenCursors`, `:3382`,
  `:3413-3415`) and the 10-page cap bound a loop. **Decision on incomplete
  pagination**: any error, timeout, invalid payload (`data` not an array),
  cursor loop, global deadline or 10-page cap still followed by a
  `cursor.next` returns `{available:false}` (`:3417-3420`, wrapper `:3424-3425`) — no silent
  partial result, never throws to the page; `renderAdminUsageSection`
  displays « Usage OpenCode indisponible (serveur injoignable ou réponse
  invalide). » and `/admin` still answers `200`.
- **Cache**: one bounded in-memory entry `usageCache = {at, sessions}`
  (`:2909`), TTL `DEFAULT_USAGE_CACHE_MS = 60000` (`:59`, option
  `usageCacheMs`, `:2877`, checked at `:3376-3379`, stored only on a
  complete success at `:3410`). Failures/incomplete runs are **not** cached
  so the next load retries. No disk storage, no new secret, no schema change
  in `accounts.json`; only `GET /api/session` is added to OpenCode reads, no
  message body is fetched and no `DELETE`/`POST` is emitted by the usage
  view.
- **Access control**: the table lives on the existing admin-only `/admin`
  route (`requireAdminPage` at `:5125`, route `:6944-6953`); members still
  get `403`, anonymous `303` to login; `/api/admin` remains `401/403`. No new
  public or member endpoint is added.
- Tests (`scripts/test-family-portal.mjs:14774-15133`): pure parsing
  (fields, negative/non-numeric coerced to 0, no title/content/model kept,
  missing tokens zeros), per-account aggregation (visible + hidden, dedup,
  disappeared session ignored, account without session, global total),
  HTTP `/admin` (lea with 1 visible + 2 hidden, one gone → 2 sessions and
  exact totals, tom/admin zeros, global row, no secret title/content/session
  id leaked, single bounded list request, no message read/write, member
  `403`, anonymous `303`, `/api/admin` `401/403`), degradation (OpenCode
  `500` → `/admin` still `200` with « indisponible », failure retried),
  cache/TTL/pagination (`limit=200`, `cursor=CUR1`, 60 s cache hit, refresh
  after expiry), admin POST error render without any « indisponible »
  section (`:15030-15052`), short page with `cursor.next` still read,
  global budget cutting a slow second page in time and cursor loop bounded
  to 2 requests (`:15054-15133`). The fake OpenCode server handles
  `GET /api/session` (`sessionList`, `sessionListHandler`, gate/delay at
  `:218-238`, field `:113`). Suite 127 tests green.

## Consequences

- The admin gets a per-account and global usage view (sessions and tokens)
  while the family portal keeps its privacy rules: only counters are read
  from the API, never conversation content, titles or secrets; no new token
  is introduced and no new storage is written.
- Hidden threads in `account.hiddenThreads` (ADR-0089) and visible threads
  both contribute; hiding a thread therefore does not erase its usage. An
  OpenCode session reused across hidden/visible mappings is deduplicated.
- `/admin` now makes one bounded read call to OpenCode (one page in the
  family profile, up to 10 pages worst case) with a 60 s in-memory cache; an
  OpenCode outage degrades to « indisponible » without breaking the page.
- Usage is cumulative per session and never attributed to sessions without a
  portal mapping; cost is not displayed because it measured `0` on the
  current provider.
- The 0.23.0 release also bumps the OpenCode pin to 2.6.7 (`OC_PIN`,
  ADR-0018/0033/0037); the API shape above was measured on 2.6.6 and the
  parser tolerates missing/extra fields.

## Rejected alternatives

- **Store nothing / do not keep hidden sessions**: destroys the attribution
  source and makes per-user usage impossible; ADR-0089 deliberately keeps
  hidden threads and OpenCode sessions.
- **Count in the browser from the thread list**: the client sees only thread
  titles/dates, not tokens, and would leak quota data or make the admin UI
  depend on per-thread client queries.
- **One `GET /api/session/<id>` per thread**: measured ~0.5 s per call through
  the CLI (plus one call per thread); a single paginated session list is
  cheaper and already carries the same `tokens`. Individual calls are
  rejected.
- **Sum message tokens by paging `GET /api/session/<id>/message`**: the
  measurement proves the session summary equals the message sum exactly, so
  fetching message bodies (max 200 per page, with content) is both slower
  and contrary to minimisation.
- **Add a 24 h / 7 day period**: would require paging all messages of all
  sessions and filtering timestamps; not trivial, so the cumulative session
  summary is used.
- **Display cost/model**: `cost` measured `0` everywhere; an account can mix
  several models across sessions, so a single model label would mislead.
- **Store counters on disk / add a schema or periodic job**: unnecessary for
  a TTL-cached list read; would duplicate state and add migration/failure
  modes.

## Rollback

Revert in `opencode_vscode/family-portal.mjs` the 0.23.0 additions:
remove the usage constants/helpers (`DEFAULT_USAGE_TIMEOUT_MS`,
`DEFAULT_USAGE_CACHE_MS`, `USAGE_PAGE_LIMIT`, `USAGE_MAX_PAGES`,
`parseOpencodeUsageSession` … `summarizeAccountUsage`), `fetchOpencodeUsage`,
its options/cache and the `usage` argument of `renderAdminPage` /
`handleAdminPage` (make it synchronous again and remove `await` at the route),
remove `renderAdminUsageSection`/`formatUsageNumber`, revert
`opencode_vscode_famille/DOCS.md` and the tests added in
`scripts/test-family-portal.mjs` (plus the fake `sessionList` handler), and
delete this record with its line in `docs/adr/README.md` when closing
0.23.0. No data migration is needed: `accounts.json` and the OpenCode
sessions/hidden threads are untouched, so hiding threads still keeps their
sessions (ADR-0089) and the pin bump is independent.
