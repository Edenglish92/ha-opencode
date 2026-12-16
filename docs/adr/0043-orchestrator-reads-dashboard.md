# ADR-0043 — The orchestrator may read a dashboard's configuration

- Status: accepted
- Date: 2026-12-14
- Release: 0.11.21
- Supersedes: — · Superseded by: ADR-0045 (in part — screenshot tool)

> Updated 2026-12-16: ADR-0045 grants ha_get_dashboard_screenshot to the orchestrator.

## Context

The orchestrator reads Home Assistant state and configuration through fourteen MCP
tools, each named one by one (ADR-0020, ADR-0023): states, entities, overview,
history, logs, health, traces, devices, integrations, automations, scripts, scenes,
templates and the skill guide. Dashboards were outside that list, so checking a
card, a view or a `tap_action` meant asking the user to look, or trusting a
screenshot.

`ha-mcp` v9.4.0 exposes `ha_config_get_dashboard` for reading, next to four write
siblings: `ha_config_set_dashboard`, `ha_config_delete_dashboard`,
`ha_config_set_dashboard_resource` and `ha_config_delete_dashboard_resource`.

## Decision

`ha_config_get_dashboard` becomes the fifteenth read tool of the orchestrator. The
four write siblings stay under the global `deny`, and no wildcard is introduced:
the surface remains an enumerated list.

## Consequences

A session can cite a dashboard's real configuration instead of describing it from
memory — the card types, the entities, and the `tap_action` / `entity:` key
distinction that a wrong memory already cost once (§2.27 of the workspace plan).
Cost: dashboard content enters the context, including every entity a dashboard
shows, but not the secrets behind them.

## Rejected alternatives

- **`ha_get_dashboard_screenshot`** — beta, and a rendering is not a citable
  source: the session needs the configuration, not an image.
- **Allowing the four write siblings** — the orchestrator never writes, and a
  dashboard write changes what the user sees.
- **Leaving the surface at fourteen tools** — the status quo, where a dashboard
  question can only be answered by the user or by a screenshot.

## Rollback

Remove the one line from `orchestrator-agent.json`: the surface returns to
fourteen tools and no other file changes.
