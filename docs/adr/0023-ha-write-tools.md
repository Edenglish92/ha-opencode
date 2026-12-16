# ADR-0023 — `ha-mcp` write tools are denied globally

- Status: accepted
- Date: 2026-12-05
- Release: 0.11.1
- Supersedes: — · Superseded by: ADR-0044 (in part)

> Updated 2026-12-16: ADR-0044 supersedes the ha-writer surface and the write-tool policy list (six tools; 27 policies).

## Context

`plan` mode only refuses `edit`: it does not narrow the MCP tool set. With
`ha-mcp` connected, the server exposes 77 tools, including `ha_call_service`
(every service), `ha_set_integration` and `ha_reload_core`. `execute` nests the
whole tool set, so a read-only-looking session can still reach a write.

On 2026-12-05 a `plan` session reloaded an entry and changed a `log_level`
without any permission stopping it: only the agent's prompt stood in the way, and
a prompt is advisory. The measured incident is two reloads and two log-level
changes.

## Decision

- **`ha-mcp_*` is denied globally** in the `permissions` the app writes to
  `opencode.json`.
- An existing `{"action":"ha-mcp_*","resource":"*","effect":"deny"}` is the app's
  own rule, so `is_managed` treats it as managed: it cannot be kept as a user
  override. A narrower glob such as `ha-mcp_ha_*` is not the app's rule; it is
  preserved and emitted after the read allows. It is effective for `plan`,
  `build` and an agent without a read allow; the shipped `assist`, `coder`,
  `orchestrator` and `ha-writer` redeclare their reads at agent level and are
  not blocked by it — disable the agent or edit its definition.
- A `*` deny is **not** moved after the read allows: the app's read allows win
  on HA reads, and the wildcard denial still applies elsewhere. To block HA
  reads, use a `ha-mcp_ha_*` deny, which is preserved and emitted after the
  read allows (effective for `plan`, `build` and an agent without a read
  allow; the shipped agents redeclare their reads and are not blocked).
- The **reads stay allowed** for `plan`, `build` and user agents:
  `ha_get_*`, `ha_config_get_*`, `ha_config_list_*`, `ha_list_*`, `ha_search`,
  `ha_eval_template`. The shipped subagents keep their own lists — `ha-writer`
  keeps its four (`ha_call_service`, `ha_get_state`, `ha_get_entity`,
  `ha_get_skill_guide`).
- **`ha-writer` re-allows `ha_call_service`** in its own definition. Agent rules
  are appended after the global rules and the last matching rule wins, so the
  agent's `allow` overrides the global `deny`.
- **Every other write tool is also denied in `policies`**
  (`ha_write_policies`): `ha_set_integration`, `ha_reload_core`,
  `ha_config_set_automation`, `ha_config_set_script`, `ha_config_set_scene`,
  `ha_config_set_helper`, `ha_config_set_dashboard`,
  `ha_config_remove_automation`, `ha_config_remove_script`,
  `ha_config_remove_scene`, `ha_config_remove_helper`,
  `ha_config_remove_dashboard`, `ha_remove_entity`,
  `ha_remove_helpers_integrations`, `ha_set_entity`, `ha_manage_updates`,
  `ha_manage_backup`, `ha_manage_radio`, `ha_manage_logs`,
  `ha_manage_energy_prefs`, `ha_manage_theme`, `ha_manage_security_policy`,
  `ha_dev_manage_settings`, `ha_dev_manage_server` and `ha_report_issue`.
  Only the 25 named tools are non-overridable; a future `ha_manage_<x>` stays
  refused by the global permission, but an agent `allow` could reopen it.
  Policies are evaluated after permissions and after agent rules, and cannot be
  overridden. Each policy resource is `<tool>:<resource>`; here
  `ha-mcp_<tool>:*` (for example `ha-mcp_ha_set_integration:*`).
  `ha_call_service` stays in `permissions` only: a policy can only deny, so it
  could not re-allow the tool for `ha-writer`. A project configuration can
  therefore re-open `ha_call_service`; this is the accepted residual, because
  `ha-writer` needs it.
