# ADR-0070 — Component update policy for the three apps

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.7
- Supersedes: — · Superseded by: —

## Context

The three apps (`opencode_vscode`, `opencode_vscode_ro`,
`opencode_vscode_famille`) share one image and one version, but their moving
parts were refreshed by different, largely manual paths. ADR-0014 described a
Debian base "pinned by date (`bookworm-YYYY.MM.P`)"; the build workflow
actually passed the floating tag `:bookworm` to `build-image`, and resolved its
digest only for the labels. ADR-0046 stated that the pinned Node and Playwright
versions were updated by hand in the Dockerfile; Playwright and PptxGenJS were
carried as Dockerfile `ARG`s installed by `npm install`, without a lockfile.
The monthly refresh (ADR-0016) bumped the version and rebuilt the image, but
did not move those pins, and nothing scanned the published images for known
vulnerabilities.

The result: a security fix in Node, ShellCheck, Playwright or a base package
waited for a human to notice, and two rebuilds of the same version could
silently differ because the base tag floated and the npm install resolved
ranges.

## Decision

### One image, one monthly cadence

The three apps keep one image and the same version. A single monthly workflow,
`Monthly refresh` (`.github/workflows/maintenance.yml`, cron `0 4 1 * *`,
line 6), carries every scheduled move in one pull request:

- **base**: the Debian bookworm base tag is resolved to its digest at build
  (`.github/workflows/build.yml:125-139`), passed to `build-image` as
  `ref@digest` (`build.yml:165`,
  `BUILD_FROM=${{ steps.base.outputs.ref }}@${{ steps.base.outputs.digest }}`,
  so `ghcr.io/home-assistant/<arch>-base-debian:bookworm@sha256:...`), and the
  same resolved reference and digest are written into the labels and
  provenance. The `home-assistant/builder` action performs the build; nothing
  independently inspects the built image's base layer (recorded limitation);
- **apt packages**: reinstalled from that base by the existing
  `apt-get update && apt-get install` blocks (`opencode_vscode/Dockerfile:19-31` and `:37-43`);
