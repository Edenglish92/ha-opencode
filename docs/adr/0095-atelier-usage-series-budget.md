# ADR-0095 — Atelier admin: bounded parallel usage series and raised budget

- Status: accepted
- Date: 2026-12-26
- Release: 0.27.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0091

## Context

ADR-0091 added the 30-day token chart under the `/admin` usage table. Its
message read (`fetchOpencodeUsageSeries`) walked the mapped sessions of the
window **sequentially**, with **8 pages per session**, **80 pages in total**
(`USAGE_SERIES_MAX_PAGES` = 80, `opencode_vscode/family-portal.mjs:71` before
this record) and a series budget of `min(usageSeriesTimeoutMs, adminUsageTotalMs −
time spent on the table read)`, defaults **6000 ms** and **8000 ms** (`:70-71`
after this record). On the real installation the chart now answers only
« Évolution indisponible (lecture des messages OpenCode incomplète ou en
erreur). » (`family-portal.mjs:2269`): `fetchOpencodeUsageSeries` returns
`{available:false, series:null}`.

Three aggravating facts, each visible in the code:

- **The budget options are never set in production**: `main()`
  (`family-portal.mjs:7765-7774`) builds `createPortal` with `dataDir`,
  `opencodeBase`, `opencodePassword`, `adminPassword`, `port`, `host`,
  `secureCookies`, `atelierRoot` only; `usageSeriesTimeoutMs` / `adminUsageTotalMs`
  (`:2985-2989`) keep their defaults, so the series effectively gets ~6 s minus
  the table read.
- **The number of mapped sessions grew past the fixed caps**: with one page
  per session at best, **81 sessions already exceed the 80-page global cap**
  and abort the whole series (`:3589` before this record), even when every
  session answers a short page.
- **Sequential walking multiplies the measured latency**: ADR-0091 measured
  1807 sessions updated in a 30-day window on the server and, on a sample of
  25 sessions, **30 message pages** (avg **1.2 pages per session**, max 3),
  0.57–3.08 s per session through a CLI that pays ~0.44 s process start per
  call; the HTTP endpoint itself is faster (1-message page 473–515 ms, 24–40
  message page 640–776 ms, 200-message page ~734 KB 871–1631 ms, CLI start
  included). For **40 mapped sessions** needing ~48 pages, a sequential read at
  ~0.4–0.5 s per page costs ~20–24 s of wall time for a 6 s budget: the
  deadline fires after ~12–15 pages. Only sessions mapped to portal accounts
  are read, but the read fails as soon as a family has a few dozen threads.

## Decision

**Read the mapped sessions through a small bounded worker pool (pages of one
session stay sequential) and raise the series caps.**

### Bound calculation (from the ADR-0091 measurements)

- Let `N = USAGE_SERIES_CONCURRENCY` sessions be in flight. A worker handles
  one session end to end, so the wall time of `P` sequential pages distributed
  over `N` workers is `≈ P / N × L`, `L` being the mean page latency.
- **Taken `N = 4`** (`family-portal.mjs:73`). With `P ≈ 48` pages for 40
  sessions and `L ≈ 0.5 s` (24–40-message page without the CLI process start,
  ADR-0091: 640–776 ms − ~0.44 s, conservative upper side), `48 / 4 × 0.5 = 6 s`:
  the 40-session case fits inside the new 12 s series budget with a 2× margin
  for a slower OpenCode or a heavier session.
- `N = 6` would bring the same case to ~4 s: a ~1.5 s gain on the wall time,
  paid by **+50 % peak concurrent 200-message payloads** (~734 KB of JSON
  each, content included, ADR-0091) parsed in the same App container on a
  Raspberry Pi 4, where OpenCode already runs. The series deadline (12 s)
  bounds the worst case regardless of `N`, so the extra parallelism buys no
  protection against the failure mode we are fixing; `N = 4` keeps CPU and
  memory headroom. Not re-measured on the live server (read-only review of the
  2026-12-25 ADR-0091 figures); the tests assert the bound on a fake OpenCode.
- The **200-page total cap** is a safety ceiling for very fast answers (the
  fake OpenCode in tests serves a page in <1 ms); at 0.5 s/page, 12 s admits
  ~24 pages per worker, so the deadline binds before the cap on the Pi.

### Implementation (`fetchOpencodeUsageSeries`)

- **Exported constant**: `export const USAGE_SERIES_CONCURRENCY = 4`
  (`family-portal.mjs:73`, next to the series constants `:62-77`).
