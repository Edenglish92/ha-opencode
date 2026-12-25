# ADR-0091 — Atelier admin: 30-day token usage chart

- Status: accepted
- Date: 2026-12-25
- Release: 0.24.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0090

## Context

The user (2026-12-25) chose, for release 0.24.0, to add under the « Usage par
compte » table of `/admin` a **30-day token evolution chart**, as **stacked
bars by day and by user** (« Barres 30 jours »). ADR-0090 deliberately read
only the cumulative per-session summary and never a message body; a per-day
series cannot be derived from that cumulative summary, so this record amends
ADR-0090 on that point only.

### Measurement of the OpenCode API (2026-12-25, local OpenCode 2.6.7)

Measured with `opencode api get` against the local server `127.0.0.1:4096`
(no secret read or logged). The family portal speaks to the same API (same
fields, same version family 2.6.7).

- **Session list**: `GET /api/session?limit=2000` returned **1915 sessions**
  with `cursor.next` still non-null; following `cursor.next` returned `data:[]`
  and `cursor.next:null` (stop on an empty page, not on cursor presence).
  `time.updated` fell in the last 30 days for **1807 of 1915 sessions** (1800
  created in the window; oldest update `2026-11-16T10:26:53Z`). The window
  used below is 30 local Europe/Paris days including today: for now
  `2026-12-25`, days `2026-11-26`..`2026-12-25`, start
  `2026-11-25T23:00:00Z`.
- **Message endpoint**: `GET /api/session/<id>/message?order=desc&limit=200`
  returns `{data:[…], cursor:{previous,next}}` (opaque base64 anchor). The
  OpenAPI document (`GET /openapi.json`) exposes only `limit`, `order`,
  `cursor`, `type`; **there is no server-side time filter**
  (`after`/`before`/`since` absent).
  - `limit` maximum is **200**: `limit=201` answers HTTP 400.
  - `order` cannot be combined with `cursor`: `order=desc&cursor=…` answers
    HTTP 400 `InvalidCursorError` « Cursor cannot be combined with order ».
  - `type=assistant` filters before pagination (and must be repeated on each
    cursor page).
  - `cursor.next` is present even on the last page: `limit=50` returned the 12
    messages of a session plus a next cursor; following it returned `data:[]`
    and no next cursor. A short page (`data.length < limit`) is therefore
    terminal.
- **Message fields**: `assistant` is
  `{id,type,agent,model{id,providerID},content:[…],time:{created,firstToken,
  streamed,completed},finish,cost,tokens:{input,output,reasoning,
  cache:{read,write}},…}`; an in-progress assistant message has **no
  `tokens`/`finish`**; a `user` message has no tokens. `time.created` is
  always present; `completed`/`firstToken`/`streamed` are present on completed
  assistants.
- **Equality check**: for session `ses_d55a4a6f1ffeWppnraNESyzOfh` (28
  entries: 1 user, 26 assistant with tokens, 1 idle), the sum of assistant
  message tokens equals the session summary exactly: `input=125906,
  output=4621, reasoning=8707, cache.read=1011200, cache.write=0`. Its message
  span is `2026-12-24T23:20:43Z`–`23:23:49Z`, which is `2026-12-25
  00:20–00:23` in Paris — a direct illustration that the day must be taken in
  Europe/Paris, not UTC.
- **Latency** (CLI `opencode api get`, including ~0.43–0.45 s process start;
  baseline `opencode --version` 426–455 ms): a 1-message page 473–515 ms; a
  24–40-message page 640–776 ms; a 200-message page (~734 KB payload, content
  included) 871–1631 ms; the 1915-session list 834–999 ms. Sample of 25
  sessions updated in the window: **30 pages / 2056 assistant messages**
  (avg 1.2 pages per session, max 3), 0.57–3.08 s per session through the
  CLI. Extrapolated to all 1807 in-window sessions: about 2200 pages, far
  above a 6–8 s budget — reading every session of the server is infeasible.
  Only sessions mapped to portal accounts matter (at most the threads of the
  accounts), and the read is still bounded and fails clean:
  `{available:false}`, never a partial chart.
