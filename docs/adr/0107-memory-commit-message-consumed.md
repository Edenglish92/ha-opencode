# ADR-0107 — Memory commits: a successful commit consumes the message file

- Status: accepted
- Date: 2027-01-01
- Release: 0.36.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0034

## Context

ADR-0034 made `memory-writer` take its commit message from a fixed file,
`/tmp/opencode/memory-commit-msg.md`, prepared by the caller, and
`EXPLOITATION.md:224-229` states the caller's rule: have `coder` write the
message there, read it back, then call the wrapper. The end of the cycle was
not enforced. The wrapper validates the file (`check_message`,
`opencode_vscode/memory-writer.sh:215-230`: first line starting with
`docs(memory):`, a `§` in the body after the subject), reads it at `:519`,
commits with it (`:617-620`) and prints its report (end of the script, now
`:673-680`) — without ever deleting or invalidating it. A message left over
from an earlier session therefore still passed every check, and was accepted
for whatever the allowlist happened to hold.

Measured twice in `/share/opencode`:

- `c9fa737` (2026-12-28 23:36 UTC): message
  `docs(memory): release 0.35.0 installed (ADR-0103 main app routing)`, i.e. the
  title of an earlier note, for the work on items 19–21 of `PLAN-ADDON.md` §5.
- `ee8c6ff` (2026-12-31 07:58 UTC): message
  `docs(memory): update wave 2026-12-29 — §2.58, §3 pitfall, Q-20`, i.e.
  another session's message, for item 22 — amended by hand afterwards.

The message path cannot move: the permission of the `memory-writer` agent is
one literal `shell allow` on
`/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md`
(`opencode_vscode/config/memory-writer-agent.json`, ADR-0034), with no wildcard
and no second argument. So the wrapper itself has to close the cycle, and the
caller has to be told to rewrite the file each time.

## Decision

**A successful commit deletes the message file, and only a successful commit
does so; the shipped orchestrator prompt now repeats the caller's rule.**

- **Where**: in `opencode_vscode/memory-writer.sh`, directly after
  `COMMITTED=1` (`:621`), before the SHA read (`:669`) and the report
  (`:673-680`) — block `:622-667`. The deletion is
  `rm -f -- "$MESSAGE_FILE"` (`:663`), best effort: a failure prints
  `[memory-writer] avertissement : fichier de message non supprime` on stderr
  (`:664`) and leaves the exit code untouched, the commit being already
  written.
- **Not on dry-run**: `--dry-run` ends with `exit 0` at `:541`, far above the
  block; it prints the commands and keeps the file.
- **Not on failure**: the check, the gate and the index checks all stop through
  `die` (`:115-118`) before the commit line, so the deletion is never reached; a
  refused call can be replayed with the same message. A second call after a
  successful commit, with no fresh write, fails earlier on
  `fichier de message introuvable` (`check_message`, `:217`) — not on an empty
  commit, not on a replayed message. (This replay guarantee covers the checks
  **before** the commit only; see Known limits for what runs after it.)
- **Never inside the repository, fail closed** (`:633-667`): the guard judges
  the path **as given** (`:634-642`: an absolute path under `$REPO_REAL`, or a
  relative one prefixed with `$PWD` — the script has `cd`-ed to `$REPO_REAL`),
  the **entry** it names (`:643-654`: the resolved parent,
  `realpath -m -- "$(dirname -- "$MESSAGE_FILE")"`, joined with
  `basename -- "$MESSAGE_FILE"`), and the **target** the entry resolves to
  (`realpath -m -- "$MESSAGE_FILE"`). Matching any of the three keeps the file
  and prints `[memory-writer] avertissement : fichier de message dans le depot,
  conserve` (`:657`). Judging the entry matters: a **symbolic link** placed in
  the repository and pointing outside resolves, as a target, outside
  `$REPO_REAL`; a guard that compares only the resolved target lets `rm -f`
  delete the link — a path of the repository. The link, its target and the
  directory containing it are all left alone. **Fail closed**: if either
  `realpath -m` fails, the two strings are empty, `msg_keep=2` is set (`:645-646`)
  and the file is kept with `[memory-writer] avertissement : chemin de message
  non resolu, fichier conserve` (`:660`) — no silent fallback on the raw path.
  The fixed path lives in `/tmp/opencode`, outside the repository; the guard
  covers a manual `--message-file` aimed at an allowlisted path. Exit code
  unchanged in all three cases.
