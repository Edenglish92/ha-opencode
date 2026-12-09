# ADR-0032 — `coder` runs on the `#high` variant, as a bounded production trial

- Status: accepted
- Date: 2026-12-09
- Release: 0.11.12
- Supersedes: — · Superseded by: —

## Context

The benchmark of 2026-12-09 compared the `default` and `#high` variants of
`opencode-go/deepseek-v4.1-flash` on eight tasks, three repetitions per task
and per variant, with blind judging: 48 runs, 48 judged deliverables. The
report is `MEMORY/eval/benchmark-deepseek-default-vs-high.md` in the workspace.

Results:

- Overall quality: **+1.7 %** (median-of-medians 86.6 → 88.1), below the 3 %
  "probably marginal" threshold.
- Complex tasks 5, 7 and 8: **+3.0 points, +3.5 %** (85.7 → 88.7), but below
  the intra-arm dispersion, which reaches 5 to 12 points.
- Cost: **+16 % reasoning tokens** (109 008 → 126 002) and **+6 % duration**
  (2152 s → 2280 s), very variable per task: from −8 % on T7 to +91 % on T4.

The instrument has known limits: the judge is a model of the same family, the
per-run spread exceeds every measured gap, and one run out of 48 timed out. The
figures are therefore an indication, not a proof.

## Decision

`opencode_vscode/config/coder-agent.json` pins
`"model": "opencode-go/deepseek-v4.1-flash#high"`, as a **bounded production
trial**. The variant is carried by the model suffix, as for the `reviewer`
(ADR-0028): no `variant` and no `request` field is added, since the CI check
refuses a competing model field. The hypothesis is that the gain measured on
complex tasks holds in real use.

## What the decision does not claim

It does not claim that `#high` improves quality: the measured gap (+1.7 %
overall, +3.0 points on complex tasks) is below the noise of the instrument.
The trial is an observation, not a validation.

## Duration

7 days or 40 `coder` sessions, whichever comes first.

## Measurement

Median reasoning per `coder` session, read from `/api/session`, compared with
the reference period; and the number of sessions reaching the time cap.

## Exit criterion, fixed in advance

Return to `default` if the median reasoning exceeds **2×** the reference, **or**
if two real sessions reach the time cap. Otherwise, an explicit decision at the
deadline.

The reference was measured on 2026-12-09, before the trial: 173 `coder`
sessions over seven days (2026-12-02 15:09 to 2026-12-09 15:09 CET), median
reasoning 2 013 tokens, median duration 88 s, benchmark sessions excluded by
their `[` title prefix. Source: `MEMORY/eval/2026-12-09--reference-coder-default.md`
in the workspace. The 2× threshold therefore stands at **4 026 reasoning tokens
per session**. Note that the +16 % measured in the benchmark would land around
2 335 tokens, well below the threshold: this is a guard against a massive drift,
not a fine detector. The fine comparison is the median against the reference,
not the threshold itself.

## Rollback

Remove the `model` key from the agent file; reverse release. `coder` falls back
to the app model without a variant.

## Risk

A slower `coder`: on T4 the benchmark shows +68 % duration for +91 % reasoning.
