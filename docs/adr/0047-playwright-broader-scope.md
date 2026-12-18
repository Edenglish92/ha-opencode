# ADR-0047 — A broader scope for the `playwright` agent: local visual captures

- Status: accepted
- Date: 2026-12-18
- Release: 0.11.27
- Supersedes: — · Superseded by: —

## Context

ADR-0046 gave the `playwright` subagent a single bounded wrapper for the
`cyber-2026-12` deck. That scope is too narrow: verifying a dashboard exported
as HTML, an SVG diagram, a local image, a PDF report or a PowerPoint/ODP deck
still requires either `coder` (which carries a free `shell` allow) or a manual
capture outside the agent. The wrapper's one fixed script and three options
left no bounded path for those local files.

The image already carries Node 22.24.0, Playwright 1.66.0 and Chromium under
`/opt/ms-playwright` (ADR-0046). A local capture needs no network: the files
are in `/share/opencode`, the outputs stay in the workspace, and `--out` is
refused as before.

## Decision

### Wrapper interface (`opencode_vscode/playwright-capture.sh`)

The wrapper keeps its guard (`#!/bin/bash -p`, pinned `PATH`, inherited
environment dropped, `HOME=/data/home`, `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`,
`WORKSPACE=/share/opencode`) and gains subcommands:

- `deck [--only <liste>] [--no-mobile] [--reduced-motion]` — historical
  behaviour, still `shoot.mjs`. It stays the default when no subcommand is
  given, and when the first argument starts with `-` (retro-compatible;
  explicit `deck` is accepted).
- `page <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]` — Chromium
  rendering of a local `.html`, `.htm`, `.svg`, `.png`, `.jpg`, `.jpeg` or
  `.webp`. Default viewport `1280x800`, each side bounded 200–4096; `--wait-ms`
  bounded 0–15000; optional `--full-page`. Requests are routed on the browser
  **context**: `data:`, `blob:` and `about:blank` are allowed; a `file:` URL is
  allowed only when its resolved real path stays under the workspace root
  passed as `--root` and outside `.git`; every other scheme is aborted. This
  covers popups and new pages (`context.route`), and WebSockets are closed via
  `context.routeWebSocket` (Playwright 1.66). No URL, no network.
- `pdf <fichier> [--pages <spec>] [--dpi <n>]` — PDF only, pages converted to
  PNG by Poppler `pdftoppm` after a `pdfinfo` page-count check. `--pages` is
  1-based (`1`, `1-3`, `2,4-5`), at most 20 pages; default all pages up to 20
  (a longer document renders its first 20 with a note on stderr); `--dpi`
  bounded 72–300, default 110.
- `office <fichier> [--pages <spec>] [--dpi <n>]` — `.pptx`/`.odp` only,
  LibreOffice headless (`soffice --headless --norestore ...` with an isolated
  `-env:UserInstallation=file:///tmp/...` profile in its own temporary
  directory), converted to PDF then through the same Poppler path. Same page
  and DPI bounds. `--pages` duplicates (`2,2`, `1-3,2`) are refused.
- `-h`/`--help` global lists the commands; each subcommand has its own
  `--help`. The wrapper renders the help itself, so it no longer forwards
  `-h` to `shoot.mjs` (whose usage advertises `--deck`/`--out`, refused here).

Validation happens in the wrapper before Node is called:

- the path is resolved with `realpath -e`, must be a regular file strictly
  under `$WORKSPACE` (a symlink leaving the workspace is refused), never a
  `.git` file or directory, and its extension must match the subcommand;
  relative paths are resolved from `$WORKSPACE`;
- options are validated individually (regex and bounds), unknown options,
  duplicates, metacharacters and the forbidden `--deck`/`--out` are refused;
