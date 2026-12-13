# ADR-0038 — The review gate is parameterised, so documentation commits can be gated too

- Status: accepted
- Date: 2026-12-13
- Release: 0.11.17
- Supersedes: — · Superseded by: —

## Context

`/etc/memory-writer.sh` commits the project memory locally with no review gate at all — a limit recorded in ADR-0034. Ten defects were found in the plan and the index over two days, and six of them had accumulated in commits made without any check: contradictions between two sections, a count that did not add up, and generalisations written as observations. The discipline depends on the orchestrator remembering to run the check, and that is exactly what failed.

`opencode_vscode/review-gate.sh` already does the job for code commits: it builds the staged diff, runs an agent, reads a verdict, writes a receipt and refuses without PASS. Measured on 2026-12-13: its base is a parameter (`REVIEW_GATE_BASE`, default `origin/main`), and `git fetch` is attempted only when the base starts with `origin/` — so a repository with no remote works when a local base is given.

Six things are hard-coded and prevent reuse: the `--agent reviewer` invocation, the verdict marker `REVIEW_GATE` in both the prompt and the `sed` that reads the verdict, the prompt heredocs themselves, the risks file's fixed path and its mandatory presence, the receipt directory `.review-gate/` together with the `git add` that stages it, and the `agent: "reviewer"` field written into the receipt.

## Decision

Parameterise the gate instead of duplicating it. Six settings, each defaulting to today's behaviour: `REVIEW_GATE_AGENT` (default `reviewer`), `REVIEW_GATE_VERDICT` (default `REVIEW_GATE`), `REVIEW_GATE_PROMPT` (file; default the current heredocs), `REVIEW_GATE_RISKS` (default the current file; optional when set to `none`), `REVIEW_GATE_RECEIPT_DIR` (default `.review-gate`), `REVIEW_GATE_NO_STAGE` (default `0`).

`memory-writer` then calls the gate with `docs-checker`, the marker `DOC_CHECK`, the base `master`, and a receipt under `.git/doccheck/` — never staged, never committed. The gate runs only when the staged diff touches `PLAN-ADDON.md` §2 or §3, or `MEMORY/INDEX.md`; a commit confined to `MEMORY/eval/**` or `MEMORY/QUESTIONS.md` is not gated.

## Consequences

A commit that changes what makes authority cannot be written without a verdict. Cost: one gate invocation, up to two model passes when no verdict comes back, on those commits only. The gate remains a guard against omission, not a proof (ADR-0021): it says a reviewer looked, not that the text is true. Coupling: a downgrade is not a barrier — an older image ships the older `memory-writer`, which calls no gate and commits the memory with no check at all, so rolling back restores the silence; the coupling binds forward only. The receipt lives in `.git/`, so the memory repository gains no `.review-gate/` directory and no CI dependency.

## Rejected alternatives

- **A separate `doc-gate.sh`** — 400 lines duplicated, guaranteed to drift from the gate it copies.
- **Gating every memory commit** — three minutes for a comma, which pushes toward skipping the gate; that is the failure being fixed.
- **Static checks only** (no version number, dated §2 header) — cheap, but they would have caught none of the ten defects; a complement, not a substitute.
- **Leaving it to discipline** — the status quo, which failed twice in two days.

## Rollback

Stop passing the settings from `memory-writer`: the gate keeps its defaults and behaves exactly as before. The six parameters are inert when unset, so no other caller changes.
