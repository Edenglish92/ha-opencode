# ADR-0044 — `ha-writer` may write a dashboard's configuration

- Status: accepted
- Date: 2026-12-16
- Release: 0.11.24
- Supersedes: ADR-0023 (in part — ha-writer's surface and the write-tool policy list) · Superseded by: —

## Context

ADR-0043 opened the read side of dashboards to the orchestrator and left the four
write siblings under the global `deny`: `ha_config_set_dashboard`,
`ha_config_delete_dashboard`, `ha_config_set_dashboard_resource` and
`ha_config_delete_dashboard_resource`. Only `ha_config_set_dashboard` was also
in `ha_write_policies`; the other three were held by the global permission alone,
although ADR-0023 promises a non-overridable policy for every write tool other
than `ha_call_service`.

Dashboards live in storage mode: there is no YAML file to edit, so the MCP write
tool is the only programmatic channel. The visual review of 16/12 identified card
corrections that no agent could apply.

## Decision

`ha-writer` receives `ha_config_get_dashboard` and `ha_config_set_dashboard`, for
six tools in total. The `tool.use` deny policy on
`ha-mcp_ha_config_set_dashboard:*` is removed from `ha_write_policies` in `run.sh`.
An `opencode.json` written by 0.11.23 or earlier may still carry that deny policy;
the start-up rewrite treats it as a retired policy and purges it (normalised
`action` + resource comparison, like `ha_write_policies`), and never re-emits it.
The global `deny` in the emitted permissions and the agent's own default refusal
stay in place. The three other siblings cited by ADR-0043
(`ha_config_delete_dashboard`, `ha_config_set_dashboard_resource`,
`ha_config_delete_dashboard_resource`) enter `ha_write_policies` — 27 policies
in total — so they are now held by non-overridable policies as ADR-0023
promises, instead of by the global permission alone. The only write tools left
in `permissions` rather than in `policies` are `ha_call_service` and
`ha_config_set_dashboard`.

Its prompt requires reading the current state with
`ha_config_get_dashboard(hash_only=true)`, then writing through `python_transform`
on that fresh hash, then reading back and reporting the hash before and after.
The `home-assistant-best-practices` skill remains mandatory before any write.

## Consequences

A card correction from the visual review can now be applied by an agent, on an
explicit instruction from the orchestrator naming the `url_path` and the change.

Cost: one write changes what the user sees, so it is always preceded by an
explicit agreement, and a wrong `python_transform` breaks the dashboard until it is
corrected or restored from its previous configuration.

As with `ha_call_service`, `ha_config_set_dashboard` is now protected by a
permission and not by a policy: a project configuration or an agent `allow` can
re-authorise it — accepted residual, already recorded by ADR-0023. The three
other dashboard write siblings stay in non-overridable policies.

## Rejected alternatives

- **Editing by hand in the Home Assistant UI** — workable, but it leaves no
  reviewed trace and does not let an agent close a review finding.
- **Giving the tool to the orchestrator** — the orchestrator reads and routes; it
  writes nothing through its own tools (ADR-0020, ADR-0043).
- **Opening the four write siblings** — deleting a dashboard or its resources is
  destructive and was not requested by the 16/12 review.

## Rollback

Remove the two `allow` rules (`ha_config_get_dashboard`,
`ha_config_set_dashboard`) from `opencode_vscode/config/ha-writer-agent.json`,
restore the `ha-mcp_ha_config_set_dashboard:*` deny policy in `run.sh`, remove the
three siblings added to `ha_write_policies` (back to 24), and put the
expected lists back in `scripts/check-ha-write-permissions.sh` and
`scripts/test-ha-write-permissions.sh`. Also remove the « Écriture de dashboard »
section from the prompt of `opencode_vscode/config/ha-writer-agent.json` and the
mention of the tool in its `description`, and correct the dashboard-write claims in
`README.md`, `opencode_vscode/DOCS.md` and `opencode_vscode_ro/DOCS.md`.