- **Other endpoints examined and rejected**: `/api/experimental/session/stats`
  accepts `from`, `to`, `timezone` and groups by day, but returns global totals
  and per-day `{date, steps}` only (no per-day tokens, no per-session
  breakdown); `/api/experimental/session/<id>/context/usage` is a context
  breakdown, not daily usage. Neither yields per-account daily tokens.

## Decision

**Server-rendered 30-day stacked bar chart under the usage table, admin-only,
with a bounded message read.**

- **Window and day**: 30 local calendar days **Europe/Paris, today included**
  (`USAGE_SERIES_DAYS = 30`, `:68`; `USAGE_SERIES_TIME_ZONE = 'Europe/Paris'`,
  `:72`). Day resolution reuses the existing `Intl.DateTimeFormat` mechanism
  of `atelier-web.mjs` (`:756-773`): `usageDayKey` (`family-portal.mjs:721-734`)
  formats `time.created` to `YYYY-MM-DD` in Paris; `usageWindowDays`
  (`:743-750`) builds the 30 keys ending at today; `localDayStartMs`
  (`:754-767`) finds local midnight by binary search over the day key, exact
  across DST changes. A message at `23:30 UTC` lands on the next local day
  (tested with `2026-12-24T23:30Z` → `2026-12-25`).
- **Aggregation**: per account and per day, using the same mapping as the
  table (visible `threads` + `hiddenThreads`, `opencodeSessionId` deduplicated
  per account; an id absent from the session list is ignored, an unmapped
  session is ignored) and `buildUsageSeries` (`:806-872`). Metric = sum of the
  five counters (`input+output+reasoning+cache.read+cache.write`, same
  definition as the Total column) of each **assistant** message that has a
  non-empty `finish` and a `tokens` object (`parseOpencodeUsageMessage`,
  `:771-789`; an in-progress assistant without tokens/finish is ignored).
  The day is taken from `time.created`. Messages older than the window or
  outside its local days are ignored. No content, title, model or cost is
  read, kept, displayed or logged (the endpoint payload contains `content`,
  but the parser keeps only type/time/tokens and never stores or renders the
  rest). A session whose `time.updated` is before the window start is skipped
  (`:3450-3460`); sessions absent from the index are never requested.
- **Bounded fetch** (`fetchOpencodeUsageSeries`, `:3441-3548`):
  - the session index is shared with the usage table through
    `fetchOpencodeSessionIndex` (`:3375-3421`, cache `usageCache`), which now
    also keeps `time{created,updated}` beside `id`/`tokens`
    (`parseOpencodeSessionIndexEntry`, `:791-800`) — still one list request
    for both views;
  - for each mapped session updated in the window:
    `GET /api/session/<id>/message?order=desc&limit=200&type=assistant`
    (`:3485-3496`), then `cursor` pages without `order`
    (`:3488-3489`); the first page is newest-first, so reading stops as soon
    as the page's oldest `time.created` is before the window start, or on an
    empty/short page, or without a next cursor (`:3521-3529`); messages older
    than the window in that page are discarded (`:3515`); a repeated cursor
    aborts (`:3530-3532`);
  - caps: 200 messages per page, **8 pages per session** (1600 assistant
    messages) and **80 pages total** (`:69-71`). Budget:
    `usageSeriesTimeoutMs` default **6000 ms** (`DEFAULT_USAGE_SERIES_TIMEOUT_MS`,
    `:66`, option `:2878-2881`) and an overall `/admin` usage budget
    `adminUsageTotalMs` default **8000 ms** (`DEFAULT_ADMIN_USAGE_TOTAL_MS`,
    `:67`, option `:2882`) shared with the table read: the series receives
    only the remaining time (`:6459-6461`) and each request timeout is
    `min(requestTimeoutMs, remaining)` (`:3494`). Thus `/admin` cannot block
    beyond ~8 s of OpenCode reads.
  - **Incomplete = unavailable**: any error, timeout, invalid payload, cursor
    loop, page cap or exhausted deadline returns `{available:false}` and no
    partial series (`:3477-3484`,`:3530`,`:3536-3538`); nothing is cached.
    The table stays rendered; the figure shows « Évolution indisponible
    (lecture des messages OpenCode incomplète ou en erreur). » (`:2162`) and
    no SVG. Failures are not cached so the next load retries.
  - **Cache**: separate in-memory `usageSeriesCache` (`:2910`, `:3443-3445`,
    `:3546`), same TTL `usageCacheMs` (60 s default, `:59`, `:2877`), success
    only; a mapping or day change becomes visible after the TTL. No disk
    storage, no schema change, no new secret.
