# ADR-0035 — The read-write profile asks before a `/config` edit by default

- Status: accepted
- Date: 2026-12-12
- Release: 0.11.15
- Supersedes: — · Superseded by: —

## Context

`hardening_ask_config_edit` writes one root permission rule,
`{action:"edit", resource:"/config/*", effect:"ask"}`
(`opencode_vscode/run.sh`, line 683), so it covers every agent that declares no
`/config` rule of its own. It shipped at `false` in both profiles
(`opencode_vscode/config.yaml`, line 28 before this record;
`opencode_vscode_ro/config.yaml`, line 28, unchanged).

The shipped `coder` does not depend on it: its definition already carries
`{ "action": "edit", "resource": "/config/*", "effect": "ask" }` as its second
`/config`-specific rule (`opencode_vscode/config/coder-agent.json`, line 12),
and its description says the prompt states it (`coder-agent.json`, line 2).
`build`, on the other hand, is an upstream agent with no rule of its own: with
the option at `false` nothing asks before it edits `/config`, and the mount is
read-write in this profile (`opencode_vscode/config.yaml`, lines 14-16).

The read-only profile keeps the option at `false`: `/config` is mounted
read-only there (`opencode_vscode_ro/config.yaml`, lines 14-16), so a root `ask`
rule would produce prompts for writes the kernel refuses anyway.

Stated plainly: with `builtin_agents: read_only` (ADR-0036), `build` is
disabled, so this root rule is a second line of defence, not the main
protection. The main protection is that no shipped write-capable agent is
active; this rule matters for `build` when it is left enabled, and for any user
agent that declares no `/config` rule of its own.

## Decision

The read-write profile ships `hardening_ask_config_edit: true`
(`opencode_vscode/config.yaml`, line 28). The read-only profile keeps `false`.

## Consequences

On a fresh install of the standard app, every `/config` edit by an agent
without its own `/config` rule asks first. `coder` is unchanged: it already
asked, through its own rule. The option remains a default, not a barrier: a user
agent that declares its own `allow` on `/config/*` wins, and the mount remains
the only hard boundary on writes.

Turning the option back to `false` stops writing the rule; a rule already
written stays in `/data/home/.config/opencode/opencode.json` and must be removed
by hand, because an identical user rule cannot be told apart (the same
behaviour as the other `hardening_*` options).

## Rejected alternatives

- **Keep `false` and rely on `coder`** — leaves `build` and any user agent
  without a `/config` rule unasked, which is exactly the gap the option fills.
- **Enable it in both profiles** — no effect in the read-only profile, where the
  mount refuses the write; it would only add prompts and a rule to maintain.
- **Write an explicit ask into each shipped agent** — duplicates the root rule,
  and does not cover user agents or `build`.

## Rollback

Set `hardening_ask_config_edit: false` in `opencode_vscode/config.yaml`. The
rule already written stays in `opencode.json` and must be removed manually.
