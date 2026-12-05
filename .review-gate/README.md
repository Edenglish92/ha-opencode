# Review gate receipts

One JSON file per reviewed diff, named by the SHA-256 of the diff (excluding
this directory). Written by `scripts/review-gate.sh`; required by the
`Review gate` CI job for the pull request diff.

Do not edit a receipt by hand. A receipt is bound to the diff it reviewed: if
the diff changes, the hash changes and the old receipt is ignored. A receipt
contains the verdict, the reviewer session id and the reviewer's findings.

The gate is a trace, not a cryptographic proof: the receipt is committed and
visible in the pull request, and the session id can be audited. It stops a
commit or a pull request with no review; it does not prove that the review was
good.

Install the local hook once with `bash scripts/install-review-gate.sh`.

Automated pull requests (Dependabot, the refresh workflows) are excluded from
the CI job; their review remains the maintainer's.

The hook defaults to `origin/main`. For a pull request targeting another branch,
set `REVIEW_GATE_BASE=origin/<branch>` before committing.