- **library pins**: refreshed before the bump in the `Refresh library pins`
  step (`maintenance.yml:32-343`): Node within its current major only (the
  major is read from `ARG NODE_VERSION`, `maintenance.yml:52-119`), ShellCheck
  (latest stable release tag and its two asset digests, `maintenance.yml:121-238`),
  Playwright and PptxGenJS (latest stable versions from the npm registry,
  `maintenance.yml:240-332`). A failed fetch or invalid value emits a warning
  and leaves that pin unchanged (`maintenance.yml:44-50` helpers and each
  refresh function's early returns); the monthly bump does not fail for it. A
  Node major jump stays a human decision;
- **version and notes**: the patch version is bumped in the four places and the
  `CHANGELOG` section cites `ADR: 0016, 0070` (`maintenance.yml:415`), with one
  extra line listing the pins that moved when any did;
- **review chain**: the pull request, pending-Lint approval, merge and Lint
  dispatch remain those of ADR-0016; the changed files are added to the commit
  (`maintenance.yml:447-451`, including `Dockerfile`, `package.json`,
  `package-lock.json` and `.github/workflows/lint.yml`).

### npm dependencies behind a lockfile

Playwright and PptxGenJS are pinned exactly in
`opencode_vscode/package.json` and installed from
`opencode_vscode/package-lock.json` by `npm ci`
(`opencode_vscode/Dockerfile:107` for the `COPY`, `:122` for `npm ci`). The Dockerfile no longer carries
`PLAYWRIGHT_VERSION`/`PPTXGENJS_VERSION` arguments or an `npm install` on
version variables. Chromium installation, the `/node_modules` symlink and the
build verification are unchanged. `scripts/check-pins.sh`, called from the
`versions` job of `Lint` (`.github/workflows/lint.yml:162-163`), checks
offline that the two files exist, that `package.json` carries exact versions
without `^`/`~`, that the lockfile is `lockfileVersion` 3 with `resolved` and
`integrity` and closed dependencies, that the lockfile agrees with
`package.json`, and that the ShellCheck tag in the Dockerfile equals the three
`version:` entries of `Lint`.

### Unchanged update paths

- **OpenCode**: the pinned default is still moved weekly by pull request
  (ADR-0018); no weekly change here.
- **VS Code CLI and server**: unchanged from ADR-0014 (CLI checked at start,
  server auto-updates).
- **GitHub Actions**: still pinned by full commit SHA, with monthly Dependabot
  updates (`.github/dependabot.yml`).
- **OpenCode extension**: installed only when absent
  (`opencode_vscode/run.sh:251-255`); no version tracking is added.
- **`opencode_assist` component**: lives outside the image and is redeployed by
  hand after the app wave (its version is still bumped with the app's four
  places by the monthly workflow).

### Weekly vulnerability scan

`.github/workflows/vuln-scan.yml` runs every Thursday at `41 5 * * 4`
(`vuln-scan.yml:18`) and on `workflow_dispatch`, with `contents: read`. It
installs a pinned Trivy (`v0.77.0`, archive SHA256 verified by `sha256sum -c`,
`vuln-scan.yml:29-30,51-61`) and scans the two published architecture images
`ghcr.io/edenglish92/amd64-opencode-vscode-tunnel:<version>` and
`ghcr.io/edenglish92/aarch64-opencode-vscode-tunnel:<version>`
(`vuln-scan.yml:105-143`) with `--image-src remote --ignore-unfixed --severity
HIGH,CRITICAL --exit-code 2 --no-progress`. Exit code 2 reports fixable HIGH or
CRITICAL vulnerabilities; any other non-zero code is reported as a scan error;
both make the job red, and nothing is fixed automatically. An image whose
version tag is not published yet (window between merge and build) emits a
warning and is skipped; if no image can be scanned at all, the job fails with an
explicit error. The response to an advisory is a manual dispatch of
`Monthly refresh`, then the installation wave below.

### Installation wave

App updates stay manual (no auto-update). Before any wave a full manual backup
is taken (workspace `PLAN-ADDON.md` §2.36). Order: `opencode_vscode_ro` and
`opencode_vscode_famille` first, `opencode_vscode` last; `scripts/etat.sh` is
run after to read the installed version and consistency.

### Relation to earlier records

This record **amends ADR-0014** on the base image: the "pinned by date" entry
was never implemented; the rule now is the digest resolved at build and recorded
as `ref@digest`. It **extends ADR-0016** (the monthly refresh also moves the
library pins and cites both records) and leaves **ADR-0018** unchanged.

## Consequences

- The workflow resolves the base digest, passes `ref@digest` as `BUILD_FROM`
  and writes the same reference in the OCI labels and provenance; the
  `home-assistant/builder` action executes the build. Nothing independently
  inspects the base layer of the built image afterwards (recorded limitation):
  the labels and provenance state what was requested, and the build job is the
  only guarantee it was used. Every npm package comes from the lockfile with
  integrity checks. Rebuilding a version at a later date still re-resolves the
  floating `:bookworm` tag, so the published digest, not the version number
  alone, identifies the exact base; the monthly cadence bounds that drift.
- Pins move without a human remembering them, but still through a reviewed
  pull request and a dated release whose `CHANGELOG` names the moved versions.
- A failed pin fetch leaves the previous pin and warns; the month still ships
  with the previous pins rather than breaking.
- A CVE with a fix gets a detectable signal weekly in Actions, but nothing is
  patched or released automatically: a human dispatches the monthly refresh and
  installs the wave.
- Cost: a heavier monthly workflow, one more CI check, one weekly scan job, and
  a scan that depends on GHCR images being public (they are public today; a
  private package would need registry credentials and `packages: read`).
- The GitHub scheduler is best effort (Q-16 of the workspace memory): the
  monthly refresh and the weekly scan can be late or skipped; `workflow_dispatch`
  is the fallback.
- OpenCode's V2 extension has no version tracking, and the `opencode_assist`
  component stays a manual redeploy; both are accepted limits.

## Rejected alternatives

- **Keep the floating `:bookworm` tag** — the build recorded a digest it did
  not build from; two builds of one version could differ silently.
- **Pin the base by date** — never implemented and not maintained as a contract
  by the base image; resolving the digest at build makes the actual bytes
  explicit without inventing a tag scheme.
- **Refresh Node across majors automatically** — a Node major can change the
  runtime for the Playwright wrapper and the portal; it remains a human
  decision.
- **Keep `npm install "pkg@version"` with Dockerfile `ARG`s** — no lockfile, no
  integrity for transitive dependencies, and the version lived in a comment
  rather than a checked file.
- **Auto-fix or auto-release on a vulnerability** — it would bypass the review
  chain and the dated release; the scan only reports.
- **Let the weekly scan block releases as a required check** — a red scan would
  stop all releases including an unrelated fix; the weekly signal plus a manual
  dispatch is the chosen response.

## Amendment (ADR-0071)

- The limit "the GitHub scheduler is best effort (Q-16 …): `workflow_dispatch`
  is the fallback" is now covered by an automated fallback: two OpenCode
  `shell` automations (`github-mensuel`, `github-scan`) run
  `/etc/github-fallback.sh monthly|weekly`, which reads `actions/runs` through
  `/etc/github-api.sh` and dispatches `maintenance.yml` or `vuln-scan.yml`
  through the dedicated `/etc/github-dispatch.sh` wrapper only when the window
  has no run (ADR-0071, `PLAN-ADDON.md` §2.53); `workflow_dispatch` stays the
  manual path.
- An urgent `workflow_dispatch` of `Monthly refresh` after the month has already
  been refreshed passes `force=true` (`maintenance.yml:13-18`, guard
  `maintenance.yml:449-475`); without it the monthly idempotence guard skips
  the bump, and a failed history read fails closed.

## Amendment (ADR-0074)

- Both apt blocks now export `DEBIAN_FRONTEND=noninteractive` at the top of
  their `RUN` (`opencode_vscode/Dockerfile:19-31,37-43`), and the first runs
  `apt-get -y upgrade` before installing packages, amending ADR-0014: base apt
  packages receive the security fixes available in Debian bookworm at build
  time. The attested SPDX SBOM (`build.yml:188-194`) records the installed
  packages; the provenance predicate (`build.yml:196-234`) records only the
  commit, version, architecture, base reference and base digest, no apt package
  version. The monthly refresh bounds the drift.
- Playwright and PptxGenJS are still installed by `npm ci` at build, then
  `npm`/`npx` are removed from the runtime image
  (`opencode_vscode/Dockerfile:109-145`, removal at `:140`); no runtime
  component calls npm.
- `vuln-scan.yml` passes `--ignorefile ./.trivyignore.yaml`
  (`.github/workflows/vuln-scan.yml:125`), restricting exemptions to the 28
  tempio Go findings of the Home Assistant base image until 2027-03-31; every
  other finding stays blocking.

## Rollback

Revert `build.yml`, `maintenance.yml`, `lint.yml`, `vuln-scan.yml`,
`opencode_vscode/Dockerfile`, `opencode_vscode/package.json`,
`opencode_vscode/package-lock.json` and `scripts/check-pins.sh`, remove this
record and its index row, restore the four version fields and the `CHANGELOG`
section. Per component, disabling the schedule (or deleting `vuln-scan.yml`)
stops the scan while keeping the pins; restoring `:bookworm` alone as the build
argument returns to the previous floating base.
