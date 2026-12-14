# ADR-0040 — Step budgets from measurement

- Status: accepted
- Date: 2026-12-14
- Release: — (prepared, no image until 0.11.21)
- Supersedes: the step-budget **values** of ADR-0039, not its rule · Superseded by: —

## Context

ADR-0039 set the rule: a step budget follows the measurement, not a guess. This
record is its first real pass. On 2026-12-13 `scripts/agent-step-stats.sh`
measured seven days — 674 sessions — and recorded per-agent maxima that are read
here against the ceilings 0.11.19 shipped
(`docs-checker` 24, `reviewer` 16, `retrieval` 15, `github-writer` 8,
`git-writer` 12, `memory-writer` 6):

| Agent | Sessions | Max steps | Median |
| --- | --- | --- | --- |
| `orchestrator` | 37 | 364 | 15 |
| `coder` | 325 | 155 | 7 |
| `docs-checker` | 35 | 24 | 10 |
| `github-writer` | 38 | 23 | 3 |
| `build` | 2 | 19 | 12.5 |
| `retrieval` | 34 | 19 | 5 |
| `ha-writer` | 14 | 12 | 5 |
| `reviewer` | 139 | 12 | 3 |
| `git-writer` | 29 | 10 | 5 |
| `plan` | 3 | 7 | 4 |
| `memory-writer` | 17 | 2 | 2 |
| `assist` (steps 8, unchanged, outside the decision) | 0 | — | — |

`orchestrator`, `coder`, `build`, `ha-writer` and `plan` carry no `steps` field
and keep the runtime default: the table reports them, the decision does not
touch them. `assist` does carry one — `"steps": 8`, the same in the working
tree and at v0.11.19 — and does not enter this decision: its value is neither
read nor moved here, and with no session in the window it has no maximum to
read. The full note — method, column derivation and the three limits — is kept
in the workspace at `MEMORY/eval/2026-12-13--agent-step-measurement.md`.

The ceilings quoted above are the ones 0.11.19 shipped, read file by file with
`git show v0.11.19:opencode_vscode/config/<agent>-agent.json`. The script, for
its part, reads the working tree (`scripts/agent-step-stats.sh:178`), which on
the day of the run already carried the prepared values (40 / 24 / 20 / 12 / 12 /
6), never in force. The 0.11.19 values were not in force over the seven days:
`git-writer` went from 6 to 12, `reviewer` from 12 to 16 and `docs-checker` from
12 to 24 on 2026-12-13 (commit `14a983c`, 22:10 UTC — the end of the window);
`retrieval` 15, `github-writer` 8 and `memory-writer` 6 did not move.

Three limits govern the reading, and each forbids setting a ceiling at the
observed maximum.

**Censoring.** When the observed maximum equals the ceiling that was in force
when the session ran, the observation is censored: the real need is strictly
greater, since the session stopped because it was told to. Against the 0.11.19
ceilings, one agent is in that case: `docs-checker`, 24 observed, ceiling 24.
`reviewer` is not: its maximum of 12 sits under the 16 of 0.11.19, four of
margin. It does equal the 12 that held until `14a983c` — the value at 0.11.6
(`9b27152`, `"steps": 12`), unchanged since `c587922` — so for the sessions of
the rest of the window the maximum sits on that ceiling, and this pass alone
cannot tell a censoring from a resumption there (see the dated-ceilings limit).
For `docs-checker`, the maximum measures the ceiling and not the need: the need
above 24 is not measured.

**Dated ceilings.** "The ceiling in force" has no single value over seven days,
because the ceilings moved inside the measured window (6 → 12, 12 → 16, 12 → 24
on 2026-12-13). A censoring can only be asserted against the ceiling that
applied when the session ran, and the script cannot say which one that was: it
reads the ceilings once, from the working tree. `scripts/agent-step-stats.sh`
points `cfg` at the repository's `opencode_vscode/config` (line 178) and
iterates that directory (line 187, `for f in "$cfg"/*-agent.json`), so it
reports the value of the run day for every session of the week. Where the old
and the new value differ, the equality of a maximum and a ceiling is evidence
only for the sessions that ran after `14a983c` — which is the condition under
which the censored label above holds; a maximum taken on the old value is not
readable from this pass alone. This is why the note dates its figures and why
the measurement is replayed before each revision.

