# ADR-0102 — `coder` keeps `#high`: ADR-0032 trial concluded

- Status: accepted
- Date: 2026-12-28
- Release: —
- Supersedes: — · Superseded by: —
- Amends: ADR-0032

## Context

ADR-0032 put `coder` on the `#high` variant of `opencode-go/deepseek-v4.1-flash`
as a bounded production trial: 7 days or 40 `coder` sessions, whichever came
first; return to `default` if the median reasoning exceeded 4 026 tokens per
session (2× the 2 013 reference) or if two real sessions reached the time cap;
otherwise, an explicit decision at the deadline.

The trial closed on its session bound: the 40th `coder` session after release
0.11.12 was created on 2026-12-12 00:13 CET. The deadline decision was taken on
2026-12-28 from a dated measurement of the server's sessions (2026-12-28
07:15 UTC, `/api/session` paginated by cursor: 12 pages, 2 105 sessions;
`agent == "coder"`, `outcome` present, benchmark titles starting with `[`
excluded; the same query over the reference window reproduces 173 sessions
and the 2 013 median):

| Window | Sessions | Median reasoning |
| --- | ---: | ---: |
| Reference 2026-12-02 15:09 → 2026-12-09 15:09 CET | 173 | 2 013 |
| First 40 sessions (trial bound) | 40 | 1 654.5 |
| First 7 days (to 2026-12-16 15:30 CET) | 250 | 579.5 |
| Up to 2026-12-28 | 427 | 622 |

`#high` stayed applied throughout, including between the session-bound close
(2026-12-12) and the deadline decision (2026-12-28). No session is recorded as
failed (423 succeeded, 4 interrupted, the interrupted ones without an error);
the time-cap criterion cannot be evaluated from the API — no cap field is
exposed by `Session.Info`. The measurement is dated and session records are
mutable; the record lives in `MEMORY/eval/2026-12-28--essai-coder-high.md` in
the workspace.

## Decision

`coder` stays on `#high`; the trial is closed.

## Consequences

- The agent configuration is unchanged: `opencode_vscode/config/coder-agent.json`
  keeps `opencode-go/deepseek-v4.1-flash#high`.
- The deadline decision is recorded 16 days after the session bound; `#high`
  ran unchanged in between.
- The 4 026-token guard stays the reference should reasoning drift ever be
  suspected again.

## Rejected alternatives

- Returning to `default`: no measured gain (the 2026-12-09 benchmark gap of
  +1.7 % is below the instrument's dispersion) for a release with no evidence
  of benefit.
- Leaving the trial without a decision: ADR-0032 asks for an explicit one at
  the deadline.

## Rollback

Remove the `model` key from `opencode_vscode/config/coder-agent.json`, as
ADR-0032's rollback says; `coder` falls back to the app model without a variant.
Reverse release if the change had been released.
