# ADR-0016 — The monthly refresh travels through a pull request

- Status: accepted
- Date: 2026-12-02
- Release: — (operating rule, no image of its own)
- Supersedes: — · Superseded by: —

Amendment (ADR-0073): after the merge the workflow waits for the dispatched
`Lint` run to succeed, then dispatches `Build` on `main` with the same `sha`;
a `Lint` run started by `workflow_dispatch` with `GITHUB_TOKEN` does not emit
`workflow_run`.

## Context

The `main` ruleset requires seven status checks — Home Assistant add-on linter,
ShellCheck, Hadolint, yamllint, gitleaks, `Add-on versions match` and `Changelog
copies match` — and, unlike classic branch protection, it applies them to direct
ref updates as well.

The monthly refresh committed a version bump and pushed it with `GITHUB_TOKEN`.
The bump succeeded; the push was refused:

```
GH013: Repository rule violations
5 of 5 required status checks are expected.
```

The new commit had no checks yet, so the rule refused the update. The run stopped
there: `Lint` was never dispatched, `Build` never started, and the month shipped
no refreshed image. ADR-0015 explains why the rest of the chain depends on that
dispatch.

The obvious fix — let the bot bypass the ruleset — does not exist. A ruleset's
bypass list accepts repository roles, teams, installed GitHub Apps and
Dependabot. `GITHUB_TOKEN` is a system actor, not an installed App: the API
answers `422` and the UI never offers it. Two checks that matter for a bump were
also missing from the required list, so a bump that forgot
`integrations/opencode_assist/manifest.json` would have satisfied the five old
contexts.

## Decision

- The refresh pushes its bump to a branch, `chore/monthly-refresh-<version>`,
  and opens a pull request against `main`.
- It approves the pull request's own `Lint` run: a pull request opened with
  `GITHUB_TOKEN` triggers a run, but GitHub holds it in `action_required`
  because the bot is not a collaborator. A pending run shadows the green checks
  and blocks the merge, so the workflow approves it through the API
  (`POST /actions/runs/{id}/approve`) and watches it — one run, no dispatched
  twin that the pending one would block.
- It waits for that run, then merges. The ruleset itself refuses the merge
  while a required context is missing or red, so the gate is the merge and not
  the workflow's own judgement.
- It squash-merges the pull request, deletes the branch, then dispatches `Lint`
  on `main`: `Build` listens to `Lint` runs on `main` only, so the pull request
  run cannot start it.
- The bump writes the version to **all four places**, including
  `integrations/opencode_assist/manifest.json`. The first run of this workflow
  produced a red `Add-on versions match` precisely because the bump used to
  skip the component manifest.
- The required checks grow to seven: the five above plus `Add-on versions match`
  and `Changelog copies match`.
- The generated `CHANGELOG` section cites `ADR: 0016`.
- The ruleset keeps **no bypass hole**. A failure leaves the pull request open
  and the job red.

## Consequences

- `main` stays green: the bump only lands once its checks have passed, which is
  the property the ruleset was created for.
- A pull request can no longer merge while the version is inconsistent across
  its four places, nor while the `CHANGELOG` copies differ.
- The refresh runs two `Lint` runs: the pull request's own, approved by the
  workflow, and one on `main` for `Build`.
- If GitHub ever refuses the self-approval, the job stops with the branch name
  and the pull request left open: a human approves and merges. That is the
  fallback, not the normal path.
- It needs `pull-requests: write` and the repository setting that lets GitHub
  Actions create pull requests. Both are visible in the workflow file, except
  the setting, which this record is the only trace of.
- A stalled check leaves an open pull request that someone must look at. That is
  the cost of keeping the gate: the failure is visible instead of bypassed.
- No new credential: the whole path uses `GITHUB_TOKEN`.

## Rejected alternatives

- **Bypass the ruleset for GitHub Actions.** Impossible: a system actor cannot
  be a bypass actor (`422`), by design.
- **Bypass through a dedicated GitHub App.** It would work, but adds a private
  key to rotate and a permanent bypass for that App — a hole in the rule to
  spare sixty lines of workflow.
- **Push with a personal access token.** A long-lived credential stored as a
  secret, which ADR-0010 keeps out of the environment.
- **Remove the required checks from the ruleset.** The cheapest change, and it
  deletes the protection that caught a real bug at 0.9.9.
- **Bump by hand each month.** Forgotten once, then forgotten again — the same
  reasoning as ADR-0015.

## Rollback

Restore the direct push in `maintenance.yml` and drop `pull-requests: write`.
That only works after removing the required status checks from the ruleset,
which reopens the hole this record closes. Prefer disabling the schedule and
bumping by hand.
