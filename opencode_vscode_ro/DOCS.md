# OpenCode VS Code Tunnel (read-only)

Variant of **OpenCode VS Code Tunnel** built from the **same image** and the **same version**, with a single difference: `/config` is mounted **read-only**.

| | Standard app | This app |
| --- | --- | --- |
| `/share/opencode` | read-write | read-write |
| `/config` | read-write | **read-only** |
| Default tunnel | `opencode` | `opencode-ro` |
| Options | 29 | 27 (no Workers AI token options) |

## What changes

- **For the agent**: it can read the Home Assistant configuration and read through the API and MCP; MCP writes are refused by the app since 0.11.1, and `ha-writer` is disabled in this profile. `git-writer` and `github-writer` are disabled too: no commit, push or GitHub API call by default. It cannot modify `configuration.yaml`, `esphome/`, `custom_components/`, `custom_templates/` or `www/`. The read-only `docs-checker` is provisioned (`docs_checker_agent_enabled`, default `true`): it proves documentation claims and writes nothing. The `playwright` capture subagent is also provisioned (`playwright_agent_enabled`, default `true` in this profile too, ADR-0046, ADR-0047): it runs only `/etc/playwright-capture.sh` for the deck, local HTML/SVG/images (`page`), PDF (`pdf`) and PPTX/ODP (`office`), whose output stays in the workspace (`/share/opencode/presentations/cyber-2026-12/shots/` for the deck, `/share/opencode/captures/` for the other captures), never in `/config`; no edit, no Home Assistant tool. The `image` subagent is disabled in this profile (`image_agent_enabled: false`, no Workers AI token options; ADR-0081).
- **For you**: in this app, **VS Code and its terminal cannot write to `/config` either**. The whole container is read-only. To edit files, use Samba (`config`), File Editor or Studio Code Server — or install the standard app.
- A dashboard declared in YAML cannot be edited; a dashboard's storage configuration is written through `ha-writer` (ADR-0044), which is disabled by default in this profile.
- A component to copy into `/config/custom_components` (such as the `opencode_assist` integration) cannot be deployed **from this app**: install it through Samba or File Editor. Once installed, it works with this app since it communicates over HTTP.

This app is a choice of **reading and acting through the API**, not a "remote VS Code on the config". If you want to keep manual editing in VS Code, take the standard app with `hardening_deny_secrets`.

## Installation

1. HA → Settings → Apps → **Store** → ⋮ → **Repositories**: `https://github.com/Edenglish92/ha-opencode` — or [add the repository in one click](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FEdenglish92%2Fha-opencode).
2. Install **OpenCode VS Code Tunnel (read-only)**.
3. Set `opencode_password` (**16 characters minimum**), start, then follow the tunnel authentication in the log. Pair immediately: until the account is confirmed, the code shown in the log lets anyone who reads it claim the tunnel (and therefore a shell in the container).

Both apps can coexist: `/data` is separate and the default tunnel names differ.

## Hardening

The `hardening_*` options remain available. In read-only mode, `hardening_ask_config_edit` has no effect (writes fail anyway), and `hardening_deny_secrets` keeps protecting `secrets.yaml`, `.storage` and `/data` on **both** read and write, and disables the `grep` tool.