- `page`, `pdf` and `office` write to `$WORKSPACE/captures/` (created if
  missing; a symlinked `captures/` or one resolving outside the workspace is
  refused, and the canonical path is checked). `deck` keeps its historical
  output `presentations/cyber-2026-12/shots/`. Neither touches `/config`; no
  `--out` exists; the wrapper passes the canonical workspace as `--root` to the
  script. Output names carry an 8-hex discriminator derived from the source's
  real path (`<base>-<hash>-...png`) so two same-named files in different
  folders do not overwrite each other; the created PNG paths are printed on
  stdout, one per line;
- Node, `/opt/ms-playwright` (for `deck`/`page`), `pdftoppm`/`pdfinfo` (for
  `pdf`/`office`) and `soffice` (for `office`) are checked, with an explicit
  French error (`[playwright-capture] erreur: ...`); nothing is installed.

### Renderer (`opencode_vscode/playwright-capture.mjs`)

A new ESM script copied to `/etc/playwright-capture.mjs`:

- `page`: requires `--root` (the canonical workspace) and confines the input
  file and every request as described above; imports `playwright` (resolved
  from `/node_modules`), launches Chromium headless with `--no-sandbox
  --disable-dev-shm-usage` when running as root (same detection as `shoot.mjs`),
  installs the context router before opening the page, waits for `load`,
  `document.fonts.ready` when available and `--wait-ms`, then takes a PNG
  screenshot; it closes the browser in a `finally` and returns code 1 with a
  clear message on unreadable file or timeout.
- `pdf`: `pdfinfo` for the page count, then one `pdftoppm -r <dpi> -png -f p -l p
  -singlefile` invocation per selected page; arguments go through `spawnSync`
  as an argv array, never a shell, so spaces and accents are safe.
- `office`: copies the source into a fresh `/tmp` directory, runs `soffice`
  headless with an isolated profile and a generous timeout, then renders the
  produced PDF like `pdf`. The temporary directory is removed in a `finally`
  with `fs.rmSync(..., { recursive: true, force: true, maxRetries: 2 })`; a
  failure or a directory still present is reported on stderr, never swallowed.
  Cleanup on a `soffice` timeout is best effort: `spawnSync` kills the `soffice`
  process, its possible grandchildren are not guaranteed to be reaped.

The PNG paths are written on stdout, one per line; errors go to stderr; exit
code 0 only when at least one image was produced without error.

### Image (`opencode_vscode/Dockerfile`)

- `COPY playwright-capture.mjs /etc/playwright-capture.mjs`, checked at build
  with `node --check /etc/playwright-capture.mjs`.
- New apt packages (`--no-install-recommends`, apt lists cleaned,
  `# hadolint ignore=DL3008`): `poppler-utils` (`pdftoppm`, `pdfinfo`),
  `libreoffice-impress` and `fonts-dejavu-core` (base font for PPTX/ODP).
- Build verification of `pdftoppm -v` and `soffice --headless --norestore
  -env:UserInstallation=file://<temp> --version`, with the temporary profile
  removed afterwards.

### Docs, agent and release

- `playwright-agent.json` keeps the same permissions (one anchored `shell`
  allow `/etc/playwright-capture.sh*`, no edit, no MCP) and `steps: 10`; its
  description and prompt document the four subcommands, the `captures/`
  output and the report of produced paths.
- `orchestrator-agent.json` routes local visual captures (deck, HTML/SVG/image,
  PDF, PPTX/ODP) to `playwright`.
- `run.sh` seeded `AGENTS.md`, both `DOCS.md`, both `README.md`, `CHANGELOG`
  (0.11.27) and the version in the four places are updated together.
- `scripts/test-playwright-capture.sh` is hermetic: the wrapper's test `PATH`
  contains only the test directory (fake `node`/`pdftoppm`/`pdfinfo`/`soffice`
  plus explicit symlinks for the base utilities the wrapper calls), so real
  host binaries are never reachable and the "binary absent" cases hold even on
  a runner that has them installed. It covers the new subcommands, option
  bounds and duplicate pages, path and `captures/` symlink confinement,
  refusals without calling Node, and inherited environment sanitisation;
  `scripts/check-writer-agents.sh` asserts the new Dockerfile COPY, route
  confinement and wrapper contracts.

