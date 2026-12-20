# ADR-0059 — The memory writer may also commit the secrets rotation sheet

- Status: accepted
- Date: 2026-12-19
- Release: 0.14.0
- Supersedes: — · Superseded by: —

## Context

ADR-0034 fixed the allowlist at `PLAN-ADDON.md`, `MEMORY/INDEX.md`, `MEMORY/QUESTIONS.md` and `MEMORY/eval/**`; ADR-0042 added `EXPLOITATION.md` alone. `ROTATION-SECRETS.md` carries the inventory of secrets and their rotation procedures (its §3.11 records the `opencode-mobile` service token) and stayed outside the allowlist, so every change to it had to be committed by hand — the same drift ADR-0042 corrected for the operations sheet, with the same cause: the wrapper refuses the file and no agent may run `git` in the workspace.

## Decision

`ROTATION-SECRETS.md` joins the allowlist. The documentation gate judges it: it is routed to the branch of `doc_gate_required` that forces a verdict, like `EXPLOITATION.md` and `PLAN-ADDON.md` §2 or §3, because the sheet carries the inventory and the rotation procedures.

## Consequences

The rotation sheet is committed with the memory it documents, instead of drifting until someone remembers. Cost: one more path a compromised agent could write — bounded to a local repository with no remote, and a verdict still reads the sheet before the commit. The barrier is not widened to the rest of the workspace: `MATTER-THREAD-INSTALLATION.md`, the `docs/adr/` folder and every script stay out.

## Rejected alternatives

- **Keeping the allowlist and committing by hand** — the status quo: the sheet has to be committed by hand after each rotation, and the manual commit is invisible to the next session.
- **Committing the whole workspace** — the wrapper would become `git commit -A` with a friendly name; the allowlist is the decision of ADR-0034, not a detail.
- **Adding the file without gating it** — the sheet tells how a secret is rotated; a verdict is what catches a wrong procedure or a stale inventory.

## Rollback

Remove the entry from `ALLOWLIST` and the `ROTATION-SECRETS.md` case of `doc_gate_required` in `opencode_vscode/memory-writer.sh`, revert the matching cases of `scripts/test-memory-writer.sh`, remove this record and its index line: the wrapper returns to ADR-0034's four entries plus `EXPLOITATION.md` (ADR-0042), and the sheet is committed by hand again.
