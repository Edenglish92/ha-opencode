# ADR-0020 — The app provisions an optional orchestrator and two execution agents

- Status: accepted
- Date: 2026-12-05
- Release: 0.11.0
- Supersedes: — · Superseded by: —

## Context

ADR-0019 shipped two read-only helpers, `retrieval` and `reviewer`. The
reference instance then tested a coordinator: a primary that routes a search to
`retrieval`, a review to `reviewer`, a write to a `coder` and a Home Assistant
action to a `ha-writer`, verifies a report by reading, and does not use `edit`
or a service call; its diagnostic shell is a filter.

The test covered four tasks: a search, a live Home Assistant state, a file
write, and a service call. The routing held; the orchestrator delegated,
verified the result by reading, and did not call `edit` or `ha_call_service`
itself. Two defects were found and fixed before the decision: the `coder`'s
`edit` was refused on a relative path and it fell back to `shell`; and the
orchestrator needed `external_directory` to read `/config` after a restart.

The app's default agent is `plan`. Making the orchestrator the default of every
install would impose a workflow and project files that a generic user may not
have: the orchestrator's prompt refers to a plan, a memory index and
`scripts/etat.sh`, which exist on the reference instance but are not part of the
app. The prompt shipped here is therefore generic (those files are read **if
present**), and the default stays opt-in.

## Decision

The app provisions three agents in `opencode.json`, each behind its own boolean
option, default `true`:

- **`orchestrator`** (`mode: primary`): `read`, `external_directory`,
  `subagent`, `question`, `skill`, MCP read-only (including `ha_get_integration`,
  which reads an integration entry and its `log_level`; it cannot change either),
  and a diagnostic shell whitelist (`etat.sh`, git read, `opencode api get`,
  `ls/find/wc/head/tail`; a filter, not a sandbox). No `edit`, no service call.
  It asks before a write, delegates, then verifies.
- **`coder`** (`mode: subagent`): `read`, `glob`, `external_directory`, `skill`,
  `edit`, `shell`; `edit` under `/config` asks; `ha_get_skill_guide`,
  `ha_get_state` and `ha_get_entity` for Home Assistant reads; no MCP write. It
  is instructed not to commit or push; the common shell forms are denied,
  best-effort. Its `edit` and `shell` permissions are broad (any path the
  policies allow); the scope is the brief and the orchestrator's approval, not
  the permission.
- **`ha-writer`** (`mode: subagent`): `ha_call_service`, `ha_get_state`,
  `ha_get_entity`, `ha_get_skill_guide`; no `read`, `edit`, `shell` or `skill`.
  It calls only the action explicitly approved by the orchestrator. An
  entry reload goes through `ha_call_service`
  (`homeassistant.reload_config_entry`); an integration's debug log level stays
  a user click. The permission allows any service; the restriction is the prompt
  and the approval, not a runtime boundary.

The options and the profile decide. The **read-only profile** is the exception:
it targets consultation and API reads, so `coder_agent_enabled` and
`ha_writer_agent_enabled` ship at `false` there. They can be turned on
explicitly. `RO_PROFILE` — the read-only `/config` mount — is only a **fallback
for a missing option** (`null`): the mount is consulted for that fallback alone,
never for the defaults, which come from `config.yaml`.

The **app default agent remains `plan`**. Setting `default_agent: orchestrator`
is the opt-in. The app owns `agents.orchestrator`, `agents.coder` and
`agents["ha-writer"]`: the keys are rewritten at every start and removed when the
matching option is `false`. The seeded `AGENTS.md` mentions the three.

## Consequences

- The agents are identical on every instance and survive a reinstall; no
  workspace file is required. A workspace agent with the same id must be removed.
- Disabling an agent removes its key and the orchestrator's `subagent` route to
  it; the other agents keep working.
- The read-only helpers still run last through the non-overridable `policies`:
  `secrets.yaml`, `.storage`, `opencode.json`, `.opencode/*` and the listed
  `/data` paths (options, OpenCode config/state, credentials, history) remain
  denied. The broad `read /data/*` permission is a guardrail, not a boundary: an
  agent that declares `read *` overrides it, except for the policy-covered paths.
- The orchestrator adds a hand-off per task. It is not faster; it keeps the
  primary's context clean and forces the verification step.
- The `coder` has `shell`, so its `edit` permission is not a boundary: the
  orchestrator's approval is. The same holds for `ha-writer`: `ha_call_service`
  covers every service. The orchestrator's shell whitelist is a filter, not a
  sandbox; a crafted command can pass.
- The orchestrator's prompt is generic. On an instance without a plan or memory
  index, it has less context; the user can still ask directly.
- The measurement is one instance, four tasks, not a longitudinal study.

## Rejected alternatives

- **Make the orchestrator the app default**: no longitudinal evidence, and a
  project-specific prompt would degrade on an install without the same files.
- **One option for the three**: less configuration, but the coder and the
  ha-writer are write agents; a user may want the orchestrator without them.
- **Workspace-only agents**: no install, but lost with the workspace and outside
  the app's tested surface.
- **An orchestrator without `coder` and `ha-writer`**: it could not write or act;
  it would be a research-only helper, which `plan` plus the two read-only helpers
  already cover.
- **Give the orchestrator the write tools**: it would stop being a coordinator,
  and the approval/verification step would disappear.

## Rollback

Set the three options to `false` and restart: the keys are removed, other agents
are preserved. Returning to the previous pinned image is also possible; the
image is signed (ADR-0012).
