# OpenCode VS Code Tunnel

Home Assistant app (HAOS) that runs, in a single container:

- an **OpenCode server** (managed service, API + web interface), reachable locally and, optionally, through Cloudflare;
- a **VS Code tunnel** (`code tunnel`, GitHub authentication), usable from `vscode.dev` or VS Code Desktop;
- a **shared workspace** (`/share/opencode`) so the OpenCode extension and the server see the same paths.

The repository ships **three apps built from the same image**:

| App | `/config` | Use |
| --- | --- | --- |
| **OpenCode VS Code Tunnel** | read-write | Full access: you (VS Code, terminal) **and** the agent can modify files, including `configuration.yaml`, ESPHome and custom components. **Recommended**, with the hardening options. |
| **OpenCode VS Code Tunnel (read-only)** | **read-only** | No file editing, neither by the agent nor by you. Everything goes through the API and MCP. |
| **[OpenCode Atelier Famille](../opencode_vscode_famille/DOCS.md)** | **none** (no `/config`, no `/share`) | Family workshop: no VS Code tunnel or MCP, portal with per-person accounts and TOTP, `atelier` agent and its wrappers; see [its DOCS](../opencode_vscode_famille/DOCS.md). |

The read-only mount applies to the **whole container**: VS Code, its terminal and scripts all see the same `/config` as read-only. The read-only app is therefore not "the same app with guardrails for the AI": it also prevents manual editing from VS Code. It suits consultation and API-driven actions; files are then edited through Samba, File Editor or Studio Code Server.

Consequence for a Home Assistant component (such as the optional `opencode_assist` integration): copying it into `/config/custom_components` **from the app** requires the read-write app. With the read-only app, install it through Samba or File Editor; once installed, the component works with either of the two Home Assistant profiles since it talks to the app over HTTP (the family app has no Home Assistant integration).

Designed for aarch64 (Raspberry Pi 4/5) and x86_64: the runtime detects the architecture. The container has no access to the host, Docker or systemd.

## Architecture

```
Client (vscode.dev / VS Code Desktop) ──► Microsoft tunnel ──► code tunnel (container)
Client (OpenCode app / browser)       ──► Cloudflare        ──► OpenCode service :4096
                                                                   │
                                          /share/opencode (workspace, rw)
                                          /config         (HA config, rw or ro depending on the app)
                                          /data           (private app state)
```

Two supervised processes in the container:

- `code tunnel` (background task, restarted automatically);
- the **managed OpenCode service** (`opencode service`), polled every 30 s and restarted if the port stops responding. Service logs are copied into the app log.

## Requirements

- Home Assistant OS, **aarch64** (Raspberry Pi 4/5) or **amd64** architecture.
- A **GitHub** (or Microsoft) account for the VS Code tunnel.
- Outbound Internet access on 443.
- Optional: a Cloudflare domain for mobile access, and an API key from a model provider.

## Installation

1. HA → Settings → Apps → **Store** → ⋮ → **Repositories**: add `https://github.com/Edenglish92/ha-opencode` — or [add the repository in one click](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FEdenglish92%2Fha-opencode).
2. Install **OpenCode VS Code Tunnel** (read-write) or **OpenCode VS Code Tunnel (read-only)**.
3. Fill in the options (at least `opencode_password`) and start.
4. On first start, the log shows a `https://github.com/login/device` URL and a code. Enter the code with the GitHub account: the tunnel takes the name set in `tunnel_name`.

   ⚠️ **Pair immediately.** Until the account is confirmed, that code stays in the app log: anyone who reads it on `github.com/login/device` before you can claim the tunnel name, and a claimed tunnel is a shell in the container. Check the account's tunnel list (`code tunnel list`) if in doubt.
5. Open `https://vscode.dev/tunnel/<tunnel_name>/share/opencode`.

