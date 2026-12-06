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
(`opencode_vscode/review-gate.sh:102-118,348`). On each run the gate takes the
most recent receipt, other than the current diff's and `last.json`, that carries
a map, compares it, and joins a **second `--file`** holding
`git diff --cached -- <paths whose blob changed>`
(`opencode_vscode/review-gate.sh:124-164,240-243`). The prompt asks for findings
on that delta only, except a manifest regression in the full diff, and to name
the file it relies on (`opencode_vscode/review-gate.sh:228-231`). The hash, the
receipt and the CI job remain those of the full diff.

## Consequences

- A correction costs a delta review instead of a full review.
- `last.json` exposes `delta` (number of paths)
  (`opencode_vscode/review-gate.sh:183`).
- The fallback is exact — no previous receipt, no map, no changed path or an
  empty delta, and the call keeps a single `--file`: the 0.11.6 behaviour
  (`opencode_vscode/review-gate.sh:126-127,240-243`).
- Limits, as they stand:
  - a path that **leaves** the change set (file back to the base version)
    appears neither in the delta nor in the full diff — only the previous
    receipt keeps its trace;
  - the previous receipt is chosen by mtime (`ls -1t`,
    `opencode_vscode/review-gate.sh:138`);
  - the blobs come from the index, so in `range` mode they may designate
    uncommitted content;
  - the multiplicity of `--file` is proved by the binary and by the test, not by
    a real run at scale.

## Rejected alternatives

- **The Git tree (`git write-tree`)**: the index contains the receipt itself,
  and the tree changes every time a receipt is written.
- **A delta without fallback**: a gate that fails when the receipt is missing.

## Rollback

Remove the second `--file` and the `blobs` field: the 0.11.6 behaviour. The
record becomes `superseded`.
