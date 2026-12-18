# ADR-0048 — A third profile from the same image: the family workshop

- Status: accepted
- Date: 2026-12-18
- Release: 0.12.0
- Supersedes: — · Superseded by: —
- Extends: ADR-0006 (two profiles from one image)

## Context

ADR-0006 shipped two profiles from one image: read-write and read-only
`opencode_vscode`, both with `/share/opencode`, `/config` and the VS Code
tunnel. Neither fits a family use: the workshop must have **no Home Assistant
access at all** — no `/config`, no `/share`, no MCP server, no VS Code tunnel —
while still running an OpenCode server per child account from the same image.

The image already carries Node 22.24.0, Playwright 1.66.0, Chromium, PptxGenJS
4.0.1 and the review/gate scripts (ADR-0046, ADR-0047, ADR-0049). A third
`config.yaml` and a branch in `run.sh` avoid a second image and a fork
(`opencode_vscode_famille/config.yaml:1-33`).

## Decision

### Third app, same image

`opencode_vscode_famille/config.yaml` declares the slug `opencode_vscode_famille`,
the same `image` and architecture list as the other two apps, and **no `map:`**
section: the container gets neither `/config` nor `/share` (lines 1-10). Its
options default to a closed workshop (lines 11-33):

- `family_mode: true`, `atelier_agent_enabled: true`;
- `opencode_password` (required), `portal_admin_password` (required in family
  mode), `portal_port: 4097` (the port schema accepts 1024–65535);
- `builtin_agents: read_only`, every shipped agent except `atelier` disabled,
  `hardening_deny_secrets: true`, `seed_agents_md: false`,
  `install_opencode_extension: false`;
- `default_model` and `opencode_version` (empty follows the image pin, ADR-0037).

### What `run.sh` changes in family mode

- `family_mode` is read from `/data/options.json` (`run.sh:6`). In family mode
  `atelier_agent_enabled: false` is refused at start (`run.sh:9-12`).
- The default agent is forced to `atelier`, whatever `default_agent` says and
  even though the option is absent from the family schema (`run.sh:49-51`); the
  `atelier` definition is merged from `/etc/atelier-agent.json` only in family
  mode (`run.sh:843-847`).
- `plan` and `explore`, the two visible built-ins that remain active under
  `builtin_agents: read_only` (the hidden `compaction`, `title` and `summary`
  agents receive no `disabled` key), are also written with `disabled: true`
  (`run.sh:852-863`). The built-in `build` and `general` keys are already
  disabled by the existing `builtin_agents` logic (`run.sh:856-857`).
- `portal_admin_password` is mandatory and at least 16 characters, `portal_port`
  an integer in 1024–65535 (`run.sh:114-130`); the password is unset before
  continuing (`run.sh:134`). Neither is exported or passed in `argv`: the portal
  re-reads `/data/options.json` and `service.json` itself
  (`family-portal.mjs:3140-3200`).
- The workspace becomes `/data/atelier` (`run.sh:143-147`); every account has
  one directory below it.
- Nothing from the HA/VS Code profile starts: no VS Code CLI download
  (`run.sh:189`), no OpenCode extension install (`run.sh:250`), no seeded
  `AGENTS.md` (`run.sh:905`), no machine settings (`run.sh:971`), no tunnel
  (`run.sh:991`). The `ha_mcp_url` option is absent from the family
  `config.yaml`; `run.sh:18` still reads it as empty, and the MCP merge removes
  `.mcp.servers["ha-mcp"]` from `opencode.json` (`run.sh:435-470`): no `ha-mcp`
  MCP server is configured.
- The OpenCode service binds `127.0.0.1:4096` instead of `0.0.0.0`
  (`run.sh:1019-1021`, `run.sh:1027-1028`); if the managed service does not
  answer, the `serve` fallback runs in the background so the script can still
  start the portal and the log mirror (`run.sh:1090-1096`).
- The portal `/etc/family-portal.mjs` is restarted in a loop after the server
  answers (`run.sh:1102-1104`).

### Managed rules and workspace policy

