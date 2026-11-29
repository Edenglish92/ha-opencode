# ADR-0012 — Provenance: keyless signatures, SBOM and attestations

- Status: accepted
- Date: 2026-11-18
- Release: 0.9.7
- Supersedes: — · Superseded by: —

## Context

The images are public and pulled by other people's home servers. A tag is not
an identity: it can be moved, rebuilt or overwritten. Nothing linked a running
image to the commit that produced it, and nothing described what was inside it.
The earlier review flagged the absence of provenance as a real gap, not a
nicety: `cosign: "false"` meant no cryptographic link at all.

## Decision

- Every image (each architecture **and** the multi-arch index) is signed with
  **cosign keyless**, tied to the identity of the `build.yml` workflow and the
  commit that built it.
- The base image reference and digest are recorded as OCI labels
  (`org.opencontainers.image.base.name` / `.digest`).
- Each architecture carries two signed attestations: an **SPDX SBOM** and a
  **provenance** predicate (repository, commit, workflow, base image).
- CI verifies signatures and attestations **before** creating the release.

## Consequences

- Anyone can check that an image comes from this repository and this workflow,
  and inspect its contents without pulling it.
- No signing key to store or rotate: the identity comes from GitHub OIDC.
- The Supervisor does not verify any of this at install time: it is a guarantee
  for the user and for CI, not an automatic control.
- Keyless signing depends on GitHub OIDC and Sigstore being reachable at build
  time; an outage blocks a release rather than producing an unsigned one.
- A signature proves origin and integrity, not that the code is safe.

## Rejected alternatives

- **No signature**: no link between image and source, and no way to detect a
  substituted tag.
- **A long-lived signing key**: one more secret to store, rotate and leak.
- **Docker Content Trust**: registry-specific and not available on GHCR.
- **Signature without SBOM**: proves origin, says nothing about contents.

## Rollback

Stop publishing and verifying signatures; existing signed tags remain valid. Not
recommended: it removes the only cryptographic link between image and source.