- **Tool rules apply to nested calls.** OpenCode states that "a deny removes
  Code Mode and lists its tools directly, while nested tools enforce their
  rules": a tool reached inside `execute` still hits its own permission and
  policy entries.
- **The CI test models the last-match order on the emitted rules.** It does not
  run OpenCode's permission engine or a project configuration. Runtime
  application is verified after installation: in `plan` mode,
  `ha_call_service` is refused and `ha_get_state` must succeed and return a
  state (confirms `ha_write_deny` before `ha_read_allows` did not break reads);
  in `build` mode, `ha_call_service` must be refused too (no agent allow opens
  it); if `build` carries a broad built-in rule, note it as a limitation — do
  not assert the refusal without checking; with `ha-writer`, an approved
  service call
  succeeds (positive control) — if the runtime order were reversed, the agent's
  `{*, *, deny}` would win and the call would fail. Then create a temporary
  agent with `{"action":"ha-mcp_ha_set_integration","resource":"*","effect":"allow"}`
  and call `ha_set_integration` with valid arguments; the refusal must come from
  the policy (the agent `allow` passes the permission layer), not from an
  argument error. The action wildcards (`ha-mcp_*`, `ha-mcp_ha_get_*`) rely on
  OpenCode's documented whole-value wildcards; the runtime check must show
  `plan` refusing `ha_call_service` — otherwise the wildcard is not applied and
  the barrier is absent. The manual test therefore covers both the order and
  the wildcard. The CI test does not cover either runtime order.

## Consequences

- `plan`, `build` and user agents read but no longer write by default: no
  service call, no integration change, no core reload, directly or through
  `execute`.
- A new `ha-mcp` write tool is denied by default; only a named read pattern is
  allowed.
- The listed write tools other than `ha_call_service` are held by
  non-overridable policies: a project configuration or an agent `allow` cannot
  reopen them.
- `ha-writer` remains the shipped Home Assistant write path, and it is still
  gated by the orchestrator's approval.
- `assist`, `retrieval`, `reviewer`, `coder` and `orchestrator` keep their reads.
- `ha_call_service` is a permission, not a policy: an **agent-level** `allow`
  for `ha_call_service` overrides the global deny; a root-level `allow` in the
  same `opencode.json` is overridden (tested); a project-level configuration is
  not covered by the test. A tool held by a policy cannot be reopened.

## Rejected alternatives

- **Deny `execute` alone**: the direct MCP tools stay reachable, so the write is
  only pushed one call away.
- **Deny only `ha_call_service` and `ha_set_integration`**: the next write tool
  the server adds would pass unnoticed.
- **Rely on the agent prompt**: the 2026-12-05 incident is the counter-example.

## Rollback

The recommended rollback keeps the pruning and removes only the emission:

- in `$rules`, remove `+ ha_write_deny + ha_read_allows`;
- in `$pol`, remove `+ ha_write_policies`.

Keep the definitions (`ha_write_deny`, `ha_read_allows`, `ha_write_rules`,
`ha_write_policies`) and their references in `is_managed` and
`is_managed_policy`: at the next start the old rules are recognised as managed,
filtered, and no longer emitted. The deny disappears without breaking jq.

Also remove `scripts/check-ha-write-permissions.sh`,
`scripts/test-ha-write-permissions.sh` and the
`HA write rules emitted for ha-writer only` step from
`.github/workflows/lint.yml`: otherwise `Lint` fails on assertions that expect
the deny.

Also fix the passages that assert the barrier (`README.md` HA-MCP and Security
sections, the `opencode_vscode/DOCS.md` profiles table and managed-rules text,
`opencode_vscode_ro/DOCS.md`), otherwise the rollback leaves false security
claims.

**Full removal** also deletes the definitions and references, but then
`opencode.json` must be deleted or edited (or `/data` cleared) to remove the
rules already written; otherwise the deny survives. In the emitted order
`ha_write_deny` sits before `ha_read_allows`, so a residual deny does not block
the reads. Reinstalling the previous image is not enough: `/data` persists and
the old `is_managed` does not know these rules.

Do not remove `ha_write_deny`/`ha_read_allows` without also removing
`ha_write_rules` and its reference in `is_managed`: jq fails with
`ha_write_deny/0 is not defined` and `run.sh` stops.
