# ADR-0017 — `latest` means the highest stable v2 release

- Status: accepted
- Date: 2026-12-03
- Release: 0.9.11
- Supersedes: — · Superseded by: —

## Context

ADR-0014 keeps OpenCode pinned by default and makes `latest` an explicit,
documented choice. `run.sh` resolved that choice with
`GET /releases/latest` and read `tag_name`.

Measured on 2026-12-03, the repository publishes two lines: V1 up to `v1.19.6`
(2026-11-17) and V2 up to `v2.4.4` (2026-12-03). The `latest` marker still sits
on the V1 release: `/releases/latest` answers `v1.19.6`, while no 2.x release
carries it. An installation set to `latest` would therefore have downloaded
**1.19.6** and replaced the 2.3.0 binary — a silent downgrade of two major
versions. The checksum would not have caught it: the V1 asset is published with
a valid digest, so the fail-closed verification of ADR-0011 would have accepted
the wrong binary.

The mistake is invisible from the app's side: nothing in the version number says
which line a release belongs to, and the GitHub flag is a marketing choice, not
a contract.

## Decision

`latest` resolves to the **highest stable `v2.x` tag** of
`GET /releases?per_page=100`, drafts and prereleases excluded, sorted by semver.
The chosen release object is kept in memory and reused for the asset digest, so
the version and its checksum always describe the same release. The pinned
default stays the normal path; `latest` remains opt-in (ADR-0014).

## Consequences

- `latest` can no longer cross to the V1 line, whatever GitHub marks as latest.
- One release-list call replaces the `/releases/latest` call; the digest lookup
  no longer needs a second request when `latest` is used.
- Sorting is numeric per component, so `2.10.0` sorts above `2.9.9`; a tag with
  a non-numeric component is ignored by the filter and never selected.
- The choice is deliberate: the app ships the V2 server and the V2 web client,
  so a V1 binary is not a smaller version of the same thing, it is another
  product.
- A future V3 line would not be picked up by `latest`; it needs a new record,
  like this one.

## Rejected alternatives

- **Mark a 2.x release as "latest" on GitHub.** It repairs today's symptom and
  leaves the logic dependent on a flag anyone can move; the V1 line would still
  exist and the next mistake would look identical.
- **Keep `/releases/latest` and reject anything below 2.0.** The rule would live
  in the installer as a version floor, not as a resolution rule, and would need
  a manual bump at each major.
- **Follow the npm dist-tag.** The installer downloads GitHub release assets and
  verifies their digests; adding a second registry adds a second source of
  truth for the same binary.
- **Drop `latest` entirely.** It is documented and used for testing; the option
  is cheap to keep once it resolves correctly.

## Rollback

Restore the `/releases/latest` call in `run.sh` and remove the release-list
filter. That reinstates the downgrade path; prefer pinning explicitly instead.