The existing managed rules gain `/data/atelier/*` read and edit denies
(`run.sh:560-561`), so the account directory is not readable through an
absolute path either. The `atelier` agent definition
(`opencode_vscode/config/atelier-agent.json`) is `mode: primary`, `steps: 20`,
starts with a global `deny`, allows `read`/`glob`/`edit` on `*` but denies
`/data/*`, `/config/*`, `/etc/*`, `/proc/*`, `/sys/*`, `/root/*`, `/share/*`,
`/data/bin/*`, `/data/options.json`, the OpenCode config/state/credentials,
`*secrets.yaml`, `.storage`, `.git`, `.git-credentials`, `.env`, project
configuration files (`opencode.json*`, `.opencode`), absolute (`/*`) and
traversal (`..`, `../*`, `*/../*`, `*/./*`, `./opencode.json*`,
`./.opencode*`, etc.) paths; only two shell rules are allowed, exact and
unanchored-wildcard-free: `/etc/atelier-create.sh` and `/etc/atelier-web.sh`
(`atelier-agent.json:184-185`); `webfetch` and `websearch` are denied
(`atelier-agent.json:186-187`). It has no MCP action, no `skill`, no
`subagent`, no `external_directory` (asserted in
`scripts/check-writer-agents.sh` and `scripts/test-ha-write-permissions.sh`).

### Isolation boundary and limits

- The third profile isolates by **mount and directory**, not by OS identity:
  the container has no `/config` or `/share` mount, the OpenCode service is
  loopback-only and reachable only through the portal, and each account writes
  under `/data/atelier/<compte>` (the portal imposes the agent `atelier` and
  the account directory when it creates the OpenCode session,
  `family-portal.mjs:1792-1795`).
- All accounts run the same `atelier` agent with the same permissions; the
  agent is root in the container and its tool rules are guardrails, not a
  sandbox. Files are separated by directory under `/data/atelier`; the portal
  does not offer a content filter (ADR-0050).
- Changing `family_mode` on an existing non-family app is not supported: the
  app has distinct mounts and options. The three apps share one image, so a
  change to `run.sh`, the agent or the Dockerfile applies to all three.

## Consequences

- A family workshop runs from the same published image and the same version
  line as the two HA profiles; no fork, no second build.
- The only network surface is the portal port (`localhost` for OpenCode); the
  API password and portal admin password stay in the app's private `/data`.
- `opencode_vscode_famille` inherits the image's Node, Playwright, Chromium,
  PptxGenJS and the wrappers; image size is unchanged (ADR-0046, ADR-0047,
  ADR-0049).
- Cost: every CI job that enumerates the apps (versions, schema, changelog
  copies, version bump/copy in the workflows, version-pin check) must know the
  third `config.yaml`; the family profile must be kept free of `/config`-only
  documentation (its own `README.md`/`DOCS.md` describe the portal and the
  workshop).

## Rejected alternatives

- **Reuse `opencode_vscode_ro` with `hardening_deny_paths`**: `/config` and
  `/share` stay mounted, the VS Code tunnel and MCP config are still part of
  the app, and path rules are per-tool guardrails, not an absent mount. It also
  keeps `coder`/`ha-writer` definitions in the image reachable through the
  options.
- **Build a dedicated image**: duplicates Node/Playwright/Chromium and the
  entire `run.sh`, for a profile difference that is a handful of options and
  branches.
- **A second `opencode_vscode` app with `map: []` only**: `run.sh` would still
  start the tunnel, the CLI download and the extension install, and would
  expose the API on `0.0.0.0:4096` without a portal.

## Rollback

Delete `opencode_vscode_famille/` (config, README, DOCS, icon, logo, CHANGELOG),
its entries in `.github/workflows/lint.yml`, `maintenance.yml` and
`opencode-refresh.yml`, its line in `scripts/check-version-pin.sh`, and the
family branches in `opencode_vscode/run.sh` (`FAMILY_MODE`, `ATELIER_AGENT`,
`WORKSPACE`, `SERVICE_HOST`, portal loop, family `jq` branches), plus
`opencode_vscode/config/atelier-agent.json`, `atelier-create.*`,
`atelier-web.*`, `family-portal.mjs`, `family-portal/` and their `COPY`/`chmod`
lines in the `Dockerfile`. Remove this record and its line in
`docs/adr/README.md`. If 0.12.0 is not published, delete its `CHANGELOG`
section from the root and the three app copies and downgrade the version to
`0.11.27` in the three `config.yaml` files and
`integrations/opencode_assist/manifest.json`.
