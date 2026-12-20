# ADR-0073 — The robot merges dispatch Build after a green Lint

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.10
- Supersedes: — · Superseded by: —

## Context

GitHub's anti-recursion rule: events triggered with `GITHUB_TOKEN` do not
create new workflow runs, except `workflow_dispatch` (and
`repository_dispatch`) — the documented exception the refresh workflows already
rely on to dispatch `Lint` after a bot merge (ADR-0016, ADR-0018). The
documentation does not state what happens to `workflow_run` when the run was
started by `workflow_dispatch` with `GITHUB_TOKEN`; community reports are
consistent and the behaviour was measured on this repository.

Measured on 2026-12-20 (manual run `Monthly refresh` #4): the workflow merged
pull request #74 (`chore: monthly refresh 0.14.9`, commit
`5ac94b88b2c099683705b6bea730ac270537980c`) and dispatched `Lint` #202 on
`main` (run id `50681435324`, event `workflow_dispatch`, completed/success,
21:21:25Z). **No `Build` run was created for that SHA** (three reads); the last
`Build` was #106, still on 0.14.8. So a `Lint` run dispatched with
`GITHUB_TOKEN` does not emit `workflow_run` either: `Build`, whose only
automatic trigger is `workflow_run` on a completed `Lint` on `main`
(`.github/workflows/build.yml:8-11`), never started.

## Decision

- Both robot-merge workflows wait for the dispatched `Lint` run to succeed,
  then dispatch `build.yml` explicitly on `main` with the same `sha`:
  - `maintenance.yml` (`Trigger Lint then Build on main`,
    `.github/workflows/maintenance.yml:585-667`): record the last
    `workflow_dispatch` Lint run id for `sha` (`:606-607`), dispatch (`:608`),
    accept only a new non-empty id (`:611-620`), and require the run's
    `head_sha` to equal `sha` (`:626-631`); `gh run watch --exit-status` and
    require `conclusion == "success"` (`:634-643`); then record the last Build
    id (`:647-648`), `gh workflow run build.yml --ref main -f sha="$sha"`
    (`:649`) and fail if no new `workflow_dispatch` `Build` run appears
    (`:652-666`).
  - `opencode-refresh.yml` (`Trigger Lint then Build on main`,
    `.github/workflows/opencode-refresh.yml:309-387`): the same sequence at
    `:326-340`, `:342-351`, `:354-363`, `:367-369`, `:372-386`.
- `Build` keeps its `workflow_run` trigger for pushes and human-merged pull
  requests and keeps its gate: every run, including `workflow_dispatch`,
  requires a successful `Lint` run for the same SHA
  (`.github/workflows/build.yml:66-71`).
- No new permission and no new credential: both workflows already hold
  `actions: write` (`.github/workflows/maintenance.yml:27`,
  `.github/workflows/opencode-refresh.yml:31`) and use `GITHUB_TOKEN`.

## Consequences

- Robot releases finally publish their image: the 0.14.9 merge left no image
  behind, and the next refresh dispatches `Build` once `Lint` is green.
- The job now lasts for the `Lint` run plus the wait for `Build` to register;
  the `Build` itself stays asynchronous once it is recorded (the job only
  prints its id).
- If `Lint` fails, no `Build` is dispatched and the refresh job is red with the
  conclusion in the error message (`maintenance.yml:636,641`,
  `opencode-refresh.yml:356,361`); an empty conclusion is reported as
  `unknown`. A pre-existing run for the same SHA is ignored because a new id
  is required, and a `Lint` run whose `head_sha` differs from `sha` (if `main`
  moved between the fetch and the dispatch) stops the job without dispatching
  `Build` (`maintenance.yml:626-631`, `opencode-refresh.yml:346-351`). If the
  `Build` run does not appear within 30 polls of 10 s, the job is red with an
  explicit error (`maintenance.yml:664`, `opencode-refresh.yml:384`).
- `Build` still verifies a green `Lint` for the SHA in its gate, so the
  dispatch cannot publish an unverified commit.

## Limits

- Depends on the Actions API and `gh` being available in the runner (already
  used by the surrounding steps).
- `workflow_run` remains the path for pushes and human merges; this record only
  covers the two robot-merge workflows.
- The wait for `Build` to register is bounded (30 × 10 s); a slower registration
  turns the job red without cancelling anything.

## Rejected alternatives

- **Dispatch `Build` without waiting for `Lint`**: the gate would fail because
  no successful `Lint` exists for the SHA yet, and a failed `Lint` would still
  have consumed a `Build` attempt.
- **Use an App token instead of `GITHUB_TOKEN`**: it would restore
  `workflow_run` but adds a private key to manage and rotate (already rejected
  in ADR-0016).
- **Remove the gate from `Build`**: it would allow publishing an image for a
  commit whose `Lint` failed, weakening the release chain (ADR-0015).

## Rollback

Return the `Trigger Lint then Build on main` steps in `maintenance.yml` and
`opencode-refresh.yml` to the previous form that only dispatches `Lint` and
checks that the run exists, remove this record and its row from
`docs/adr/README.md`, revert the release-chain wording in `README.md`
(`:292`) and `opencode_vscode/DOCS.md` (`:579`), drop the `## 0.14.10` section
from `CHANGELOG.md` and its three app copies (and restore the version lines if
rolling back the release), and remove or reword the `Amendment (ADR-0073)`
notes at the top of `docs/adr/0016-monthly-refresh-pull-request.md` and
`docs/adr/0018-weekly-opencode-refresh.md`; then robot merges stop producing
images again, as before 0.14.10.
