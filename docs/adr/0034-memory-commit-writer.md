# ADR-0034 — The project memory is committed by a dedicated writer, scoped and offline

- Status: accepted
- Date: 2026-12-11
- Release: 0.11.14
- Supersedes: — · Superseded by: —

## Context

`git-writer` is the only agent allowed to run git, through `/etc/git-writer.sh`, and the wrapper works in `/share/ha-opencode`, refusing any path outside it. The documents that carry authority for the installation — `PLAN-ADDON.md` and `MEMORY/INDEX.md` — live in `/share/opencode`, which has no remote and no upstream branch (measured 2026-12-11: `git remote` empty, `master` without upstream). A decision settled in session can therefore be written by `coder` and committed by nobody: on 2026-12-11, `PLAN-ADDON.md` §2.38 and its index line were committed by hand (`7bc53f8`), after `scripts/etat.sh` had reported `depot opencode 6c7ca24 (modifie)` throughout the session.

`coder` can already write these files; the barrier is not write access but the commit gesture. Two risks bound the design: history hygiene — an agent committing arbitrary paths makes `git log` useless as a chronology — and exfiltration, since the memory carries names, network topology and the secret inventory.

## Decision

Add a second wrapper, `/etc/memory-writer.sh`, commit-only, with its target paths fixed inside the script: `PLAN-ADDON.md`, `MEMORY/INDEX.md`, `MEMORY/QUESTIONS.md`, `MEMORY/eval/**`. It takes no file argument, refuses every other path (`MEMORY/journal/**`, `secrets.yaml`, `.storage` included), and prints the report itself: `git show --stat --oneline`, `git status --porcelain`, then the SHA, the committed file list and `remote: absent` (`opencode_vscode/memory-writer.sh`, lines 414-420).

It enforces, as preconditions rather than assumptions: a `docs(memory):` prefix carrying a `§` reference; a non-empty diff; a clean index before staging; an attached HEAD; and an empty `git remote`. It runs `git commit --no-verify` with `-c core.hooksPath=/dev/null`, so that no hook planted in the repository can execute, and it offers neither `--amend` nor any history rewrite.

Settled before implementation, and shipped in this form:

- **Identity**: fixed in the wrapper, `memory writer <memory-writer@localhost>`,
  passed as `-c user.name` / `-c user.email` on the commit command. The memory
  repository needs no `user.*` of its own, and the author stays identifiable.
- **Message**: supplied by file, at the fixed path
  `/tmp/opencode/memory-commit-msg.md`; there is no message argument, so a
  shell word cannot become the message by accident. The file is prepared by the
  caller, not by the agent: `memory-writer` has no file access (no `read`, no
  `edit`, no `glob`, no `external_directory`) and only passes the path. The
  first line must start with `docs(memory):` and the body must cite a `§`.
- **Permission is the literal command**: the agent carries one `shell allow`,
  whose resource is exactly
  `/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md`,
  with no wildcard. Shell permission patterns match the whole command and `*`
  is the only wildcard ("zero or more characters"); `shell` offers no anchoring
  syntax to close a pattern. A resource ending in `*`
  (`/etc/memory-writer.sh *`) therefore accepts any text appended after the
  arguments — an extra argument, `; git push`, or `$(id)`. ADR-0030 measured
  that the runtime refuses the whole line when a `;` segment is not covered,
  but a suffix inside the same segment is not caught by that rule; only an
  exact literal, with nothing left to extend, makes every addition
  non-matching, after which the global `deny *` applies.
- **Absent allowlisted path**: ignored. `MEMORY/QUESTIONS.md` may not exist; the
  set of existing paths is staged, and if none remains the wrapper stops with
  `aucun chemin de l'allowlist n'existe dans` (line 267) rather than committing
  nothing silently.
- **`.git` as a file and `core.worktree`**: refused. A `.git` file points at an
  external gitdir whose configuration would escape the local check, and
  `core.worktree` moves the work tree, so the content committed under an
  allowlisted name could come from elsewhere.
- **Nested repository**: refused. A sub-repository under `MEMORY/eval` would
  become a gitlink: `git add` exits 0, its content does not enter the commit,
  and the commit would be silently partial.

Known limit: `git update-index --assume-unchanged` hides a path from
`git status`, so the post-commit check cannot see a partial commit produced that
way; and no review gate runs over these commits — `memory-writer` commits
locally, with no verdict and no receipt.

## Consequences

A settled decision can be committed in the same session. The allowlist makes the writable surface auditable in one file. Exfiltration is bounded rather than absent: there is no push path while the repository has no remote, and the wrapper refuses to run if one appears. Two consequences are accepted with the literal permission: the message path is fixed to `/tmp/opencode/memory-commit-msg.md` (the caller writes it there; the agent cannot choose another location), and the agent has no `--dry-run` — the permission covers only the exact form, although the wrapper still implements the flag for manual use. Cost: one more wrapper to test and maintain, and a second precedent for "an agent may commit". Commits stay local and unbacked — this record does not change the backup policy.

## Rejected alternatives

- **Widening `git-writer.sh` with a `--repo` option** — turns a wrapper with one known target into a generic git writer.
- **Letting `coder` run `git add`/`commit`** — the deny keeps the commit path a single auditable script.
- **Pushing the memory to a remote** — no remote exists today, and the content does not belong to a repository that can leave the machine.
- **Doing nothing** — valid while the rate stays near one commit a week; `scripts/etat.sh` already reports a modified repository. This record exists so the choice is made deliberately, with its tests, if the need is measured twice.

## Rollback

Remove `/etc/memory-writer.sh` and its `shell allow` entry. Commits already made stay in the local history, harmlessly.
