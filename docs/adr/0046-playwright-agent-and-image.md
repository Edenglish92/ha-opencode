# ADR-0046 — A bounded `playwright` agent and Node/Playwright in the image

- Status: accepted
- Date: 2026-12-17
- Release: 0.11.26
- Supersedes: — · Superseded by: —

Amendment (ADR-0074): `npm` and `npx` are removed from the runtime image after
the build; the image still ships Node, Playwright/PptxGenJS and Chromium,
installed with npm during the build (`opencode_vscode/Dockerfile:109-145`,
removal at `:140`). Item 14's "Node 22 + npm" is therefore satisfied by
build-time npm only.

## Context

Two items of `PLAN-ADDON.md` §5 (installation repository) ask for local visual
captures without widening the `coder` agent:

- **item 13** — a dedicated `playwright` subagent for the local capture script
  `presentations/cyber-2026-12/capture/shoot.mjs`. `coder` currently carries
  `{ "action": "shell", "resource": "*", "effect": "allow" }`, so any capture
  task routed to it also carries a free shell.
- **item 14** — Node 22 + npm, the `playwright` package and Chromium must live
  in the `opencode_vscode` image. Before this record they were installed by
  hand: Node and its apt dependencies disappeared on an app update, the
  workspace held its own `node_modules`, and Chromium sat under
  `/data/home/.cache/ms-playwright`.

`shoot.mjs` imports `playwright` dynamically (`await import('playwright')`), reads
its default deck and output directory relative to its own location
(`presentations/cyber-2026-12/index-v3.html` and `.../shots/`), and launches
Chromium headless with `--no-sandbox` and `--disable-dev-shm-usage` when it runs
as root in the container (`shoot.mjs` l. 514-523).

## Decision

### Image (`opencode_vscode/Dockerfile`)

- **Node 22.24.0** is pinned by `ARG NODE_VERSION` and verified by SHA256 per
  architecture (`ARG NODE_SHA256_AMD64`, `ARG NODE_SHA256_AARCH64`, read from
  `https://nodejs.org/dist/v22.24.0/SHASUMS256.txt`, consulted on 17/12/2026),
  then
  extracted into `/usr/local` with `--strip-components=1`. A wrong or missing
  archive fails the build, as for ShellCheck.
- **Playwright 1.66.0** is pinned by `ARG PLAYWRIGHT_VERSION` and installed by
  npm into `/opt/playwright` (`npm install --prefix /opt/playwright`).
- **Chromium** and its system libraries are installed by
  `playwright install --with-deps chromium` with
  `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`; apt lists and npm caches are
  removed afterwards. The browsers live in the image, not under `/data`: a
  reinstall does not trigger a new download, and the wrapper always points to
  that directory.
- **Module resolution**: `/node_modules` is a symlink to
  `/opt/playwright/node_modules`. A script anywhere in `/share/opencode/...`
  resolves `import('playwright')` by walking up to `/node_modules`, with no
  local `node_modules`.
- **Build verification** from `/tmp` (outside `/share`): a short ESM script
  imports `playwright`, calls `chromium.executablePath()` and fails the build
  if the executable is missing; `playwright --version` is printed too.
- **Added size (estimate only — no image was built or measured locally)**: the Node tarballs
  are 31,188,248 bytes (x64) and 30,307,896 bytes (arm64) compressed; the
  `playwright` npm package is 5,110,162 bytes unpacked (plus `playwright-core`).
  Chromium, its headless shell and the apt libraries dominate: order of
  400–600 MB on disk per architecture. The release image is the measurement
  point.

### Wrapper and agent

- `opencode_vscode/playwright-capture.sh` is copied to
  `/etc/playwright-capture.sh` (`chmod +x`). It pins `#!/bin/bash -p` and its
  `PATH`, drops the inherited environment (including `NODE_OPTIONS`,
  `NODE_PATH`, `CHROMIUM_PATH`), sets `HOME=/data/home` and
  `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`, and runs only
  `node /share/opencode/presentations/cyber-2026-12/capture/shoot.mjs`.
  Accepted options: `--only <liste>` (`--only=...` too, comma-separated tokens
  matching `[A-Za-z0-9][A-Za-z0-9_-]*`, at most 200 characters, once),
  `--no-mobile`, `--reduced-motion`, `-h`/`--help`. `--deck`, `--out`, any other
  option, positional argument, duplicate `--only` and metacharacters are
  refused. Deck and output therefore stay the script defaults in the workspace,
  never `/config`. Missing script, Node or `/opt/ms-playwright` produce an
  explicit error; the wrapper installs nothing.
