# ADR-0005 — `hardening_ask_shell` stays disabled by default

- Status: accepted
- Date: 2026-11-17
- Release: —
- Supersedes: — · Superseded by: ADR-0030 (shell matching clause)

## Context

The shell rules are substring filters: a glob, a variable or a wrapper evades
them (ADR-0002). The only broad control over commands is therefore `ask`: a
confirmation prompt before every shell command. Making it the default looks
like the obvious hardening step.

It is not, for three reasons. A prompt needs someone to answer: non-interactive
clients (`opencode run`, scripts, automations) block or fail. The `assist`
agent is already denied the shell entirely, so it is unaffected either way.
And a prompt that fires on every command trains the operator to approve without
reading, which is worse than no prompt at all.

## Decision

`hardening_ask_shell` defaults to `false`. The option remains available, so a
sensitive session can enable it. A narrower variant — `ask` limited to the
`build` agent — remains possible to evaluate separately.

## Consequences

- Automation and scripted use keep working out of the box.
- No approval fatigue on routine commands.
- Accidental destructive commands are not intercepted by default; the shell
  rules catch only the simple forms.
- Confidentiality is not improved by enabling the option: a prompt controls
  execution, not what a process can read once it runs (ADR-0004).

## Rejected alternatives

- **Default to `true`**: breaks non-interactive clients and trains the operator
  to approve blindly.
- **Deny a list of destructive commands**: an endless list, trivially evaded by
  the same techniques that evade the shell filters.
- **Remove the shell**: closes the vector but removes most of the product.

## Rollback

Enable the option and restart; disable it again to return to the default.
