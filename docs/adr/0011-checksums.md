# ADR-0011 — SHA256 is mandatory, and fail-closed at install

- Status: accepted
- Date: 2026-11-17
- Release: 0.8.5 → 0.8.7
- Supersedes: — · Superseded by: —

## Context

The app downloads two binaries at start: the VS Code CLI and OpenCode. HTTPS
protects the transport, not the source: a compromised release, a mirror or a
DNS hijack still delivers a valid TLS session. Both vendors publish a digest —
the release asset digest on GitHub for OpenCode, the update API for the VS Code
CLI — so the archive can be checked before it is extracted.

Before 0.8.7 a missing checksum was accepted: the app installed whatever it had
downloaded.

## Decision

- The SHA256 of the archive is verified **before** extraction.
- On first install, a missing checksum or a mismatch with no verified binary
  already present stops the app.
- On update, a mismatch keeps the already-verified binary and logs a warning;
  the app does not stop.
- An archive is never extracted without a verified checksum.

## Consequences

- An unverified binary is never executed.
- Availability is traded for integrity: if the vendor metadata is unreachable
  on first start, a fresh install does not complete. The log states which host
  is unreachable.
- The guarantee is only as good as the vendor's published digest; it detects a
  corrupted or substituted archive, not a compromised vendor.
- Blocking on update as well would add no security and would create an outage
  on a metadata hiccup, hence the asymmetry.

## Rejected alternatives

- **No checksum**: silent trust in whatever the network returned.
- **Fail-closed everywhere, including updates**: no security gain, real
  availability cost.
- **Verify signatures on the binaries**: neither vendor publishes a signature
  the container can check.

## Rollback

Remove the verification step and rebuild. Not recommended: it is the only check
between the download and execution.
