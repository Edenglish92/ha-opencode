# ADR-0001 — Hardening rests on `policies`, not on `permissions` alone

- Status: accepted
- Date: 2026-11-16
- Release: 0.8.4
- Supersedes: — · Superseded by: —

## Context

The agent works in `/share/opencode`, which it can write to. It can therefore
drop a project `opencode.json` there. But `permissions` (`ask` / `deny`) can be
overridden by that configuration: a denial can be cancelled by the assistant
itself. The goal is to prevent reads of `/config/secrets.yaml` and
`/config/.storage` — not to make them polite.

## Decision

Denials that must hold are expressed as `policies`:

```json
{ "action": "tool.use", "resource": "<action>:<resource>", "effect": "deny" }
```

They are evaluated after permissions, agent rules and saved approvals, and they
can only add a denial — never grant access. `permissions` remains in use for
convenience (`ask`) and readability.

`grep` is denied in that setup: its resource is the search pattern, not the
path, so a per-path rule is never consulted.

## Consequences

- A permissive project configuration does not reopen a denied path (verified
  across the 31 covered resources).
- The rules hold even if the agent writes into its own workspace.
- Policies filter an action and its declared resource: a path resolved through
  a symlink is not seen.
- Every new sensitive resource must be added explicitly; nothing is protected
  by default.
- A rule block that is not recognised as managed is duplicated at every start.

## Rejected alternatives

- **`permissions` alone**: overridable, therefore useless against the
  assistant.
- **`AGENTS.md`**: advisory; a model mistake or a prompt injection bypasses it.
- **A read-only `/config` mount**: protects integrity, not confidentiality.

## Rollback

Remove the managed `policies` block and restart. Rules not owned by the app are
preserved.
