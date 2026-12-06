# ADR-0002 — Deny sensitive paths that live outside the main secrets file

- Status: accepted
- Date: 2026-11-16
- Release: 0.8.6
- Supersedes: — · Superseded by: ADR-0030 (shell matching clause)

## Context

A `deny` on `/config/secrets.yaml` only protects that file. In a real
installation the same secrets sleep elsewhere: the MQTT account of a Zigbee app
in its own `secret.yaml`, the WiFi credentials and API key of ESPHome in
`esphome/secrets.yaml`, a copy of the network key in a coordinator backup.
Denying one file while another, readable file holds the same value protects
nothing.

Moving everything into `secrets.yaml` is not always possible: apps that generate
their own configuration re-inject their options at every start, and a value
edited by hand can disappear.

## Decision

An option, `hardening_deny_paths`, takes a list of absolute paths. For each one,
the app writes:

- a read and write `deny` in `permissions`;
- the matching `policies`, non-overridable;
- a shell pattern on the literal path.

The app keeps the list of paths it applied (`.ha-opencode-extra-paths.json`,
mode `600`, under `/data`). Removing a path from the option removes its rules on
the next start: otherwise they would stay active, invisible, and the agent would
be denied a file you believe you released.

## Consequences

- Secrets outside `secrets.yaml` are covered without touching the files.
- The list is reversible and does not accumulate across starts.
- It is a blacklist: a secret in a new file is not covered until it is added.
- The shell rules remain substring filters; a glob or a variable evades them.
- A process executed by the agent is not filtered by these rules (see
  ADR-0004).

## Rejected alternatives

- **Move everything into `secrets.yaml`**: impossible when the app rewrites its
  configuration from its own options.
- **A global `deny` on `/config`**: kills the product, the agent must read the
  configuration to work.
- **Move the files outside `/config`**: moves the problem, does not solve it.

## Rollback

Clear the option and restart; the base denials (`secrets.yaml`, `.storage`)
remain in place.
