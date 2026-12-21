# ADR-0081 — Main app: dedicated `image` agent for Cloudflare Workers AI

- Status: accepted
- Date: 2026-12-21
- Release: 0.17.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0079 (Cloudflare Workers AI image generation)

## Context

ADR-0079 delivered Workers AI image generation in the family app only:
`/etc/atelier-image.sh` + `atelier-image.mjs`, a dedicated `atelier` shell
allow, and the `atelier_image_token` / `atelier_image_account_id` options.
The main VS Code app (read-write profile) has neither those options nor any
agent allowed to call the wrapper; `coder` has a broad `shell *` allow and
`orchestrator` is read-only, so widening either would grant more than image
generation.

The chosen path is a **dedicated `image` subagent** rather than widening
`playwright` (visual captures with no `edit`), `coder` (`shell *`) or
`orchestrator` (no `edit` and a diagnostic shell whitelist).

## Decision

### Dedicated subagent `image`

- New `opencode_vscode/config/image-agent.json` (`:1-86`):
  `mode: subagent` (`:3`), model `opencode-go/deepseek-v4.1-flash#low`
  (`:4`, the `playwright` model), bounded budget `steps: 10` (`:5`), matching
  the capture subagent's liveness guard.
- Minimal permissions (`:6-83`): global deny first (`:7`), `read`, `glob` and
  `edit` allowed only on `images/*` and `/share/opencode/images/*`
  (`:8-13`), one literal `shell` allow `/etc/atelier-image.sh` (`:14`), no
  `external_directory`, `skill`, `subagent`, `webfetch`, `websearch` or
  `ha-mcp_*`; explicit denies after the allows for `/config`, `/data`, `/etc`,
  `/proc`, `/sys`, secrets, `.storage`, `.git`, `.git-credentials`, `.env`
  and traversal (`..`, `../*`, `*/..`, `*/../*`, `*/./*`) (`:15-83`).
- The French prompt (`:85`) requires writing
  `images/.atelier-image-request.json` with `edit` (one JSON object
  `{"type":"image","prompt":"…","name":"…"}`), calling `/etc/atelier-image.sh`
  alone with no argument, prefix, redirection or substitution, reading the
  printed PNG path, re-reading the PNG with `read`, and ending with a short
  text answer. It forbids sending the conversation or personal data
  (description only), sexual/violent/dangerous content, secrets, `preview`
  and any tool other than `read`, `edit` and the wrapper.

### Options and provisioning

- `opencode_vscode/config.yaml:44-46,75-77` adds `image_agent_enabled: true`
  and the two options `atelier_image_token` (`password`) and
  `atelier_image_account_id` (`str`), both empty by default. The read-only
  profile sets `image_agent_enabled: false` and declares neither token option
  (`opencode_vscode_ro/config.yaml:44,73`); the family profile sets
  `image_agent_enabled: false` and already carries the two token options
  (`opencode_vscode_famille/config.yaml:31,35-36,57,61-62`).
- `opencode_vscode/run.sh` reads `image_agent_enabled` (`:90`; only explicit
  `true` activates, absent = `false`), includes the
  agent in the merge trigger (`:507,510`), passes `--argjson image` (`:530`)
  and `--slurpfile imagefile /etc/image-agent.json` (`:545`), gates the
  orchestrator route on the option (`:733`), writes or removes
  `agents.image` (`:851-853`) and applies `with_ask_shell` when
  `hardening_ask_shell` is on (`:890`). The seeded `AGENTS.md` lists the
  `image` agent (`:953-964`).
- `opencode_vscode/Dockerfile:158` copies `/etc/image-agent.json`.
- The orchestrator receives the `image` subagent grant (`opencode_vscode/config/orchestrator-agent.json:19`)
  and a routing row for Workers AI images (`:58`).

### Two-root wrapper and quotas

- `opencode_vscode/atelier-image.sh` keeps the family mode unchanged (cwd one
  direct level below `/data/atelier`, request `.atelier-image-request.json`
  in that directory) and adds a main mode when the real cwd is exactly
  `/share/opencode` (`:58-59,108-128`): `/share/opencode/images` is created
  with mode `755` if missing (never a symlink, realpath checked), the request
  is `images/.atelier-image-request.json` and output goes to
  `<name>.png` there; the wrapper accepts exactly `/share/opencode` or a
  family session directory (one level below `/data/atelier`), and refuses any
  other cwd (`:108-141`). Request checks,
  `jq` validation, consumption and the Node call are shared (`:143-185`).
- `opencode_vscode/atelier-image.mjs` keeps 8 images/day per account in family
  mode and 30/day globally, and selects the limits by output directory
  (`globalLimitForOutDir`/`accountLimitForOutDir`, `:177-183`): **20/day in
  total** for `/share/opencode/images` (per-account cap 20 and global cap 20),
  versus 8/day per account and 30/day global in family mode. The account key
  in main mode is the directory name `images` (`:491-498`). The counter
  remains `/data/portal/image-quota.json` (UTC date reset, mode `600`);
  `writeQuota` creates the missing `/data/portal` directory with mode `700`
  (`:222-233`). The token and account id are still read from
  `/data/options.json` (`:493`), never from the environment or `argv`.
- Tests: `scripts/test-atelier-image.sh` gains main mode (755 creation,
  accepted request in `images/`, `jq`/Node parity, symlinked request and
  `images` refusal, other cwd refusal, 20/day total vs family 8/30 quota,
  `/data/portal` creation); `scripts/test-image-agent.sh` checks the agent, options,
  `run.sh`, Dockerfile, orchestrator and wrapper markers; `scripts/check-writer-agents.sh:820-919`
  asserts the same policy expectations.

## Consequences

- The main app can generate a photo or illustration through the same
  Workers AI wrapper and options as the family app, without granting `edit`
  outside `images/` or any shell beyond one literal wrapper path.
- Each app keeps its own `/data`, hence its own quota counter: 20/day in total
  for the main app (per-account and global caps both 20) and 8/day per account
  with 30/day global in the family app. Both stay under the shared free
  Workers AI allocation (about 10 000 Neurons/day).
- Limits inherited from ADR-0079: the daily increment is read-modify-write
  without a lock (`opencode_vscode/atelier-image.mjs:497-512`), moderation
  relies on provider filters and the prompt, and the JPEG → PNG conversion
  is not exercised in CI. The main app now exposes `/share/opencode/images`
  in its workspace.

## Rejected alternatives

- **Extend `playwright`** — it has no `edit` permission and is scoped to
  `captures/`; adding image editing and a second wrapper would widen the
  capture agent's policy and prompt.
- **Give `coder` the image wrapper** — `coder` already holds `shell *`,
  `edit *` and MCP reads; routing image requests through it would expose a
  much larger surface for one bounded call.
- **Use `orchestrator` as the caller** — it has no `edit` and its shell is a
  diagnostic whitelist; widening it would break its read-only role.
- **Second Cloudflare wrapper** — duplicates the provider, bounds, quota and
  Chromium conversion already implemented and tested in ADR-0079.

## Rollback

Remove `image-agent.json` from `opencode_vscode/config/` and the Dockerfile
copy, delete `agents.image`/`IMAGE_AGENT` handling and the orchestrator route,
remove `image_agent_enabled` and the two image options from the app configs,
restore the family-only `/etc/atelier-image.sh` cwd check and the 30/day
global constant in `atelier-image.mjs`, remove `scripts/test-image-agent.sh`
and the main-mode test cases, and revert the documentation and ADR index
line. Existing generated images in `/share/opencode/images/` remain.
