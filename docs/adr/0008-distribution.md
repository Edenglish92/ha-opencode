# ADR-0008 — Distribution through GHCR and a public repository

- Status: accepted
- Date: 2026-11-15
- Release: 0.8.2
- Supersedes: — · Superseded by: —

## Context

The app started as a local app built on the Pi: the Supervisor builds the image
from `/local_apps`, which is slow on aarch64 and unreproducible for anyone
else. Installing it elsewhere would mean cloning the repository and building it
by hand, on the right architecture, with the right base image.

## Decision

Publish the repository and the images:

- the repository is public, so it can be added as an app repository in Home
  Assistant;
- CI builds and pushes one image per architecture to GHCR, plus a multi-arch
  index referenced by `image:` in `config.yaml`;
- installation happens from the repository URL; updates arrive through the
  store, with the version in `config.yaml` and the CHANGELOG as the release
  notes;
- the local app is removed once the published app is installed.

## Consequences

- Installation is one click, without a build on the target machine.
- The image is reproducible and identical for every user; the release notes are
  the CHANGELOG section.
- Updates are pulled by the store: a published version reaches users quickly,
  which raises the cost of a bad release. CI verification and signed images are
  the mitigation, not a manual review.
- The repository and its history are public: no secret may ever be committed,
  and the app defaults must stay neutral (no personal domain, no tunnel name).

## Rejected alternatives

- **Local app only**: slow, unreproducible, no sharing.
- **A private repository**: not installable from the store without credentials.
- **Docker Hub**: another account and another registry for no benefit over
  GHCR, which is already tied to the repository and its CI identity.

## Rollback

Pin `image:` to a previous tag and rebuild the app, or reinstall the local app
from `/local_apps` while the cause is investigated.
