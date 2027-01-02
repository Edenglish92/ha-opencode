<div align="center">

# 🧠 OpenCode VS Code Tunnel for Home Assistant

**An OpenCode server _and_ a VS Code tunnel, side by side, on your Home Assistant box — Raspberry Pi (aarch64) and x86-64.**

[![Home Assistant App](https://img.shields.io/badge/Home%20Assistant-App-41BDF5?logo=homeassistant&logoColor=white)](https://www.home-assistant.io/)
[![Add repository to Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FEdenglish92%2Fha-opencode)
[![Architecture](https://img.shields.io/badge/arch-aarch64%20%7C%20amd64-blue)](https://github.com/Edenglish92/ha-opencode)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Build](https://github.com/Edenglish92/ha-opencode/actions/workflows/build.yml/badge.svg)](https://github.com/Edenglish92/ha-opencode/actions/workflows/build.yml)
[![Lint](https://github.com/Edenglish92/ha-opencode/actions/workflows/lint.yml/badge.svg)](https://github.com/Edenglish92/ha-opencode/actions/workflows/lint.yml)
[![Release](https://img.shields.io/github/v/release/Edenglish92/ha-opencode?sort=semver)](https://github.com/Edenglish92/ha-opencode/releases)

</div>

---

## ✨ What it does

| | |
|---|---|
| 🖥️ **VS Code, anywhere** | A `code tunnel` authenticated with your GitHub account: open the workspace from `vscode.dev` or VS Code Desktop. |
| 🤖 **OpenCode server** | The OpenCode managed service runs on `4096`, with a watchdog and its logs mirrored into the app log. |
| 🔗 **Shared workspace** | `/share/opencode` is visible from both sides, so the extension and the server see the same paths. |
| 🔐 **Password protected** | The OpenCode API requires Basic auth (`opencode` + your password). The app refuses to start without it. |
| 🧩 **Home Assistant MCP** | Point `ha_mcp_url` at your `ha-mcp` server and the assistant can drive Home Assistant. |
| 🗣️ **Smarter Assist** | Optional conversation agent: OpenCode + Haiku answers with real tool use — states, history, logs, configuration — instead of the native fixed intents. Read-only by design. |
| 🔎 **Helper agents** | Three read-only subagents, app-provisioned and option-controlled: `retrieval` for documentary and configuration search, public web pages included, `reviewer` for adversarial review on a fixed corpus, and `docs-checker`, which proves each behavioural claim of a document by a line of code before the reviewer. |
| 🧭 **Orchestrator (opt-in)** | Optional primary that routes to `retrieval`, `reviewer`, `docs-checker`, `coder`, `ha-writer`, `git-writer`, `github-writer`, `playwright` and `image`; it verifies reports and asks before writing. Set `default_agent: orchestrator`. |
| 🧾 **Git and GitHub writers** | `git-writer` calls the image wrapper `/etc/git-writer.sh` (a `shell` rule matched at the start of the command: a guardrail, not isolation); the repository must already be on the working branch, as the wrapper creates none. It pins `#!/bin/bash -p` and its `PATH`, assainit l'environnement (variables exportées supprimées par énumération, `HOME` fixé à `/data/home` (valeur de `run.sh`), jamais lu depuis l'environnement ni depuis `/etc/passwd`, `GIT_CONFIG_NOSYSTEM=1`), validates the current branch and the named files, stages literally (`--literal-pathspecs`), runs the image review gate `/etc/review-gate.sh` with `REVIEW_GATE_NO_REUSE=1` (via `env`), accepts only the receipt named by that gate output, commits and pushes `origin`; si `git push` échoue après le commit, le commit reste local et le push se fait à la main ; le wrapper n'offre pas de chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent; no direct git shell. `github-writer` reads, comments or opens a PR through `/etc/github-api.sh`; `--dry-run` first, `read` limited to the workspace and `/tmp/opencode`, and the PAT never enters the context, `argv` or a log. `github-writer` opens the pull request only: merging into `main` stays a human decision, the wrapper exposes no `merge` subcommand, and the agent interface stays `read`, `comment`, `pr` (`opencode_vscode/github-api.sh:5-7,63-69`). A **separate** wrapper `/etc/github-dispatch.sh <owner/repo> <workflow> --ref main` (`maintenance.yml` or `vuln-scan.yml` only, `main` only, no input, dry-run by default; `opencode_vscode/github-dispatch.sh:6,64-77,100-118`) is used by `/etc/github-fallback.sh` for the scheduled-workflow fallback (ADR-0071); it is outside the `github-writer` allowed path (`/etc/github-api.sh *` only, `opencode_vscode/config/github-writer-agent.json:10`). `LD_PRELOAD` and any code run as the app user are out of scope (ADR-0020, ADR-0024): `bash -p` closes `BASH_ENV`/`ENV`/inherited functions, not a loader. The repository `/share/ha-opencode`, the workspace `/share/opencode` and `/tmp/opencode` are distinct trees: a file outside the repository is refused by `git-writer`, a body outside the workspace or `/tmp/opencode` by `github-writer` — not a defect, this is the mount. Verifiable bounds: `--no-renames` in the index check, `.git` refused as a file or a directory, roots resolved with `realpath` before comparison, timeouts (API 10/60 s, push 120 s). |
| 🚫 **HA writes gated** | Every HA-MCP write tool is refused by the emitted rules; an agent-level `allow` can override (only `ha-writer` does, for `ha_call_service` and `ha_config_set_dashboard`). The 27 named write tools are held by non-overridable policies (the three other dashboard write siblings `ha_config_delete_dashboard`, `ha_config_set_dashboard_resource` and `ha_config_delete_dashboard_resource` included since 0.11.24, ADR-0044); a future write tool is refused by default by the global permission, but an agent `allow` can reopen it until it is added to the policies. The CI test models the last-match order on the emitted rules; the runtime order is verified after installation (`plan` refuses `ha_call_service`, `ha_get_state` works, `ha-writer` performs an approved service). |
| 🔌 **Extension included** | The OpenCode V2 extension is installed into the VS Code server on first start (disable with `install_opencode_extension`). |
| 📱 **Companion app ready** | Pair the OpenCode mobile app with `opencode-pair` (link + QR code). |
| 🛠️ **Config access** | Three profiles from one image: `/config` read-write (recommended, with hardening), **read-only** for API-only use, or **no Home Assistant access** for the family workshop. |

## 📸 What it looks like

<p align="center">
  <img src="docs/images/assist-example.png" alt="Assist answering with live sensor values through the OpenCode agent" width="560">
</p>

Assist answers with real entity states through the read-only agent — something the native intent-based agent cannot do.

## 🚀 Quick start

1. **Add this repository** with [one click](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FEdenglish92%2Fha-opencode), or in Home Assistant: *Settings → Apps → App store → ⋮ → Repositories* and paste `https://github.com/Edenglish92/ha-opencode`.
2. **Install** `OpenCode VS Code Tunnel` (read-write), `OpenCode VS Code Tunnel (read-only)` or `OpenCode Atelier Famille` — see [Three profiles](#-three-profiles).
3. Set **`opencode_password`** — a long random value. The app will not start without it.
4. **Start** the app and open the **Log** tab.
5. On first start, the log shows a `https://github.com/login/device` link and a code: enter it with your GitHub account.
6. Open **`https://vscode.dev/tunnel/<tunnel_name>/share/opencode`** and start coding.

> 💡 The VS Code tunnel is account-bound: keep MFA enabled on the GitHub account that owns it.

## 🧩 Three profiles

The repository ships **three apps built from the same image** — same features,
different access and entry points:

| App | Access | What it means |
|---|---|---|
| **[OpenCode VS Code Tunnel](opencode_vscode/README.md)** | `/config` read-write | You (VS Code, terminal) **and** the assistant can edit Home Assistant files. **Recommended, together with the hardening options.** |
| **[OpenCode VS Code Tunnel (read-only)](opencode_vscode_ro/README.md)** | `/config` **read-only** | No file edits at all. Everything goes through the Home Assistant API and HA-MCP. |
| **[OpenCode Atelier Famille](opencode_vscode_famille/README.md)** | **no HA access** | Family workshop: no `/config`, no `/share`, no VS Code tunnel, no HA-MCP. A portal with per-person accounts and mandatory TOTP, several discussions per account on the `atelier` agent (one active turn at a time), laid-out PPTX/HTML/chart creation with local PNG previews, a per-person gallery, filtered web, and an installable PWA. |

The read-only mount applies to the **whole container**: VS Code, its terminal and every script see the same read-only `/config`. The read-only app is therefore not "the same app with guardrails for the AI" — it also prevents *you* from editing YAML from VS Code. Use it to consult and act through the API only, and edit files from outside (Samba, File Editor, Studio Code Server). It protects the **integrity** of your configuration, not its confidentiality: the assistant can still read `/config`, including through the permission gaps listed under [What these rules do not protect](#what-these-rules-do-not-protect).

The family app has **no Home Assistant access at all**: the profile declares no mounts, the OpenCode service listens on `127.0.0.1:4096` and the only entry point is the portal on port `4097`. Browser access is **HTTPS only** (the portal sets `Secure` cookies): create a Cloudflare route such as `famille.orcel.org` → `http://<conteneur>:4097` (the HTTP target is internal; direct HTTP/LAN access is not supported). Details, accounts/TOTP/backup codes, gallery, wrappers and limits: [opencode_vscode_famille/DOCS.md](opencode_vscode_famille/DOCS.md).

All three can be installed side by side: each has its own `/data` (and therefore its own session history) and its own entry point (tunnels `opencode` / `opencode-ro`, HTTPS portal route for the family). The apps do not require a rebuild or a fork — they pull the exact same image and version.

What the agent may change **through HA-MCP** is configured in HA-MCP; since 0.11.1 the app also refuses the HA-MCP write tools globally — among the shipped agents, only `ha-writer` keeps `ha_call_service` and `ha_config_set_dashboard` (six tools); an agent-level `allow` can override it (ADR-0023, ADR-0044). See [Security](#-security).

### Family profile options

Defaults from `opencode_vscode_famille/config.yaml` (full reference:
[opencode_vscode_famille/DOCS.md](opencode_vscode_famille/DOCS.md)):

| Option | Default | Role |
|---|---|---|
| `opencode_password` | — | **Required**, ≥ 16 characters: Basic-auth password of the local OpenCode API. |
| `portal_admin_password` | — | **Required in family mode**, ≥ 16 characters: bootstraps the `admin` portal account on first start. |
| `portal_port` | `4097` | Portal TCP port (1024–65535); browser access HTTPS only (cookies `Secure`). |
| `default_model` | empty | Default model id; empty leaves the key unchanged. |
| `opencode_version` | empty | Empty follows the image pin; `x.y.z` or `latest` explicit. |
| `family_mode` | `true` | Family profile branch (no tunnel/extension, `/data/atelier`, loopback OpenCode, portal). |
| `atelier_agent_enabled` | `true` | Must stay `true` in family mode (the app refuses `false`). |
| `builtin_agents` | `read_only` | Built-ins `build`/`general` disabled; family mode also disables `plan`/`explore`. |
| `hardening_deny_secrets` | `true` | Secret-path denies and non-overridable policies. |
| `seed_agents_md`, `install_opencode_extension` | `false` | Not provisioned in family mode. |
| `assist_agent_enabled`, `retrieval_agent_enabled`, `reviewer_agent_enabled`, `orchestrator_agent_enabled`, `coder_agent_enabled`, `ha_writer_agent_enabled`, `git_writer_agent_enabled`, `github_writer_agent_enabled`, `memory_writer_agent_enabled`, `docs_checker_agent_enabled`, `playwright_agent_enabled`, `image_agent_enabled` | `false` | All shipped agents except `atelier` are disabled. |

## 🧠 Assist integration (optional)

The repository also ships a Home Assistant custom integration, `opencode_assist`, that forwards Assist text turns to the read-only OpenCode `assist` agent. It is **not installed by the app**: it writes to `/config`, and Home Assistant must be restarted.

**Why bother?** The built-in Assist understands a fixed set of intents ("turn on the kitchen light", "what time is it"). It cannot search your entities, read history, inspect a log or explain a configuration. With this integration, Assist gets a real read-only agent:

| Question | Native Assist | OpenCode Assist |
|---|---|---|
| "Turn off the kitchen light" | runs the intent | says it is read-only, gives the current state, points to the native agent |
| "What is the temperature upstairs?" | no | finds the sensors and answers with the values |
| "Why did the heating run at 3 am?" | no | reads history, traces and logs, then explains |
| "Which automations use this entity?" | no | searches the configuration and lists them |

It stays read-only: 13 allowed tools, no service call, no file access. Short French answers; typical turns finish in a few seconds on Haiku 5.5.

| Configuration | Failure handling |
|---|---|
| <img src="docs/images/assist-configuration.png" alt="OpenCode Assist selected as the conversation agent" width="360"> | <img src="docs/images/assist-timeout.png" alt="Assist showing the timeout message" width="360"> |

1. From the **read-write** app, deploy the component: `/share/ha-opencode/deploy/install-assist.sh` (the read-only profile cannot write `/config`; copy it with Samba or File Editor instead).
2. Restart Home Assistant.
3. *Settings → Devices & Services → Add integration → **OpenCode Assist***: host `7d771edf-opencode-vscode`, port `4096`, your `opencode_password`, agent `assist`, directory `/share/opencode`.
4. In Assist, select **OpenCode Assist** as the conversation agent.

Administrators only by default. One OpenCode session per HA conversation (6 h TTL), 60 s timeout by default. Remove it with `deploy/install-assist.sh --uninstall` and restart Home Assistant.

## ⚙️ Configuration

| Option | Default | Description |
|---|---|---|
| `tunnel_name` | `opencode` | Name of the VS Code tunnel (`vscode.dev/tunnel/<name>`). |
| `opencode_password` | — | **Required.** Basic auth password for the OpenCode API, at least 16 characters. |
| `public_url` | — | Public URL used by `opencode-pair` to build pairing links. |
| `ha_mcp_url` | — | Full URL of a remote `ha-mcp` server (contains a token, stored privately). |
| `opencode_version` | empty | OpenCode version to install. Empty follows the version pinned in the image (`OC_PIN` in `run.sh`, raised weekly by pull request, ADR-0018/0037), so an app update moves the running version; `x.y.z` pins explicitly, `latest` takes the highest stable v2 release. Optional in the schema (`str?`, ADR-0037): a configuration that omits it behaves like an empty value. |
| `default_agent` | `plan` | Default agent written to `opencode.json`. Empty leaves the key unchanged. |
| `default_model` | — | Default model id, e.g. `opencode-go/deepseek-v4.1-flash`. Empty leaves the key unchanged. |
| `builtin_agents` | `full` | `full` keeps OpenCode's built-in agents enabled. `read_only` disables `build` (its tools reach outside the workspace by default, and it carries none of the app's global denies) and `general` (a broad-access subagent); `plan` and `explore` stay available, and so do the hidden `compaction`, `title` and `summary` agents. The merge program writes both keys: `read_only` writes `disabled: true`, `full` writes `disabled: false`, so going back to `full` clears a previous `true`. The value name describes the resulting posture — no built-in agent able to write — not a permission change: `build` and `general` are removed, not restricted to read-only. |
| `hardening_deny_secrets` | `true` | Deny reading and editing `secrets.yaml`, `.storage` and the listed `/data` paths (options, OpenCode config/state, credentials, history; the broad `/data` permission is a guardrail, not a boundary); deny shell commands that mention those paths or the app's credential files (`~/.config/opencode`, `~/.local/share/opencode`, `~/.vscode/cli`, `~/.copilot`, `~/.git-credentials`, `~/.opencode-client.env`); disable the `grep` tool. The critical ones are also written as non-overridable policies. Disabling stops writing the rules; the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). |
| `hardening_ask_config_edit` | `true` | Ask for approval before any edit under `/config` by agents other than `coder` (the `coder` always asks there). Disabling stops writing the rules; the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). |
| `hardening_ask_shell` | `false` | Pose a global `shell *` ask rule; the shell `allow` rules of `orchestrator`, `coder`, `git-writer`, `github-writer`, `memory-writer`, `playwright` and `image` are turned into `ask`, their `deny` rules stay after and win (an orchestrator command outside its whitelist stays denied). User agents are not modified: an explicit `allow` of an agent wins. Disabling stops writing the rules; the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). The root `shell * ask` stays in `opencode.json` when the option is off; the conversion of those shipped agents is re-evaluated at each start and disappears with the option (their definitions are rewritten from the image). |
| `hardening_deny_paths` | `[]` | Absolute paths refused in read and write, for secrets that live outside `secrets.yaml` (e.g. `/config/zigbee2mqtt/configuration.yaml`, `/config/esphome/secrets.yaml`). Applied through non-overridable policies; removing a path cleans its rules up at the next start. A literal path covers only that path: use a glob (`/config/private/*`) to cover a directory. |
| `seed_agents_md` | `true` | Create `/share/opencode/AGENTS.md` on first start if missing (never overwritten). |
| `install_opencode_extension` | `true` | Install the OpenCode V2 VS Code extension into the server on first start if missing. |
| `assist_agent_enabled` | `true` | Provision the read-only `assist` agent (Home Assistant, 13 read-only MCP tools) in `opencode.json`. |
| `retrieval_agent_enabled` | `true` | Provision the read-only `retrieval` subagent (documentary and configuration search, public web pages included; `read`, `glob`, `skill`, `external_directory`, `webfetch`, `websearch`; no shell, edit or MCP). |
| `reviewer_agent_enabled` | `true` | Provision the read-only `reviewer` subagent (adversarial review on a fixed corpus, pinned to `opencode-go/deepseek-v4.1-flash#low`; one read-only MCP tool, ha_get_skill_guide, asked only for a /config or Home Assistant YAML diff; no shell, no edit, no subagent, no web). |
| `orchestrator_agent_enabled` | `true` | Provision the `orchestrator` primary (routes search, review, writes, captures, images and HA actions; verifies; it does not use edit or a service call, and its diagnostic shell is a filter, with `/api/config` excluded). Not the default: set `default_agent: orchestrator`. |
| `coder_agent_enabled` | `true` | Provision the `coder` subagent (edits code, scripts and YAML; `/config` edits ask; shell allowed). |
| `ha_writer_agent_enabled` | `true` | Provision the `ha-writer` subagent (approved Home Assistant service call or dashboard write, six tools; no edit or shell; ADR-0044). |
| `git_writer_agent_enabled` | `true` | Provision the `git-writer` subagent (one `shell` allow on `/etc/git-writer.sh`, matched at the start of the command; the repository must already be on the working branch, the wrapper creates none; it pins `#!/bin/bash -p` and `PATH`, assainit l'environnement (enumeration, `HOME` fixé à `/data/home` — valeur de `run.sh`, jamais lu depuis l'environnement ni `/etc/passwd` —, `GIT_CONFIG_NOSYSTEM=1`), validates the current branch and files, stages literally, runs the image gate `/etc/review-gate.sh` with `REVIEW_GATE_NO_REUSE=1` (via `env`), accepts only the receipt named by that gate output, commits and pushes `origin`; si `git push` échoue après le commit, le commit reste local et le push se fait à la main ; le wrapper n'offre pas de chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent; no read/glob/external/edit/skill, no direct git). |
| `memory_writer_agent_enabled` | `true` | Provision the `memory-writer` subagent (one `shell` allow on the literal `/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md`; the allowlist is fixed in the script — `PLAN-ADDON.md`, `MEMORY/INDEX.md`, `MEMORY/QUESTIONS.md`, `EXPLOITATION.md`, `ROTATION-SECRETS.md`, `MEMORY/eval/**` — and every other path is refused; the documentation gate judges `EXPLOITATION.md` as it judges the plan (ADR-0042) and `ROTATION-SECRETS.md` too, as it carries the secrets inventory and rotation procedures (ADR-0059); it commits on `master` with no remote and no push, the agent's literal allow does not include `--dry-run`, and the `orchestrator` may route to it; no `read`, `glob`, `edit`, `skill`, MCP or direct git; the wrapper deletes the message file after a successful commit; it is kept on a refusal before the commit, on `--dry-run`, or for a path given or resolved that falls inside the repository — symlink included, fail closed (`memory-writer.sh:633-667`, ADR-0107) — whereas a failure after the commit (`:669`, `:671`, `:674-676`) leaves the commit written and the message consumed (`git log -1`, ADR-0107 Known limits). `false` in the read-only profile. |
| `github_writer_agent_enabled` | `true` | Provision the `github-writer` subagent (only `/etc/github-api.sh`: read, comment or PR on `Edenglish92/ha-opencode`; `--dry-run` default, `--apply` explicit; `read` limited to `/share/opencode/*` and `/tmp/opencode/*`, with `/etc`, `/proc`, `/config`, `/data` and the secrets denied; no `glob`; PAT outside the context). Opening a PR is the agent's last step: no `merge`, merging stays human. Dispatch for the scheduled-workflow fallback lives in a separate `/etc/github-dispatch.sh` wrapper (`opencode_vscode/github-dispatch.sh:6,64-77`), outside this agent's single `/etc/github-api.sh *` allow (ADR-0071). |
| `docs_checker_agent_enabled` | `true` | Provision the read-only `docs-checker` subagent: every behavioural claim of a modified document must be proved by a `fichier:ligne` of code or configuration, or `AUCUNE PREUVE`; `read` and `glob` anywhere the external-directory rule reaches, minus the denied paths (among them `/share/opencode/opencode.json`, its `jsonc` variant and `.opencode`, absolute and relative form; `/config/*`, `/data/*`, `/etc/*`, `/proc/*`, `/sys/*`; `*secrets.yaml`, `*/.git` and `*/.git/*`, `*/.storage` and `*/.storage/*`, `*/.git-credentials`, `*.env` and `*.env.*`), the denies placed **after** the `read *`/`glob *` allow because the agent's working directory is `/share/opencode`; `external_directory` on `/share/opencode` and `/share/ha-opencode` only (bare path and contents), `skill`; no shell, edit, MCP, web or subagents; `steps: 40`; ends with `DOC_CHECK: PASS\|BLOCK`. Advisory: the gate keeps the decision. |
| `playwright_agent_enabled` | `true` | Provision the local-capture `playwright` subagent: one anchored `shell` allow on `/etc/playwright-capture.sh*`, no edit, no MCP. The wrapper accepts `deck` (cyber-2026-12 `shoot.mjs`: `--only`, `--no-mobile`, `--reduced-motion`), `page` (local HTML/SVG/image via Chromium, no network), `pdf` and `office` (PPTX/ODP via LibreOffice/Poppler), all bounded (viewport 200–4096, wait 0–15000 ms, 20 pages max, DPI 72–300), confines files under `/share/opencode` (`realpath -e`, no `.git`), refuses `--deck`/`--out`, writes `/share/opencode/captures/` for `page`/`pdf`/`office` (the deck keeps its `shots/` directory) and refuses a symlinked `captures/`; uses in-image Node (`ARG NODE_VERSION` in the Dockerfile), Playwright/PptxGenJS (`package.json` + `package-lock.json`) and Chromium (`/opt/ms-playwright`, `PLAYWRIGHT_BROWSERS_PATH`), `poppler-utils` and `libreoffice-impress` + `fonts-dejavu-core`, `fonts-inter`, `fonts-jetbrains-mono`; `npm`/`npx` are removed from the runtime image after the build (`opencode_vscode/Dockerfile:142-143`, ADR-0074); `true` in both Home Assistant profiles (`false` in the family profile; ADR-0046, ADR-0047). |
| `image_agent_enabled` | `true` | Provision the `image` subagent for image generation: Cloudflare Workers AI by default until the daily quota, then automatic Muse Image 2 fallback (quota reached or HTTP 429 only), and Muse direct on `quality: "best"`; no daily Muse cap in the main app (family keeps 10/day per account and 40/day global; ADR-0103). One literal `shell` allow `/etc/atelier-image.sh`, `read`/`glob`/`edit` limited to `images/*` and `/share/opencode/images/*`, no MCP/skill/subagent/web/external; the wrapper writes `<name>.png` in `/share/opencode/images/` (default `image.png`, collision `-2`/`-3`, directory created mode `755`, symlink refused), validates the request in `images/.atelier-image-request.json`, with 20/day total Workers AI in main mode (family mode keeps 8/day per account and 30/day global; `/data/portal/image-quota.json`, UTC); uses the Chromium/Playwright already in the image. `true` in the read-write profile; `false` in the read-only and family profiles (ADR-0079, ADR-0081, ADR-0103). |
| `atelier_image_token` | empty | Cloudflare Workers AI token for the `image` agent, read by the wrapper from `/data/options.json`; empty disables Workers AI generation and its quota/HTTP 429 fallback (only explicit `quality: "best"` then reaches Muse); never in the environment or `argv` (ADR-0079, ADR-0081, ADR-0103). |
| `atelier_image_account_id` | empty | Cloudflare account id (32 hexadecimal characters) for Workers AI; empty disables Workers AI generation and its fallback, same as the token (ADR-0079, ADR-0081, ADR-0103). |
| `accept_license` | `true` | Accept the VS Code Server license terms. |

📖 Full reference, paths, pairing, MCP and troubleshooting: **[opencode_vscode/DOCS.md](opencode_vscode/DOCS.md)**.

## 🔐 Security

This app is a powerful tool: it can edit your Home Assistant configuration and, through HA-MCP, change Home Assistant objects. Choose the level of power you need.

The reasoning behind these choices — and what they deliberately do not protect — is recorded in **[docs/adr](docs/adr/)**.

Every HA-MCP write tool is refused by the emitted rules; `ha_call_service` and `ha_config_set_dashboard` are the exceptions (six tools), permission-gated for `ha-writer`; a project configuration can re-allow them — accepted residual (ADR-0023, ADR-0044). `git-writer` has no git shell: it calls `/etc/git-writer.sh` (a `shell` rule matched at the start of the command, so a guardrail rather than isolation), which pins `#!/bin/bash -p` and an absolute `PATH` (a `PATH=` prefix is refused by that anchor, and the wrapper fixes its own `PATH` anyway, so a fake `bash`/`git`/`curl` must not be reachable), validates the current branch and the named files, stages with `--literal-pathspecs`, runs the image gate `/etc/review-gate.sh` with `REVIEW_GATE_NO_REUSE=1`, accepts only the receipt named by that gate output (a pre-written `.review-gate/<hash>.json` is refused), commits and pushes `origin`; si `git push` échoue après le commit, le commit reste local et le push se fait à la main ; le wrapper n'offre pas de chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent; the repository must already be on the working branch, since the wrapper creates none. Both wrappers also drop every exported variable except `PATH`/`PWD`/`SHLVL`/`OLDPWD`/`_`, drop exported functions, fix `HOME` to `/data/home` (the `run.sh` value, never read from the environment or from `/etc/passwd`) and set `GIT_CONFIG_NOSYSTEM=1` (the wrappers do not set `GIT_CONFIG_GLOBAL`; if it is inherited, it is removed, so git uses `$HOME/.gitconfig` and `~/.git-credentials`). `github-writer` reaches the **API** only through `/etc/github-api.sh`, which pins its `PATH`, reads the PAT with `git credential fill` (askpass neutralised) and sends it to `curl` on stdin; its `read` covers `/share/opencode/*` and `/tmp/opencode/*` because the comment/PR body path is free (no `read *`, no `glob`), with `/etc`, `/proc`, `/config`, `/data` and the secrets denied — not an isolation boundary. The token never enters the context, `argv` or a log (ADR-0024). Dispatch lives in a separate `/etc/github-dispatch.sh` wrapper (`opencode_vscode/github-dispatch.sh:6,64-77,100-118`), outside the `github-writer` allowed path.

### Four layers

| Layer | What it does | Enforced by |
|---|---|---|
| `AGENTS.md` and skills | ask for approval, forbid some actions | ❌ the prompt only (advisory) |
| OpenCode **permissions** (`opencode.json`) | `deny` / `ask` before a tool runs | ✅ the OpenCode runtime |
| OpenCode **policies** (`opencode.json`) | hard `deny` evaluated after every other rule, never overridable | ✅ the OpenCode runtime |
| **HA-MCP** policies | read-only mode, per-tool approvals, `/readonly` endpoint | ✅ the HA-MCP server |
| `/config` **mount** | writes fail at the filesystem level | ✅ the kernel |

`AGENTS.md` is **not a security boundary**: a model mistake or a prompt injection can bypass it. Only permissions, policies, HA-MCP policies and the read-only mount are enforced by the runtime.

### Managed permissions

When a `hardening_*` option is enabled, the app writes the matching rules into `/data/home/.config/opencode/opencode.json` **at every start**. The HA-MCP deny and its read allows (`permissions`) and the 27 HA-MCP write policies (`ha-mcp_<tool>:*`, `policies`) are **unconditional** — written on every start whatever the options. The options control what is **written**; rules already written stay in `opencode.json` when an option goes back to false (an identical user rule cannot be told apart).

```jsonc
"policies": [
  { "action": "tool.use", "resource": "ha-mcp_ha_set_integration:*", "effect": "deny" },
  { "action": "tool.use", "resource": "read:/config/secrets.yaml", "effect": "deny" },
  { "action": "tool.use", "resource": "edit:/config/secrets.yaml", "effect": "deny" },
  { "action": "tool.use", "resource": "read:/config/.storage/*", "effect": "deny" },
  { "action": "tool.use", "resource": "read:/data/options.json", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:*secrets.yaml*", "effect": "deny" },
  { "action": "tool.use", "resource": "grep:*", "effect": "deny" }
]
```

Policies are evaluated after the permission rules, after agent rules and after saved approvals, and they can only deny — never grant. That is what makes them hold when a project-level `opencode.json` (which the assistant is able to write in `/share/opencode`) tries to widen the rules.

The workspace `opencode.json`, `opencode.jsonc` and the `.opencode/` directory are themselves **refused in read and write**. A project configuration is not just a set of rules: its variables support `{file:…}` substitution, which the loader resolves outside every tool permission and can inject into an agent's system prompt; and `.opencode/` holds the project's skills, whose text is injected into the agent's own context. Denying them removes the assistant's ability to author that input. A configuration or skill you write yourself is of course still loaded — the deny covers the tools, not the runtime.

`grep` is denied under `hardening_deny_secrets` because its permission resource is the search **pattern**, not the path: a path-based rule is never consulted, so the tool could quietly pull secret values into the model context. On a fresh install with `hardening_deny_secrets` off, use the shell (`rg`) for a search; if the option was on, the written shell rules stay and must be removed manually. `hardening_ask_shell` is the real control there.

`hardening_deny_paths` covers the secrets that live outside `secrets.yaml`: a Zigbee2MQTT `configuration.yaml`, an ESPHome `secrets.yaml`, anything readable under `/config`. Each absolute path gets `read`/`edit` denies, the matching non-overridable `tool.use` policies, and a shell pattern on the literal path. The app keeps a record of the paths it applied (`.ha-opencode-extra-paths.json`, mode `600`, under `/data`) so that **removing a path from the option also removes its rules** at the next start — otherwise they would stay active, invisible, and you would keep being denied a file you thought you had released.

If a policy cannot be applied at start (invalid JSON), the app backs the file up as `opencode.json.invalide.<date>` and rewrites a clean one rather than running without rules; a failed rewrite stops the app instead of leaving it unprotected.

### What these rules do not protect

Stated plainly, because the alternative is a false sense of safety:

- **Permissions are a guardrail against accidents, not a confidentiality boundary.** A symlink created inside the workspace (`ln -s /config/secrets.yaml /share/opencode/x.yaml`) is read as a workspace path; the `deny` on `/config/secrets.yaml` is not consulted. This was measured, not assumed.
- **`glob` is gated by its pattern too**, so it can list names under `/config/.storage`. It never returns file contents, which is why it stays enabled.
- **The `shell` rules are matched at the start of the command:** a `bash`/`cd`/`env` prefix is refused, but a glob inside the arguments (`wc -l /config/secret*.yaml`), a variable (`F=…; cat $F`), or anything the matched path then accepts still evades them. `hardening_ask_shell` is the only broad control.
- **The read-only app protects integrity, not confidentiality**: it makes writes impossible, it does not hide a single byte.
- **The API password is within reach of a shell.** The server and the tools run as the same root user: `opencode service get password` (and, before 0.8.7, an exported variable) returns the API secret, and the API's own shell endpoint does not go through the tool rules. Denying the shell is the only containment available today; the real fix is running the agent under a different identity.

If a secret was ever displayed to the model, no permission change makes it safe again — rotate it. Treat anything the assistant could read as disclosed.

### Home Assistant side (HA-MCP)

What the assistant may change **through HA-MCP** is configured in HA-MCP; since 0.11.1 the app also refuses the HA-MCP write tools globally — among the shipped agents, only `ha-writer` keeps `ha_call_service` and `ha_config_set_dashboard` (six tools); an agent-level `allow` can override it (ADR-0023, ADR-0044):

- enable **Read Only Mode**;
- define per-tool approval policies (`ha_manage_security_policy`);
- or point `ha_mcp_url` at the `/readonly` endpoint of your server.

Effectively, every HA-MCP write tool is refused by the emitted rules;
`ha_call_service` and `ha_config_set_dashboard` are the exceptions (six tools),
permission-gated for `ha-writer`; a project configuration can re-allow them —
accepted residual (ADR-0023, ADR-0044). The other three dashboard write siblings
(`ha_config_delete_dashboard`, `ha_config_set_dashboard_resource`,
`ha_config_delete_dashboard_resource`) are held by non-overridable policies
(ADR-0044).

To **block** HA reads, use a `ha-mcp_ha_*` **deny**: it is effective for `plan`,
`build` and an agent without a read allow. The shipped `assist`, `coder`,
`orchestrator` and `ha-writer` agents redeclare their own reads and are **not**
blocked by a root deny; to block them, disable the agent (`*_agent_enabled`) or
edit its definition. To **gate** (ask) HA reads, name a read pattern explicitly
— `ha-mcp_ha_get_*`, `ha-mcp_ha_config_get_*`, `ha-mcp_ha_config_list_*`,
`ha-mcp_ha_list_*`, `ha-mcp_ha_search` or `ha-mcp_ha_eval_template`; gating has
the same limit: the agent read allows win for the shipped agents, and a broad
`ha-mcp_ha_*` ask is not a gate. A global `* ask` becomes `allow` on HA reads
and `deny` on HA writes; a `* deny` is overridden on HA reads. None of these
globals is a reliable HA control.

### Other precautions

- 🔑 One shared password, no per-user accounts: at least 16 characters, long and random — the app refuses to start with a shorter one. Rotate it if needed.
- 🙈 The API password is never written to the logs: the service configuration is written directly (`service.json`, mode `600`), and any historical occurrence in the service log is redacted at start.
- 🔗 **Pair the tunnel immediately.** Until the GitHub account is confirmed, `code tunnel` prints a device code (`https://github.com/login/device`) in the app log. Anyone who can read that log and reach GitHub before you can claim the tunnel name — and a claimed tunnel is a shell in this container. Complete the pairing right after the first start, and re-check the tunnel list on your account (`code tunnel list`) if you ever suspect a takeover.
- 🚦 If you expose the app through a tunnel, add **rate limiting** on the authentication paths.
- 🌍 A public hostname is discoverable through certificate transparency logs: treat it as public.
- 📦 The container has no access to the host, Docker or systemd.
- 🙈 Never share `opencode_password` or `ha_mcp_url`: the MCP URL contains a token.

## 🔏 Image provenance

Published images are signed with **cosign keyless** (Sigstore): each architecture and the multi-arch index. The signature is tied to this repository's `build.yml` workflow and to the commit that built the image; the base image reference and digest are recorded as OCI labels (`org.opencontainers.image.base.name` and `.digest`). CI verifies the signatures before creating a release.

```bash
cosign verify ghcr.io/edenglish92/opencode-vscode-tunnel:<version> \
  --certificate-identity-regexp 'https://github.com/Edenglish92/ha-opencode/.github/workflows/build.yml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

No key to manage: signatures are recorded in Sigstore's transparency log. The Supervisor does not check them — this is a guarantee for you and for CI, not an automatic gate at install time.

Each architecture also carries two signed attestations: an **SPDX SBOM** (the packages inside the image) and a build **provenance** predicate (repository, commit, workflow, base image). Attestations are attached per architecture:

```bash
cosign verify-attestation ghcr.io/edenglish92/amd64-opencode-vscode-tunnel:<version> \
  --type spdxjson \
  --certificate-identity-regexp 'https://github.com/Edenglish92/ha-opencode/.github/workflows/build.yml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Use `--type slsaprovenance` for the provenance, and `cosign download attestation <image> --predicate` to read the SBOM itself.

## 🧭 Architecture

```
Client (app / browser)  ──► Cloudflare / local      ──► OpenCode service :4096
Client (VS Code)        ──► Microsoft dev tunnel    ──► code tunnel

                 /share/opencode  (shared workspace)
                 /config          (Home Assistant configuration)
                 /data            (private app state: sessions, config, auth)
```

## 🛠️ Maintenance

- **OpenCode**: change `opencode_version` and restart; empty follows the pin shipped in the image, `x.y.z` pins explicitly, `latest` takes the highest stable `v2.x` release. The binary is downloaded only when the version changes. A weekly workflow moves the image pin (`OC_PIN` in `run.sh`) to the latest stable `v2.x` release by pull request (ADR-0018/0037), so an app update moves the running version without becoming `latest`.
- **VS Code CLI**: compared with the current stable commit at every start, replaced automatically when it changes.
- **Download integrity**: both binaries are verified against the `sha256` published by their vendor (the GitHub release asset digest for OpenCode, the VS Code update API for the CLI) before extraction. A mismatch rejects the archive and keeps the installed binary; a first install with a mismatch stops the app.
- **App**: `Check for updates` → `Update` after a `config.yaml` change; `Rebuild` for code changes.
- **Monthly refresh**: a scheduled workflow bumps the patch version of **all three apps** on the 1st of each month, resolves the Debian base digest at build and passes it as `ref@digest`, exports `DEBIAN_FRONTEND=noninteractive` for both apt blocks and runs `apt-get -y upgrade` in the first (`opencode_vscode/Dockerfile:19-31,37-45`, ADR-0074) before installing the other packages and refreshes the library pins (Node within its current major, ShellCheck, Playwright and PptxGenJS through `package.json`/`package-lock.json`), then publishes fresh images; the build removes `npm`/`npx` from the runtime image (`Dockerfile:142-143`, ADR-0074). A failed pin fetch warns and leaves that pin unchanged. A delayed scheduled run is skipped when a `chore: monthly refresh` commit already exists since the 1st of the month 00:00 UTC and `force` is not `true` (`maintenance.yml:449-475`); a failed history read fails closed, and an urgent manual `workflow_dispatch` passes `force=true` (`maintenance.yml:13-18`). Dependabot keeps the GitHub Actions up to date, and every action is pinned by commit SHA.
- **Scheduled-workflow fallback**: because the GitHub scheduler is best effort (Q-16), `/etc/github-fallback.sh monthly|weekly` (`opencode_vscode/github-fallback.sh:20,44-45,60-72,76-84,93-151`) reads the repository `actions/runs` through `/etc/github-api.sh` and dispatches `maintenance.yml` (from the 1st of the month 00:00 UTC) or `vuln-scan.yml` (from the last Thursday 00:00 UTC) through `/etc/github-dispatch.sh` only when no matching run exists; it stops on the first page containing a match (`:108-111`), an API read error or invalid JSON exits 1 without dispatching (`:98-107`), the 10-page cap exits 1 without dispatching only when no match and the window is not covered (`:131-133`), and a dispatch failure exits 1 (`:146-148`). Two OpenCode `shell` automations run it: `github-mensuel` on the 2nd at 06:45 and `github-scan` on Friday at 08:00 (Europe/Paris), logging through `scripts/automation-log.sh` (ADR-0071).

  The chain is explicit, because a commit pushed with `GITHUB_TOKEN` does **not** trigger workflows: the refresh job dispatches Lint on the new commit, waits for a new run (id different from the previous one) whose `head_sha` equals `sha` to succeed, then dispatches Build with the same `sha` (`maintenance.yml:598-667`, `opencode-refresh.yml:318-387`), because a Lint run started by `workflow_dispatch` with `GITHUB_TOKEN` emits no `workflow_run` (ADR-0073). Build requires a successful Lint for that SHA (`build.yml:66-71`) and publishes the image for `amd64` and `aarch64`. A manual Build run is accepted only for a commit that already has a successful Lint run, and a final job fails if the version tag is missing from the registry. To re-run after a failure: `gh workflow run lint.yml --ref main`, wait for it, then `gh workflow run build.yml --ref main -f sha=<sha>` (or re-run the failed Build job from the Actions tab).
- **Vulnerability scan**: a weekly workflow scans both published architecture images with a pinned Trivy and fails on a fixable HIGH or CRITICAL vulnerability; it patches nothing. Only the 28 Go findings on `usr/bin/tempio` — a binary shipped by the Home Assistant base image — are exempted, through `.trivyignore.yaml` passed with `--ignorefile` and expiring 2027-03-31 (ADR-0074); everything else stays blocking. It uses a distinct exit code to tell a vulnerability result from a scan error, skips an architecture whose version tag is not published yet, and fails if no image can be scanned. The Friday fallback dispatches it when no run exists since Thursday and a duplicate scan is harmless (ADR-0071). For an urgent fix, dispatch `Monthly refresh` manually with the `force=true` input when the month has already been refreshed (`maintenance.yml:13-18,449-475`), then install the release wave. The store update is manual: take a Home Assistant backup before the wave, update the read-only and family apps first, the read-write app last.
- **Changelog**: `CHANGELOG.md` is mirrored into each app folder, because the Home Assistant update dialog reads it there. CI fails if the copies diverge.
- **Review gate (repository)**: `bash scripts/install-review-gate.sh [--force]` sets `core.hooksPath=.githooks`. Existing `.git/hooks` are then ignored: the installer lists them and refuses without `--force`. When an attempt returns no verdict (empty output, invalid JSON, missing `REVIEW_GATE` line), the gate retries once (`REVIEW_GATE_RETRY`, default `1`; `0` disables), then fails closed. A present verdict ends the loop: a `BLOCK` is never replayed, and a `PASS` with a non-zero exit code or invalid JSON is refused with no receipt; `.review-gate/last.json` (`verdict`, `hash`, `session`, `at`, `attempts`) is local, git-ignored and not committed (ADR-0026).
- **Backups**: Home Assistant backups include the app's `/data` (sessions, configuration, tunnel auth).
- **Changelog**: [CHANGELOG.md](CHANGELOG.md), and the [releases](https://github.com/Edenglish92/ha-opencode/releases) carry the same notes.

## 📄 License

MIT — see [LICENSE](LICENSE).

Third-party components: OpenCode (MIT). The VS Code CLI and server are downloaded at runtime and subject to Microsoft's license terms.

<div align="center"><sub>Built for Home Assistant OS · Made to keep your editor and your assistant in one place.</sub></div>