- **Orchestrator prompt** (`opencode_vscode/config/orchestrator-agent.json`,
  `.system`): a routing row « Committer la mémoire du projet … » names the file
  `/tmp/opencode/memory-commit-msg.md`, written by `coder` and read by the
  orchestrator before the call, « jamais le message seul dans un prompt »; step
  2 of « Écritures : trois temps » tells the orchestrator to have `coder` write
  the message and to have it **rewritten** before each call, because a
  successful commit consumes it — the orchestrator itself never writes the file
  (`read` only), it reads it back and then calls `memory-writer`. The
  `memory-writer` prompt (`opencode_vscode/config/memory-writer-agent.json`)
  states that the wrapper deletes the file after a successful commit. No step
  budget changes.
- **Tests** (`scripts/test-memory-writer.sh:1475-1576` and `:1578-1786`):
  - the file is gone after a successful commit, and a second call fails on
    `fichier de message introuvable` without recreating it (`:1480-1503`);
  - `--dry-run` keeps the file (`:1505-1517`);
  - a refusal on empty diff (`:1519-1531`) and a non-PASS documentation gate
    (`:1532-1558`) both keep the file, and the replay with the same message
    succeeds and then deletes it;
  - a message file placed inside the repository survives (`:1560-1576`);
  - the guard, exercised on shapes a prefix comparison would miss: a
    **relative** path from the repository root (`MEMORY/eval/msg-rel.md`,
    `:1585-1601`), a path with **`..`** (`MEMORY/eval/../eval/msg-dotdot.md`,
    `:1603-1617`), a **symbolic link** inside the repository pointing at a
    message outside (`:1619-1642`, link and target both intact);
  - the **entry** comparison (`:648-650`) on its own: a **directory** symlink
    outside the repository pointing **inside** it (`$tmpdir/lnk-eval ->
    $REPO/MEMORY/eval`, message given as `$tmpdir/lnk-eval/msg-eval.md`,
    `:1644-1673`), then the same shape with the message file itself a symlink to
    an outside file (`$tmpdir/lnk-sous -> $REPO/sous`, `:1675-1699`): the given
    path is outside the repository and the resolved target too, so only the
    entry comparison keeps the link. With `:648-650` removed, that second case
    fails (2 assertions); the first still passes, its target being inside;
  - a `rm` that **fails** (`/dev/fd/3` on `/proc` returns EPERM even for root,
    `:1701-1723`: commit reported, exit 0, warning on stderr, file intact);
  - the **fail-closed** branch is pinned statically (`:1725-1756`) — the two
    resolutions degrade to the empty string, the empty string sets `msg_keep=2`,
    the single `rm -f` of the wrapper sits after the guard. The branch is not
    reachable by a real call: a path `realpath` cannot resolve is not a readable
    file, so `-f` refuses it earlier;
  - and the `case "$msg_keep"` is read as code (`:1758-1786`): the `2)` arm must
    print the « non resolu » warning and contain no `rm`, and the only `rm -f`
    must sit inside the `*)` arm (between its label and its `;;`). Swapping `2)`
    with `*)` fails those two assertions (7 assertions red in all).
  The test file rewrites the message before each invocation through
  `msg_file_ok` (`:237-240`), i.e. it plays the caller's gesture: without it the
  earlier cases, which reused one `msg_ok` file, started failing after the
  first commit — the defect this ADR closes, seen from the test side.
- **`EXPLOITATION.md:224-229`** (memory repository) now says the file is
  deleted after a successful commit, kept on refusal and `--dry-run`, and never
  deleted when the path given or resolved falls inside the repository.

## Consequences

- A stale message can no longer be committed: every call must be preceded by a
  fresh write of `/tmp/opencode/memory-commit-msg.md`. The failure mode of an
  omitted write is loud (`fichier de message introuvable`) instead of silent.
- `opencode_vscode/memory-writer.sh` grows 46 lines (`:622-667`) inserted after
  `:621`, plus the header comment kept at constant height. Nothing above `:621`
  moves: `die` `:115-118`, `check_message` `:215-230`, the message read `:519`,
  the dry-run exit `:541` and the gate block `:544-608` cited by
  `opencode_vscode/DOCS.md:814` keep their numbers.
