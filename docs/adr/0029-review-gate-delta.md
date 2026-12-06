# ADR-0029 — The review gate reviews only the delta since the previous receipt

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.7
- Supersedes: — · Superseded by: —

## Context

A full `PASS` cost 920 s. Correcting six files after a `PASS` pays for a
**complete** review again, because the gate hashes the index against
`merge-base` (`opencode_vscode/review-gate.sh:62`) and CI hashes
`merge-base...HEAD` (`.github/workflows/lint.yml:231`). The receipt carried
neither the diff nor a tree, so "the diff since the last receipt" was not
reconstructible.

## Decision

The receipt keeps a `blobs` map — path → index blob, `.review-gate/` excluded
(`opencode_vscode/review-gate.sh:102-134,366`). In `precommit` mode only, the
gate takes the receipt with the most recent `created_at` (ISO strings, compared
as strings) among those **tracked in `HEAD`**, content read from `HEAD`, other
than the current diff's and `last.json`, whose `.blobs` is an object
(`opencode_vscode/review-gate.sh:112-158`). It compares that map and joins a
**second `--file`** holding `git diff --cached -- <paths whose blob changed>`
(`opencode_vscode/review-gate.sh:160-182,258-261`). The prompt asks for findings
on that delta only, except a manifest regression in the full diff, and to name
the file it relies on (`opencode_vscode/review-gate.sh:246-249`). The hash, the
receipt and the CI job remain those of the full diff.

## Consequences

- A correction costs a delta review instead of a full review.
- `last.json` exposes `delta` (number of paths)
  (`opencode_vscode/review-gate.sh:201`).
- The fallback is exact — no previous receipt, no map, no changed path or an
  empty delta, and the call keeps a single `--file`: the 0.11.6 behaviour
  (`opencode_vscode/review-gate.sh:140-142,258-261`).
- Limits, as they stand:
  - the delta is activated in `precommit` mode only: in `range` the reviewed
    diff is `BASE...HEAD` while `git diff --cached` compares the index to
    `HEAD`, so the second file would carry uncommitted content foreign to the
    range; `range` keeps the 0.11.6 behaviour, a single `--file` and
    `delta: 0` (`opencode_vscode/review-gate.sh:112-117`);
  - the reference is read from `HEAD` (`git ls-tree -r --name-only HEAD --
    .review-gate/`): an uncommitted receipt is never a reference, so a receipt
    dropped in the working tree by a `coder` that has `edit` cannot remove a
    path from the delta (`opencode_vscode/review-gate.sh:135-158`);
  - in `precommit`, with several commits beyond the merge-base, the delta only
    shows the index↔HEAD gap: the intermediate commit was already covered by
    its own receipt;
  - a path that **leaves** the change set (file back to the base version)
    appears neither in the delta nor in the full diff — only the previous
    receipt keeps its trace;
  - the multiplicity of `--file` is proved by the binary and by the test, not by
    a real run at scale.

## Rejected alternatives

- **The Git tree (`git write-tree`)**: the index contains the receipt itself,
  and the tree changes every time a receipt is written.
- **A delta without fallback**: a gate that fails when the receipt is missing.

## Rollback

Remove the second `--file` and the `blobs` field: the 0.11.6 behaviour. The
record becomes `superseded`.
