# ADR-0045 — The orchestrator may render a dashboard screenshot

- Status: accepted
- Date: 2026-12-16
- Release: 0.11.25
- Supersedes: ADR-0043 (in part — the rejected screenshot alternative) · Superseded by: —

## Context

ADR-0043 rejected `ha_get_dashboard_screenshot` as a beta tool whose rendering
is not a citable source. That reasoning still holds for configuration questions:
the JSON of `ha_config_get_dashboard` is the source to cite. It does not cover a
visual review, which asks whether a card is truncated, a graph hydrated or a
badge invisible in the light theme.

The visual review of 16/12 showed that `include_screenshot` on
`ha_config_get_dashboard` is not enough: it renders a fixed 1280×800 viewport,
in English, with no adjustable wait and no full-page mode. The alternative —
`coder` calling the direct HTTP API of Puppet — imposes a detour outside MCP.

The beta tool exposes `width` / `height` (or `"auto"`), `full_page`,
`viewport_presets` (mobile 390×844, tablet 768×1024, desktop 1280×800),
`wait_ms`, `theme`, `dark_mode`, `language` and `image_format`, bounded to
20 MiB per image and 40 MiB per batch.

## Decision

`ha_get_dashboard_screenshot` (read-only, `readOnlyHint`) joins the named surface
of the orchestrator, which now counts sixteen MCP read tools. The orchestrator is
the only agent that **declares it by name** (`ha-mcp_ha_get_dashboard_screenshot`)
in its surface; the global read pattern `ha-mcp_ha_get_*` stays what it is for
`plan`, `build` and user agents, as for the other HA reads, and no shipped agent
other than the orchestrator enumerates it. Nothing is added to the write tools
(ADR-0044).

## Consequences

Visual verification goes through MCP: full-page renders, responsive batches,
French, adjustable hydration time.

Cost: images enter the context (20 MiB per image, 40 MiB per batch; Puppet caps
a page at 4000 px). It requires the beta to be enabled and an engine to be
running (Puppet is stopped outside a capture — `PLAN-ADDON.md` §2.45 on the
installation). No configuration source is modified by this tool.

## Rejected alternatives

- **Keeping only `include_screenshot`** — fixed 1280×800, English, no wait, no
  full page: the limits measured by the 16/12 visual review.
- **Going through `coder` and the direct HTTP API of Puppet** — a detour outside
  MCP for the orchestrator's own verification.
- **Opening the tool by name to every shipped agent** — the orchestrator is the
  only reader that performs visual verification; the other shipped agents keep
  their enumerated reads, and the global `ha-mcp_ha_get_*` read pattern is left
  untouched.

## Rollback

The allow is not a runtime-only change: these files follow it and revert with
it. A complete rollback removes the `allow` line (`ha_get_dashboard_screenshot`)
from `opencode_vscode/config/orchestrator-agent.json` (the surface returns to
fifteen read tools), the four assertions and their jq fields in
`scripts/test-ha-write-permissions.sh` (`orchestrator_screenshot`,
`orchestrator_set_dashboard`, `orchestrator_call_service`,
`other_agent_screenshot`), and the mention in `opencode_vscode/DOCS.md` (back to
fifteen reads), and, if the release is not published, deletes the `0.11.25`
section of the three `CHANGELOG.md` files (root and two copies) and downgrades
`0.11.25` to `0.11.24` in `opencode_vscode/config.yaml`,
`opencode_vscode_ro/config.yaml` and `integrations/opencode_assist/manifest.json`
(all four version locations identical, a `Lint` requirement). It also deletes
`docs/adr/0045-orchestrator-reads-screenshot.md`, its line in
`docs/adr/README.md`, and restores the ADR-0043 header without `Superseded by`
or the dated line (ADR-0043 regains full authority); in the memory, it deletes
`PLAN-ADDON.md` §2.46 and its line in `MEMORY/INDEX.md`, and it removes the
references to §2.46 / ADR-0045 in `PLAN-ADDON.md` §1 (l. 28), §2.43 (l. 660,
664, 666), `EXPLOITATION.md` (l. 79) and the 16/12 line of `MEMORY/INDEX.md`
(l. 67).
