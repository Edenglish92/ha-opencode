# ADR-0071 — Fallback for the scheduled GitHub workflows

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.8
- Supersedes: — · Superseded by: —

## Context

GitHub's `schedule` trigger is best effort and this repository has measured it
missing its slots (Q-16 of the workspace memory): the run of 2026-12-07 started
11 h 34 late, 2026-12-14 had no run at all, and an hourly probe fired once over
26 slots. ADR-0070 introduced a monthly refresh (`maintenance.yml`, cron
`0 4 1 * *`) and a weekly vulnerability scan (`vuln-scan.yml`, cron
`41 5 * * 4`), and left `workflow_dispatch` as the manual fallback — which
depends on a human noticing the missing run.

The OpenCode automations on the installation keep time (the weekly journal
export at Monday 05:30 and the OpenCode pin refresh at Monday 06:30), but they
run as `shell` or `prompt` actions. A `prompt` automation would pay a model
call every week just to read the Actions API; a `shell` automation needs a
wrapper capability that the `github-writer` agent does not have. Dispatching a
workflow is a write to the repository's Actions and does not belong in the
agent's delegated API surface (`read`, `comment`, `pr`).

## Decision

### (a) Dedicated `/etc/github-dispatch.sh` wrapper

A new wrapper, separate from `/etc/github-api.sh`, carries the dispatch
capability (`opencode_vscode/github-dispatch.sh`; copied to
`/etc/github-dispatch.sh`, `Dockerfile:143`). Its single interface is
(`opencode_vscode/github-dispatch.sh:6`, usage `:51`):

```text
github-dispatch.sh <owner/repo> <workflow> --ref main [--dry-run|--apply]
```

- same hardening as `/etc/github-api.sh`: `#!/bin/bash -p` (`:1`), pinned
  `PATH` (`:21`), exported environment dropped by enumeration (`:28-35`),
  `HOME=/data/home` (`:38-39`), askpass neutralised and `GIT_CONFIG_NOSYSTEM=1`
  (`:42-43`);
- repository: `Edenglish92/ha-opencode` only (`check_repo`, `:64-68`);
- **workflow allowlist**: `maintenance.yml` or `vuln-scan.yml` only; an empty
  name, a slash, `%` or `..` is refused (`check_workflow`, `:70-77`);
- only `--ref main` is accepted (`:100-116`); no `--input` or extra argument
  is accepted (the option loop dies on anything unknown, `:104-111`, and the
  ref is mandatory, `:113-116`);
- `--dry-run` is the default; `--apply` posts the constant body
  `{"ref":"main"}` (`:117-118`) in a temporary file (`:121-123`) to
  `POST https://api.github.com/repos/Edenglish92/ha-opencode/actions/workflows/<workflow>/dispatches`
  (`:117`) with the same PAT path as `github-api.sh` (`git credential fill`,
  header on curl stdin, never in `argv` or output, `:79-98`);
- HTTP 204 with an empty body is success (`:136-140`). On HTTP error (curl
  non-zero) the captured response body is written to stderr without header or
  token (`:124-133`); a 2xx response with a non-empty body is refused
  (`:136-139`).

`github-api.sh` is restored to `read`, `comment` and `pr` only; `dispatch` and
`check_workflow` are removed from it (`opencode_vscode/github-api.sh:5-7,63-69`).
The `github-writer` agent is unchanged: its single shell allow stays
`/etc/github-api.sh *` and its prompt does not carry `dispatch`
(`opencode_vscode/config/github-writer-agent.json:10`, asserted by
`scripts/check-writer-agents.sh`). Because the dispatch lives in another file,
`github-writer` cannot call it through its allowed path.

### (b) Image script `/etc/github-fallback.sh`

A new script, copied to `/etc/github-fallback.sh`
(`opencode_vscode/Dockerfile:144`), checks the Actions runs before dispatching:

- usage is strict: `github-fallback.sh monthly|weekly`; any other argument exits
  2 (`opencode_vscode/github-fallback.sh:60-72`);
- hardened like the wrappers: `#!/bin/bash -p` (`:1`), pinned `PATH` (`:20`),
  exported environment dropped by enumeration (`:27-34`),
  `HOME=/data/home` (`:37-38`), askpass neutralised and `GIT_CONFIG_NOSYSTEM=1`
  (`:41-42`), hard-coded wrapper paths (`:44-45`), no `GITHUB_API` or `TMPDIR`
  override, and a literal `/tmp` temporary directory (`:86`);
