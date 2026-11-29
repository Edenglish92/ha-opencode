# ADR-0015 — A release cannot exist without a verified image

- Status: accepted
- Date: 2026-11-16
- Release: 0.8.3
- Supersedes: — · Superseded by: —

## Context

The monthly maintenance workflow bumped the version and pushed with
`GITHUB_TOKEN`. A push made with that token does not trigger another workflow.
So `Lint` and `Build` never ran on the bump, and a release was published for a
version whose image did not exist. The failure was invisible: the repository
looked correct, and only an install would have failed.

## Decision

- The maintenance workflow dispatches `Lint` explicitly after its push.
- `Build` requires a green `Lint` for the **same SHA**.
- A `verify` job checks that both architecture tags exist in the registry.
- GitHub Actions are pinned by commit SHA, not by tag.
- The release is created only after `verify` succeeds.

## Consequences

- No release without an image, and no image without a successful lint.
- The chain is explicit: each link names the previous one instead of assuming a
  side effect.
- More jobs and a longer pipeline; a broken lint blocks the monthly bump, which
  is the intent.
- Pinning actions by SHA freezes them until Dependabot proposes an update.

## Rejected alternatives

- **Rely on the push trigger**: silently does nothing with `GITHUB_TOKEN`.
- **One big workflow**: still needs a gate between build and release, and makes
  a partial failure harder to read.
- **Manual release**: forgotten once, then forgotten again.

## Rollback

Remove the `verify` gate and the explicit dispatch. Not recommended: it
re-creates the exact failure this record documents.
