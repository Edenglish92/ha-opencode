# ADR-0025 — A read-only `docs-checker` verifies documentation claims

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.4
- Supersedes: — · Superseded by: —

## Context

The release notes and `DOCS.md` repeatedly carried claims about behaviour
("blocked", "allowed", "only", "always", "never", "by default") that no line of
code or configuration proved. The 0.11.2 cycle produced two such sentences,
corrected in 0.11.3; the `reviewer` and the review gate judge a diff, but
neither is asked to check a documentation claim against the implementation, and
the gate is expensive to rerun for a wording defect.

The 0.11.2 attempt to give a helper agent `read *` showed the cost of a broad
grant: a read permission is not bounded by the intent in the prompt.

## Decision

The app provisions a **`docs-checker`** subagent, behind
`docs_checker_agent_enabled` (default `true` in both profiles, since the agent
writes nothing).

- **Read-only**, and bounded by an explicit deny list: `read` and `glob` are
  allowed, then 34 sensitive paths are denied after them (project configuration in
  absolute and relative form, `.opencode`, `/config`, `/data`, `/etc`, `/proc`,
  `/sys`, secrets, `.storage`, `.git`, `.env`). Until 0.11.9 the allow was written
  as the two trees (`/share/opencode/*`, `/share/ha-opencode/*`); it could not work
  from a sub-agent, whose working directory is `/share/opencode` and whose internal
  files are evaluated under the relative form (measured 2026-12-06; see CHANGELOG
  0.11.9). `external_directory` is limited to those two trees; `skill` is allowed.
  No `shell`, `edit`, MCP, web or subagent.
- **Explicit denies** after the allows: 34 per action at 0.11.9; those that matter
  for confidentiality are `/config/*`, `/data/*`, `*secrets.yaml`,
  `*/secrets.yaml`, `*/.storage` and `*/.storage/*`, `*/.git` and `*/.git/*`,
  `*/.git-credentials` and `/data/home/.git-credentials`, `*.env` and `*.env.*`
  — the others cover the project configuration (absolute and relative),
  `.opencode`, `/etc`, `/proc` and `/sys`.
- **Output**: for each defect, `fichier:ligne`, the claim, and the proof
  (`fichier:ligne`) or `AUCUNE PREUVE`; the last line is `DOC_CHECK: PASS` or
  `DOC_CHECK: BLOCK`, alone.
- **Routing**: the orchestrator runs `docs-checker` after a documentation
  change, sends a `BLOCK` back to the `coder`, then runs `reviewer`/gate. The
  `coder` and the seeded `AGENTS.md` carry the same rule: cite the line that
  proves a behavioural claim, or do not write it.

The agent is **advisory**: it writes no receipt and moves no barrier. The
reviewer and the gate keep the decision.

## Consequences

- A wording defect is found before the gate, at the cost of one extra
  subagent call on documentation changes.
- False positives are possible; the orchestrator verifies each finding by a
  targeted read before repeating it.
- `docs_checker_agent_enabled: false` removes the key and its orchestrator
  route; the other rules stay untouched.

## Rejected alternatives

- **`read *`** (the 0.11.2 lesson): a helper can read `/config` and `/data`
  with no boundary; the bounded two-tree allow plus explicit denies is the
  point.
- **A blocking checker**: the checker would become a second gate, with its own
  false positives and no receipt; the gate stays the only blocking judge.
- **Extending the `reviewer` prompt**: the reviewer judges code and already has
  a cost budget; mixing documentation proof into it would blur both roles.

## Rollback

Set `docs_checker_agent_enabled: false`, or reinstall the previous image: the
agent key and its route disappear.
