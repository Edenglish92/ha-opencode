# ADR-0027 — The `reviewer` may read the Home Assistant skill

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.5
- Supersedes: — · Superseded by: —

## Context

Measured on 2026-12-06, before this record. `opencode_vscode/config/reviewer-agent.json`
at `bee4d8c` allowed exactly four actions — `read *`, `glob *`,
`external_directory *`, `skill *` — and no `ha-mcp_*` action
(`git show bee4d8c:opencode_vscode/config/reviewer-agent.json`). The `skill`
tool serves local skills: a probe of the same day had the `reviewer` load a
local skill successfully.

The `home-assistant-best-practices` skill is not local. It is served by
`ha-mcp`, and only through the MCP tool `ha_get_skill_guide`; the repository
ships no skill file and the image copies none (`git ls-files | grep -i skill`
returns nothing, and `opencode_vscode/Dockerfile` has no `skill` reference).
The tool is a read: ADR-0023 keeps it among the reads re-allowed to `ha-writer`
and does not list it in the write policies.

A `reviewer` asked to review a diff under `/config` or a Home Assistant YAML
therefore judged the content with none of the Home Assistant rules — triggers,
helpers, templates, dashboards — that the diff is supposed to follow. The
`reviewer` could name a real defect and could not know it was one.

## Decision

One MCP action is allowed to the `reviewer`:
`ha-mcp_ha_get_skill_guide`, in read, next to the existing `read`, `glob`,
`external_directory` and `skill` allows (`opencode_vscode/config/reviewer-agent.json`,
`permissions`). The prompt asks for it only when the diff touches `/config` or a
Home Assistant YAML, and only for the reference files its table associates with
the domains of the diff (same file, `system`). A failed call does not stop the
review: the `reviewer` continues without the skill and says so. Every other
`ha-mcp_*` action stays denied by the global deny that remains the first
permission.

## Consequences

- The `reviewer` surface grows by exactly one tool; `mode` stays `subagent` and
  `steps` stays 12.
- The gate may take slightly longer when the diff touches Home Assistant
  configuration: one extra tool call, plus the reference reads it asks for.
- The tool modifies nothing: it takes a skill path and returns documentation.
  The acknowledgement key `ha-mcp` attaches to its write tools, not to this
  read, and ADR-0023 reserves those to `ha-writer`: the `reviewer` calls none
  of them, so it has nothing to acknowledge.
- `scripts/check-writer-agents.sh` asserts the surface, so a second MCP allow,
  or the loss of this one, fails the local check and CI.
- The `reviewer` remains a reviewer: it reads rules, it does not apply them by
  editing a file.

## Rejected alternatives

- **Expose the whole MCP surface to the `reviewer`**: the write tools exist on
  the same server, and ADR-0023 reserves them to `ha-writer`. One read tool is
  the smallest change that answers the need.
- **Ship a local copy of the skill**: the skill changes with `ha-mcp`; a copy in
  the image drifts from the server it is supposed to describe, and nothing
  would detect the drift.
- **Fix the documentation only**: explaining that the `reviewer` lacks the Home
  Assistant rules does not change a single verdict; the review would still
  judge without them.

## Rollback

Remove the `ha-mcp_ha_get_skill_guide` permission and the prompt line that
asks for it. The `reviewer` returns to its 0.11.4 surface; this record becomes
`superseded` by the one that states the withdrawal. The check in
`scripts/check-writer-agents.sh` is removed at the same time, or it fails on the
missing allow.