All three apps can coexist: they have their own `/data` and their own entry
points (tunnels `opencode` / `opencode-ro`, family portal on its HTTPS route).

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `tunnel_name` | text | `opencode` | VS Code tunnel name. The URL becomes `https://vscode.dev/tunnel/<name>`. Defaults to `opencode-ro` in the read-only app. |
| `accept_license` | boolean | `true` | Accepts the VS Code server license terms (`--accept-server-license-terms`). |
| `opencode_password` | password | empty | **Required.** Basic auth password for the OpenCode API (user: `opencode`), **16 characters minimum**. Empty or too short = the app refuses to start. |
| `public_url` | text | — | Public URL used by `opencode-pair` to build pairing links (e.g. `https://opencode.example.com`). The app must be restarted after a change. |
| `ha_mcp_url` | password | empty | Full URL of the remote `ha-mcp` MCP server (contains a token). Empty = the `ha-mcp` key is removed from the OpenCode configuration. |
| `opencode_version` | text | empty | OpenCode version to install. Empty follows the version pinned in the image (`OC_PIN` in `run.sh`, raised weekly by pull request, ADR-0018/0037): an app update then moves the running version. `x.y.z` pins explicitly; `latest` picks the highest stable `v2.x` release from the GitHub release list at start. The option is optional in the schema (`str?`, ADR-0037): a configuration that omits it behaves exactly like an empty value. |
| `default_agent` | text | `plan` | Default agent written to `opencode.json`. Empty = key unchanged. |
| `default_model` | text | empty | Default model, as `provider/model` (e.g. `opencode-go/deepseek-v4.1-flash`). Empty = key unchanged. |
| `builtin_agents` | text | `full` | `full` keeps OpenCode's built-in agents enabled. `read_only` disables `build` (its tools reach outside the workspace by default, and it carries none of the app's global denies) and `general` (a broad-access subagent); `plan` and `explore` stay available (read-only), and so do the hidden `compaction`, `title` and `summary` agents, whose documentation does not say they accept `disabled`. The merge program writes both keys: `read_only` writes `disabled: true`, `full` writes `disabled: false`, so going back to `full` clears a previous `true`. The value name describes the resulting posture — no built-in agent able to write — not a permission change: `build` and `general` are removed, not restricted to read-only. |
| `hardening_deny_secrets` | boolean | `true` | Denies **read and write** on `secrets.yaml`, `.storage` and the listed `/data` paths (options, OpenCode config/state, credentials, history; only `~/.opencode/plan` stays reachable, for the Plan agent); the broad `/data` permission is a guardrail, not a boundary. Also blocks, on the shell side, commands that mention those paths or the app's credential files (`~/.config/opencode`, `~/.local/share/opencode`, `~/.vscode/cli`, `~/.copilot`, `~/.git-credentials`, `~/.opencode-client.env`); disables the `grep` tool. Critical rules are also written as non-overridable *policies*. Disabling stops writing the rules; the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). |
| `hardening_ask_config_edit` | boolean | `true` | Asks for confirmation before any edit under `/config` by the agents **other than `coder`**. The `coder` always asks for a `/config` edit, whatever this option: it is a rule of the agent, not of the option. Disabling stops writing the rules; the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). |
| `hardening_ask_shell` | boolean | `false` | Poses a **global** `shell *` ask rule, which covers `plan`, `build` and any agent without a shell rule. The shell `allow` rules of `orchestrator`, `coder`, `git-writer`, `github-writer`, `memory-writer`, `playwright` and `image` are turned into `ask`; their `deny` rules stay after and win, so an orchestrator command outside its whitelist stays denied. A user agent that allows the shell itself keeps its `allow`: the option is a default, not a barrier. No user agent is modified. Disabling stops writing the rules; the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). The root `shell * ask` stays in `opencode.json` when the option is off; the conversion of those shipped agents is re-evaluated at each start and disappears with the option (their definitions are rewritten from the image). |
| `hardening_deny_paths` | list | `[]` | Absolute paths denied for read and write, for secrets outside `secrets.yaml` (e.g. `/config/zigbee2mqtt/configuration.yaml`, `/config/esphome/secrets.yaml`). Applied through non-overridable policies; removing a path removes its rules on the next start. A literal path covers only that path: use a glob (`/config/private/*`) to cover a directory. |
| `seed_agents_md` | boolean | `true` | Creates `/share/opencode/AGENTS.md` on first start **if absent**; never overwrites it. |
| `install_opencode_extension` | boolean | `true` | Installs the **OpenCode V2** VS Code extension in the server on first start if missing. |
| `assist_agent_enabled` | boolean | `true` | Provisions the **`assist`** agent (read-only, 13 read-only MCP tools) in `opencode.json`. |
| `retrieval_agent_enabled` | boolean | `true` | Provisions the read-only **`retrieval`** subagent (documentary, configuration and public web search: `read`, `glob`, `skill`, `external_directory`, `webfetch` on `https://*`, `websearch`; no shell, edit, MCP or subagents; `steps: 28`). |
| `reviewer_agent_enabled` | boolean | `true` | Provisions the read-only **`reviewer`** subagent (adversarial review on a fixed corpus, `steps: 24`; one read-only MCP tool, `ha_get_skill_guide`; no shell, edit, subagents or web). |
| `orchestrator_agent_enabled` | boolean | `true` | Provisions the **`orchestrator`** primary (routes search/review/writes/HA; verifies; it does not use edit or a service call, and its diagnostic shell is a filter). It is available but **not** the default: set `default_agent: orchestrator` to use it. |
| `coder_agent_enabled` | boolean | `true` | Provisions the **`coder`** subagent (edits code, scripts and YAML; `/config` edits ask; shell allowed; no MCP write). |
| `ha_writer_agent_enabled` | boolean | `true` | Provisions the **`ha-writer`** subagent (approved `ha_call_service` or dashboard write, six tools, reads state before/after; no edit or shell; ADR-0044). |
| `git_writer_agent_enabled` | boolean | `true` | Provisions the **`git-writer`** subagent (one `shell` allow on `/etc/git-writer.sh`, matched at the start of the command: a guardrail, not isolation; the repository must already be on the working branch, the wrapper creates no branch; it pins `#!/bin/bash -p` and its `PATH`, assainit l'environnement (toutes les variables exportées sauf `PATH`/`PWD`/`SHLVL`/`OLDPWD`/`_` sont supprimées par énumération, les fonctions exportées retirées, `HOME` fixé à `/data/home` (valeur de `run.sh`), jamais lu depuis l'environnement ni depuis `/etc/passwd`, `GIT_CONFIG_NOSYSTEM=1` posé ; le wrapper ne pose pas `GIT_CONFIG_GLOBAL` (héritée, elle est supprimée : git utilise `$HOME/.gitconfig` et `~/.git-credentials`)), validates the branch and files, stages with `--literal-pathspecs`, runs the image gate `/etc/review-gate.sh precommit` with `REVIEW_GATE_NO_REUSE=1` (via `env`, jamais exporté), accepts only the receipt named by that gate output, commits and pushes `origin`; si `git push` échoue après le commit, le commit reste local et le push se fait à la main ; le wrapper n'offre pas de chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent; no `read`/`glob`/`external_directory`/`skill`/`edit`, no direct git). |
| `memory_writer_agent_enabled` | boolean | `true` | Provisions the **`memory-writer`** subagent (one `shell` allow on the literal `/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md`; the allowlist is fixed in the script — `PLAN-ADDON.md`, `MEMORY/INDEX.md`, `MEMORY/QUESTIONS.md`, `EXPLOITATION.md`, `ROTATION-SECRETS.md`, `MEMORY/eval/**` — and every other path is refused; the documentation gate judges `EXPLOITATION.md` as it judges the plan, because the sheet's claims are commands (ADR-0042), and `ROTATION-SECRETS.md` as it judges them, because the sheet carries the secrets inventory and rotation procedures (ADR-0059); it commits on `master` with no remote and no push, the agent's literal allow does not include `--dry-run`, and the `orchestrator` may route to it; no `read`/`glob`/`edit`/`skill`/MCP/direct git; the wrapper deletes the message file after a successful commit and keeps it on failure, on `--dry-run`, or when the path given or resolved falls inside the repository — a symlink placed in the repository included, and fail closed when canonicalisation fails (`memory-writer.sh:633-667`, ADR-0107). `false` in the read-only profile. |
| `github_writer_agent_enabled` | boolean | `true` | Provisions the **`github-writer`** subagent (only `/etc/github-api.sh`: read, comment or PR on `Edenglish92/ha-opencode`; `--dry-run` default, `--apply` explicit; `read` covers `/share/opencode/*` and `/tmp/opencode/*` because the body path is free, with `/etc`, `/proc`, `/config`, `/data` and the secrets denied; no `glob`; the PAT never reaches the context, `argv` or a log). Dispatch for the scheduled-workflow fallback lives in a separate `/etc/github-dispatch.sh` wrapper (`opencode_vscode/github-dispatch.sh:6,64-77,100-118`), outside this agent's single `/etc/github-api.sh *` allow (ADR-0071). |
| `docs_checker_agent_enabled` | boolean | `true` | Provisions the read-only **`docs-checker`** subagent (checks that every behavioural claim in a modified document is proved by a line of code or configuration; `read` and `glob` anywhere the external-directory rule reaches, minus the denied paths — among them `/share/opencode/opencode.json`, its `jsonc` variant and `.opencode`, in absolute and relative form, plus `/config/*`, `/data/*`, `/etc/*`, `/proc/*`, `/sys/*`, `*secrets.yaml`, `*/.git` and `*/.git/*`, `*/.storage` and `*/.storage/*`, `*/.git-credentials`, `*.env` and `*.env.*` — the `deny` rules placed **after** the `read *`/`glob *` allow, because the agent's working directory is `/share/opencode` and a relative workspace path is covered by no absolute allow; `external_directory` on `/share/opencode` and `/share/ha-opencode` only (bare path and contents); `skill`; no `shell`, `edit`, MCP, web or subagents; `steps: 40`; ends with `DOC_CHECK: PASS\|BLOCK`). For code commits it stays advisory and writes no receipt (ADR-0025); on a memory commit its non-PASS verdict stops `memory-writer` (ADR-0038), the gate keeping the decision. The gate passes the diff as an attachment (`--file`); `docs-checker` therefore gets no widened `/tmp` access — its `external_directory` covers the two shared trees only — and an unreadable attachment is a blocking finding, hence `DOC_CHECK: BLOCK`. |
| `playwright_agent_enabled` | boolean | `true` | Provisions the **`playwright`** subagent for local visual captures (`steps: 10`, `model: opencode-go/deepseek-v4.1-flash#low`). One `shell` allow only: `/etc/playwright-capture.sh*` (anchored at the start of the command); `read` and `glob` with the sensitive paths denied (`/config/*`, `/data/*`, `/etc/*`, secrets, `.storage`, `.git`, `.git-credentials`, `.env`), `external_directory` limited to `/share/opencode`; no `edit`, no `skill`, no subagent, no MCP. The wrapper accepts `deck [--only <liste>] [--no-mobile] [--reduced-motion]` (implicit when no subcommand is given or the first argument starts with `-`), `page <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]` (HTML/HTM/SVG/PNG/JPG/JPEG/WEBP, Chromium, no network), `pdf <fichier> [--pages <spec>] [--dpi <n>]` and `office <fichier> [--pages <spec>] [--dpi <n>]` (PPTX/ODP via LibreOffice headless and Poppler). Files are confined under `/share/opencode` (`realpath -e`, regular file, no `.git`, matching extension, outgoing symlink refused); options are bounded (viewport 200–4096 per side, wait 0–15000 ms, 1-based pages ≤ 20 without duplicates, DPI 72–300), `--deck`/`--out`, unknown options, duplicates and metacharacters are refused, and output is fixed to `/share/opencode/captures/` for `page`/`pdf`/`office` (`deck` keeps `presentations/cyber-2026-12/shots/`, and a symlinked `captures/` is refused); `-h`/`--help` lists the commands. The wrapper fails explicitly if the script, Node, Chromium, `pdftoppm` or `soffice` is missing. `true` in both Home Assistant profiles; `false` in the family profile (ADR-0046, ADR-0047). |
| `image_agent_enabled` | boolean | `true` | Provisions the **`image`** subagent for image generation — Cloudflare Workers AI by default, Muse Image 2 fallback (`steps: 10`, `model: opencode-go/deepseek-v4.1-flash#low`). One literal `shell` allow only: `/etc/atelier-image.sh` (no wildcard, no argument); `read`, `glob` and `edit` limited to `images/*` and `/share/opencode/images/*`, the sensitive paths denied after the allows, and no `external_directory`, `skill`, `subagent`, `webfetch`, `websearch` or MCP. The wrapper accepts the main mode only when its real cwd is `/share/opencode`: request `images/.atelier-image-request.json` (`jq` then Node validation, consumed), `/share/opencode/images/` created with mode `755` if missing and refused if it is a symlink, output `<name>.png` there; any other cwd is refused. Quota **20/day total** in the main app mode (per-account limit 20 and global limit 20; family keeps 8/day per account and 30/day global Workers AI plus Muse caps 10/day per account and 40/day global) in `/data/portal/image-quota.json` (UTC reset, mode `600`; `/data/portal` created mode `700`); the provider call is bounded to 30 s, JSON ≤ 4 MiB, base64 ≤ 3 MiB, JPEG ≤ 4096 px, converted offline to PNG by the image's Chromium; reads `atelier_image_token`/`atelier_image_account_id` from `/data/options.json`, never in the environment or `argv`; HTTP 402 still fails closed (`opencode_vscode/atelier-image.sh:118-150,163-171`, `opencode_vscode/atelier-image.mjs:154-183,217-231,739-791,809-840`). Both modes route Workers AI → Muse fallback on quota reached or HTTP 429 only, and `quality: "best"` → Muse direct, with the Muse key read via `opencode auth export` (no new option); since 0.35.0 the main app mode has the same routing with **no daily Muse spending cap** (family keeps 10/day per account and 40/day global) (ADR-0103). `true` in the read-write app; `false` in the read-only and family profiles (ADR-0079, ADR-0081, ADR-0103). |
| `atelier_image_token` | password | empty | Cloudflare Workers AI token read by `/etc/atelier-image.mjs` from `/data/options.json`; empty disables Workers AI image generation, and a non-`best` quota/HTTP 429 fallback requires Workers AI configured (so only an explicit `quality: "best"` reaches Muse); the Muse key is the OpenCode key, no new option (`opencode_vscode/atelier-image.mjs:154-183,825-831`). Never in the environment or `argv` (ADR-0079, ADR-0081, ADR-0103). |
| `atelier_image_account_id` | str | empty | Cloudflare account id (32 hexadecimal characters) for Workers AI; empty disables Workers AI image generation, same effect on the Muse fallback as the token (`opencode_vscode/atelier-image.mjs:154-183,825-831`; ADR-0079, ADR-0081, ADR-0103). |

The password and the MCP URL are never shown in the logs. The generated
configuration also carries the root key `username: "opencode"`
(`opencode_vscode/run.sh:815-817`), for the Basic-auth API clients (ADR-0051).
The `opencode_assist` component sends `Accept: application/json` on its calls
(`integrations/opencode_assist/api.py:166-173`,
`integrations/opencode_assist/config_flow.py:48-53`), as does the family portal
on its outgoing OpenCode requests (`opencode_vscode/family-portal.mjs:3417`);
both are OpenCode 2.6.x requirements (ADR-0051). The family portal UI itself
(documented in [opencode_vscode_famille/DOCS.md](../opencode_vscode_famille/DOCS.md))
ships the 0.14.2 accessibility/layout polish (44 px mobile targets, `theme.js`
loaded before `app.css`, visible focus, reduced motion and a single live
announcer; ADR-0064) and the 0.14.3 additions: a live activity status derived
from OpenCode assistant parts and shown in `#status` / `#typing-label`
(ADR-0065), five selectable design styles (`classic`, `flat`, `3d`, `glass`,
`paper`) applied before the stylesheet through `data-style` with a Design menu
on every page (ADR-0066), plus capture-driven layout fixes (`--bar-h` and
`--composer-h` measurements, toasts kept above « Revenir en bas », viewport-
contained mobile theme panel, truncated status text and service worker
`atelier-static-v6`). The 0.14.4 additions clarify the navigation
(`Ma galerie` for `/app/files`, `Fichiers des comptes` for `/admin/files`,
current page rendered as a non-clickable `span.nav-current[aria-current="page"]`
only on the exact `/app`, `/app/files`, `/admin` and `/admin/files` pages,
redundant `/admin` files link removed; `opencode_vscode/family-portal.mjs:1255-1272,1460,1534,1711,1809,1863,1892,1916`),
stretch the thread rename/delete actions to the full thread-item height
(`opencode_vscode/family-portal/app.css:734-756`), and add type filter and
sorting controls to `Ma galerie` (ADR-0067). The 0.14.5 addition embeds an
integrated viewer in `Ma galerie` (`#viewer-dialog`, hidden modal with backdrop,
`#viewer-close`, `#viewer-body`, `#viewer-meta`, `#viewer-position`,
`#viewer-prev`/`#viewer-next`/`#viewer-download`;
`opencode_vscode/family-portal.mjs:1581-1599`): a plain left click on `.file-name`
or the preview link `.file-preview-link` (wrapping the `<img>`) opens raster
images directly in `<img>`, SVG fetched same-origin and shown as
`data:image/svg+xml;charset=utf-8,…` in `<img>` (1 MiB cap, 401 → `/login`),
HTML fetched same-origin in a `sandbox="allow-same-origin"` iframe without
`allow-scripts` (portal CSP grants `frame-src 'self'` and
`font-src 'self' data:`, `opencode_vscode/family-portal.mjs:103-107`) and with a
`DOMParser`-injected CSP (`default-src 'none'; img-src 'self' data:; style-src
'self' 'unsafe-inline'; font-src 'self' data:; navigate-to 'none'; base-uri
'none'; form-action 'none'`, `<base>`/meta refresh removed, click/auxclick on
any `a`/`area` ancestor including SVG blocked in the frame, 1 MiB UTF-8 cap)
and `.pptx`/others in an information panel; Ctrl/Cmd/Shift/Alt and middle
clicks keep the native `<a download>` link, every card has `.file-download`,
and the viewer adds direct `#viewer-download`, keyboard navigation
(Escape/arrows, iframe relay), focus trap/restoration, `inert` background,
`body.modal-open`, five design styles, wrap-safe title/meta and 44 px mobile
targets (`opencode_vscode/family-portal/app.js:190-366,532-1807`,
`opencode_vscode/family-portal/app.css:1655-1908`); `/admin/files` gains the
same Type/Sort controls, selection and deletion in 0.14.6 (ADR-0069), and the
suite has 108 green tests (7 new in 0.14.6: 2 route tests at
`scripts/test-family-portal.mjs:2112-2281,2287-2442` and 5 UI tests at
`:11938-12928`; earlier 0.14.5 tests at `:10221-11617`; ADR-0068). The 0.14.6 addition adds selection and deletion to `Ma galerie`
(`.file-select`, `#gallery-select-all`, `#gallery-delete-selected`,
`#gallery-delete-dialog`; `POST /api/me/files/delete`) and the same Type/Sort
controls, multi-account selection and deletion to `/admin/files`
(`#admin-files-*`, `POST /api/admin/files/delete`), with confirmation modal,
`inert` background, focus restoration to an attached trigger or a stable
neighbour (`opencode_vscode/family-portal.mjs:1559-1580,1736-1757,3244-3271,3273-3315`,
`opencode_vscode/family-portal/app.js:532-1807`, `opencode_vscode/family-portal/app.css:1693-1776`,
ADR-0069). The 0.25.0 addition adds a `Télécharger la sélection` button and
two POST routes (`POST /api/me/files/download`, `POST /api/admin/files/download`)
that stream a stored ZIP of the selection (100 MiB cap, one ZIP at a time per
account, `X-Files-Skipped` header on the stream and on the 404/413 refusals,
no descriptor kept between entries, no new dependency;
`opencode_vscode/family-portal.mjs:4305-4514,4815-4849`,
`opencode_vscode/family-portal/app.js:953-1074`, ADR-0093). The 0.26.0
addition lists and serves files placed in account subfolders as relative paths
(`dossier/sous-dossier/fichier.ext`, up to 4 segments, no symlink, hidden
name, segment containing `..` or disallowed extension;
`family-portal.mjs:100-101,3784-3811,4147-4257`, listing capped at
`MAX_LISTED_FILES = 500` collected files and
`MAX_LIST_ENTRIES_VISITED = 2000` visited entries with one `lstat` per entry
and no `openAccountFile` per file, `:105-106,3057-3062,4159-4244`):
downloads and admin links decode/encode each path segment (`decodeFilePath`
`:4555-4570`, `openAccountParentDir` `:3914-3966`, `openAccountFile`
`:3968-4003`, `deleteAccountFile` `:4011-4042`, `encodeFilePath` `:2092-2097`,
`app.js:696-704`) and member/admin selection ZIPs and deletions accept the
same relative paths (`family-portal.mjs:4739-4810,4815-4849`); only `POST`
hits `/api/admin/files/delete` (`:7373-7392`, `GET` falls back to
`/api/admin/files*`) and `/api/me/files/delete` has no file-name collision
(`:7498-7514`); ADR-0094. The 0.28.0 addition makes folders navigable in both
pages (ADR-0096): `listAccountFiles` returns `{files, folders}` with sorted
real folder paths of 1–4 segments including empty folders, hidden/symlink
excluded, a 4-segment folder listed but not traversed, capped by
`MAX_LISTED_FOLDERS = 200` (`family-portal.mjs:107,1896-1941,4466-4576`);
`GET /api/me/files` and `/api/admin/files/<compte>` expose `folders`
(`:4851-4861,4928-4968`), `renderFilesPage`/`renderAdminFilesPage` render
escaped `li.folder > button.folder-open[data-path]` lists and breadcrumbs
(`:1948-2038,2200-2306`); recursively counted folder counters list only
`N fichier(s)` (no misleading “Dossier vide”), and nested admin `li.file` rows
start `hidden` so the initial server markup shows only root files. The client
keeps a per-view in-memory current path,
shows current sub-folders above current files, applies Type/Sort to the
current view, limits selection to visible files, clears selection on folder
navigation (per account on admin; Type/Sort clears all selection as before),
shows `Aucun fichier listé dans ce dossier.` for an empty view and bounds the
viewer to current files
(`opencode_vscode/family-portal/app.js:467-629,1266-2032,2034-2806`) with
44 px mobile targets and focus outlines (`opencode_vscode/family-portal/app.css:1890-2019,2787-2865`).
Tests `scripts/test-family-portal.mjs:18647-19313`; the atelier default turn
timeout rises to `DEFAULT_TASK_TIMEOUT_MS = 900000` ms with client
`AWAITING_MAX_MS = 960000` (`family-portal.mjs:36`, `app.js:2426`). The 0.29.0
addition adds confirmed recursive folder deletion (ADR-0097):
`POST /api/me/folders/delete` (`{path}`, `handleMeFoldersDelete`,
`family-portal.mjs:5135-5161`) and `POST /api/admin/folders/delete`
(`{account, path}`, `handleAdminFoldersDelete`, `:5166-5205`), routed after the
file-delete routes (`:7776-7783,7910-7917`); `isValidFolderPath` (`:3854-3864`)
accepts 1–4 valid segments without a final extension and refuses any
`upload-*` segment at any level. `deleteAccountFolder` (`:4265-4361`) opens the
target by descriptor and runs a
complete preflight (`scanFolderForDeletion`, `:4107-4203`) before deleting
anything: bounded `opendirSync`/`readSync`, one `lstat` per entry, descriptor
reopen with `O_DIRECTORY|O_NOFOLLOW` and `fstat`/`readlink`, refuses symlinks,
unexpected types, hidden or `upload-*` names at any level, more than
`MAX_FOLDER_DELETE_ENTRIES = 2000` entries (`Dossier trop volumineux à
supprimer.`) or deeper than `MAX_FOLDER_DELETE_DEPTH = 16` segments (`Dossier
trop profond à supprimer.`) with nothing deleted (`:111-112`, options
`:3093-3099`), then deletes post-order (`executeFolderDeletion`, `:4210-4257`)
and returns `{ok:true, deletedFiles, deletedFolders}`; `auth.log` records
`folder_delete` / `admin_folder_delete` without path or content. Server folder
items add `button.folder-delete[data-path][data-account]` with trash icon,
`aria-label`/`title` `Supprimer le dossier <chemin>` (`renderFolderItem`,
`family-portal.mjs:1930-1941`); `renderGallery` creates a single `.file-meta`
per card (`app.js:793`). Dedicated modals `#gallery-folder-delete-dialog`
and `#admin-files-folder-delete-dialog` (`:2006-2016,2293-2303`) and the shared
`createFolderDeleteDialog` / `folderDeleteMessage` (`app.js:524-533,984-1105`)
confirm with the path, the recursive listed-file count when > 0 and
« Le dossier et tout son contenu seront supprimés définitivement. »; `app.js`
binds `.folder-delete` (`:535-600,2079-2102,2307-2315`), sends `POST` JSON with
`X-CSRF-Token`, shows errors in `#gallery-error`/`#admin-files-error`, sets
`Dossier supprimé.` in the action status, reloads/reconciles the view
(gallery stays in the parent folder; admin removes the folder and prefix
files for that account, updates counters/empty states and selection) and moves
focus (`:1572-1576,1698-1735,1895-1955,2217-2315,2616-2692`); CSS adds
`.folder` (`1890-1896`), `.folder-delete` with focus-visible and 44 px mobile
targets (`app.css:1923-1945,2815,2844`); tests
`scripts/test-family-portal.mjs:19319-20188` (suite 163 tests).

## Hardening

Five layers, from softest to hardest:

| Layer | What it does | Enforced by |
| --- | --- | --- |
| `AGENTS.md` and skills | ask for approval, forbid some actions | ❌ the prompt only (advisory) |
| OpenCode permissions | `deny` / `ask` before a tool runs | ✅ the OpenCode runtime |
| OpenCode policies | `deny` evaluated after every other rule, never overridable | ✅ the OpenCode runtime |
| HA-MCP policies | read-only mode, per-tool approval, `/readonly` endpoint | ✅ the HA-MCP server |
| `/config` mount | writes fail at the filesystem level | ✅ the kernel |

`AGENTS.md` is **not a security boundary**: a model mistake or a prompt injection can bypass it. Permissions, policies, HA-MCP policies and the read-only mount are the only barriers actually enforced.

### Profiles

| HA-MCP | `/config` | What the agent can do |
| --- | --- | --- |
| Standard app, HA-MCP full | read-write | Files: everything, including `configuration.yaml`, ESPHome, custom components. MCP: reads plus `ha_call_service` and `ha_config_set_dashboard` through `ha-writer`; other HA-MCP writes refused. **Recommended.** |
| Standard app, HA-MCP read-only | read-write | Files: everything. MCP: reads only; the HA-MCP server refuses writes; `ha-writer` is present but the server rejects its calls. |
| Read-only app, HA-MCP full | read-only | No file editing; `ha-writer` is disabled by default → no MCP write. |
| Read-only app, HA-MCP read-only | read-only | Reads only; no file or MCP write. |

The read-only profile is the strictest, but it also changes **your** workflow: in that app, VS Code can no longer modify the Home Assistant configuration. It protects the **integrity** of your configuration, not its **confidentiality** — the assistant still reads `/config`, including through the blind spots described below. If you want to keep manual editing in VS Code, stay on the read-write app with `hardening_deny_secrets`.

### Managed permissions

When a `hardening_*` option is enabled, the app writes the matching rules into `/data/home/.config/opencode/opencode.json` **at every start**. The HA-MCP deny and its read allows (`permissions`) and the 27 HA-MCP write policies (`ha-mcp_<tool>:*`, `policies`) are **unconditional**. The options control what is **written**; rules already written stay in `opencode.json` when an option goes back to false (an identical user rule cannot be told apart):

```jsonc
"permissions": [
  { "action": "edit", "resource": "/config/secrets.yaml", "effect": "deny" },
  { "action": "edit", "resource": "/config/.storage/*", "effect": "deny" },
  { "action": "edit", "resource": "/data/*", "effect": "deny" },
  { "action": "read", "resource": "/config/secrets.yaml", "effect": "deny" },
  { "action": "read", "resource": "/config/.storage/*", "effect": "deny" },
  { "action": "read", "resource": "/data/*", "effect": "deny" },
  { "action": "read", "resource": "/data/home/.opencode/plan/*", "effect": "allow" },
  { "action": "shell", "resource": "*secrets.yaml*", "effect": "deny" },
  { "action": "shell", "resource": "*/.storage*", "effect": "deny" },
  { "action": "shell", "resource": "*/.config/opencode/*", "effect": "deny" },
  { "action": "shell", "resource": "*/.local/share/opencode/*", "effect": "deny" },
  { "action": "shell", "resource": "*/.vscode/cli/*", "effect": "deny" },
  { "action": "shell", "resource": "*/.copilot/*", "effect": "deny" },
  { "action": "shell", "resource": "*/.git-credentials*", "effect": "deny" },
  { "action": "shell", "resource": "*/.opencode-client.env*", "effect": "deny" },
  { "action": "shell", "resource": "*/.bash_history*", "effect": "deny" },
  { "action": "shell", "resource": "*/data/options.json*", "effect": "deny" }
]
```

The single `allow` rule **of the `deny_secrets` block** is deliberate: it comes **after** the `deny` on `/data` because the last matching rule wins, and the Plan agent saves its plan file under `~/.opencode/plan`. An `allow` placed before a `deny` would have no effect.

The workspace `opencode.json`, `opencode.jsonc` and the `.opencode/` directory are **denied for read and write**. A project configuration is not just a set of rules: its variables support `{file:…}` substitution, which the loader resolves outside every tool permission and which can land in an agent's system prompt; and `.opencode/` holds the project skills, whose text is injected into the agent's context. Denying them removes the assistant's ability to author that surface. A configuration or a skill that **you** write is of course still loaded — the `deny` covers the tools, not the runtime.

While the option is on, the app rewrites its rules at each start. When an option goes back to false, the rules already written stay in `opencode.json` and must be removed manually (an identical user rule cannot be told apart). Rules covering other actions or paths are preserved.

Permissions filter **per tool**. The `shell` rules above cover the simple forms (`cat`, `sed -i`, `echo >`, `cp`, `grep`, including after a `cd /config/.storage`, and paths written as `$HOME/...` since the suffix is still present) and **do not block** the rest of the commands. They remain **best-effort**: a constructed path (`F=…; cat $F`) or a wrapped tool can get through. An edit you make yourself in VS Code is not covered either. For broader control, enable `hardening_ask_shell`; for an absolute barrier, use the read-only app.

### Managed policies

In addition to permissions, the app writes a `policies` array into the same file. The 27 HA-MCP write policies (`ha-mcp_<tool>:*`) are written **on every start, independent of the `hardening_*` options**. The options control what is **written**; rules already written stay in `opencode.json` when an option goes back to false (an identical user rule cannot be told apart):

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

Policies are evaluated **after** permissions, after agent rules and after saved approvals, and they can only deny — never grant. That is what makes them hold against a project `opencode.json` that the assistant could write itself in `/share/opencode` to widen its rights.

The `grep` tool is disabled under `hardening_deny_secrets` because its permission resource is the search **pattern**, not the path: no path rule applies, so the tool could pull values from `secrets.yaml` into the model context without anything flagging it. On a fresh install with `hardening_deny_secrets` off, the agent goes through the shell (`rg`) to search; if the option was on, the written shell rules stay and must be removed manually. `hardening_ask_shell` is the real lever there.

`hardening_deny_paths` covers the secrets that live outside `secrets.yaml`: a Zigbee2MQTT `configuration.yaml`, an ESPHome `secrets.yaml`, any readable file under `/config`. Each absolute path gets a read and write `deny`, the matching non-overridable `tool.use` policies and a shell pattern on the literal path. The app keeps the list of applied paths (`.ha-opencode-extra-paths.json`, mode `600`, under `/data`) so that **removing a path from the option also removes its rules** on the next start — otherwise they would stay active, invisible, and a file you thought was released would remain denied.

If the configuration cannot be applied (invalid JSON), the app keeps the original as `opencode.json.invalide.<date>` and rewrites a clean file rather than starting without rules. A failed rewrite stops the app instead of leaving it unprotected.

### What these rules do not protect

Stated plainly, because the alternative is a false sense of safety:

- **Permissions are a guardrail against accidental actions, not a confidentiality boundary.** A symlink created in the workspace (`ln -s /config/secrets.yaml /share/opencode/x.yaml`) is read as a workspace path: the `deny` on `/config/secrets.yaml` is never consulted. This is **measured**, not assumed.
- **`glob` is gated by its pattern too**, so it can list names under `/config/.storage`. It never returns file contents, which is why it stays enabled.
- **The `shell` rules are matched at the start of the command:** a `bash`/`cd`/`env` prefix is refused, but a glob inside the arguments (`wc -l /config/secret*.yaml`), a variable (`F=…; cat $F`), or anything the matched path then accepts still evades them. `hardening_ask_shell` is the only broad control.
- **The read-only app protects integrity, not confidentiality**: it makes writes impossible, it does not hide a single byte.
- **The API password is within reach of a shell.** The server and the tools run as the same root user: `opencode service get password` (and, before 0.8.7, an exported variable) returns the secret, and the API's own shell endpoint does not go through the tool rules. Denying the shell is the only containment available today; the real fix is running the agent under a different identity.

If a secret was ever displayed to the model, no permission change makes it safe again — it must be **rotated**. Treat anything the assistant could read as disclosed.

### Home Assistant side (HA-MCP)

What the agent may change **through MCP** is configured in HA-MCP; since 0.11.1 the app also refuses the HA-MCP write tools globally — among the shipped agents, only `ha-writer` keeps `ha_call_service` and `ha_config_set_dashboard` (six tools); an agent-level `allow` can override it (ADR-0023, ADR-0044):

- enable **Read Only Mode**;
- define per-tool approval policies (`ha_manage_security_policy`);
- or point `ha_mcp_url` at the **`/readonly`** endpoint of your server.

The app cannot change these settings.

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

## Locations

| Path | Content | Exposed |
| --- | --- | --- |
| `/data` | Private app state: downloaded binaries, `HOME`, OpenCode config, session database, tunnel authentication | no |
| `/data/home/.config/opencode/opencode.json` | OpenCode config: default agent, model and `username: "opencode"` (ADR-0051), permissions, MCP servers | no |
| `/data/home/.local/share/opencode/` | `opencode.db`, logs, provider credentials | no |
| `/data/home/.vscode-server/` | VS Code server, extensions, machine settings | no |
| `/data/bin/` | `code`, `opencode`, `opencode-client` / `opencode-pair` wrappers | no |
| `/share/opencode` | Workspace (project files, `AGENTS.md`, skills) | Samba `share` |
| `/config` | Home Assistant configuration | read-write (standard app) or read-only (read-only app) |

## Usage

### VS Code

- Web: `https://vscode.dev/tunnel/<tunnel_name>/share/opencode`
- Desktop: Remote Tunnels → `<tunnel_name>` → open `/share/opencode`
- The `opencode.code-workspace` file (at the workspace root) contains the folder and the extension settings.

Machine settings written on first start (if they do not exist):

```json
{
  "opencode.serverUrl": "http://127.0.0.1:4096",
  "opencode.command": "/data/bin/opencode-client",
  "remote.autoForwardPorts": false,
  "remote.otherPortsAttributes": { "onAutoForward": "ignore" }
}
```

The **OpenCode V2** extension is installed automatically at start if missing (`install_opencode_extension`). To install it by hand in an existing tunnel:

```bash
/data/bin/code --install-extension opencode-v2-maker.opencode-v2-vscode --force
```

### Terminal and CLI

```bash
opencode service status        # http://0.0.0.0:4096
opencode mcp list              # must show ha-mcp connected
opencode-client                # TUI connected to the server (wrapper, forces --server)
opencode-pair                  # pairing link + QR (valid 5 min, single use)
```

The wrappers live in `/data/bin` and are linked into `/usr/local/bin`.

### Mobile app

The public URL must point to `http://<container-hostname>:4096` (the container is reachable by name on the `hassio` Docker network), or to the host IP if the port is published.

Pairing: run `opencode-pair` in a container terminal, then scan the QR code or paste the link into the app. Each code is **single use** and expires after 5 minutes: do not open the link in a browser first, and do not send it through a messaging app (the preview consumes the code).

> ⚠️ Use **`opencode-pair`** (with the hyphen). `opencode pair` does not target this server: it generates addresses (`127.0.0.1`, Docker IP `172.30.x`) that are unreachable from the phone. `public_url` must be set **and the app restarted**: the helper reads that value from a file regenerated at start.

### API

```bash
. /data/home/.opencode-client.env
curl -s -u "opencode:$OPENCODE_SERVER_PASSWORD" http://127.0.0.1:4096/api/info
```

## Home Assistant MCP

Set `ha_mcp_url` to the full MCP server URL (it contains a token). At start, the app merges the key into `opencode.json` without touching the other keys (`default_agent`, `model`, permissions), then writes the file with mode `600`.

If the option is cleared, the `ha-mcp` key is removed from the configuration.

MCP servers are resolved **per directory**: the MCP panel only shows those of the current folder. A first call may return an empty list, then fill in.

## Assist agent

The app provisions a dedicated OpenCode agent, **`assist`**, in `/data/home/.config/opencode/opencode.json` (key `agents.assist`):

- **read-only**: global `deny`, then 13 `ha-mcp` read tools (states, history, diagnostics, configuration reads, `ha_eval_template`);
- model **Claude Haiku 5.5** (`opencode-go/claude-haiku-5-5`), independent of `default_model`: the coding model remains the app's;
- French prompt, short answers, no actions: on a command request, it reports the current state and points to the native Assist agent.

The agent is usable directly in OpenCode (agent selector, `opencode run --agent assist`). To use it from **Assist**, the `opencode_assist` component described below creates the `conversation.opencode_assist` entity.

The app **owns** the `agents.assist` key: it is rewritten at every start and removed when `assist_agent_enabled` is `false`. Other user-defined agents are preserved and never modified by `hardening_ask_shell`.

### Conversation integration (optional)

The repository also ships the `opencode_assist` HA component, which connects Assist to this agent. It is **not installed by the app**: it writes to `/config` and requires a Home Assistant restart.

**Why add it?** The native Assist agent only understands a finite set of intents. This component gives Assist a read-only agent able to search, compare and explain:

| Question | Native Assist | OpenCode Assist |
|---|---|---|
| "Turn off the living room light" | runs the intent | reports that it is read-only, gives the current state, points to the native agent |
| "What is the temperature upstairs?" | no | finds the sensors and answers with the values |
| "Why did the heating run at 3 a.m.?" | no | reads the history, traces and logs, then explains |
| "Which automations use this entity?" | no | searches the configuration and lists them |

13 allowed tools, no service call, no file access. Short answers in French; one turn takes a few seconds with Haiku 5.5.

1. From the **read-write** app: `/share/ha-opencode/deploy/install-assist.sh` (in the read-only profile, copy it through Samba or File Editor).
2. Restart Home Assistant.
3. *Settings → Devices & services → Add integration → **OpenCode Assist***: host `7d771edf-opencode-vscode`, port `4096`, OpenCode password, agent `assist`, folder `/share/opencode`.
4. In Assist, choose **OpenCode Assist** as the conversation agent.

Administrators only by default. One OpenCode session per HA conversation (6 h TTL), 60 s response timeout. Removal: `deploy/install-assist.sh --uninstall` then restart.

On failure, the agent answers with an explicit message: server unavailable, password rejected, or timeout.

## Helper agents

Three read-only subagents are provisioned in `opencode.json`, like `assist`:

| Agent | Purpose | Tools |
| --- | --- | --- |
| `retrieval` | Find a verifiable fact in the workspace, `/config` or the app documentation and cite it (path, section, line). | `read`, `glob`, `skill`, `external_directory`, `webfetch` on `https://*`, `websearch`; no `shell`, `edit`, MCP or subagents; `steps: 28`. |
| `reviewer` | Adversarial review of a diff, a script or a claim, on a fixed corpus. | `read`, `glob`, `skill`, `external_directory`, and one read-only MCP tool, `ha_get_skill_guide` (the Home Assistant skill, asked for only on a `/config` or HA YAML diff); no `shell`, `edit`, subagents or web; `steps: 24`; model pinned to `opencode-go/deepseek-v4.1-flash#low`; and a rule to read only the named files. |
| `docs-checker` | Check that every behavioural claim of a modified document is proved by a line of code or configuration, before the reviewer. The gate passes the diff as an attachment (`--file`); its `external_directory` covers the two shared trees only. | `read` and `glob` anywhere the external-directory rule reaches, minus the denied paths (among them `/share/opencode/opencode.json`, its `jsonc` variant and `.opencode`, absolute and relative form; `/config/*`, `/data/*`, `/etc/*`, `/proc/*`, `/sys/*`; `*secrets.yaml`, `*/.git` and `*/.git/*`, `*/.storage` and `*/.storage/*`, `*/.git-credentials`, `*.env` and `*.env.*`), the denies placed **after** the `read *`/`glob *` allow because the agent's working directory is `/share/opencode`; `external_directory` on `/share/opencode` and `/share/ha-opencode` only (bare path and contents); `skill`; no `shell`, `edit`, MCP, web or subagents; `steps: 40`; ends with `DOC_CHECK: PASS\|BLOCK`. |

`retrieval` can also open a public URL (a pull request, an issue, a
documentation page) through `webfetch`, `https://` only, and search with
`websearch`; it cites the URL and the date and treats the page as untrusted
input ([ADR-0022](../docs/adr/0022-web-reading.md)).

All three use `mode: subagent`: the parent launches them, they never write. The app
**owns** `agents.retrieval`, `agents.reviewer` and `agents["docs-checker"]`; the
keys are rewritten at every start and removed when the matching option is
`false`. Other user-defined agents are preserved, and `hardening_ask_shell`
leaves them untouched. Remove any workspace agent with the same id: the app
reserves these ids.

A subagent report is a **claim, not evidence**. The parent verifies by a targeted
read every figure or line number it repeats; the seeded `AGENTS.md` carries that
rule. The decision, the measurement and its limits are in
[ADR-0019](../docs/adr/0019-helper-agents.md).

## Orchestrator and execution agents

The app also provisions an **`orchestrator`** primary and two execution
subagents, each behind its own option (default `true`):

| Agent | Role | Tools |
| --- | --- | --- |
| `orchestrator` | Routes search to `retrieval`, review to `reviewer`, documentation proof to `docs-checker`, writes to `coder`, captures to `playwright`, images to `image` and HA actions to `ha-writer`; verifies a report by reading; asks before a write. | `read`, `external_directory`, `subagent`, `question`, `skill`, MCP read-only (sixteen named reads: `ha_config_get_dashboard` included — ADR-0043 — and the read-only `ha_get_dashboard_screenshot` — ADR-0045), diagnostic shell whitelist (a filter, not a sandbox); no `edit`, no service call. |
| `docs-checker` | Verifies that each behavioural claim of a modified document is proved by a line of code or configuration; advisory for code commits, blocking for a memory commit (ADR-0038), before the reviewer. The gate passes the diff as an attachment (`--file`); its `external_directory` covers the two shared trees only, and an unreadable attachment is a blocking finding. | `read` and `glob` anywhere the external-directory rule reaches, minus the denied paths (among them `/share/opencode/opencode.json`, its `jsonc` variant and `.opencode`, absolute and relative form; `/config/*`, `/data/*`, `/etc/*`, `/proc/*`, `/sys/*`; `*secrets.yaml`, `*/.git` and `*/.git/*`, `*/.storage` and `*/.storage/*`, `*/.git-credentials`, `*.env` and `*.env.*`), the denies placed **after** the `read *`/`glob *` allow because the agent's working directory is `/share/opencode`; `external_directory` on `/share/opencode` and `/share/ha-opencode` only (bare path and contents); `skill`; no `shell`, `edit`, MCP, web or subagents; `steps: 40`; `DOC_CHECK: PASS\|BLOCK`. |
| `coder` | Applies a precise change in the workspace, the app repository or `/config`. | `read`, `glob`, `external_directory`, `skill`, `edit`, shell; HA reads; `/config` edits **ask**; no MCP write. |
| `ha-writer` | Calls the one approved Home Assistant service, or writes an approved dashboard configuration (six tools, [ADR-0044](../docs/adr/0044-ha-writer-writes-dashboards.md)). | `ha_call_service`, `ha_config_set_dashboard`, `ha_config_get_dashboard`, `ha_get_state`, `ha_get_entity`, `ha_get_skill_guide`; no edit, no shell. |
| `git-writer` | Calls the image wrapper, which pins `#!/bin/bash -p` and `PATH`, validates the current branch and files, stages literally, runs the image review gate `/etc/review-gate.sh` with `REVIEW_GATE_NO_REUSE=1`, accepts only the receipt named by that gate output, commits and pushes `origin`; no direct git. Verifiable bounds: `--no-renames` in the index check, `.git` refused as a file or a directory, roots resolved with `realpath` before comparison, timeouts (API 10/60 s, push 120 s). | one `shell` allow: `/etc/git-writer.sh` (matched at the start of the command: a guardrail, not isolation, ADR-0020); no `read`, `glob`, `external_directory`, `skill` or `edit`; no direct git, no `git credential`. |
| `github-writer` | Reads, comments or opens a pull request on the app repository. | one `shell` allow: `/etc/github-api.sh` (anchored at the start of the command); `read` covers `/share/opencode/*` and `/tmp/opencode/*` because the body path is free (no `read *`, no `glob`), with `/etc`, `/proc`, `/config`, `/data` and the secrets denied; `external_directory` limited to `/tmp/opencode/*`; no `edit`, no `skill`, no free shell, no direct `git`. The wrapper exposes `read`, `comment` and `pr` only; dispatch for `/etc/github-fallback.sh` lives in a separate `/etc/github-dispatch.sh` wrapper (`opencode_vscode/github-dispatch.sh:6,64-77`), outside this agent's allowed path (ADR-0071). |
| `playwright` | Local visual captures (deck, HTML/SVG/image, PDF, PPTX/ODP) via `/etc/playwright-capture.sh`; outputs in `/share/opencode/captures/` (`deck` keeps `shots/`); the orchestrator routes captures here, not to `coder`. | one `shell` allow: `/etc/playwright-capture.sh*` (anchored at the start of the command; the wrapper validates subcommands, paths and options); `read` and `glob` with sensitive paths denied, `external_directory` on `/share/opencode` only; no `edit`, no `skill`, no subagent, no MCP; `steps: 10`; `model: opencode-go/deepseek-v4.1-flash#low` (ADR-0046, ADR-0047). |
| `image` | Image generation from a description only in the main app mode, via `/etc/atelier-image.sh`: Cloudflare Workers AI by default until the daily quota, then automatic Muse Image 2 fallback (quota reached or HTTP 429 only), and Muse direct on `quality: "best"`; output in `/share/opencode/images/<name>.png` (default `image.png`); no daily Muse cap in the main app (ADR-0103, since 0.35.0); the orchestrator routes images here, never to `coder` or `playwright`. | one literal `shell` allow: `/etc/atelier-image.sh` (no wildcard, no argument); `read`, `glob`, `edit` on `images/*` and `/share/opencode/images/*` only, sensitive paths denied after the allows; no `external_directory`, `skill`, `subagent`, MCP or web; `steps: 10`; `model: opencode-go/deepseek-v4.1-flash#low` (ADR-0081, ADR-0103). |

After a documentation change, the orchestrator runs `docs-checker`: a
`DOC_CHECK: BLOCK` goes back to the `coder`, then the `reviewer`/gate decides.
The `coder` and the seeded `AGENTS.md` carry the same rule: a behavioural claim
cites the line of code that proves it, or it is not written. For code commits,
`docs-checker` stays advisory and writes no receipt (ADR-0025). The memory
commit is different: `memory-writer` refuses to commit until its `DOC_CHECK` is
PASS, while the gate keeps the decision (ADR-0038).

`github-api.sh` exposes `read`, `comment` and `pr` only: the agent opens the
pull request, and merging into `main` stays a human decision — there is no
`merge` subcommand (ADR-0024).

The scheduled-workflow fallback uses a **separate** wrapper
`/etc/github-dispatch.sh <owner/repo> <workflow> --ref main`
(`maintenance.yml` or `vuln-scan.yml` only, `main` only, no input, dry-run by
default; `opencode_vscode/github-dispatch.sh:6,64-77,100-118`), invoked by
`/etc/github-fallback.sh`; it is outside the `github-writer` allowed path
(`/etc/github-api.sh *` only; ADR-0071). On an HTTP error the dispatch wrapper
prints the captured response body on stderr without header or token
(`opencode_vscode/github-dispatch.sh:124-133`).

Every `ha-mcp` write tool is denied globally: `plan`, `build` and user agents
keep the reads (`ha_get_*`, `ha_config_get_*`, `ha_config_list_*`, `ha_list_*`,
`ha_search`, `ha_eval_template`) but cannot call a service, set an integration or
reload the core by default, directly or through Code Mode; an agent that
explicitly re-allows `ha_call_service` overrides it; the 27 named write tools
are held by non-overridable policies (the three other dashboard write siblings
`ha_config_delete_dashboard`, `ha_config_set_dashboard_resource` and
`ha_config_delete_dashboard_resource` included, ADR-0044); a future write tool
is refused by default by the global permission, but an agent `allow` can reopen
it until it is added to the policies. `ha-writer` is the shipped agent that re-allows
`ha_call_service` and `ha_config_set_dashboard` (six tools,
[ADR-0044](../docs/adr/0044-ha-writer-writes-dashboards.md),
[ADR-0023](../docs/adr/0023-ha-write-tools.md)).

The app owns `agents.orchestrator`, `agents.coder`, `agents["ha-writer"]`,
`agents["git-writer"]`, `agents["github-writer"]`, `agents["docs-checker"]`,
`agents.playwright` and `agents.image`;
the keys are rewritten at every start and removed when the option is `false`.
Other user-defined agents are preserved, and `hardening_ask_shell` leaves them
untouched: it poses a global ask and, for `orchestrator`/`coder`/`git-writer`/
`github-writer`/`memory-writer`/`playwright`/`image` only, turns
their shell `allow` rules into `ask`; their `deny` rules stay after and win.

The `playwright` agent captures the local deck and, since ADR-0047, local
visual files with the in-image Node (`ARG NODE_VERSION` in the Dockerfile),
Playwright/PptxGenJS (`opencode_vscode/package.json` + `package-lock.json`) and
Chromium (`/opt/ms-playwright`, `PLAYWRIGHT_BROWSERS_PATH`), Poppler
(`poppler-utils`: `pdftoppm`, `pdfinfo`) and LibreOffice Impress
(`libreoffice-impress`, base font `fonts-dejavu-core`, plus `fonts-inter` and `fonts-jetbrains-mono` for the atelier documents, ADR-0108). `/node_modules` points
to `/opt/playwright/node_modules` so `import('playwright')` resolves from
`/share/opencode` and from `/etc/playwright-capture.mjs`. `npm` and `npx` are
removed from the runtime image after the build (`opencode_vscode/Dockerfile:142-143`,
ADR-0074); only Node and the installed modules remain. Subcommands: `deck`
(historical `shoot.mjs`), `page` (`.html`, `.htm`, `.svg`, `.png`, `.jpg`,
`.jpeg`, `.webp`; default viewport 1280x800, each side 200–4096; `--wait-ms`
0–15000; the Chromium context allows only `file:` whose resolved path stays
under the `--root` workspace, `data:`, `blob:` and `about:blank`; popups are
covered by `context.route` and WebSockets are closed), `pdf` (1-based
`--pages` spec, 20 pages max, duplicates refused, `--dpi` 72–300 default 110)
and `office` (`.pptx`/`.odp` only, LibreOffice headless with a temporary
profile in `/tmp` then `pdftoppm`). The wrapper resolves the file with
`realpath -e` (regular file under `/share/opencode`, no `.git`, matching
extension, outgoing symlink refused), refuses `--deck`, `--out`, unknown
options, duplicates and metacharacters before calling Node, and passes the
canonical workspace as `--root`. `page`/`pdf`/`office` write to
`/share/opencode/captures/` (created if missing; a symlinked `captures/` is
refused), `deck` keeps `presentations/cyber-2026-12/shots/`, never `/config`.
Output names include an 8-hex hash of the source real path
(`<base>-<hash>-...png`) to avoid collisions; PNG paths are printed on stdout,
one per line. `office` removes its temporary directory in a `finally`
(`fs.rmSync`, best effort; a leftover is reported on stderr, and a timed-out
`soffice` may leave grandchildren). Chromium runs as root with `--no-sandbox`
and `--disable-dev-shm-usage`; LibreOffice parses local Office files as root,
which widens the parser attack surface (no network, local workspace files
only). The `shell` rule is a guardrail, not a sandbox: the wrapper's argument
validation is the real bound (ADR-0046, ADR-0047).

### Image agent

`image` (`opencode_vscode/config/image-agent.json:1-86`) is a rule-bounded
subagent (ADR-0081) with the `playwright` model
(`opencode-go/deepseek-v4.1-flash#low`, `steps: 10`). Its permissions are a
global deny, `read`/`glob`/`edit` only on `images/*` and
`/share/opencode/images/*`, one literal `shell` allow `/etc/atelier-image.sh`
(no wildcard, no argument) and explicit denies after the allows for `/config`,
`/data`, `/etc`, `/proc`, `/sys`, secrets, `.storage`, `.git`,
`.git-credentials`, `.env` and `..` traversal (`:6-83`); no
`external_directory`, `skill`, `subagent`, `webfetch`, `websearch` or MCP.
The prompt (`:85`; description `:2`) requires writing
`images/.atelier-image-request.json` with `edit` (one JSON object
`{"type":"image","prompt":"…","name":"…"}`; prompt 1–500 printable characters,
optional `name`, optional `quality: "best"` only on an explicit
« meilleure qualité » request; description only, never the conversation or
personal data), calling `/etc/atelier-image.sh` alone with no argument,
prefix, redirection or substitution, reading the printed absolute PNG path
and re-reading the PNG with `read`; it states that generation runs through
Workers AI until the daily quota then automatically falls back to Muse Image
2, that `quality: "best"` goes straight to Muse, that a failure or quota
error is reported simply without looping, and it forbids `preview`, secrets
and sexual/violent/dangerous content.

The wrapper (`opencode_vscode/atelier-image.sh:118-194`) keeps the family
mode and adds a main mode when the real cwd is `/share/opencode`: it creates
`/share/opencode/images` with mode `755` if missing, refuses a symlinked
`images` (`:123-137`), validates the request with `jq` before calling Node
(`:67-105,152-171`, Node re-validates in
`opencode_vscode/atelier-image.mjs:93-125`), consumes it (`:177-194`) and the
Node script writes `<name>.png` (default `image.png`, collision `-2`/`-3`).
The schema accepts an optional `quality`, sole value `best` (mirrored `jq` ↔
Node; `opencode_vscode/atelier-image.sh:93-103`,
`opencode_vscode/atelier-image.mjs:117-120`). The wrapper accepts exactly
`/share/opencode` or a family session directory; any other cwd is refused
(`:117-150`). The Node script
(`opencode_vscode/atelier-image.mjs:46-77,154-183,217-310,523-541,731-840`)
reads `atelier_image_token` and `atelier_image_account_id` from
`/data/options.json` (no environment, `argv` or logs), calls the fixed
Cloudflare Workers AI provider `@cf/black-forest-labs/flux-1-schnell` with
`steps: 4` (30 s deadline, JSON ≤ 4 MiB, base64 ≤ 3 MiB, JPEG `FF D8 FF`,
≤ 4096 px), converts JPEG → PNG with the image's Chromium (offline, JavaScript
disabled), and enforces **20/day total in main mode** (account and global caps
both 20, account key `images`) while the family mode keeps 8/day per account
and 30/day global in `/data/portal/image-quota.json` (UTC reset, atomic file
write, mode `600`; `writeQuota` creates `/data/portal` mode `700` if missing;
limits via `globalLimitForOutDir`/`accountLimitForOutDir`, `:217-223`). An
HTTP 402 answer still fails closed (`:380-407`); the quota increment remains
unlocked (ADR-0079 limit). In **both modes** (ADR-0103; main app since
0.35.0), the module routes `quality: "best"` → Muse direct (does not consume
the Workers AI quota), otherwise Workers AI while the local quota remains,
then **fallback to Muse** on the local quota reached or HTTP 429 only
(`planRoute`, `:731-737`; `main`, `:809-840`; another Workers AI failure has
no fallback, `shouldFallbackToMuse`, `:727-729`). The quota fallback requires
Workers AI configured (checked before Muse for a non-`best` request,
`:825-831`). Muse uses the OpenCode API key read via `opencode auth export`
(never printed, env or `argv`; no new option; `:543-725,765-791`); the Muse
counters **10/day per account and 40/day global** apply in family mode only
— in the main app mode the Muse limits are `Infinity`
(`museGlobalLimitForOutDir`/`museAccountLimitForOutDir`, `:225-231`,
`assertMuseQuotaAvailable`, `:252-263`), so **no daily Muse spending cap**
(explicit user decision of 2026-12-28; counters still incremented for
information, `:778-781`). The Muse quota is counted and persisted right
after the HTTP 2xx, before body parsing (`callMuse`, `:627-647`).
`image_agent_enabled` is `true` in the read-write profile and `false` in the
read-only and family profiles (`opencode_vscode/config.yaml:44-46,75-77`,
`opencode_vscode_ro/config.yaml:44,73`); `run.sh` provisions `agents.image`
only when enabled (`opencode_vscode/run.sh:90,507,510,530,545,733,851-853,890`,
Dockerfile copy `opencode_vscode/Dockerfile:160`) and the orchestrator routes
image requests to `image` (`opencode_vscode/config/orchestrator-agent.json:19,58`).

**The app default agent remains `plan`.** The orchestrator is opt-in: set
`default_agent: orchestrator` in the app options to use it, or select it in the
session. A subagent report is a claim, not evidence: the orchestrator verifies a
figure or a line number by reading it before repeating it.

The orchestrator can read integration entries (`ha_get_integration`) but cannot
change them. Entry reloads go through `ha-writer` and
`homeassistant.reload_config_entry`; an integration's debug log level stays a
user click.

The `coder` has `shell`, so its `edit` permission is not a boundary: the
orchestrator's approval is. The same holds for `ha-writer`: `ha_call_service`
covers every service, and `ha_config_set_dashboard` any dashboard configuration. The shell whitelist of the orchestrator is a filter, not a
sandbox: the orchestrator is instructed not to write, but a crafted whitelisted
command can still pass. See [ADR-0020](../docs/adr/0020-orchestrator.md) for the
decision, the measurement and its limits.

All three apps share one image, so the same `run.sh` provisions the agents; only
the option defaults differ. In the **read-only** app, `coder_agent_enabled`,
`ha_writer_agent_enabled`, `git_writer_agent_enabled` and
`github_writer_agent_enabled` default to `false`: that profile targets
consultation and API reads, and the write agents are opt-in there.
`orchestrator`, `retrieval`, `reviewer`, `docs-checker` and `playwright` remain
available; `playwright_agent_enabled` defaults to `true` in both Home Assistant
profiles and to `false` in the family profile (ADR-0046, ADR-0048).
`image_agent_enabled` defaults to `true` only in the read-write profile and to
`false` in the read-only and family profiles (ADR-0081); only the read-only
profile carries no Workers AI token option. `atelier_image_token` and
`atelier_image_account_id` exist in the read-write and family `config.yaml`
(the family app documents them in its own DOCS, ADR-0079).

The `RO_PROFILE` detection in `run.sh` (a read-only `/config` mount) is only a
safety net for a **missing** option: the Supervisor normally writes every
`config.yaml` default into `options.json`, so the `null` branch is not the usual
path. The standard profile ships the four write agents at `true`; the
read-only profile and the family profile ship them at `false` (the family
profile also disables `memory_writer`).

### Atelier files wrapper

The family `atelier` agent organises its files under the account session
directory through `/etc/atelier-files.sh` (literal shell allow,
`opencode_vscode/config/atelier-agent.json:187`; ADR-0094), implemented by
`/etc/atelier-files.mjs`; the image copies both into `/etc`
(`opencode_vscode/Dockerfile:176-177`), checks the `.mjs` with `node --check`
(`:181`) and makes the `.sh` executable (`:190`). The wrapper takes no
argument, requires the real cwd to be a direct `/data/atelier/<compte>`
subdirectory, reads a regular non-symlink `./.atelier-files-request.json` of
at most 65 536 bytes,
validates it with `jq` before Node and consumes it before the Node call: a
`jq` refusal leaves the request in place, while once validated a Node
execution refusal (existing target, non-empty folder, symlink, extension…)
also consumes it (`opencode_vscode/atelier-files.sh:10-14,183-230`).
Accepted schemas (unknown fields refused): a single `mkdir`, `move`,
`delete` or `rmdir` with relative paths of 1–4 segments, each
`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` anchored strictly with `\A…\z` in `jq`
(so a trailing newline is refused like Node), ≤ 240 characters, no hidden
segment, no segment containing `..` and no `upload-*` segment at any level
(`atelier-files.sh:79-99`), or a `batch` of 1 to 50 simple operations
(`{"type":"batch","ops":[…]}`, no nested batch) fully validated by `jq` before
any execution and revalidated by Node (`atelier-files.sh:102-157,203-210`,
`atelier-files.mjs:125-161,163-180`). `rmdir` accepts an optional strict boolean
`recursive` (default `false`; unknown fields and non-boolean values refused,
`atelier-files.sh:123-129`, `atelier-files.mjs:125-161`). Path validation
(both `jq` and Node) refuses any `upload-*` segment at any level for every
operation (`mkdir`, `move` source/target, `delete`, `rmdir`, `batch`); root
`upload-*.ext` attachments stay valid in the account but are never touched by
the agent. A single invalid operation rejects the entire batch, a `jq`
refusal leaves the request in place and nothing runs.
Node opens the session root and each intermediate folder by descriptor with
`O_DIRECTORY|O_NOFOLLOW` and `/proc/self/fd` verification, acts on the final
component only through `/proc/self/fd/<parentfd>/<base>` and closes all
descriptors in `finally` (`atelier-files.mjs:275-671`): `mkdir` creates
missing parents and refuses an existing final target (`:371-393`); `move`
checks the destination by `lstat` then renames with `renameSync` (race window
assumed without `RENAME_NOREPLACE`: the portal does write and delete in this
folder (`upload-*` attachments, deletions), but no concurrent writer can
create a valid destination, `upload-*` names being refused as destination)
and refuses an existing destination at that check, symlink, source =
destination, a folder moved into itself/descendant and an extension change
(case-insensitive) (`:400-458`); `delete` removes one regular file only
(`:460-485`). `rmdir` (`:609-671`) removes one empty folder only without
`recursive` (or with `recursive:false`), never recursively, never the account
root, a symlink, hidden name or `upload-*`; with `recursive:true` validation
has already refused any `upload-*` segment and the operation runs a complete
preflight before deleting anything (`scanFolderTree`, `:495-575`): bounded `opendirSync`/`readSync` and
one `lstat` per entry, sub-folders reopened by descriptor
(`O_DIRECTORY|O_NOFOLLOW`, `fstat`, `readlink`), refusing a symlink, an
unexpected type, a hidden or `upload-*` name at any level, more than
`MAX_FOLDER_DELETE_ENTRIES = 2000` entries or more than
`MAX_FOLDER_DELETE_DEPTH = 16` segments (`:73-74`), with nothing deleted; then
it deletes post-order (`deleteFolderTree`, `:580-607`: `unlink` of files and
`rmdir` of sub-folders through `/proc/self/fd/<dirfd>/<name>`) before removing
the target through `/proc/self/fd/<parentfd>/<base>`. A simple operation
prints the absolute affected path on one line; a batch runs every
pre-validated operation in order, continues after an execution error and
prints `OK <n> <absolute path>` or `ERR <n> <message>` per operation then
`BATCH: <ok> ok, <erreurs> erreur(s)`, exiting 0 only if all succeed
(`:682-725`); `executeRequest` snapshots `/proc/self/fd` before the batch,
after each operation and at the end, failing explicitly if the descriptor
count grows (`countOpenFds`, `:259-265`), so a batch containing recursive
`rmdir` also covers descriptor leaks. Errors carry the `[atelier-files]`
prefix (`atelier-files.sh:161-164,230-232`). The agent `atelier` runs with
`steps: 90` (`opencode_vscode/config/atelier-agent.json:4`, ADR-0096) with the
`batch` and recursive `rmdir` schemas, examples and explicit-request warning
in its prompt (`:191`, ADR-0097); `scripts/check-writer-agents.sh:1538-1565`
asserts the new substrings.

## Security

- The OpenCode API is protected by **Basic auth** (a single account, shared password). There is no MFA and no separate accounts. The password must be **at least 16 characters**: the app refuses to start below that.
- The password is **never written to the logs**: the service configuration is written directly (`service.json`, mode `600`) and any historical occurrences in the service log are redacted at start.
- The VS Code tunnel is bound to the GitHub/Microsoft account used for pairing; forwarded ports stay private.
- ⚠️ **The tunnel pairing code is printed in the log** until the account is confirmed. Anyone who reads it on `github.com/login/device` before you claims the tunnel — and therefore a shell in the container. Pair immediately after the first start and check `code tunnel list` if in doubt.
- Exposure through Cloudflare must come with **rate limiting** on the authentication paths (minimum 10 s period on the Free plan).
- `https://<your-domain>` is public and visible in certificate transparency logs.
- The agent runs inside the container: no access to the host, Docker or systemd.
- The **read-only** app mounts `/config` read-only: writing is impossible there, whatever the tool, **including VS Code and its terminal**. It does not protect **confidentiality**: the agent still reads `/config`.
- ⚠️ **No permission hides `secrets.yaml` from the agent.** A symlink placed in `/share/opencode` points to `/config/secrets.yaml` and is read as a workspace file; the `deny` is not consulted. Likewise, `grep` and `glob` filter by pattern, and `shell` rules at the start of the command. These are guardrails against accidental actions, not isolation.
- 🔑 **The GitHub PAT is outside the agent's context.** `/etc/github-api.sh` reads it with `git credential fill` (askpass neutralised with `GIT_ASKPASS=/bin/false`, `SSH_ASKPASS=/bin/false`, `SSH_ASKPASS_REQUIRE=never`) and sends the header to `curl` on stdin; the agent cannot read `~/.git-credentials`. `github-writer` also denies `read` on `.git-credentials`; its `read` covers `/share/opencode/*` and `/tmp/opencode/*` because the comment/PR body path is free (no `read *`, no `glob`), while `/etc`, `/proc`, `/config`, `/data`, `secrets.yaml` and `.storage` are denied — not an isolation boundary. Dispatch lives in a separate `/etc/github-dispatch.sh` wrapper (`opencode_vscode/github-dispatch.sh:6,64-77,100-118`), which pins `#!/bin/bash -p` and `PATH`, drops exported variables, fixes `HOME`, and reads the PAT with `git credential fill` on curl stdin (`:21,28-43,83-98`); it serves `/etc/github-fallback.sh` and is outside the `github-writer` allowed path. Both wrappers pin `#!/bin/bash -p` and an absolute `PATH`: a `PATH=` prefix (`PATH=/tmp/x:$PATH /etc/...`) is refused by the anchor of the `shell` rule, and the wrapper fixes its own `PATH` anyway, so a fake `bash`/`git`/`curl` that prints a PASS or copies the PAT cannot be resolved; askpass is neutralised in the git wrapper too. `git-writer` has no git shell: its wrapper `/etc/git-writer.sh` builds the closed command list, stages with `--literal-pathspecs`, runs the image gate `/etc/review-gate.sh` with `REVIEW_GATE_NO_REUSE=1` (a receipt pre-written by the coder is ignored and refused), accepts only the receipt named by that gate output, and lets `git` use the credential helper for `git push` (the gate does its own fetch); si `git push` échoue après le commit, le commit reste local et le push se fait à la main ; le wrapper n'offre pas de chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent. Both wrappers also drop every exported variable except `PATH`/`PWD`/`SHLVL`/`OLDPWD`/`_`, drop exported functions, fix `HOME` to `/data/home` (the `run.sh` value), never read from the environment or from `/etc/passwd`, and set `GIT_CONFIG_NOSYSTEM=1`; neither wrapper sets `GIT_CONFIG_GLOBAL` — if it is inherited, it is removed, so git uses `$HOME/.gitconfig` and `~/.git-credentials`; the GitHub wrapper is the only **API** path. A compromise of the app user still reaches the token: if it may have leaked, **rotate it**. `LD_PRELOAD` and any code run as the app user are out of scope (ADR-0020, ADR-0024): `bash -p` closes `BASH_ENV`/`ENV`/inherited functions, not a loader. The repository `/share/ha-opencode`, the workspace `/share/opencode` (with the PR bodies) and `/tmp/opencode` are distinct trees: a file outside the repository is refused by `git-writer`, a body outside the workspace or `/tmp/opencode` by `github-writer` — not a defect, this is the mount.
- 🔁 **If a secret may have been read by the agent, rotate it.** It left the machine in the model context; no rule will catch it.
- Never publish the `opencode_password` / `ha_mcp_url` options, nor the full MCP URL.

### Verifying the image origin

Published images are signed with **cosign keyless** (Sigstore): each architecture and the multi-arch index. The signature is tied to the repository's `build.yml` workflow and to the commit that built the image; the base image reference and digest are recorded as OCI labels (`org.opencontainers.image.base.name` / `.digest`). CI verifies the signatures before creating a release.

```bash
cosign verify ghcr.io/edenglish92/opencode-vscode-tunnel:<version> \
  --certificate-identity-regexp 'https://github.com/Edenglish92/ha-opencode/.github/workflows/build.yml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

No key to manage: signatures are recorded in the Sigstore transparency log. The Supervisor does not verify them — this is a guarantee for you and for CI, not an automatic check at install time.

Each architecture also carries two signed attestations: an **SPDX SBOM** (the packages contained in the image) and a **provenance** predicate (repository, commit, workflow, base image). They are attached per architecture:

```bash
cosign verify-attestation ghcr.io/edenglish92/amd64-opencode-vscode-tunnel:<version> \
  --type spdxjson \
  --certificate-identity-regexp 'https://github.com/Edenglish92/ha-opencode/.github/workflows/build.yml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

`--type slsaprovenance` for provenance; `cosign download attestation <image>` to read the SBOM.

## Maintenance

- **OpenCode update**: `opencode_version` option — empty follows the version pinned in the image (`OC_PIN` in `run.sh`, raised weekly by pull request, ADR-0018/0037), so an app update moves the running version; `x.y.z` pins explicitly; `latest` takes the highest stable `v2.x` release. Changing the value triggers the download on the next start; a rebuild is not needed as long as the code does not change. The store update stays manual.
- **Migration (0.11.16)**: after updating to 0.11.16, empty the `opencode_version` option once and restart; otherwise the stored value stays an explicit pin and the instance does not follow the image.
- **VS Code CLI**: downloaded into `/data/bin` and compared with the stable commit at every start; it is replaced when the commit changes. The VS Code server updates itself.
- **Download integrity**: both binaries are checked against the `sha256` published by the vendor (release asset digest from GitHub for OpenCode, VS Code update API for the CLI) before extraction. A mismatch rejects the archive and keeps the installed binary; on first start, a mismatch stops the app.
- **App update**: after changing `config.yaml`, `Check for updates` then `Update`. For a code change without a version change, `Rebuild`. The store update is manual (no auto-update): take a Home Assistant backup before a wave, update the read-only and family apps first and the read-write app last.
- **Versions**: all three apps share the same image and the same version; the monthly workflow updates all three `config.yaml` files.
- **Release chain**: after the bot merges its pull request with `GITHUB_TOKEN`, the refresh workflow dispatches `Lint` on `main`, waits for a new run (id different from the previous one) whose `head_sha` equals `sha` to succeed (`maintenance.yml:634-643`, `opencode-refresh.yml:354-363`; correlation and `head_sha` guard `maintenance.yml:606-631`, `opencode-refresh.yml:326-351`), then dispatches `Build` with the same `sha` (`maintenance.yml:649`, `opencode-refresh.yml:369`) and fails if a new run does not appear (`maintenance.yml:652-666`, `opencode-refresh.yml:372-386`); `Build` requires a successful `Lint` for that SHA (`build.yml:66-71`) and publishes the image for `amd64` and `aarch64`. The explicit Build dispatch is needed because a `Lint` run started by `workflow_dispatch` with `GITHUB_TOKEN` emits no `workflow_run` (ADR-0073).
- **Component update policy**: `Monthly refresh` (`.github/workflows/maintenance.yml`, 1st of each month at 04:00 UTC) bumps the patch version, rebuilds the image and refreshes the library pins in one pull request (ADR-0016, ADR-0070). The Debian bookworm base is resolved to its digest at build and passed as `BUILD_FROM=ref@digest` in `build.yml` (the same reference is recorded in the labels and provenance; the builder action executes the build, with no independent inspection of the built base layer), both apt blocks export `DEBIAN_FRONTEND=noninteractive` at the top of their `RUN` and the first runs `apt-get -y upgrade` before installing packages (`opencode_vscode/Dockerfile:19-31,37-45`, ADR-0074) so base apt packages receive the security fixes available in Debian bookworm at build time, Node moves within its current major only (a major jump stays manual), ShellCheck moves to the latest stable tag (same tag in `Dockerfile` and the three `version:` entries of `lint.yml`) and Playwright/PptxGenJS move to the latest stable npm versions through `opencode_vscode/package.json` + `package-lock.json`, installed by `npm ci` during the build; `npm` and `npx` are then removed from the runtime image (`opencode_vscode/Dockerfile:111-147`, removal at `:142`, ADR-0074). A failed fetch or an invalid value warns and leaves that pin unchanged while the bump still runs. `scripts/check-pins.sh`, run in Lint's `versions` job, enforces offline the ShellCheck tag equality, the exact versions without `^`/`~` and the package/lock agreement. A delayed scheduled run is skipped when a `chore: monthly refresh` commit already exists since the 1st of the month 00:00 UTC and `FORCE` is not `true` (`maintenance.yml:449-475`); a failed history read fails closed, and an urgent manual `workflow_dispatch` passes `force=true` (`maintenance.yml:13-18`).
- **Vulnerability scan**: `Vulnerability scan` (`.github/workflows/vuln-scan.yml`, Thursday 05:41 UTC and `workflow_dispatch`) installs a pinned Trivy (`TRIVY_VERSION`; the downloaded archive is checked by `sha256sum -c` against `TRIVY_SHA256`) and scans the published `amd64-` and `aarch64-opencode-vscode-tunnel` images with `--image-src remote --ignore-unfixed --ignorefile ./.trivyignore.yaml --severity HIGH,CRITICAL --exit-code 2 --no-progress` (`.github/workflows/vuln-scan.yml:125`). The ignore file exempts only the 28 Go findings on `usr/bin/tempio`, a binary shipped by the Home Assistant base image, with an expiry of 2027-03-31 and a common statement (`.trivyignore.yaml:1-150`, ADR-0074); everything else stays blocking. Exit code 2 means fixable HIGH/CRITICAL vulnerabilities found; any other non-zero code is a scan error; both fail the job and nothing is patched automatically. An image whose version tag is not published yet is warned and skipped; if no image could be scanned at all, the job fails with an explicit error. For an urgent fix, dispatch `Monthly refresh` manually with the `force=true` input when the month has already been refreshed (`maintenance.yml:13-18,449-475`), then install the wave.
- **Scheduled-workflow fallback**: because the GitHub scheduler is best effort (Q-16), `/etc/github-fallback.sh monthly|weekly` (`opencode_vscode/github-fallback.sh:20,44-45,60-72,76-84,93-151`) reads the repository `actions/runs` through `/etc/github-api.sh` and dispatches `maintenance.yml` (from the 1st of the month 00:00 UTC) or `vuln-scan.yml` (from the last Thursday 00:00 UTC) through `/etc/github-dispatch.sh` only when no matching run exists; it stops on the first page containing a match (`:108-111`), an API read error or invalid JSON exits 1 without dispatching (`:98-107`), the 10-page cap exits 1 without dispatching only when no match and the window is not covered (`:131-133`), and a dispatch failure exits 1 (`:146-148`). Two OpenCode `shell` automations run it: `github-mensuel` on the 2nd at 06:45 and `github-scan` on Friday at 08:00 (Europe/Paris), logging through `scripts/automation-log.sh` (ADR-0071). A duplicate weekly scan is harmless; the monthly guard prevents a double bump.
- **Review gate (repository)**: `bash scripts/install-review-gate.sh [--force]` points `core.hooksPath` at `.githooks`. Once `core.hooksPath` is set, git ignores any hook in `.git/hooks`: the installer lists them and refuses without `--force`, which proceeds after a warning. The hook and the CI call `scripts/review-gate.sh`, a shim that relays to the **repository copy** `opencode_vscode/review-gate.sh`; inside the container, the `git-writer` wrapper calls `/etc/review-gate.sh` directly (a constant, not a repository script) and passes `REVIEW_GATE_NO_REUSE=1` on that call, so a receipt pre-written by the coder is ignored and only the receipt named by that run's gate output is accepted. The immutability argument therefore covers the wrapper only: a dev machine or a CI runner has no `/etc/review-gate.sh`, and the hook/CI gate is the repository script. The hook hashes the index diff, CI the commit tree: use a full commit, or `scripts/review-gate.sh range <base>` then amend with the receipt (ADR-0021). En mode `precommit`, la gate hache l'index : lancer la gate sans `git add` rend un `PASS (recu existant)` sur l'ancien arbre, qui ne vaut rien pour le commit à venir. The verdict rule is mechanical, but it binds the `reviewer`, not the gate: the prompt asks for a `BLOCK` if and only if at least one finding is classified `bloquant`, and the gate blocks **any** `BLOCK`, printing the incoherence when no finding is classified `bloquant` (that case is a broken rule, not a pass). `scripts/test-review-gate-verdict.sh` covers the verdict parser; a timeout prints `revue expiree` and blocks. The default timeout is 1800 s (`REVIEW_GATE_TIMEOUT`), aligned with the `git-writer` wrapper. When an attempt returns no verdict (empty output, invalid JSON, missing `REVIEW_GATE` line), the gate retries once (`REVIEW_GATE_RETRY`, default `1`; `0` disables) after 2 s, then fails closed. A present verdict ends the loop: a `BLOCK` is never replayed, and a `PASS` with a non-zero exit code or invalid JSON is refused, with no receipt. After the last attempt it writes `.review-gate/last.json` (`{verdict, hash, session, at, attempts, delta, reported}`), which is git-ignored and never committed; `reported` porte le verdict annoncé par le modèle quand la gate l'a refusé. CI does not run the gate — the `Review gate` job recomputes the diff hash and checks the committed receipt (ADR-0026). Since 0.11.7 the gate also joins a second file holding the delta since the previous receipt, in `precommit` and only when that receipt carries a blob map and a path has changed; without those conditions (`range`, no previous receipt, no changed path) it joins just the full diff and the risks file (ADR-0029).
- **Review gate settings**: the gate is parameterised: six environment settings under one contract — a variable left unset reproduces the default, while a variable set but empty fails closed, exactly like an invalid value. `REVIEW_GATE_AGENT` (`reviewer`) picks the agent; `REVIEW_GATE_VERDICT` (`REVIEW_GATE`) is the verdict marker read on the last non-empty line and written into the prompt; `REVIEW_GATE_PROMPT` (unset: the built-in prompt) is a file whose content replaces the prompt body, while the delta note and the verdict line stay generated by the gate; `REVIEW_GATE_RISKS` (the shipped `review-gate-risks.txt`) names the joined risks file, and `none` joins none and requires none; `REVIEW_GATE_RECEIPT_DIR` (`.review-gate`, a relative path without `..`) is the receipt directory, and every derived use follows it; `REVIEW_GATE_NO_STAGE` (`0`) at `1` never stages the receipt. An empty or invalid agent or marker, an empty, absolute or `..` receipt directory, an empty `REVIEW_GATE_NO_STAGE` or a value other than `0`/`1`, and an empty or unreadable prompt or risks file all fail closed before any model call. On success the gate also prints the bare `<marker>: PASS` line.
- **Memory commit gate**: `memory-writer` runs the same gate before committing, with `docs-checker`, the marker `DOC_CHECK`, the prompt `/etc/review-gate-docs-prompt.txt` (the gate appends the verdict instruction), no risks file, and a receipt under `.git/doccheck` with `REVIEW_GATE_NO_STAGE=1`, so the receipt is never staged or committed. The gate runs when the staged diff modifies `MEMORY/INDEX.md`, `EXPLOITATION.md`, `ROTATION-SECRETS.md`, or `PLAN-ADDON.md` when a hunk touches §2 or §3 — section bounds are read in both the index and HEAD, and anything the script cannot analyse also gates (fail closed). A commit confined to `MEMORY/eval/**` or `MEMORY/QUESTIONS.md` is not gated. A non-zero gate or output without `DOC_CHECK: PASS` stops before the commit with a clear message; the EXIT trap `unstage_on_exit` unstages the paths it had staged (`git restore --staged -- <path>` per path, then reads the index back and warns on stderr if any remains), so the next call is not refused by `check_index_clean` (`memory-writer.sh:544-608`, ADR-0041); the cleanup does not change the exit code. Cost: one gate invocation, up to two model passes when no verdict comes back, on those commits only. `--dry-run` prints the exact gate command without running it. The message file is removed only after a successful commit (`memory-writer.sh:622-667`, `rm -f` at `:663`, ADR-0107): `--dry-run` exits before it and every refusal before the commit `die`s before it, so the file is kept and the call replays with the same message; a failure **after** the commit — `git rev-parse` `:669`, `check_no_partial_commit` `:671`, the report `:674-676` — leaves the commit written and the message consumed, recoverable with `git log -1` (ADR-0107 Known limits).
- **Backups**: HA backups include the app data (`/data`), hence OpenCode sessions and configuration.

## Troubleshooting

| Symptom | Cause / action |
| --- | --- |
| The app does not start | `opencode_password` empty or shorter than 16 characters: set a longer value. |
| OpenCode extension missing in VS Code | `install_opencode_extension` disabled, or marketplace unreachable at start: run `/data/bin/code --install-extension opencode-v2-maker.opencode-v2-vscode --force`. |
| `opencode mcp list`: "No MCP servers configured" | `ha_mcp_url` empty, or the service was not restarted after changing the option. |
| MCP missing in the app | Per-directory resolution: check the session folder. |
| An edit is denied without a prompt | `deny` rule from `hardening_deny_secrets`: expected for `secrets.yaml`, `.storage` and `/data` (only `~/.opencode/plan` is allowed). |
| A read in `/data` is denied | `hardening_deny_secrets` also denies reads: intended, those files hold the password, the MCP token and the tunnel authentication. |
| The `grep` tool is denied | Intended: `grep` filters by pattern, not by path, so it could read `secrets.yaml`. Use the shell (`rg`) or disable `hardening_deny_secrets`. |
| `opencode.json.invalide.<date>` appears | The OpenCode config was not valid JSON: it was kept and replaced by a clean base, so as not to start without rules. Reapply the needed settings. |
| The app refuses to start after a jq merge | The config file could not be rewritten: the app stops rather than running without permissions. Check the log, restore `opencode.json.invalide.<date>` if needed. |
| `SHA256 inattendu` in the log | The downloaded archive does not match the vendor's published checksum: it is rejected and the installed binary is kept (stop on first start). Check network, proxy or cache. |
| `aucune somme publiee` and the app stopped | Since 0.8.7 an archive without a verifiable checksum is no longer installed. If the vendor metadata is unreachable on first start, the app stops with this message: check access to `update.code.visualstudio.com` (CLI) and `api.github.com` (OpenCode). |
| The agent can no longer read the workspace `opencode.json` or `.opencode/` | Intended since 0.8.7/0.8.8: a project configuration can load an arbitrary file through `{file:…}` outside tool permissions, and `.opencode/` carries skills injected into the agent context. Those files remain readable and editable by you, and what you write is still loaded. |
| The app log no longer shows history | Intended since 0.8.5: the mirror starts at `tail -n 0`, so only new lines appear. The full history stays in `/data/home/.local/share/opencode/log/opencode.log`. |
| A custom permission disappears | It targets a pattern managed by the app: use the `hardening_*` options. |
| Garbled accented characters | Check the terminal locale. When exporting/importing sessions, avoid capturing UTF-8 CLI output with PowerShell 5.1 in CP437: redirect through `cmd /c` or force `[Console]::OutputEncoding` to UTF-8. |
| Forwarded port notifications | `remote.autoForwardPorts: false` in the remote machine settings, then reload the window. |
| `worktree discovery failed` in the logs | The workspace is not a git repository: `git init /share/opencode` (optional). |
| Service on 49374 | Old ghost service: `opencode service stop`. The managed service must be on `0.0.0.0:4096`. |
| Tunnel disconnected | Check the app logs, then restart the app; the GitHub account must still have access. |
| Slow terminal through the tunnel | The Microsoft relay may be far away; prefer the OpenCode web interface or the mobile app to interact. |

Log: the app's **Log** tab. OpenCode service logs are copied there.

## Known limitations

- Published architectures: **aarch64** and **amd64**.
- A single shared password, no MFA.
- `code tunnel` is a Microsoft service: accept the VS Code server terms and use a GitHub/Microsoft account.
- OpenCode is pinned: a version bump requires a rebuild.
- No built-in terminal in the app interface: commands run through the VS Code terminal or SSH access.
- In the read-only app, the `/share/opencode` workspace remains writable (sessions, repositories, notes); only `/config` is protected.

## Uninstall

Uninstall the app from Home Assistant. The `/data` volume is removed; `/share/opencode` and `/config` are not modified.

Remember to remove the public Cloudflare hostname and, if needed, revoke the tunnel (`code tunnel unregister`) on the GitHub account.
