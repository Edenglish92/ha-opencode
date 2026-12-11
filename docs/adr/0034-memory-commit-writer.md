# ADR-0034 — The project memory is committed by a dedicated writer, scoped and offline

- Status: proposed
- Date: 2026-12-11
- Release: — (proposed; no image until accepted)
- Supersedes: — · Superseded by: —

## Context

`git-writer` is the only agent allowed to run git, through `/etc/git-writer.sh`, and the wrapper works in `/share/ha-opencode`, refusing any path outside it. The documents that carry authority for the installation — `PLAN-ADDON.md` and `MEMORY/INDEX.md` — live in `/share/opencode`, which has no remote and no upstream branch (measured 2026-12-11: `git remote` empty, `master` without upstream). A decision settled in session can therefore be written by `coder` and committed by nobody: on 2026-12-11, `PLAN-ADDON.md` §2.38 and its index line were committed by hand (`7bc53f8`), after `scripts/etat.sh` had reported `depot opencode 6c7ca24 (modifie)` throughout the session.

`coder` can already write these files; the barrier is not write access but the commit gesture. Two risks bound the design: history hygiene — an agent committing arbitrary paths makes `git log` useless as a chronology — and exfiltration, since the memory carries names, network topology and the secret inventory.

## Decision

Add a second wrapper, `/etc/memory-writer.sh`, commit-only, with its target paths fixed inside the script: `PLAN-ADDON.md`, `MEMORY/INDEX.md`, `MEMORY/QUESTIONS.md`, `MEMORY/eval/**`. It takes no file argument, refuses every other path (`MEMORY/journal/**`, `secrets.yaml`, `.storage` included), and prints `git show --stat`, `git status --porcelain` and `git log -1` itself.

It enforces, as preconditions rather than assumptions: a `docs(memory):` prefix carrying a `§` reference; a non-empty diff; a clean index before staging; an attached HEAD; and an empty `git remote`. It runs `git commit --no-verify` with `-c core.hooksPath=/dev/null`, so that no hook planted in the repository can execute, and it offers neither `--amend` nor any history rewrite.

Still to settle before implementation: the git identity used for the commit — the workspace repository may have no `user.name` / `user.email` — how the message is supplied (argument or stdin), and the behaviour when an allowlisted path is absent.

## Consequences

A settled decision can be committed in the same session. The allowlist makes the writable surface auditable in one file. Exfiltration is bounded rather than absent: there is no push path while the repository has no remote, and the wrapper refuses to run if one appears. Cost: one more wrapper to test and maintain, and a second precedent for "an agent may commit". Commits stay local and unbacked — this record does not change the backup policy.

## Rejected alternatives

- **Widening `git-writer.sh` with a `--repo` option** — turns a wrapper with one known target into a generic git writer.
- **Letting `coder` run `git add`/`commit`** — the deny keeps the commit path a single auditable script.
- **Pushing the memory to a remote** — no remote exists today, and the content does not belong to a repository that can leave the machine.
- **Doing nothing** — valid while the rate stays near one commit a week; `scripts/etat.sh` already reports a modified repository. This record exists so the choice is made deliberately, with its tests, if the need is measured twice.

## Rollback

Remove `/etc/memory-writer.sh` and its `shell allow` entry. Commits already made stay in the local history, harmlessly.
