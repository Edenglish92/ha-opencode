# ADR-0004 — No identity separation: residual risk accepted

- Status: accepted
- Date: 2026-11-16 · re-evaluated 2026-11-18
- Release: —
- Supersedes: — · Superseded by: —

## Context

The app runs OpenCode and its shell with the container's identity, which has
write access to `/share` and `/config`. Hardening (permissions, policies,
`deny_paths`) applies to the **agent's tools**: it stops the agent from reading a
file through `read`, `grep` or a command pattern.

It does not cover two paths:

1. **Process execution.** A binary shipped in the image can read a file, or
   return a stored secret, without going through the tools. Rules filter tool
   actions, not what a process does next.
2. **Project configuration loading.** Some files read at start (project
   configuration, includes) are read outside the tool path, and therefore
   outside the scope of the rules.

The real fix for the first point is identity separation: a non-root agent,
secrets in `600 root`, adjusted volume permissions. For the second, it is
disabling project configuration loading. Both touch the Dockerfile, `HOME`,
mounted volume permissions and the VS Code CLI.

## Decision

Neither is implemented in this version. The work is classified **optional**
since the re-evaluation of 2026-11-18.

The residual risk is accepted explicitly for the intended installation profile,
and documented as such: permissions are a guardrail, not a confidentiality
boundary.

## Scope of the acceptance

The acceptance only holds within this frame:

- **single-administrator** instance;
- **local network** access, plus an authenticated and rate-limited remote
  access;
- installation secrets **rotated recently**;
- sensitive paths denied by name (`deny_paths`), `rw` and `ro` profiles
  available, `ro` recommended when integrity matters.

Outside this frame — multiple accounts, a shared instance, wider public
exposure, new secrets readable from `/config` — the acceptance lapses and the
work must be reopened.

## Consequences

Positive:

- no risky rework of the Dockerfile, `HOME`, volume permissions and the VS Code
  CLI on a live instance;
- the app's actual behaviour is described honestly, which avoids resting a
  security decision on a false promise;
- the `ro` profile remains available for those who want integrity without
  waiting for containment.

Negative:

- an agent that runs commands can read whatever the container identity can
  read, including under `/config`;
- the app is not suitable for multi-user use or uncontrolled public exposure,
  and must not be presented as such;
- project configuration remains a residual vector until it is disabled.

## Rejected alternatives

- **Remove the agent's shell**: closes the vector, but removes most of the
  product (VS Code, scripts, `opencode run`).
- **A global `ask` on commands**: slows everything down without protecting, and
  breaks non-interactive clients. See the decision on `hardening_ask_shell`.
- **`ro` mount alone**: protects the integrity of `/config`, not its
  confidentiality; secrets remain readable.
- **Immediate identity separation**: correct in principle, but high regression
  risk on a live instance. Deferred, not abandoned.

## Conditions to reopen

Reopen this work if any of these changes: number of users, network exposure,
location of secrets, or a formal audit requirement. The expected output is an
ADR that supersedes this one.

## Rollback

Not applicable: no change is introduced. If containment is implemented later,
rollback means returning to the previous image and restoring the volume
permissions documented in `DOCS.md`.
