# ADR-0030 — `shell` rules are anchored at the start of the command

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.8
- Supersedes: the shell-matching clause of ADR-0002 and ADR-0005 · Superseded by: —

## Context

ADR-0002 (`:40`) and ADR-0005 (`:10-11`) describe the `shell` rules as
substring filters, and `scripts/check-writer-agents.sh` modelled that
semantics: `glob_to_regex` turned `*` into `.*` and matched the pattern
anywhere in the command line.

On 2026-12-06, `github-writer` was refused on
`bash /etc/github-api.sh read Edenglish92/ha-opencode README.md`, while the
same call without the `bash` prefix was accepted. Two repeated probes gave the
same result both ways. The allowed pattern is literally present in the refused
string, so a substring filter cannot explain the refusal: what the runtime
applies is an anchor at the start of the command. `/etc/github-api.sh …` passes,
`bash /etc/github-api.sh …` does not.

A third probe settles the scope: `/etc/github-api.sh … --dry-run; echo SONDE-B`
was refused as a whole. Had the anchor covered the entire line, the command
would have been accepted, since it begins with the path. The runtime instead
refuses as soon as one segment is not covered — so a `;` appended after an
allowed command does not pass.

## Decision

The `shell` rules are matched at the start of the command, not anywhere in it.
`glob_to_regex` prefixes the pattern with `^`; `*` remains the only wildcard and
everything else stays literal. The check models the anchor, and four assertions
encode the measurement: with a `bash` prefix refused and without it accepted, for
`/etc/git-writer.sh` and for `/etc/github-api.sh`.

Two claims fall with the substring reading:

- a copy of the wrapper somewhere else (`/tmp/x/etc/git-writer.sh`) no longer
  matches the allow;
- a `PATH=` / `cd` / `env` prefix is refused, because it moves the command off
  the anchor.

The hardening of `git-writer.sh` and `github-api.sh` (pinned interpreter, pinned
`PATH`, environment sanitising) stays useful as defence in depth, not as the only
barrier.

## Consequences

- The tests stop proving "allow" on a prefix, and the model now agrees with the
  runtime there. They still differ on a chained command: the model evaluates one
  string, the runtime refuses the whole line when a segment is not covered
  (measured, above).
- The **arguments** of an allowed command remain unconstrained (`--file
  /etc/passwd` passes), but a second segment after `;` refuses the whole command
  (measured); the wrappers' own internal validation is what holds the arguments.
- Rules that begin with `*` — the `denies` of the `coder`, the `deny` on
  `*git credential*`, the orchestrator's `*opencode api get*/api/config*` — do
  not change behaviour: their anchor is followed by `.*`, which still matches
  anywhere.

## Rejected alternatives

- **Keep the substring model**: tests that lie in the permissive direction,
  green where the runtime refuses.
- **Drop the prefix assertions**: lose the measurement, and let the next
  refactor silently restore a model that no longer describes the runtime.

## Rollback

Remove the `^` anchor from `glob_to_regex`, delete the four assertions, and mark
this record `superseded`.
