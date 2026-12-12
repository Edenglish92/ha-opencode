# ADR-0036 — A `builtin_agents` option disables `build` and `general` in read-only mode

- Status: accepted
- Date: 2026-12-12
- Release: 0.11.15
- Supersedes: — · Superseded by: —

## Context

The app provisions its own agents with a deny-all first rule — every shipped
definition starts with `{ "action": "*", "resource": "*", "effect": "deny" }`
(`opencode_vscode/config/coder-agent.json`, line 6, and the same line in the
other `*-agent.json` files). The agents shipped by OpenCode itself are not
written this way. By OpenCode's own defaults, `build` extends its edit and shell
tools outside the workspace and carries no global `deny *`, and `general` is a
subagent with broad access. Those two observe no rule of this app's making; the
root `hardening_*` rules narrow them but do not bound them.

A read-only profile that leaves `build` and `general` available therefore still
offers a write-capable agent whose surface is not auditable in this repository.
That defeats the point of the profile: the `/config` mount
(`opencode_vscode_ro/config.yaml`, lines 14-16) blocks one tree, not the
workspace, `/tmp` or the shell.

## Decision

Add an app option `builtin_agents`, default `full`, in both profiles
(`opencode_vscode/config.yaml` and `opencode_vscode_ro/config.yaml`, line 26;
schema `list(full|read_only)`, line 52). The merge program always writes the
`disabled` key on `build` and `general` after the agent merge and before output,
from the option's value (`opencode_vscode/run.sh`, lines 771-772):

```
.agents.build = ((.agents.build // {}) + {disabled: $builtin_read_only})
| .agents.general = ((.agents.general // {}) + {disabled: $builtin_read_only})
```

`read_only` therefore writes `disabled: true`; `full` writes `disabled: false`,
so a `true` left by a previous `read_only` start is cleared instead of disabling
the agent for good. `plan` and `explore` stay available — both read-only, and
`plan` is the shipped `default_agent` (`opencode_vscode/config.yaml`, line 24).
The three hidden agents (`compaction`, `title`, `summary`) are not touched: the
upstream documentation does not state that they accept `disabled`, and a wrong
key there would break titling or compaction silently.

## Consequences

In `read_only`, two agents that could write outside the workspace or act with
broad access can no longer be selected, while the read-only pair keeps working.
`full` differs from the configuration OpenCode ships only by the two
`disabled: false` keys, which change no agent behaviour.

The keys are written into
`/data/home/.config/opencode/opencode.json`. Unlike the `hardening_*` rules they
are not left behind when the option goes back to `full`: the app always writes
the key itself, so a switch to `full` rewrites it to `disabled: false` at the
next start. A `disabled` key hand-written on another agent is not touched.

## Rejected alternatives

- **Write `disabled` into `opencode.json` once, by hand or in the image** —
  overwritten by `run.sh` at every start; the configuration file is rebuilt from
  the image definitions and the user's file, so a hand edit does not survive.
- **Disable `plan` too** — it is the shipped `default_agent`, and it is
  read-only; disabling it would remove the default entry point for no gain.
- **Disable `compaction`, `title` and `summary`** — undocumented support for
  `disabled` on these hidden agents; the risk is silent breakage of titling or
  compaction, for no security value (they do not edit files).

## Rollback

Set `builtin_agents: full` in the app options. The next start rewrites the
`disabled` key of `build` and `general` to `false`; nothing else changes.
