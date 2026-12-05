# ADR-0019 — Read-only helper agents are provisioned by the app

- Status: accepted
- Date: 2026-12-05
- Release: 0.10.0
- Supersedes: — · Superseded by: —

## Context

The app already provisions the `assist` agent (ADR-0013). Two further roles
proved useful on the reference instance: a documentary and configuration search,
and an adversarial review. Both are read-only, both are cheap to run, and both
are more reliable when their tool set is narrower than the primary agent's.

A workspace agent has three drawbacks: it must be copied by hand, it is lost
with the workspace, and its permissions are not part of the app's tested
surface. The app already owns `agents.assist`, so the mechanism exists.

The measured case: on a three-question chain, delegating retrieval to a
read-only subagent cut the primary session's prompt by 91.6 % (1 374 181 →
114 971) and its tool output from 252 693 to 1 506 bytes, at the cost of about
23 % more time. The work moved to the child session; the total parent + child
cost was not measured. The delegated report also carried a one-line error that
the parent repeated, which is why the parent must verify any figure it repeats.

The built-in `explore` agent is not a substitute: it allows `shell`, `grep`,
`webfetch` and `websearch`; its read-only is a prompt, not a permission.

## Decision

The app provisions two subagents in `opencode.json`, each behind its own boolean
option, default `true`:

- **`retrieval`**: `read`, `glob`, `skill`, `external_directory`; every other
  action denied by a leading `*` rule. No shell, no edit, no MCP, no subagents.
- **`reviewer`**: the same permissions, `steps: 12`, and an instruction to read
  only the files named in the request.

The app owns the `agents.retrieval` and `agents.reviewer` keys: they are
rewritten at every start and removed when the matching option is `false`. Both
use `mode: subagent`; the parent launches them. The seeded `AGENTS.md` carries
the delegation and review rules, including the rule that a subagent report is a
claim, not evidence.

## Consequences

- Both agents survive a reinstall and are identical on every instance; no
  workspace file is required.
- Their permissions are part of the app's configuration, subject to the same
  policies as the rest: the non-overridable rules still run last, so
  `secrets.yaml` and `.storage` remain denied.
- Disabling one option removes only its key; other user-defined agents are
  preserved.
- The ids `retrieval` and `reviewer` are reserved by the app when the options
  are on; a workspace agent with the same id must be removed.
- The reviewer's read-only is a permission, not a confidentiality boundary: it
  reads what the policies allow. The measurement is one sample per arm, on one
  instance, and the total parent + child cost is not measured.

## Rejected alternatives

- **Workspace-only agents**: no install, but lost with the workspace, and their
  permissions are not part of the app's tested surface.
- **One option for both**: less configuration, but the reviewer is more
  opinionated; a user may want retrieval without it.
- **Namespaced ids (`ha-retrieval`, …)**: no collision with a user agent, but
  more friction in the rules and in the existing documentation; the app's
  `assist` already shows that reserving a short id is acceptable.
- **Rely on the built-in `explore`**: it has `shell` and web tools; its
  read-only is a prompt.
- **A single "do everything" helper**: the two roles have different failure
  modes and different prompts; one agent would blur both.

## Rollback

Set `retrieval_agent_enabled` and/or `reviewer_agent_enabled` to `false` and
restart: the matching keys are removed, other agents are preserved. Returning to
the previous pinned image is also possible; the image is signed (ADR-0012).