- `opencode_vscode/config/playwright-agent.json` defines the `playwright`
  subagent: `steps: 10`, `model: opencode-go/deepseek-v4.1-flash#low`
  (mechanical agent, as the `reviewer`), a leading global `deny`, `read` and
  `glob` with the usual sensitive-path denies (`/config`, `/data`, `/etc`,
  secrets, `.storage`, `.git`, `.git-credentials`, `.env`),
  `external_directory` limited to `/share/opencode` (the project-config and
  relative `.git`/`.env` forms are also denied, as for `docs-checker`), and
  **one** anchored `shell` allow, `/etc/playwright-capture.sh*` (no argument or
  the bounded options). No `edit`, no `skill`, no subagent, no `ha-mcp_*` tool.
- `playwright_agent_enabled` is a boolean option, default `true` in **both**
  profiles (the read-write app and the read-only app): the agent writes nothing
  outside the workspace and calls no Home Assistant tool. `run.sh` emits the
  agent through `--slurpfile /etc/playwright-agent.json`, removes it when the
  option is `false`, gates the orchestrator's `subagent playwright` route with
  `gate_subagents`, and converts its shell `allow` to `ask` under
  `hardening_ask_shell`.
- The `orchestrator` gets the `playwright` subagent route and a routing row:
  local visual captures go to `playwright`, not `coder`. The seeded `AGENTS.md`
  lists it too.

## Consequences

- Captures work after a fresh install or an app update without a manual Node or
  browser setup; the image is larger (see estimate above).
- `coder`'s free shell is no longer the capture path. The `playwright` agent
  cannot edit files or call Home Assistant.
- Bounds that hold: the wrapper accepts no argument or only three options (plus
  help), the output directory is the script default in the workspace,
  `read`/`glob` denies cover the sensitive paths and the project configuration,
  and no MCP tool is allowed.
- Residual risk, accepted: the `shell` rule `/etc/playwright-capture.sh*` is
  matched at the start of the command and accepts any suffix, so the argument
  validation in the wrapper is the real bound; a command substitution inside
  the wrapper segment is hidden from the rule (same model as `git-writer`,
  ADR-0030), but the wrapper only forwards validated arguments to the fixed
  script. Chromium runs as root with `--no-sandbox` (decided in `shoot.mjs`
  l. 514-519), so a rendered HTML page is untrusted input to that browser. The
  pinned Node and Playwright versions are updated by hand in the Dockerfile;
  no automatic refresh workflow is added here.
- Not verified by this change: the Docker build itself on amd64 and aarch64,
  the real capture with the in-image Chromium, and the exact image size. Local
  checks cover the wrapper argument handling, the JSON/permission assertions and
  the static contracts; CI Build and a real capture remain the validation.

## Rejected alternatives

- **Keep the manual install under `/data`**: lost on a reinstall of the app,
  and Node/apt vanish on every update.
- **Let `coder` keep doing the captures**: it needs `shell * allow`, a wider
  surface than three options and one fixed script.
- **Allow `--deck` and `--out` in the wrapper**: they are the two arguments
  that could point outside the workspace (or at `/config`); fixing both in the
  script keeps the command bounded.
- **Install Playwright globally with npm (`npm install -g`)**: works, but
  `/opt/playwright` with an explicit `/node_modules` symlink keeps the package,
  its `playwright-core` dependency and the resolution root in one documented
  place.

## Rollback

Remove the Node and Playwright `RUN` blocks, the `/node_modules` symlink and the
two `COPY` lines (`config/playwright-agent.json`, `playwright-capture.sh`) plus
`/etc/playwright-capture.sh` from the `chmod` line in
`opencode_vscode/Dockerfile`, and delete `opencode_vscode/playwright-capture.sh`,
`opencode_vscode/config/playwright-agent.json` and
`scripts/test-playwright-capture.sh`. Remove the `playwright` option and schema
line from both `config.yaml` files, its variable/slurpfile/argjson/merge/seed
lines from `opencode_vscode/run.sh`, the subagent allow and routing row from
`opencode_vscode/config/orchestrator-agent.json`, the `Playwright capture
wrapper` step from `.github/workflows/lint.yml`, the assertions in
`scripts/check-writer-agents.sh`, and this record together with its line in
`docs/adr/README.md`. If the release is not published, delete the `0.11.26`
section from the three `CHANGELOG.md` files (root and two copies) and downgrade
the version to `0.11.25` in `opencode_vscode/config.yaml`,
`opencode_vscode_ro/config.yaml` and `integrations/opencode_assist/manifest.json`.
The manual install procedure remains the fallback.