**Resumption.** A session resumed after "maximum steps reached" starts again with
a fresh budget, so the maximum per session can exceed the per-run ceiling:
`retrieval` shows 19 for a ceiling of 15 and `github-writer` 23 for a ceiling of
8, two of its sessions sitting at 12 or more. The maximum measures the session,
not the single run, and it is the session that a budget has to cover.

## Decision

Raise the six ceilings to 40 / 24 / 28 / 30 / 16 / 6. Each value sits above the
observed maximum by the margin shown; where that maximum is censored, the margin
is the gap to a floor the session was stopped at, and the distance to the need is
unmeasured above it:

| Agent | Ceiling 0.11.19 | Max observed | New ceiling | Margin |
| --- | --- | --- | --- | --- |
| `docs-checker` | 24 | 24 (censored) | **40** | 16 |
| `reviewer` | 16 | 12 | **24** | 12 — max 4 under the 0.11.19 ceiling |
| `retrieval` | 15 | 19 | **28** | 9 |
| `github-writer` | 8 | 23 | **30** | 7 |
| `git-writer` | 12 | 10 | **16** | 6 |
| `memory-writer` | 6 | 2 | **6** | 4 (unchanged) |

A ceiling is a liveness guard, not a cost lever. Reached, it costs a false
verdict: on 2026-12-13 `docs-checker` rendered a `DOC_CHECK` on a three-file diff
without having finished reading, and the gate had to take that verdict as it
came.

`scripts/check-writer-agents.sh` asserts each value as read from the agent JSON,
so restoring an old budget fails the check.

## Consequences

- The measurement is a command, not a number: `scripts/agent-step-stats.sh` reads
  the local API, writes nothing outside `/tmp` and is meant to be re-run before
  every revision of the ceilings.
- `scripts/test-agent-step-stats.sh` makes the measurement testable without
  network, without an instance and without `/data`, so a change of the counting
  rule is caught by `Lint` and not by a wrong decision.
- The cost of one pass rises only where the pass needed it: the medians stay low
  (`docs-checker` 10, `retrieval` 5, `github-writer` 3, `reviewer` 3), so the
  common case pays nothing.
- A ceiling that is generous on paper still bounds a runaway loop; `MAX_PAGES`
  and the timeouts of the gate keep their own guards.

## Rejected alternatives

- **One ceiling for every agent** — a writer that makes one call and an agent
  that reads eight files do not have the same need; a single value is either
  waste for the first or a false verdict for the second.
- **No ceiling** — the guard against a loop disappears, and one runaway session
  costs more than every raised budget together.
- **Keeping the 0.11.19 values (24 / 16 / 15 / 8 / 12 / 6)** — `retrieval` and
  `github-writer` already exceeded theirs, and for one agent out of six the
  0.11.19 ceiling sits exactly on the observed maximum (`docs-checker` 24) while
  for another the maximum sits exactly on the older ceiling (`reviewer` 12, in
  force until `14a983c`), so the need above it is not measured: keeping those
  values means keeping a ceiling under an unmeasured need.
- **Raising only the censored agent** — the resume effect shows a per-run ceiling
  read from a per-session maximum is wrong for every agent that was interrupted,
  not only for the one whose maximum equals its ceiling.

## Rollback

Restore the values of ADR-0039 — `docs-checker` 24, `reviewer` 16,
`git-writer` 12 — and the shipped values of the other three — `retrieval` 15,
`github-writer` 8, `memory-writer` 6. No other piece depends on these numbers:
the gate, the wrappers and the policies read the agent JSON, they do not
duplicate its budgets.