- **SVG server render** (`renderAdminUsageChart`, `:2157-2312`; no library,
  no client JS, CSP unchanged): `<figure class="admin-usage-chart">` with a
  `<figcaption>` and range, `<svg class="admin-usage-svg" viewBox="0 0 380 250"
  role="img" aria-labelledby="usage-chart-title usage-chart-desc">` with
  `<title>` and `<desc>`, 30 `<g class="usage-chart-day" data-date>` columns
  (a zero day is an empty column), stacked `<rect class="usage-chart-seg
  chart-cN">` per account with a `<title>` « date · compte : N tokens », Y
  axis with **5 grid lines and 5 labels** (loop `step = 0..4`, `:2205-2215`):
  minimum scale 4 and integer steps so labels stay strictly increasing and
  aligned on each line (`usageChartAxisMax`, `:2124-2138`), short labels
  (`formatCompactTokens`, `:2111-2122`: `1,5 k`, `150 k`, `2 M`), X labels
  every 5 days plus the last day (DD/MM), a `<ul class="admin-chart-legend">`
  (swatch + escaped account name + 30-day total) and a collapsible
  `<details class="admin-chart-data">` text table (date × accounts × total,
  explicit ARIA `role="table"`/`rowgroup`/`row`/`columnheader`/`rowheader`/
  `cell`, `aria-label`, `:2288-2304`) as accessible equivalent. Beyond 8
  accounts the palette repeats but each account gets a distinct SVG hatch
  pattern: `USAGE_CHART_PATTERNS` (`:74-83`), color/cycle mapping
  (`:2173-2178`), `<defs><pattern id="usage-chart-p-N">` (`:2216-2223`),
  overlay `<rect class="usage-chart-hatch-overlay" fill="url(#usage-chart-p-N)">`
  (`:2244`) in the bar and a self-contained swatch pattern in the legend
  (`:2279`), CSS `.usage-chart-hatch*`/swatch (`app.css:1737-1749`,
  `:1768-1784`). 8 colours × (1 solid + 6 hatches) = **56 unique
  combinations**; beyond 56 the combination repeats (documented limit).
  Palette `--chart-1..8` per theme with AA contrast (`app.css:36-43`,
  `:89-96`, `:141-148`), colors on `.chart-c1..c8` (`app.css:1799-1806`),
  chart styles `app.css:1696-1806` (responsive `width:100%; max-width:560px;
  height:auto`). All server strings are escaped; no `innerHTML`. It is inserted after the
  table inside `renderAdminUsageSection` (`:2319`,`:2366`); admin POST error
  renders pass no series and show no chart (`:2413`). If every account is 0,
  the figure shows « Aucune consommation de tokens sur les 30 derniers jours. »
  (`:2189`) with no SVG. `handleAdminPage` (`:6440-6478`) calls
  `fetchOpencodeUsageSeries` with the remaining total budget; access stays
  the existing admin-only `/admin` route (`:6944-6953`), no new endpoint.
  The mobile card layout is ADR-0092; measured at 390×844 the figure and SVG
  fit in 358 px (SVG 358×236, no horizontal scroll).
- **Tests** (`scripts/test-family-portal.mjs:15139-15925`): fake OpenCode
  message pagination (desc first page, `limit=200`, `type=assistant`, cursor
  page without `order`, short page not following its cursor, old message
  dropped), day/timezone (`23:30 UTC` → next Paris day, summer midnight),
  30-day exact boundaries and out-of-window session/message exclusion,
  hidden session included, gone/unmapped ignored, dedup, sum of five fields,
  incomplete assistant ignored, SVG columns/segments/heights ratios/stacking/
  legend/escaping/`<title>`/`<desc>`/empty state, 17-account pattern
  combinations (unique color+pattern, `<defs>`, overlay, legend ids),
  Y-axis scales for max 1, 2, 3, 4, large values (5 strictly increasing
  labels aligned on the grid lines), `{available:false}` on
  error/timeout/cursor loop with the table intact, series cache/TTL, admin
  only (member `403`, anonymous `303`). Suite 134 tests green.