## Consequences

- Local visual verification of HTML, SVG, images, PDF and PPTX/ODP goes through
  the bounded `playwright` agent instead of `coder`'s free shell. Outputs stay
  in `/share/opencode/captures/` for `page`/`pdf`/`office` (the deck keeps its
  `shots/` directory); `/config` is never written.
- Bounds that hold: workspace-confined real path (input and every `file:`
  request from the context), `captures/` symlink refused, extension per
  subcommand, no `--out`/`--deck`, bounded viewport/wait/pages/DPI, max 20
  pages, no duplicate pages, no network request from the Chromium context
  (popups included, WebSockets closed), no shell in the renderer.
- Added image size (estimate only — no image was built or measured locally):
  `poppler-utils` is a few MB; `libreoffice-impress` with its headless
  dependencies is typically on the order of 200–400 MB unpacked, and
  `fonts-dejavu-core` a few MB. The release image is the measurement point.
- Residual risk, accepted: LibreOffice parses local user-supplied Office
  files in the container as root — the parser has a wider attack surface than
  Chromium alone; the files are workspace-local, there is no network from the
  page renderer, LibreOffice runs headless with an isolated profile, temporary
  files live in `/tmp` and are removed best effort (failure logged; a timed-out
  `soffice` may leave grandchildren). The shell rule remains
  an anchored guardrail; the wrapper's validation is the real bound. Only
  `.pptx`/`.odp` are accepted (no `.docx`/`.xlsx`); fonts beyond DejaVu depend
  on the source document's fallback. The pinned Node/Playwright versions and
  the new apt packages are updated by hand; no automatic refresh is added.
- Not verified by this change: the Docker build on amd64 and aarch64, the real
  PDF/Office conversion in the image (Poppler and LibreOffice are installed by
  the Dockerfile, not in the local checker container), and the exact image
  size. Repository checks cover wrapper argument handling, static contracts,
  `node --check` and the hermetic `scripts/test-playwright-capture.sh`; a
  manual `page` render was exercised locally outside the repository, which is
  not a CI proof. CI Build and a real conversion remain the validation.

## Rejected alternatives

- **Let `coder` render the files**: it carries `shell * allow`, a much wider
  surface than bounded subcommands.
- **Accept URLs in `page`**: a network fetch from a root Chromium is an
  exfiltration and SSRF path; local files only, external requests aborted.
- **Open `--out`**: the fixed `/share/opencode/captures/` output of
  `page`/`pdf`/`office` keeps every capture inside the workspace and away from
  `/config` (the deck keeps its historical `shots/`).
- **Convert Office formats in Node**: no maintained local renderer without
  network; LibreOffice headless is already packaged for Debian and stays
  offline after install.
- **Accept all Office formats**: `.docx`/`.xlsx` widen the parser surface for
  no capture use case here; `.pptx`/`.odp` cover slides.

## Rollback

Restore `opencode_vscode/playwright-capture.sh` from the previous release
(single `deck` interface), delete `opencode_vscode/playwright-capture.mjs`,
remove its `COPY`/`node --check` lines and the `fonts-dejavu-core`,
`libreoffice-impress` and `poppler-utils` apt block plus the binary
verification from `opencode_vscode/Dockerfile`. Revert the prompt and routing
changes in `playwright-agent.json` and `orchestrator-agent.json`, the seeded
text in `run.sh`, the documentation updates and the test assertions in
`scripts/test-playwright-capture.sh` and `scripts/check-writer-agents.sh`.
Delete this record and its line in `docs/adr/README.md`. If 0.11.27 is not
published, delete its `CHANGELOG` section from the three copies and downgrade
the version to `0.11.26` in `opencode_vscode/config.yaml`,
`opencode_vscode_ro/config.yaml` and `integrations/opencode_assist/manifest.json`.