- The app documentation carries the behaviour: the `memory_writer_agent_enabled`
  row of `opencode_vscode/DOCS.md:85` and of `README.md:145` (deleted after a
  successful commit; kept on failure, on `--dry-run` and when the path given or
  resolved falls inside the repository), and the memory-gate bullet `:814` —
  same line count, no reference re-pointed.
- Two prompts change (`orchestrator-agent.json`, `memory-writer-agent.json`);
  `scripts/check-writer-agents.sh` still passes, its required phrases untouched.
- Cost: two `realpath -m` calls, a `basename`/`dirname` pair and one `rm -f`
  after the commit, and one more sentence in two prompts. A caller that forgets
  to rewrite the message now gets a refusal, which is the intent.

## Known limits

- **The replay guarantee covers the checks before the commit only.** The
  deletion sits at `:622-667`. What follows `COMMITTED=1` runs after it:
  `die "SHA introuvable apres commit"` on `git rev-parse HEAD` (`:669`),
  `check_no_partial_commit` (`:671`) and the report commands `git show --stat`,
  `git status`, `git show --name-only` (`:674-676`). If one of those fails, the
  commit is written and the message file is already gone — deliberate, and said
  in the script's own comment (`:622-624`): the commit exists, so keeping the
  file would make the next call replay an empty commit. Recovering the message
  in that case means reading `git log -1` of the commit already written.
- **A `rm` that fails keeps the file** (warning on stderr, exit code unchanged,
  `:663-665`): the reuse hazard returns for that one call, the caller being
  told. So does the limit stated in Context: nothing checks that the message
  matches the work; the caller's rule is the only control.
- **The fail-closed branch is pinned statically, not exercised**: a path
  `realpath` cannot resolve is not a readable regular file, so `-f` refuses it
  before the commit. The test asserts the code shape instead — the two
  resolutions degrade to the empty string, and the `case "$msg_keep"` is read:
  the `2)` arm warns « non resolu » and holds no `rm`, the single `rm -f` sits
  in the `*)` arm (see Tests). Swapping the two arms is caught.

## Rejected alternatives

- **Empty the file instead of deleting it** (`: > "$MESSAGE_FILE"`): the next
  call then fails on `fichier de message vide` (`check_message`, `:218`), which
  reads like a broken write rather than a consumed message; deleting makes the
  previous success obvious and leaves no empty artefact in `/tmp/opencode`.
- **Delete before the commit** (right after reading the message): a gate
  refusal or a failed commit (`:617-620`) would lose the message, and the
  replay — the case `EXPLOITATION.md` and ADR-0041 care about — would need a
  fresh write before every retry.
- **Delete on failure too**: turns a recoverable refusal into a lost message,
  for no gain; the stale-message defect only happens when a commit succeeded.
- **Make the wrapper print a timestamp or a hash of the message** so the caller
  can compare: does not prevent reuse, only documents it.
- **Refuse a message file older than the last commit** (`find -newer` on
  `.git/refs/heads/master` or the reflog): fragile around clock skew, worktrees
  and `git commit` epochs; consumption is a direct, testable invariant.
- **Compare only the target `realpath` of the message path** (the first form of
  this guard): a symbolic link placed in the repository and pointing outside
  resolves outside `$REPO_REAL`, so `rm -f` deletes the link — a repository
  path — and the guard never sees it. And a `|| printf '%s' "$MESSAGE_FILE"`
  fallback on a failed `realpath` silently drops canonicalisation, so a relative
  path no longer matches `$REPO_REAL/*`. Both are removed: the entry itself
  (resolved parent, name) and the path as given are judged, and a failed
  canonicalisation keeps the file.

## Rollback

Delete the block `:622-667` of `opencode_vscode/memory-writer.sh` (`msg_keep=0`
to the last `esac`), restore the header paragraph and the two prompt sentences;
remove the test blocks `scripts/test-memory-writer.sh:1475-1576` and
`:1578-1786` (keeping `msg_file_ok`, harmless), restore `EXPLOITATION.md:227`
and revert ADR-0107 in the index. No past commit
is touched: commits already made keep their messages, and the stale-message
defect returns as described in Context.