- `monthly` scans from the 1st of the current month 00:00 UTC; `weekly` scans
  from the most recent Thursday 00:00 UTC (`github-fallback.sh:76-84`);
- it reads with `/etc/github-api.sh read Edenglish92/ha-opencode
  'actions/runs?per_page=100' --apply` (`:44,98`), paginating `&page=N` up to
  10 pages until the page reaches `since` or is short (`:93-129`);
- runs are filtered in jq on `.path` (`.github/workflows/maintenance.yml` or
  `.github/workflows/vuln-scan.yml`) and `.created_at >= $since`
  (`github-fallback.sh:104-107`); any status counts (queued, in_progress,
  failure included);
- **as soon as a matching run is found on a page**, the loop stops (`covered=1;
  break`, `github-fallback.sh:108-111`) without requiring coverage or reading
  another page; the 10-page cap fails only when no match was found and the
  window was not covered (`:131-133`);
- if at least one matching run exists, it prints a summary with an **at least**
  count (`au moins N run(s)`), the latest event/status/conclusion, and exits 0
  without dispatching (`github-fallback.sh:135-143`);
- if none exists, it checks that `/etc/github-dispatch.sh` is executable
  (`:145`) and calls it: `"$GITHUB_DISPATCH" Edenglish92/ha-opencode <workflow>
  --ref main --apply` (`:146-151`);
- an API read error or an invalid JSON answer writes to stderr and exits 1
  **without** dispatching (`github-fallback.sh:98-107`); a dispatch failure
  writes to stderr and exits 1 (`:146-148`); an absent or non-executable
  dispatch wrapper also exits 1 without calling it (`:145`).

`scripts/test-github-fallback.sh` copies the script with its two wrapper paths
and `PATH` line replaced, then covers the offline cases (run present, no run,
weekly boundary, API error, invalid JSON, invalid argument, page 1 without a
match then page 2 match, stop on a page 1 match, pagination cap, dispatch
failure, absent/non-executable dispatch wrapper). `scripts/test-github-dispatch.sh`
runs the dry-run and refusal cases through a copy whose `PATH` is prefixed by a
fake `curl` that logs and fails if called, and covers the dispatch wrapper
(apply where the file passed to curl contains exactly `{"ref":"main"}`,
HTTP error body on stderr, non-empty 200 refused); `scripts/test-github-api.sh`
stays on `read`/`comment`/`pr`. The Dockerfile runs `bash -n` on the three
wrappers and marks them executable (`Dockerfile:163-166`); Lint runs the three
test scripts (`.github/workflows/lint.yml:134-136`).

### (c) Two OpenCode `shell` automations

The installation carries two `shell` automations, documented with their ids and
commands in `PLAN-ADDON.md` §2.53:

- `github-mensuel`, cron `45 6 2 * *` Europe/Paris, runs
  `bash /share/opencode/scripts/automation-log.sh run github-mensuel -- /etc/github-fallback.sh monthly`;
- `github-scan`, cron `0 8 * * 5` Europe/Paris, runs
  `bash /share/opencode/scripts/automation-log.sh run github-scan -- /etc/github-fallback.sh weekly`.

Each logs through `scripts/automation-log.sh`, and `scripts/etat.sh` tracks
their last run. Their commands call only `/etc/github-fallback.sh`.

### (d) Monthly idempotence guard and `force`

`maintenance.yml` adds a boolean `workflow_dispatch.inputs.force` (default
`false`, `maintenance.yml:13-18`). Before staging or committing, the `Push the
bump on a branch` step reads the commit subjects since the 1st of the month
00:00 UTC; a failing `git log` fails closed (error message, exit 1, no bump).
When `FORCE` is not `true` and a `chore: monthly refresh <version>` commit
exists, it prints a message, leaves the `branch` output empty and exits 0
without pushing (`maintenance.yml:449-475`). A delayed `schedule` run arriving
after the fallback has therefore no effect; an urgent manual `workflow_dispatch`
with `force=true` passes the guard.

### (e) Weekly scan

`vuln-scan.yml` gets no idempotence guard: a duplicate scan reads the same
published images and reports again; it is harmless and keeps the code simple.
The `github-scan` fallback only dispatches when no matching run exists since
the latest Thursday (`github-fallback.sh:104-107,146-151`).