## Consequences

- The admin sees daily token consumption per account for the last 30 days
  alongside the cumulative table, without any new dependency: plain
  server-rendered SVG, no JavaScript, no CSP change, no stored state.
- `/admin` may now issue bounded message reads (typically one request per
  mapped session in the window, up to 80 pages and ~8 s worst case shared
  with the table read), cached 60 s on success only. A slow/failing OpenCode
  or an oversized history degrades the chart to « Évolution indisponible »
  while the usage table still renders; no partial chart is shown.
- Privacy: only assistant `time.created` and the five token counters are
  kept from message payloads; content, title, model, cost, agent and session
  ids are never displayed or logged. The message endpoint still sends
  `content` over loopback, as the existing history reads already do.
- Cost is not displayed (measured 0 everywhere); the chart totals include
  cache read/write as the Total column does, so it is a volume metric, not a
  billed amount.
- The series cache is keyed by TTL only: a new thread/session mapping or the
  midnight boundary can lag up to 60 s.

## Rejected alternatives

- **Cumulative curves** instead of daily bars: the user explicitly chose
  « Barres 30 jours »; a cumulative curve also hides daily peaks and makes
  the y-axis grow without a clear daily reading.
- **Client library / client-side JS charting**: forbidden by the CSP
  (`script-src 'self'`, no external script) and contrary to the portal's
  server-rendered, no-dependency design; SVG server output avoids adding JS.
- **Estimate per-day tokens from `time.updated` of sessions**: the session
  summary is cumulative, so one updated timestamp cannot be split across the
  days of a multi-day session; it would also misattribute days.
- **Whole-server scan of every session**: measured 1807 in-window sessions
  of 1915 (~2200 message pages) — tens of seconds to minutes, far beyond the
  budget; only mapped sessions are read.
- **Experimental `/api/experimental/session/stats`**: returns global totals
  and per-day steps only (no per-day tokens, no per-account breakdown);
  experimental API, not usable for the chart.
- **Daily token storage / scheduled job**: would duplicate state, add a
  schema/migration and a job failure mode; the bounded read with a 60 s
  cache suffices for an admin view.
- **Use the session summary tokens for single-day sessions as a shortcut**:
  it would bypass the « assistant avec tokens » rule (an active session may
  hold partial counters) and contradict the per-message definition; rejected
  for correctness.

## Rollback

Revert in `opencode_vscode/family-portal.mjs` the 0.24.0 series additions:
constants `DEFAULT_USAGE_SERIES_TIMEOUT_MS`, `DEFAULT_ADMIN_USAGE_TOTAL_MS`,
`USAGE_SERIES_DAYS`, limits/time zone/colors/patterns (`:62-83`), the series helpers
`usageDayKey` … `buildUsageSeries` (`:721-872`), `formatCompactTokens` and
`renderAdminUsageChart` (`:2111-2312`), the `series` argument of
`renderAdminUsageSection`/`renderAdminPage` and the chart call
(`:2319`,`:2366`,`:2413`), the `usageSeriesTimeoutMs`/`adminUsageTotalMs`
options and `usageSeriesCache` (`:2878-2882`,`:2910`), restore
`fetchOpencodeUsage` (index cache back to `{id,tokens}` only, remove
`parseOpencodeSessionIndexEntry`, `fetchOpencodeSessionIndex` split and
`fetchOpencodeUsageSeries`) in `:3375-3548`, remove the series budget and
`series` argument in `handleAdminPage` (`:6446-6477`), remove the chart CSS
(`app.css:1696-1806`) and palette variables, revert the DOCS.md section
« Évolution des tokens sur 30 jours », remove the 0.24.0 tests and the fake
message cursor cases added in `scripts/test-family-portal.mjs:15139-15925`,
and delete this record with its line in `docs/adr/README.md`. Keep ADR-0090
and its table; no data migration is needed (no stored state).