- **Worker pool**: `worker` (`:3591-3676`) pulls session ids from a shared
  cursor (`nextSession`, `:3587`, `:3593-3594`); `Math.min(USAGE_SERIES_CONCURRENCY,
  ids.length)` workers run through `Promise.all` (`:3677-3678`). One session is
  still processed page after page with its own cursor (`:3623-3624`, `:3667-3668`):
  no cursor page of a session is fetched before the previous one answered.
- **Shared state**: `globalPages` and `aborted` (`:3585-3586`) are reserved and
  set synchronously; a page **reserves its global slot before the request**
  (`globalPages += 1`, `:3616-3619`) so the 200-page cap holds strictly even
  with four tabs in flight; `messagesBySession` is only written once a session
  completed (`:3670`).
- **Unchanged per-session semantics**: stop on empty page, page under 200,
  oldest `time.created` before the window start, or absent `cursor.next`
  (`:3654-3662`); repeated cursor aborts (`:3663-3666`); 8 pages per session
  (`:3603-3606`); response shape validated (`:3632-3638`); only the parsed
  `type`/`time.created`/five counters are kept (`:3639-3649`), as before.
- **Global deadline before every request**: `remaining = deadline − Date.now()`
  (`:3611-3615`) with `deadline = Date.now() + timeout` and
  `timeout = min(usageSeriesTimeoutMs, seriesBudget)` (`:3581-3584`), and each
  request timeout is `min(opencodeRequestTimeoutMs, remaining)` (`:3629`).
- **Stop launching reads after a failure or the deadline**: `aborted = true`
  on any catch (`:3671-3674`), page cap (`:3603-3610`), exhausted deadline
  (`:3612-3614`) or cursor loop (`:3663-3666`); every worker re-checks
  `aborted` before a new page (`:3602`) and before a new session (`:3592`).
  In-flight requests still settle inside `Promise.all` (bounded by their own
  timeout), then `{available:false, series:null}` is returned (`:3679`):
  no partial series is ever built or cached.
- **Raised defaults** (only these):
  - `USAGE_SERIES_MAX_PAGES`: **80 → 200** (`:76`, now exported for the tests);
  - `DEFAULT_USAGE_SERIES_TIMEOUT_MS`: **6000 → 12000** (`:70`);
  - `DEFAULT_ADMIN_USAGE_TOTAL_MS`: **8000 → 16000** (`:71`).
  Unchanged: `USAGE_SERIES_MAX_PAGES_PER_SESSION = 8` (`:75`),
  `USAGE_SERIES_MESSAGE_LIMIT = 200` (`:74`), `DEFAULT_USAGE_TIMEOUT_MS = 4000`
  (`:58`), `DEFAULT_USAGE_CACHE_MS = 60000` (`:59`), the shared
  `usageCacheMs` TTL (`:2984`), the option plumbing (`:2985-2989`) and the
  series share of the `/admin` budget (`handleAdminPage` `:7056`,
  `seriesBudget` `:7075`). Production keeps using the defaults through
  `main()` (`:7765-7774`): no new option is required to get the fix.
- **Not changed**: rendering (`renderAdminUsageChart`, `:2264-2419`), cache
  (separate 60 s entry, success only, `:3024`, `:3560-3563`, `:3687`),
  privacy (no content/title/model/cost kept or logged, `:3639-3649`), routes
  (admin-only `/admin`).
- **Tests** (`scripts/test-family-portal.mjs`): the 0.24.0 default assertions
  follow the new values (`:16490-16491`); new 0.27.0 block `:17278-17797`:
  constants (`:17445-17450`), **85 mapped sessions read in full** (5 accounts ×
  17 threads, one short page each, series and legend complete, 85 message
  requests beyond the old 80-page cap; `:17452-17498`), a **fake OpenCode with
  a deterministic N-in-flight barrier** (`installMessageFake`, `:17352-17443`;
  responses held until `USAGE_SERIES_CONCURRENCY` message requests are in
  flight, with a safety timeout armed at the first message request only, never
  by the admin login, so a sequential loop or a smaller pool fails the bound
  instead of a timing flake): never more than `USAGE_SERIES_CONCURRENCY` in
  flight and exactly `USAGE_SERIES_CONCURRENCY` reached; then a 250 ms series
  budget on 40 sessions × 100 ms pages behind the same barrier: unavailable,
  lower bounds (`total >= USAGE_SERIES_CONCURRENCY`, `maxInFlight ===
  USAGE_SERIES_CONCURRENCY`), at most three waves, no request started more than
  250 ms (+ small margin) after the first message request, page elapsed bounded
  (`:17500-17598`), a **parallel session error** (delayed HTTP 500 on a
  non-first session, 30 ms, while three other reads pause 120 ms: unavailable,
  `maxInFlight === USAGE_SERIES_CONCURRENCY`, no request left in flight when the
  page returns, no partial SVG, no new session launched after the failure, next
  load retries because failures are not cached; `:17600-17677`), the **8-pages
  per-session cap exceeded** (endless 200-message pages with fresh cursors:
  indisponible after exactly 8 pages, 9th never requested, no partial SVG, not
  cached; `:17679-17744`), and the **200-pages global cap exceeded** (201
  sessions × 1 short page: indisponible, exactly 200 message pages served, never
  more, not cached; `:17746-17797`). Suite: **153 tests green**.

