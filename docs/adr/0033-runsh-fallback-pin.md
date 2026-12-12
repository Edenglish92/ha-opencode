# ADR-0033 — The `run.sh` fallback follows the pin, enforced by Lint

- Status: superseded
- Date: 2026-12-09
- Release: 0.11.13
- Supersedes: — · Superseded by: ADR-0037 (the pin now lives in `OC_PIN`)

## Context

`run.sh` reads `opencode_version` from `options.json`, with a fallback used when
the key is absent (`OC_VERSION_OPT`, `opencode_vscode/run.sh:10`). That fallback
was maintained by hand, separately from the pinned default in `config.yaml`. On
2026-12-09 it still read 2.4.4 while the pin was 2.4.5: an installation whose
`options.json` lacked the key therefore downloaded a server older than the app
ships, and nothing reported it. The discrepancy was found by reading the two
files, not by a check.

ADR-0018 introduced the weekly refresh of the pinned default. This record
extends it to the fallback: the two values are one decision, not two.
ADR-0018 remains the record of the weekly refresh.

## Decision

The `run.sh` fallback equals the pinned default in both `config.yaml` files.

- The weekly workflow (`.github/workflows/opencode-refresh.yml`) rewrites the
  fallback when it moves the pin (`:157-163`), and refuses to start when the
  fallback and the pin already disagree (`:62-66`).
- The `Lint` job fails when the two apps and the fallback diverge: the step
  "Pin and run.sh fallback agree" (`.github/workflows/lint.yml:93`) sits inside
  the existing `versions` job, so no required check is renamed.
- `DOCS.md` (`:66`, `:455`) and `README.md` (`:105`) no longer state a literal
  default: they point at the pin in `config.yaml`, because a version written by
  hand drifts from the one the app runs.

## Consequences

- An `options.json` without the key installs the version the app ships, and a
  missing key can no longer silently select an older server.
- Moving the pin is three coupled values — both `config.yaml` files and the
  `run.sh` fallback — and the weekly workflow writes all three; `Lint` proves
  they agree.
- A hand move of the pin must move the fallback in the same commit, or `Lint`
  fails; the failure names the three values.
- The documentation cannot claim a version the app does not ship.

## Rejected alternatives

- **Keep the literal default in the documentation and have the bot maintain
  it.** The bot would have to rewrite prose, the drift would stay silent until a
  reader noticed, and `docs-checker` would have to parse a sentence to detect
  it. A pointer at the pin cannot drift.
- **Fallback to `latest`.** Resolved only at start, unrecorded, and it defeats
  the pin (ADR-0014, ADR-0017); an installation without the key would run a
  different binary than the one the `CHANGELOG` describes.
- **Leave the drift and rely on review.** It is how the 2.4.4 / 2.4.5 gap
  survived: nothing read the two values together, and no one did.

## Rollback

Revert the commit that introduced the check: remove the `Lint` step, restore the
previous fallback, and drop the workflow's fallback rewrite and its refusal. The
pin itself is unaffected. This record becomes `superseded` by the one that
states the withdrawal.