## Consequences

- A missed monthly slot triggers the OpenCode automation the next day; the
  dispatched workflow follows the same ADR-0016 pull-request chain and merges
  only after Lint. A missed weekly scan triggers on Friday.
- The dispatch capability lives in its own wrapper file, outside the
  `github-writer` agent's allowed path; its arguments are a two-workflow
  allowlist, `main` only, no input, dry-run by default.
- A `schedule` run that fires late after the fallback refreshed the month is
  skipped by the guard instead of bumping twice; a failed history read fails
  closed instead of skipping the check. The workflow still succeeds on a
  deliberate skip.
- The manual emergency path is explicit: `Monthly refresh` with `force=true`.
- An installation reinstall loses the automations (`/data`), not the scripts:
  they are recreated from `PLAN-ADDON.md` §2.53. Their history survives in the
  workspace `MEMORY/automations.log`.

## Limits

- Only `maintenance.yml` and `vuln-scan.yml` can be dispatched; any other
  workflow needs a code change and a new record.
- The fallback is best effort too: if the Actions read fails (network, token,
  API), the script exits 1 without dispatching and the log line shows `fail`.
  It never dispatches blind.
- If one architecture image is missing, the scan already warns and skips it
  (`vuln-scan.yml` image check); the fallback does not change the scan result.
- The automations are installation state, not part of the repository release;
  a fresh installation has neither until §2.53 is applied.
- A duplicate weekly scan is accepted; the monthly path is guarded because a
  second bump would create a second release.

## Security

- `github-writer`'s single **shell** permission is `/etc/github-api.sh *` (the
  agent also has `read` and `external_directory` rules): it no longer reaches
  dispatch, which lives in a separate file `/etc/github-dispatch.sh` invoked by
  the automation. There is no "prompt is the barrier" arrangement for dispatch;
  the allowed path itself excludes it.
- The dispatch wrapper's own bounds are the allowlists (repository, two
  workflow names, `main` only), the constant body, dry-run by default, HTTP
  error body printed without headers or token, and the PAT path shared with
  `github-api.sh` (stdin header, never in `argv` or logs).
- `coder` and root processes in the container keep a broader shell; they can
  call files in `/etc`, including the wrappers. Restricting those shells is
  outside this change and unchanged by it.
- `github-api.sh` is back to `read`, `comment` and `pr`; its tests and the
  `dispatch` tests cover the allowlists, the refusals and the apply path.

## Rejected alternatives

- **Extra cron slots on GitHub**: the monthly refresh would fire twice in the
  same month unless guarded; adding the guard covers the late run without
  setting up competing schedules, and the weekly duplicate has no effect.
- **A `dispatch` verb inside `/etc/github-api.sh`**: it would have widened the
  `github-writer` agent's single allowed path to a write on Actions, leaving
  only the prompt between the agent and the capability. A separate wrapper
  keeps the agent's path read/comment/PR only.
- **`prompt` automations**: a model call every week to read the Actions API and
  dispatch a workflow; more cost, a model judgment between the check and the
  dispatch, and no deterministic "never dispatch on error".
- **External trigger (cron on another host, webhook)**: adds a machine and a
  credential outside the app; the OpenCode automations already run on time and
  `scripts/automation-log.sh` gives a durable log.
- **Let the fallback call the GitHub API directly**: duplicates the PAT handling
  outside the audited wrappers; the dedicated wrapper keeps one PAT path.

## Rollback

Remove the two automations (`opencode api delete /api/experimental/automation/<id>`),
revert `opencode_vscode/github-dispatch.sh`,
`opencode_vscode/github-fallback.sh`, `opencode_vscode/Dockerfile`,
`.github/workflows/maintenance.yml`, `.github/workflows/lint.yml`,
`scripts/test-github-dispatch.sh`, `scripts/test-github-fallback.sh`,
`scripts/check-writer-agents.sh`, remove this record and its index row, and
restore the three `config.yaml` versions, the component manifest and the four
`CHANGELOG.md` copies. `opencode_vscode/github-api.sh` stays at its
`read`/`comment`/`pr` interface. Reverting `maintenance.yml` alone drops the
`force` input and the guard; the manual `workflow_dispatch` remains available.
