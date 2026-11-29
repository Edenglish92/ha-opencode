# Architecture decisions

This directory records the decisions that shape the app: what was chosen, why,
and what it costs. One decision per file, short and dated.

An ADR states **why**. `DOCS.md` states **how** — options, paths, commands. A
record that copies the documentation ends up contradicting it.

## What a record contains

| Section | Purpose |
| --- | --- |
| Header | status, date, optional re-evaluation, release, supersedes / superseded by |
| Context | the problem, the constraints, what was measured |
| Decision | what was chosen, in one or two sentences |
| Consequences | what it enables, what it costs |
| Rejected alternatives | what was considered, and why not |
| Rollback | how to undo it |

## Statuses

- `proposed` — under discussion, may still change.
- `accepted` — in effect. The record no longer changes, apart from factual
  corrections.
- `superseded` — a newer record replaces it; the old one stays.
- `rejected` — considered, then dropped before implementation.

An `accepted` record is not rewritten when the decision evolves: it is
superseded by a new record that cites it. History stays readable.

## Numbering

Four digits, assigned at creation, never reused. No file is deleted.

## Index

| No. | Decision | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-policies.md) | Hardening rests on `policies`, not on `permissions` alone | accepted | 2026-11-16 |
| [0002](0002-sensitive-paths.md) | Deny sensitive paths that live outside the main secrets file | accepted | 2026-11-16 |
| [0003](0003-project-config.md) | Refuse project configurations, relative and absolute forms | accepted | 2026-11-16 |
| [0004](0004-identity-separation.md) | No identity separation: residual risk accepted | accepted | 2026-11-16 |