## Consequences

- The chart renders again for the current family size: up to 200 pages in
  total and ~4× fewer rounds than the sequential loop. A 40-session family
  needing ~48 pages fits in ~6 s (deadline-based calculation above), inside
  the 12 s series budget and the 16 s `/admin` budget.
- **Worst case `/admin` cold load: ~16 s** (`adminUsageTotalMs` = 16 s, table
  read included; the series receives at most `min(12 s, 16 s − table)` and
  cannot run past its deadline). The success cache (60 s, failed reads never
  cached as successes) still makes the next loads instant.
- **Higher OpenCode load on the Pi**: up to `USAGE_SERIES_CONCURRENCY = 4`
  concurrent message requests instead of 1, each up to a 200-message page
  (~734 KB JSON with content, ADR-0091), i.e. up to ~3 MB of JSON parsed at
  once in the shared container; this happens only on a cold `/admin` load
  (cache miss or expiry), bounded by the 12 s series deadline and the 200-page
  ceiling.
- The failure mode is unchanged when OpenCode is slow or failing: the series
  still degrades to « Évolution indisponible » and the usage table stays
  intact; no partial chart, no failure cached.
- No stored state, no schema change, no new secret, no new route, no CSP or
  client JS change.

## Rejected alternatives

- **Raise only the budget/caps, keep the sequential loop**: with ~0.5 s per
  page, 12 s covers ~24 pages; a 40-session family (~48 pages) would still
  degrade, and 16 s of `/admin` wait would buy nothing. Parallelism attacks the
  cause (the serial latency), not only the symptom.
- **Raise only `USAGE_SERIES_CONCURRENCY` and keep 6 s / 8 s / 80 pages**:
  4 workers at ~0.5 s/page cover ~48 pages in ~6 s, but the 80-page cap would
  still cut any family above 81 sessions and there is no margin for a slower
  OpenCode; the caps must move with the window of acceptable latency.
- **Unbounded parallelism (`Promise.all` over all sessions)**: up to 40+
  concurrent 200-message payloads on a Raspberry Pi 4 shared with OpenCode and
  Home Assistant, and the global page cap would be unreservable; rejected.
- **Cancel in-flight requests with a shared `AbortController` on first
  failure**: would shorten a failing read (a few hundred ms) at the cost of
  more moving parts; each request is already bounded by
  `min(requestTimeoutMs, remaining)` and the series result is discarded anyway.
- **Set `USAGE_SERIES_CONCURRENCY = 6`**: the ADR-0091 measurements do not show
  a need for it: the 12 s deadline, not the worker count, bounds the slow case,
  while 6 raises peak concurrent payload parsing by 50 % on the Pi.
- **Expose the budget options in `main()` / App options instead**: the failure
  is a code-level default too small for the real session count, not an
  operator tuning problem; new App options would add configuration surface for
  no benefit. The test-only option plumbing is kept as is.
- **Cache partial results or serve the last successful series past the TTL**:
  would display stale or incomplete figures; ADR-0091's « incomplete =
  unavailable, cache success only » rule stays.

## Rollback

Revert the 0.27.0 changes in `opencode_vscode/family-portal.mjs`: set
`USAGE_SERIES_CONCURRENCY` back to a sequential loop (or `1` and restore the
`for (const id of ids)` body), restore `USAGE_SERIES_MAX_PAGES = 80` (`:76`,
private again), `DEFAULT_USAGE_SERIES_TIMEOUT_MS = 6000` (`:70`) and
`DEFAULT_ADMIN_USAGE_TOTAL_MS = 8000` (`:71`), i.e. revert
`fetchOpencodeUsageSeries` (`:3559-3689`) to ADR-0091's sequential version.
Remove the 0.27.0 tests (`scripts/test-family-portal.mjs:17278-17797`) and
restore the 6000/8000 assertions at `:16490-16491`; revert the fetch/tests
paragraph of `opencode_vscode_famille/DOCS.md`; delete this record and its
line in `docs/adr/README.md`. No data migration is needed (no stored state).
