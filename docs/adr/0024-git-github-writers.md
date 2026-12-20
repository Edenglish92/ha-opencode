# ADR-0024 — Git and GitHub writers: delegated commit/push and authenticated API

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.2
- Supersedes: — · Superseded by: —

## Decision

Two app-provisioned subagents, each behind its own option:

1. **`git-writer`** (`git_writer_agent_enabled`, default `true` in the standard
   app, `false` in the read-only app): **wrapper-only**, one `shell` allow on
   `/etc/git-writer.sh` (`/etc/git-writer.sh *`), no direct `git`.
2. **`github-writer`** (`github_writer_agent_enabled`, default `true` /
   `false`): **wrapper-only**, one `shell` allow on `/etc/github-api.sh`
   (`/etc/github-api.sh *`), no direct `git`.

The orchestrator routes to each writer only when `gate_subagents` admits it; a
disabled writer is removed from the orchestrator's `subagent` allows.

## Interface

```text
git-writer.sh --branch <name> --message <text> --file <path> [--file <path>...] [--dry-run]
github-api.sh read    <owner/repo> <path> [--dry-run|--apply]
github-api.sh comment <owner/repo> <number> --body-file <file> [--dry-run|--apply]
github-api.sh pr      <owner/repo> --head <branch> --base <branch> --title <text> --body-file <file> [--dry-run|--apply]
```

For `github-api.sh`, `--dry-run` is the default and `--apply` is explicit.
The agent opens the pull request; merging into `main` stays a human decision:
the wrapper exposes `read`, `comment` and `pr` only, never `merge`.

## Verifiable bounds

- **Branch**: the requested branch is the current branch; refused if it is
  `main`, `HEAD`, a `refs/*` ref, starts with `-`, or contains `..`.
- **Files**: regular files under `/share/ha-opencode`; `.git`, `.review-gate`,
  `secrets.yaml`, `.git-credentials` and `.storage` are refused. `.git` and
  `.review-gate` are refused whether they are a directory or a file (linked
  worktree, stray file).
- **Staging**: `git --literal-pathspecs add -- <files>`.
- **Index check**: `git diff --cached --no-renames --name-only -z`, so a staged
  rename cannot hide a refused path.
- **Roots**: the repository and the body roots are resolved with `realpath`
  before comparison.
- **Timeouts**: API calls `--connect-timeout 10 --max-time 60`; the push runs
  under `timeout 120`.
- **Gate**: `/etc/review-gate.sh` is called with `REVIEW_GATE_NO_REUSE=1`;
  the accepted receipt is the one named by this run's gate output.
- **Order**: `git --literal-pathspecs add --`, pre-check of the staged index,
  gate, receipt, post-check of the staged index, refusal when no named file is
  staged any more, `git commit -m`, `git push -u origin <branch>`.
- **Push**: `git push -u origin <branch>` only.
- **PAT**: `github-api.sh` reads it with `git credential fill` and sends the
  header to `curl` on stdin; `git-writer` lets `git` use the same store for
  `git push`; neither wrapper prints the token.

For `github-api.sh`, the repository is `Edenglish92/ha-opencode` only. Read
paths are `pulls`, `pulls/*`, `issues`, `issues/*`, `commits/*`, `branches`,
`branches/*`, `actions/runs*` and `contents/*`; a leading `/`, `..` or `%` is
refused. A comment/PR body must resolve under `/share/opencode` or
`/tmp/opencode`; `/config`, `/data`, `secrets.yaml`, `.git-credentials` and
`.storage` are refused. The pull-request base is `main`.

The `github-writer` `read` covers `/share/opencode/*` and `/tmp/opencode/*`
because the comment/PR body path is free; `/etc`, `/proc`, `/config`, `/data`
and the secrets are refused. This is not an isolation boundary.

## Amendment (ADR-0071)

ADR-0071 adds a **separate** wrapper `/etc/github-dispatch.sh`
(`opencode_vscode/github-dispatch.sh:6,64-77`) for the scheduled-workflow
fallback: `<owner/repo> <workflow> --ref main [--dry-run|--apply]`,
`maintenance.yml` or `vuln-scan.yml` only, `main` only, no input, dry-run by
default. `github-api.sh` keeps its `read`, `comment` and `pr` interface only,
and the `github-writer` agent's prompt and permission (`/etc/github-api.sh *`)
are unchanged: the agent never reaches the dispatch wrapper.

## Forbidden

- `git-writer` builds no `--force`, `--amend`, `reset`, `clean`, `remote`,
  `fetch`, `checkout`, `switch` or push to `main`, and offers no push-only
  path.
- Neither agent has direct `git`; both act only through their wrapper.
- `github-api.sh` exposes no `merge` subcommand: opening a pull request is the
  agent's last step, merging into `main` stays a human decision.

## Accepted risk

- Code execution as the app user, `LD_PRELOAD` included, is out of scope.
- `bash -p` closes `BASH_ENV`, `ENV` and imported functions.
- Same class as ADR-0020: the shell and the wrappers are filters, not a
  sandbox.

## Consequences

- The staged index must be clean before the call: a pre-check refuses any path
  other than the named files, before the gate runs. A receipt left staged by an
  interrupted run is refused there: the only exception is the receipt named by
  this run's gate output, and the pre-check runs before the gate names one.
- A failed push leaves the commit local; it is pushed by hand.
- A second call after a successful commit finds a clean index: the named files
  are already committed, so `git add` stages nothing; the gate runs the
  reviewer again (no receipt reuse), rewrites the same receipt path and adds it
  to the index. The wrapper then refuses the commit, because the staged index
  contains no named file (`aucun fichier nomme n'est modifie : pas de commit
  (recu seul)`): no commit is published that would contain only a receipt.
- Disabling an option removes the agent and its orchestrator route.

## Rollback

- Set `git_writer_agent_enabled: false` and/or
  `github_writer_agent_enabled: false`, or reinstall the previous version.
