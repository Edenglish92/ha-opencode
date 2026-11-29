# ADR-0007 — Multi-architecture: aarch64 and amd64

- Status: accepted
- Date: 2026-11-15
- Release: 0.8.2
- Supersedes: — · Superseded by: —

## Context

The app is developed and runs on a Raspberry Pi 4, so aarch64. Publishing it to
other installations only makes sense if it also runs on x86_64. The first
version hardcoded the arm64 asset names in `run.sh`, which made amd64
impossible without editing the code.

The local build on the Pi covers aarch64 only. Nothing in the development loop
exercises amd64.

## Decision

- `config.yaml`: `arch: [aarch64, amd64]`.
- `build.yaml`: one base image per architecture (`aarch64-base-debian`,
  `amd64-base-debian`), pinned by date.
- `run.sh`: detect `uname -m` and select the matching assets — `cli-alpine-arm64`
  / `cli-alpine-x64` for the VS Code CLI, `opencode-linux-arm64` /
  `opencode-linux-x64` for OpenCode.
- CI: build matrix over both architectures, plus a check that both `config.yaml`
  versions match.

## Consequences

- The app installs on x86 Home Assistant installations, the majority of users.
- A single code path, no per-architecture branch.
- amd64 is validated by the CI build only, never by a boot test; a runtime
  difference specific to x86 would be found by users, not by CI.
- Every new downloaded binary must be architecture-aware, and a mismatch fails
  at start rather than silently.

## Rejected alternatives

- **aarch64 only**: excludes most installations for no benefit.
- **One branch per architecture**: guaranteed drift.
- **Emulation on the Pi to test amd64**: slow, and proves nothing about
  behaviour on real hardware.

## Rollback

Set `arch: [aarch64]`, remove the amd64 base from `build.yaml` and rebuild.
