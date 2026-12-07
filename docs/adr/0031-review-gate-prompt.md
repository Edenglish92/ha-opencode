# ADR-0031 — The accepted-risk list is a joined file, not prompt text

- Status: accepted
- Date: 2026-12-07
- Release: 0.11.10
- Supersedes: — · Superseded by: —

## Context

The prompt sent to the `reviewer` carried the list of accepted risks, copied
into it on every run (`git show HEAD:opencode_vscode/review-gate.sh`). Measured
on 2026-12-07: that list is 93 words (`wc -w opencode_vscode/review-gate-risks.txt`,
7 entries), and the assembled prompt at `HEAD` came to 269 words outside the
delta note — 128 for the head, 48 for the verdict rule, 93 for the risk text.
The rest — scope, sufficiency, mechanical verdict, the eight-finding cap — fits
in a few lines.

A long prompt dilutes the rules that must remain enforceable, and the list is
paid for on every call. It was already a file (`opencode_vscode/review-gate-risks.txt`,
readability checked at `opencode_vscode/review-gate.sh:30-33`); quoting it into
the prompt duplicated its source.

## Decision

The list is passed as `--file`, always the **last** attached file: full diff,
delta if any, risks (`opencode_vscode/review-gate.sh:255-260`). The prompt
recalls that order and asks for a regression against those decisions, not the
decision itself (`opencode_vscode/review-gate.sh:235`). It keeps the four rules
— scope, sufficiency, mechanical verdict, eight findings — plus "Pas de style."
and "N'écris aucun raisonnement sur le verdict."
(`opencode_vscode/review-gate.sh:230-240`); the latter is in the prompt since
v0.11.2 (`git show v0.11.2:opencode_vscode/review-gate.sh`) and is unchanged.
A missing risks file still fails the gate
(`opencode_vscode/review-gate.sh:31-33`); the in-prompt `cat` failure path is
gone because the text is no longer read there.

## Consequences

- The prompt drops to 87 words outside the file-order paragraph
  (`opencode_vscode/review-gate.sh:231,233,239`), 124 words in full, against
  269 at `HEAD`.
- The `reviewer` has one more file to read, but it already received one or two:
  the full diff, and the delta since 0.11.7.
- `scripts/test-review-gate-verdict.sh` asserts the order and the number of
  attached files — two without a delta, three with it — and the absence of the
  risk text from the prompt (`:382-392`, `:442-449`).
- A risk removed from the file no longer changes the prompt, only the file.

## Rejected alternatives

- **Keep the list in the prompt**: the dilution and the per-call cost stay, and
  the list has two sources.
- **Drop the list without joining it**: the `reviewer` would lose the accepted
  decisions and report the same risks again.

## Rollback

Reinject `risks="$(cat "$RISKS")"` into the prompt and remove
`--file "$RISKS"`. The record becomes `superseded`.
