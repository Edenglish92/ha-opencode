# ADR-0026 — The review gate retries a missing verdict, once

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.4
- Supersedes: — · Superseded by: —

## Context

The review gate blocks a commit when the `reviewer` returns no verdict. A
transient provider or session-start failure (empty output, session at 0 token,
invalid JSON) therefore blocks a commit that has nothing to do with the
reviewer, and the operator has to rerun the whole gate by hand.

A `BLOCK` is a decision, not a failure: it must never be replayed. The gate
receipt stays bound to the diff hash, so the retry must not change the hash or
the receipt format.

## Decision

`opencode_vscode/review-gate.sh` retries the `opencode run --agent reviewer`
call once by default:

- `REVIEW_GATE_RETRY` (default `1`, `0` disables the second attempt);
- `sleep 2` between two attempts;
- **the loop stops as soon as a verdict is present**, whatever the exit code;
- **a `BLOCK` is never replayed**: it blocks without exception, with no
  receipt, even when the process exited non-zero after printing it;
- **a `PASS` is accepted only with a zero exit code and valid JSON**: a `PASS`
  with `rc != 0` or an invalid payload is treated as an unavailable review,
  fails closed and writes **no** receipt;
- **the retry covers the absence of a verdict only**: no `REVIEW_GATE` line
  after an attempt (empty output, invalid JSON, session at 0 token) triggers
  the second attempt;
- after the last attempt, a missing verdict fails closed with
  `revue indisponible ou verdict absent (code …, tentatives …)` (or
  `revue expiree` on timeout).

After the last attempt the gate writes `.review-gate/last.json` with
`{verdict, hash, session, at, attempts}` (`attempts: 0` when an existing
receipt was reused; `verdict: null` when the reviewer did not answer). The file
is listed in `.gitignore` and is never committed: it is local status, not
evidence. The receipt, its hash and its format are unchanged.

## Consequences

- A transient reviewer failure costs one extra call and two seconds, not a
  manual rerun.
- `last.json` lets the orchestrator follow a run without parsing stdout.
- A persistent failure still blocks after two attempts; the retry does not
  relax the gate.
- CI does not run the gate: the `Review gate` job recomputes the diff hash and
  checks the committed receipt. `last.json` stays out of the diff.

## Rejected alternatives

- **Retry on a `BLOCK`**: it would turn a decision into a lottery and invite
  the reviewer to change its mind.
- **Unlimited retries or a longer timeout**: cost grows without a bound; the
  timeout remains 1800 s, aligned with the `git-writer` wrapper.
- **A global status file**: `.review-gate/last.json` is per repository and
  ignored, so two worktrees do not overwrite each other's receipts.

## Rollback

Set `REVIEW_GATE_RETRY=0`: one attempt, the 0.11.3 behaviour. Removing the
option and the `last.json` write restores the previous script exactly.
