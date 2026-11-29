# ADR-0003 — Refuse project configurations, relative and absolute forms

- Status: accepted
- Date: 2026-11-16
- Release: 0.8.7 → 0.9.1
- Supersedes: — · Superseded by: —

## Context

A project configuration is not just a set of rules. Its variables accept
`{file:…}`, which the loader resolves outside every tool and can inject into an
agent's system prompt; the `.opencode/` directory holds the project skills,
whose text is injected into the context. Neither read goes through a tool, so no
permission sees them.

First attempt: deny `opencode.json`, `opencode.jsonc` and `.opencode/**` as
absolute paths. Ineffective from the workspace, where the agent writes relative
paths: the rule never fired.

## Decision

Deny read and write on `opencode.json`, `opencode.jsonc` and `.opencode/**`, in
**both forms**, relative and absolute, as managed rules.

## Consequences

- The agent can no longer write the input that would be loaded outside the
  tools.
- A project configuration cannot widen the agent's rights.
- Workspace skills still load: the runtime reads the files directly, the rules
  only cover the tools (verified).
- A configuration written by the user is still loaded: the rule closes the
  agent's path, not the runtime's.
- A rule that exists in only one form is decorative; every new path rule must be
  written twice.

## Rejected alternatives

- **`OPENCODE_DISABLE_PROJECT_CONFIG`**: disables project configuration
  loading, but its effect on skills has not been measured. Deferred, see
  ADR-0004.
- **Deny writes only**: the file can still arrive through a clone or through the
  user.

## Rollback

Remove the managed rules and restart; other rules are preserved.
