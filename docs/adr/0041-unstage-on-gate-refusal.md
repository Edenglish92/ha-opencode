# ADR-0041 — A refused documentation gate leaves nothing staged

- Status: accepted
- Date: 2026-12-14
- Release: 0.11.20
- Supersedes: — · Superseded by: —

## Context

`memory-writer` stages the allowlist and runs the documentation gate on the staged diff (ADR-0038). On a refusal it exits before the commit, and the index keeps the staged files. `check_index_clean` requires an empty index before any staging, so the next run is refused before it can reach the gate. On 2026-12-13 the gate refused on the memory commit and two manual `git reset` were needed — a recovery an agent cannot perform, since ADR-0034 states the wrapper builds only two git commands (`add`, `commit`) and never resets (`PLAN-ADDON.md` §5, point 12).

## Decision

Once `git add` has run, an `EXIT` trap unstages the allowlist paths with `git restore --staged` unless a commit was written. The wrapper runs `git add`, then one `git restore --staged` invocation per allowlist path on the failure path, and two commands on success; `restore --staged` is index-only by construction and cannot move `HEAD` or a branch, so ADR-0034's exclusion of `reset` stays literal.

## Consequences

A refusal is retryable at once: correct the text, run the wrapper again, and the manual recovery disappears. Cost: one more action on failure paths that ADR-0034 deliberately kept out, bounded to the allowlist paths; a successful commit never triggers it. It remains a barrier, not a proof (ADR-0021, ADR-0034): a `git` substitute or widened permissions stay out of reach.

## Rejected alternatives

- **`git reset -- <paths>`** — same effect, but ADR-0034 names `reset` as excluded; `restore --staged` keeps the exclusion literal and separates the index from history.
- **Documenting the manual recovery** — the status quo, which cost two resets in a single day and blocks an agent that cannot run `git`.
- **Staging through a temporary index (`GIT_INDEX_FILE`)** — the gate reads the repository's real index; that would rewrite the gate, not fix the writer.

## Rollback

Drop the trap and its flag: the wrapper returns to ADR-0034's two-command behaviour and leaves the index staged after a refusal, as before.
