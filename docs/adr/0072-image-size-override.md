# ADR-0072 — Pin `image-size` by npm override

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.8
- Supersedes: — · Superseded by: —

## Context

Dependabot fails its update job `npm_and_yarn in /opencode_vscode for
image-size` (`update_files`): `opencode_vscode/package.json:7` pins
`pptxgenjs@4.0.1`, whose dependency range is `"image-size": "^1.2.1"`
(`opencode_vscode/package-lock.json:126`). Every 1.x release is affected by
known advisories — GHSA-5p2g-fcmc-qvqq / GHSA-w3rx-r6r6-pgpr fixed in 2.0.3,
CVE-2026-150225 / CVE-2026-150226 fixed in 2.1.0, with no 1.x fix — so
Dependabot tries to move to 2.x, but the caret range in `pptxgenjs@4.0.1`
forbids it and the update fails.

Public upstream reports (consulted on 2026-12-20; **external evidence**, the
`pptxgenjs` package is not in this repository):
<https://github.com/gitbrent/PptxGenJS/issues/1474>,
<https://github.com/gitbrent/PptxGenJS/pull/1473> and
<https://github.com/gitbrent/PptxGenJS/pull/1529> state that
`pptxgenjs@4.0.1` declares `image-size` but does not import or require it in
any shipped file that is loaded.

Local verification on 2026-12-20 (`npm pack pptxgenjs@4.0.1`, extracted 10
files under `package/`): the only occurrences of `image-size` are
`package.json:34` (`"image-size": false` in the `browser` map) and
`package.json:43` (`"image-size": "^1.2.1"` in `dependencies`). In
`dist/pptxgen.cjs.js`, `dist/pptxgen.es.js`, `dist/pptxgen.bundle.js` and
`dist/pptxgen.min.js`, the unique require/import specifiers are `jszip`
(`pptxgen.cjs.js:4`, `pptxgen.es.js:2`) and `sizeof`
(`pptxgen.cjs.js:5020`, `pptxgen.es.js:5018`); there is no
`require('image-size')`, `from 'image-size'` or dynamic import of it.
`npm view image-size version` returned `2.4.0` (latest stable, ≥ 2.1.0) with
`engines: { node: ">=22" }` and no dependencies.

The Dependabot failure, advisory/CVE facts and npm/local measurements of
2026-12-20 are **external or local observations**, not verifiable from this
repository; the repository records only the override, the lock and the check.

## Decision

- Add an exact npm override in `opencode_vscode/package.json:9-11`:
  `"overrides": { "image-size": "2.4.0" }` (no caret or tilde).
- Regenerate `opencode_vscode/package-lock.json` with
  `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` in a
  temporary copy of `package.json`; the lock keeps `lockfileVersion: 3`, pins
  `node_modules/image-size` to `2.4.0` with `resolved` and `integrity`
  (`opencode_vscode/package-lock.json:34-44`), and no `node_modules/queue`
  entry remains. `npm ci --ignore-scripts --dry-run` succeeds (20 packages,
  `image-size 2.4.0`). The lock moves from 7686 to 7290 bytes (-396).
- `scripts/check-pins.sh` enforces the override offline: `overrides["image-size"]`
  must be present and exact `x.y.z` (`scripts/check-pins.sh:115-122`), at least
  one lock entry must match `node_modules/image-size` or
  `*/node_modules/image-size` (`scripts/check-pins.sh:123-131`), and every such
  entry must carry exactly that version (`scripts/check-pins.sh:132-142`); the
  header documents the check (`scripts/check-pins.sh:2,8-12`).
- A PPTX smoke test in a temporary directory installed `pptxgenjs@4.0.1` with
  the override `image-size@2.4.0`, created a slide with text and a base64 PNG
  image, and wrote a 45549-byte `.pptx` without error. The Docker build
  verification also writes a slide with text and a base64 PNG image before
  `/tmp/check-pptxgenjs.pptx` (`opencode_vscode/Dockerfile:112-128`, image line
  `:121`), so a future `pptxgenjs` routing images through `image-size` would be
  exercised at build time.

## Consequences

- The Dependabot alert and its failing `update_files` run disappear; the
  installed tree no longer carries vulnerable `image-size` 1.x or its `queue`
  dependency.
- `pptxgenjs@4.0.1` still declares `"image-size": "^1.2.1"`
  (`opencode_vscode/package-lock.json:123-127`) but does not load it in the
  published files; the dependency is installed (`image-size 2.4.0`) and unused.
- `image-size@2.4.0` requires Node ≥ 22 (`opencode_vscode/package-lock.json:42-44`);
  the image ships `ARG NODE_VERSION=22.24.0`, which satisfies it
  (`opencode_vscode/Dockerfile:78`).
- The monthly refresh copies `package.json` into its temporary directory,
  updates only `playwright` and `pptxgenjs` and regenerates the lock with
  `npm install --package-lock-only` (`.github/workflows/maintenance.yml:289-301`);
  the `overrides` block is preserved, so the regenerated lock keeps
  `image-size 2.4.0`. The override itself is never bumped automatically: a new
  advisory against 2.4.0 would reopen an alert and require a human override
  update.
- If `pptxgenjs` later stops depending on `image-size`, the regenerated lock
  will have no `node_modules/image-size` entry and `scripts/check-pins.sh` will
  fail with the explicit "aucune entree node_modules/image-size … retirer
  l'override" message (`scripts/check-pins.sh:129-131`) until a human removes
  the override and updates this record.
- The local smoke test and the package grep show no runtime use of
  `image-size` in this `pptxgenjs` release; if a future `pptxgenjs` starts
  importing it, the 2.x API could differ and that future update must be tested.

## Rejected alternatives

- **Leave `image-size` at 1.2.1** — every 1.x release is vulnerable and the
  Dependabot job stays red.
- **Remove `pptxgenjs`** — it is the PPTX/ODP generation dependency; removing
  it breaks that feature to silence a dependency that is not loaded.
- **Fork or patch `pptxgenjs@4.0.1`** — maintaining a fork for a dependency it
  does not import is heavier than an exact override; the override keeps the
  upstream package and lock integrity.
- **Override to 2.1.0 instead of the latest stable** — 2.4.0 is the current
  stable (`npm view image-size version`, 2026-12-20), already satisfies the
  image's Node ≥ 22, and picks up later fixes without another pin.

## Rollback

Remove the `overrides` block from `opencode_vscode/package.json`, regenerate
the lock (or restore the previous `package-lock.json`), and remove the override
check from `scripts/check-pins.sh` plus this record and its index row. The tree
returns to `image-size@1.2.1` with its `queue` dependency and the Dependabot
failure returns.
