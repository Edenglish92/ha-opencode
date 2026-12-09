# ADR-0018 — The pinned OpenCode default is refreshed weekly by pull request

- Status: accepted
- Date: 2026-12-03
- Release: 0.9.12
- Supersedes: — · Superseded by: —

## Context

ADR-0014 keeps OpenCode pinned to a precise version, and ADR-0017 fixed the
resolution of `latest`. The pin is deliberate: the binary that runs is the one
the `CHANGELOG` describes, and a rebuild reproduces the same app.

The cost showed up in practice. The default stayed at 2.3.0 from 2026-11-13 to
2026-12-03 while upstream published 2.3.1, 2.3.2 and 2.4.0 → 2.4.4 — seven
stable releases in twenty days. Nothing in the app reported it: the only signal
was the OpenCode TUI printing an update banner in a VS Code terminal. Moving the
pin by hand depends on someone noticing, and nobody did.

`latest` would remove the human, but it only resolves at container start, it
makes the running binary unrecorded, and it gives no rollback path other than
pinning back (ADR-0014, ADR-0017). The automation has to move the pin, not
replace it.

The monthly refresh (ADR-0016) already provides the mechanism: a scheduled
workflow, a branch, a pull request, an approved Lint run, a merge, then a Lint
dispatch on `main`. Nothing new is needed to run the same chain weekly for a
single option.

## Decision

A weekly workflow, `OpenCode refresh` (`.github/workflows/opencode-refresh.yml`),
resolves the highest stable `v2.x` release with the same rule as `run.sh`
(ADR-0017). When it differs from the pinned default, it:

- writes `opencode_version` in **both** `config.yaml` files;
- bumps the app patch version in the four places;
- adds the first `CHANGELOG` section, citing ADR-0014 and this record;
- pushes `chore/opencode-<version>`, opens the pull request, approves its
  pending Lint run, watches it, squash-merges when green and deletes the branch;
- dispatches Lint on `main` so the image is built.

It refuses a release that publishes no digest for `opencode-linux-arm64.tar.gz`
or `opencode-linux-x64.tar.gz`, because `run.sh` would keep the installed binary
and the pin would lie. It never moves the pin backwards on its own — an explicit
`workflow_dispatch` input can, which is the rollback path. It does nothing when
the pin is already current, and refuses to run when the default is `latest`.
`latest` is never written into the default.

## Consequences

- The pin follows upstream within a week, and every move is a dated release
  whose `CHANGELOG` line names the version: the notes and the binary agree.
- A bad upstream release still lands. The guards are the asset digest and the
  Lint run, not the quality of the release. What remains human is the app
  update in the store: the container restarts only when someone clicks Update,
  so there is a decision point before the binary changes.
- At most one release per week from this workflow; it shares a concurrency
  group with the monthly refresh, so the two never bump from the same base.
  When both run the same day, patch versions simply increment twice.
- It holds `contents`, `pull-requests` and `actions` write, like the monthly
  refresh. A failed step leaves the pull request open and the job red, which is
  the intended failure mode.

## Rejected alternatives

- **Default `latest`.** Resolved only at start, no record of what runs, no
  rollback, and the `CHANGELOG` stops describing the app (ADR-0014, ADR-0017).
- **Dependabot.** It has no ecosystem for a binary downloaded from GitHub
  release assets; nothing to point it at.
- **Bump by hand each week.** That is the failure this record answers: it was
  already forgotten for twenty days.
- **Merge without checking the digests.** `run.sh` skips a release whose asset
  has no digest and keeps the installed binary; the default would claim a
  version the container never installed.
- **Monthly cadence, like the base image.** OpenCode ships weekly, not monthly;
  a month of drift is exactly what was measured.

## Rollback

Disable the schedule or delete the workflow: the pin stays where it is and moves
by hand as before. A hand move must change the `run.sh` fallback in the same
commit: `Lint` refuses a pin and a fallback that diverge. To go back to an older
release, dispatch the same workflow with an explicit version input — the
automatic path refuses to downgrade, the manual one does not.

## Amendment (2026-12-09, release 0.11.13)

This record's contract covers one more file. `run.sh` carries a fallback for
`opencode_version` (`OC_VERSION_OPT`, used when `options.json` lacks the key); it
trailed the pin — 2.4.4 while the pin was 2.4.5 — so a missing key installed a
server older than the app ships. The workflow therefore also:

- rewrites the `run.sh` fallback when it moves the pin, and refuses to start when
  the two already disagree;
- is covered by a `Lint` step, "Pin and run.sh fallback agree", which fails when
  the two apps and the fallback diverge. The step sits inside the existing
  `versions` job, so no required check is renamed.

`DOCS.md` and `README.md` no longer carry a literal default: they point at the pin
in `config.yaml`, because a version written by hand drifts from the one the app
runs. Nothing else changes; the rollback above only gains the fallback constraint.
