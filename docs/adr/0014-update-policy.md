# ADR-0014 — Pinned by default, updated on a schedule

- Status: accepted
- Date: 2026-11-15
- Release: 0.8.x
- Supersedes: — · Superseded by: —

Amendment (ADR-0074): the first apt block of the Dockerfile now exports
`DEBIAN_FRONTEND=noninteractive` and runs `apt-get -y upgrade` before installing
packages (`opencode_vscode/Dockerfile:19-31`; the second apt block exports the
same variable at `:37-43`), so base apt packages receive the security fixes
published in Debian bookworm / bookworm-security at build time. The attested
SPDX SBOM (`build.yml:188-194`) records the installed packages; the provenance
predicate (`build.yml:196-234`) records only the commit, version, architecture
and base digest, no apt package version. The monthly refresh bounds the drift.
The "follow the base; no `apt-get upgrade`" row and the matching rejected
alternative in this record are superseded on this point; the rest of this
record stands.

## Context

The app ships several moving parts: a Debian base, apt packages, the VS Code
CLI, the VS Code server, OpenCode itself, and the images built by CI. Each has
its own update cadence, and each is a chance for the app to change without a
commit. Reproducibility and freshness pull in opposite directions.

## Decision

| Component | Policy |
| --- | --- |
| Debian base | pinned by date (`bookworm-YYYY.MM.P`), monthly rebuild with a base pull |
| apt packages | follow the base; no `apt-get upgrade` in the Dockerfile |
| VS Code CLI | checked at start: `HEAD` on the download URL, commit extracted from the redirect, compared with a marker; replaced only when it changes |
| VS Code server | updates itself on connection |
| OpenCode | pinned by option (`opencode_version`, default a precise version); `latest` is opt-in and queries the GitHub API at start |
| CI images | scheduled rebuild, patch release once the images are in place |

## Consequences

- A given version always builds from the same base and the same OpenCode.
- No silent drift: an update requires a version bump and a CHANGELOG section.
- Security updates for the base arrive on the monthly rebuild, not the day they
  are published.
- `latest` is a moving target and is documented as such; it is a choice, not a
  default.
- The CLI check adds one network call at start; when it fails, the verified
  binary is kept.

## Rejected alternatives

- **Floating base image**: every rebuild produces a different app for the same
  version.
- **`apt-get upgrade` at build**: non-deterministic and defeats the pinned base.
- **Pin the VS Code server too**: it is designed to update itself; pinning it
  would require fighting the vendor's own updater.

## Rollback

Pin a different base date, or set `opencode_version` to an older release;
no code change.