⚠️ The read-only mount protects **integrity**, not **confidentiality**: the agent still reads `/config`, including through a symlink placed in the workspace or, on a fresh install with `hardening_deny_secrets` off, a shell search (`rg`); if the option was on, the written shell rules stay and must be removed manually. The `grep` tool itself is disabled by default. See "What these rules do not protect" in [`opencode_vscode/DOCS.md`](https://github.com/Edenglish92/ha-opencode/blob/main/opencode_vscode/DOCS.md).

Hardening of writes **through MCP** is configured in HA-MCP: *Read Only Mode*, per-tool policies (`ha_manage_security_policy`) or the `/readonly` endpoint. Since 0.11.1 the app also refuses the HA-MCP write tools globally; in this read-only profile `ha-writer` is disabled in the shipped configuration, so there is no MCP write path; `ha_writer_agent_enabled` can re-enable it, and an agent-level `allow` can reopen `ha_call_service` and `ha_config_set_dashboard` (ADR-0023, ADR-0044); the other three dashboard write siblings (`ha_config_delete_dashboard`, `ha_config_set_dashboard_resource`, `ha_config_delete_dashboard_resource`) are held by non-overridable policies, among the 27 named write tools (ADR-0044).

The two writers are opt-in here as well: `git_writer_agent_enabled` and `github_writer_agent_enabled` default to `false`. Enabling `git-writer` makes it call `/etc/git-writer.sh` (a `shell` rule matched at the start of the command: a guardrail, not isolation, ADR-0020); the repository must already be on the working branch, since the wrapper creates no branch; it pins `#!/bin/bash -p` (never `env`) and its `PATH`, assainit l'environnement (variables exportées supprimées par énumération, fonctions exportées retirées, `HOME` fixé à `/data/home` (valeur de `run.sh`), jamais lu depuis l'environnement ni depuis `/etc/passwd`, `GIT_CONFIG_NOSYSTEM=1`), validates the current branch and files, stages with `--literal-pathspecs`, runs the image gate `/etc/review-gate.sh` with `REVIEW_GATE_NO_REUSE=1` (via `env`), accepts only the receipt named by that gate output, commits and pushes `origin`; si `git push` échoue après le commit, le commit reste local et le push se fait à la main ; le wrapper n'offre pas de chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent; enabling `github-writer` makes it call `/etc/github-api.sh`, which pins its `PATH`, reads the PAT with `git credential fill` (askpass neutralised) and never exposes it to the agent context, `argv` or a log; its `read` covers `/share/opencode/*` and `/tmp/opencode/*` because the body path is free, while `/etc`, `/proc`, `/config`, `/data` and the secrets are refused (ADR-0024). `LD_PRELOAD` and any code run as the app user are out of scope (ADR-0020, ADR-0024): `bash -p` closes `BASH_ENV`/`ENV`/inherited functions, not a loader. The repository `/share/ha-opencode`, the workspace `/share/opencode` and `/tmp/opencode` are distinct trees: a file outside the repository is refused by `git-writer`, a body outside the workspace or `/tmp/opencode` by `github-writer`. Verifiable bounds: `--no-renames` in the index check, `.git` refused as a file or a directory, roots resolved with `realpath` before comparison, timeouts (API 10/60 s, push 120 s).

`github-writer` opens the pull request; merging into `main` stays a human decision — the wrapper exposes no `merge` subcommand and the agent interface is `read`, `comment`, `pr` only (ADR-0024). Dispatch for the scheduled-workflow fallback lives in a separate `/etc/github-dispatch.sh` wrapper (`opencode_vscode/github-dispatch.sh:6,64-77,100-118`), used only by `/etc/github-fallback.sh` (ADR-0071) and outside the agent's allowed path.

After a documentation change, the orchestrator runs `docs-checker`: a `DOC_CHECK: BLOCK` goes back to the `coder`, then the `reviewer`/gate decides. It is advisory and writes no receipt (ADR-0025).

The capture subagent `playwright` (`playwright_agent_enabled`, default `true` here too) calls one anchored `shell` allow, `/etc/playwright-capture.sh*`; the wrapper accepts `deck` (`--only`, `--no-mobile`, `--reduced-motion`), `page` (HTML/SVG/image, Chromium, no network), `pdf` and `office` (PPTX/ODP via LibreOffice/Poppler) with bounded options (viewport 200–4096, wait 0–15000 ms, 20 pages max, DPI 72–300) and help, confines files under `/share/opencode`, refuses `--deck`/`--out` and writes only `/share/opencode/captures/` (or the deck's `shots/`), never `/config`; the image carries Node (`ARG NODE_VERSION`), Playwright/PptxGenJS (`package.json` + `package-lock.json`) and Chromium (`/opt/ms-playwright`, `PLAYWRIGHT_BROWSERS_PATH`), Poppler and LibreOffice Impress (ADR-0046, ADR-0047); `npm`/`npx` are removed from the runtime image after the build (`opencode_vscode/Dockerfile:140-141`, ADR-0074).

## Review gate

The review gate is the same as in the standard app: BLOCK if and only if at least one finding is classified `bloquant`; `scripts/test-review-gate-verdict.sh` covers the verdict parser; a timeout prints `revue expiree` and blocks. En mode `precommit`, la gate hache l'index : lancer la gate sans `git add` rend un `PASS (recu existant)` sur l'ancien arbre, qui ne vaut rien pour le commit à venir. The default timeout is 1800 s (`REVIEW_GATE_TIMEOUT`). A missing verdict (empty output, invalid JSON, no `REVIEW_GATE` line) triggers one retry (`REVIEW_GATE_RETRY`, default `1`; `0` disables) after 2 s, then fails closed. A present verdict ends the loop: a `BLOCK` is never replayed, and a `PASS` with a non-zero exit code or invalid JSON is refused, with no receipt. `.review-gate/last.json` (`{verdict, hash, session, at, attempts}`) is local, git-ignored and never committed; CI recomputes the diff hash and checks the committed receipt (ADR-0026).

## Full documentation

Options, architecture, pairing, MCP, troubleshooting: [`opencode_vscode/DOCS.md`](https://github.com/Edenglish92/ha-opencode/blob/main/opencode_vscode/DOCS.md).
