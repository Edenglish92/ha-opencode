# ADR-0039 — Step budgets follow the measurement, and the documentation gate judges behaviour only

- Status: accepted
- Date: 2026-12-13
- Release: 0.11.18
- Supersedes: — · Superseded by: —

## Context

Q-14 (`MEMORY/QUESTIONS.md`) asks whether the step budget of the subagents fits the tasks they are given. Measured on 2026-12-12 and again on 2026-12-13: within a single day, `git-writer` ran out twice, `github-writer` once, `docs-checker` three times and `reviewer` once, each ending on "maximum steps reached" before its last useful call. The budgets before the decision were `git-writer` 6, `reviewer` 12 and `docs-checker` 12.

The first real pass of the ADR-0038 gate on a memory commit returned five blocking findings. Three said "not read, budget exhausted"; two could be proved by no repository line at all — an installed-state claim (the version on the running instance) and a path refused by permission (`/etc`). A gate that blocks on what it cannot see teaches the writer to bypass it.

## Decision

Raise the three measured budgets: `git-writer` 6 → 12, `reviewer` 12 → 16, `docs-checker` 12 → 24. `scripts/check-writer-agents.sh` asserts each value as read from the agent JSON.

Narrow the scope of the documentation gate: it judges claims of **behaviour** and does not judge claims of state or history. A path refused by permission is reported as such and is not a blocking finding. The rest of the ADR-0038 rule is unchanged.

## Consequences

A memory commit becomes possible as soon as the code is readable within the budget: three of the five findings of 2026-12-13 could not have happened. The cost of one gate pass rises — a pass that stopped at step 12 may now run to 24.

The gate no longer detects a false installed-state claim. That remains a read of `scripts/etat.sh` and a human decision; the gate keeps its status as a guard against omission, not a proof (ADR-0021).

## Rejected alternatives

- **Raising the budgets alone** — three of the five findings would have disappeared, the other two never: a state claim and a permission-refused path are not a budget problem.
- **Lowering the rule for every claim** — an unreadable diff would then render `PASS`, which is exactly the failure the gate exists to prevent.
- **Removing `PLAN-ADDON.md` from the gate's scope** — that is where the defects of 2026-12-13 had accumulated.

## Rollback

Restore the four values: `git-writer` 6, `reviewer` 12, `docs-checker` 12, and the previous prompt. The two sentences of the prompt are inert when removed; the wiring of ADR-0038 does not change.
