# ADR-0037 — An empty `opencode_version` follows the image pin

- Status: accepted
- Date: 2026-12-12
- Release: 0.11.16
- Supersedes: ADR-0033 (the pin now lives in `OC_PIN`) · Superseded by: —

## Context

`opencode_version` is a stored option. The Supervisor writes the `config.yaml`
default into `options.json` and **keeps the stored value** across app updates.
Measured on 2026-12-09: the server only moved to 2.5.0 through a manual option
change, while the repository pin already read 2.4.5. The pin maintained by the
weekly workflow therefore never reached a running instance. An empty value was
not usable either: `run.sh` exits with an error when the version is empty
(`opencode_vscode/run.sh:232-235`).

## Decision

The default of `opencode_version` becomes `""` in both profiles. Empty means
follow `OC_PIN`, a single constant in `run.sh`; `x.y.z` is an explicit version;
`latest` is the highest stable `v2.x` release (ADR-0017). An explicit value
always wins. The pin no longer lives anywhere but `run.sh`: the CI refuses a
non-empty schema and a non-semver `OC_PIN`, and the refresh workflow moves
`OC_PIN`.

## Consequences

- An app update moves the version **in service**, instead of leaving a stored
  value frozen.
- An existing instance needs a one-time manual migration: empty the option once
  so it follows the pin.
- The pin is less visible to whoever reads `config.yaml`, compensated by two
  controls (`Lint` and `scripts/check-version-pin.sh`).
- An earlier image given an empty option would not start, so the code and the
  schema ship in the same release.

## Rejected alternatives

- **Migrate the stored values automatically.** The Supervisor cannot tell the
  default it wrote from an explicit choice; a stored version is
  indistinguishable from a deliberate pin.
- **Keep the pin in `config.yaml` and detect a "default" value.** The file does
  not carry that information: what is stored is the value, not its origin.
- **An automation that rewrites the option after each release.** It works around
  the problem instead of solving it: it needs the app running, and it hides the
  drift rather than removing it.

## Rollback

Put an explicit version back into the option, then restart. Do not downgrade the
image while the option is empty: an older image does not accept an empty value.
