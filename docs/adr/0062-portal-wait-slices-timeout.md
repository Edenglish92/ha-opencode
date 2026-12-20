# ADR-0062 — Family portal: sliced `/wait` long-poll and timeout classification

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.1
- Supersedes: — · Superseded by: —

## Context

Since ADR-0057 a turn is bounded by `taskTimeoutMs`, default
`DEFAULT_TASK_TIMEOUT_MS = 600000` ms (`opencode_vscode/family-portal.mjs:35`,
option at `family-portal.mjs:1863`), and the portal waits for OpenCode with a single
`POST /api/experimental/session/<id>/wait` call. The turn budget is 600 s, but
Node's global `fetch` (undici) rejects a request whose response headers do not
arrive within its default `headersTimeout` of 300 s. A long turn therefore
failed in `opencodeRequest` before its 600 s budget was spent: the bare
`catch` around `fetch` treated every rejection that was not the portal's own
`AbortController` timeout as `unavailable` (now classified at
`opencode_vscode/family-portal.mjs:2338-2350`), so a working turn was reported
as « Le service OpenCode est injoignable » (`unavailable`) instead of waiting
until the real turn deadline; `unavailable` did not set `recovering: true`
(only `timeout` does, `opencode_vscode/family-portal.mjs:3731-3736`), leaving
the thread without an answer and without automatic recovery.

`headersTimeout` is not exposed by Node's global `fetch` without building a
custom undici dispatcher, and the portal deliberately has no npm dependency
(`opencode_vscode/family-portal.mjs:5-6`). The wait endpoint is idempotent on
the session: calling `POST /wait` again only observes the same running turn,
while the slice loop must not re-post `POST /prompt`; `submitPromptToOpencode`
keeps its own existing retries (`gone`: session recreated once and `continue`;
`busy`: bounded `busyRetries`, `3621-3652`).

## Decision

The wait is split into slices shorter than undici's 300 s `headersTimeout`:

- `DEFAULT_WAIT_SLICE_MS = 120000` ms and a cap
  `MAX_WAIT_SLICE_MS = 240000` ms
  (`opencode_vscode/family-portal.mjs:44-48`); the `waitSliceMs` option is
  accepted when finite and positive and clamped to that cap
  (`1876-1882`).
- `runPromptTask` sends `POST /prompt` through `submitPromptToOpencode`
  (`3621-3652`, called at `3667`), whose existing `gone`/`busy` retries are
  unchanged, then loops on `POST /api/experimental/session/<id>/wait` with
  `timeoutMs: Math.min(remaining, waitSliceMs)` until the `deadline`
  (`3669-3695`). A slice that ends in a timeout before the deadline continues
  the loop (`3685-3693`); the loop throws `timeout` once the budget is spent
  (`3674-3677`), and any other error propagates unchanged.
- `opencodeRequest` classifies a `fetch` rejection as `timeout` when the
  portal's own timer fired or when the error name, or its `err.cause` name, is
  `TimeoutError`, `HeadersTimeoutError` or `BodyTimeoutError`
  (`isTimeoutErrorName`, `5741-5750`; classification `2338-2350`); a
  `response.text()` read failure with the same names is also a `timeout`
  (`2364-2370`). Only other rejections become `unavailable`.

Tests in `scripts/test-family-portal.mjs:6157-6200` check the 120 s default,
at least two `/wait` calls for a long turn and one `POST /prompt` in that
scenario (no `gone`/`busy` retry);
`6202-6231` check that a `TypeError` wrapping a `HeadersTimeoutError` in
`err.cause` is reported as a timeout (`plus de temps`), not as « injoignable »,
and marks the thread `recovering`; `6478-6514` check a `BodyTimeoutError`
raised while reading `response.text()`.

## Consequences

- A turn lasting up to the 600 s budget keeps waiting across several `/wait`
  slices instead of failing at undici's 300 s limit; a long turn is no longer
  misreported as an unavailable OpenCode service.
- The `/wait` slice loop never re-posts `POST /prompt`; it only re-issues
  `/wait`. `submitPromptToOpencode` keeps its existing retries unchanged
  (`gone`: session recreated once and `continue`; `busy`: bounded
  `busyRetries`, `3621-3652`).
- A timeout rejection from undici (or Node's `TimeoutError`) is now a
  `timeout`: it keeps the session mapping and arms recovery (ADR-0057) instead
  of being treated as a transport failure.
- Cost: one additional HTTP request per slice (about five requests for a
  600 s turn at the 120 s default), and the slice length is configurable only
  through the `waitSliceMs` option (capped at 240 s to stay under the 300 s
  undici limit).

## Rejected alternatives

- **Raise undici's `headersTimeout` with a custom `Agent`/dispatcher** — Node's
  global `fetch` does not expose it directly, and adding `undici` as a
  dependency contradicts the portal's dependency-free design
  (`opencode_vscode/family-portal.mjs:5-6`).
- **Send the whole 600 s budget in one `/wait` call** — still rejected by
  undici at 300 s; the call never reaches the turn deadline.
- **Retry the `POST /prompt` after a timeout** — would start a second turn
  and duplicate work; the slice loop only repeats `/wait`, and
  `submitPromptToOpencode` keeps its existing `gone`/`busy` retries
  (`3621-3652`).
- **Treat `HeadersTimeoutError` as `unavailable`** — misclassifies a slow but
  working turn as an unreachable service and loses the recovery path.

## Rollback

Restore `opencode_vscode/family-portal.mjs` and
`scripts/test-family-portal.mjs` to the previous version (single `/wait` call
with the remaining budget, bare `catch` classification). Remove this record
and its line in `docs/adr/README.md`; no state migration is needed.
