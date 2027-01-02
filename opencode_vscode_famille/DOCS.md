# OpenCode Atelier Famille

Home Assistant app (HAOS) from the **same image** as *OpenCode VS Code Tunnel*,
with a third profile: a family workshop that has **no Home Assistant access**.
The app declares no `map:` at all — neither `/config` nor `/share` is mounted —
and its options default to a closed workshop
(`opencode_vscode_famille/config.yaml:1-36`). It runs:

- a managed **OpenCode server** bound to `127.0.0.1:4096` in family mode
  (`opencode_vscode/run.sh:1033-1035`, `1041-1042`);
- the **family portal** (`/etc/family-portal.mjs`) on `0.0.0.0:4097` (internal
  HTTP listener; browser access is HTTPS only through the Cloudflare route), restarted
  in a loop after the server answers (`opencode_vscode/run.sh:1116-1118`);
- no VS Code CLI, no tunnel, no OpenCode extension install, no seeded
  `AGENTS.md`, no machine settings (`opencode_vscode/run.sh:193,254,917,985,1005`).

The portal is the only entry point. It keeps its private state under
`/data/portal/` (directory `700`, files `600`) and creates one OpenCode session
per discussion thread with the imposed agent `atelier` and directory
`/data/atelier/<compte>` (`family-portal.mjs:14-23,3179-3181,5333-5340,5565,8621-8628`).

## Requirements

- Home Assistant OS, **aarch64** (Raspberry Pi 4/5) or **amd64**.
- Outbound Internet access on 443 (portal page, OpenCode models, filtered
  web, and `opencode.ai` for Muse Image 2 when the atelier falls back to it).
- A model provider key configured for OpenCode, as for the other profiles.
  The active OpenCode API key is also the Muse Image 2 key
  (`opencode auth export`, no new option, ADR-0103).
- A Cloudflare hostname for browser access, serving HTTPS and pointing to the
  container on port `4097` (e.g. `https://famille.orcel.org` → internal target
  `http://<conteneur>:4100`). The target is internal to the tunnel, not a browser
  URL: browser access is HTTPS only (`secureCookies: true`,
  `family-portal.mjs:8627`), and HTTP LAN access is not
  supported.

## Options

Defaults are those of `opencode_vscode_famille/config.yaml:11-62`:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `opencode_password` | password | empty | **Required**, at least 16 characters. Basic-auth password of the OpenCode API (user `opencode`); the app refuses to start below 16 (`opencode_vscode/run.sh:110-114`). |
| `portal_admin_password` | password | empty | **Required in family mode**, at least 16 characters (`opencode_vscode/run.sh:118-126`). Used only to bootstrap the `admin` account when `/data/portal/accounts.json` does not exist (`family-portal.mjs:3306-3330`). |
| `atelier_image_token` | password | empty | Cloudflare Workers AI token read by `/etc/atelier-image.mjs` from `/data/options.json`; empty disables Workers AI image generation. With token or account empty, only explicit `quality: "best"` requests reach Muse; the quota/HTTP 429 fallback requires Workers AI configured (the configuration failure arrives before the provider call/quota; ADR-0103; the same routing applies to the main app since 0.35.0). Never in the environment or `argv` (`opencode_vscode/atelier-image.mjs:154-183,825-831`; ADR-0079, ADR-0103). |
| `atelier_image_account_id` | str | empty | Cloudflare account id (32 hexadecimal characters) for Workers AI; empty disables Workers AI image generation (same effect on Muse: only explicit `quality: "best"` requests reach it, the quota/HTTP 429 fallback requires Workers AI configured; ADR-0103; same routing in the main app since 0.35.0) (`opencode_vscode/atelier-image.mjs:154-183,825-831`; ADR-0079, ADR-0103). |
| `portal_port` | port | `4097` | Portal TCP port, integer 1024–65535, HTTPS-only for browsers (`opencode_vscode/run.sh:127-136`, `family-portal.mjs:33,93-94,8611-8617`). |
| `family_mode` | boolean | `true` | Enables the family branch: workspace `/data/atelier`, loopback OpenCode service, portal, forbidden `webfetch`/`websearch`, `plan`/`explore` disabled, `atelier` merged (`opencode_vscode/run.sh:6,49-51,147-151,871-874,1033-1035,1116-1118`). |
| `atelier_agent_enabled` | boolean | `true` | Must stay `true` in family mode: the app exits if it is `false` (`opencode_vscode/run.sh:9-12`). |
| `opencode_version` | text | empty | Empty follows the image pin (`OC_PIN`, ADR-0037/0041); `x.y.z` pins explicitly, `latest` follows the highest stable v2 release (`opencode_vscode/run.sh:25-26`). |
| `default_model` | text | empty | Default model (`provider/model`); empty leaves the key unchanged (`opencode_vscode/run.sh:28,814`). |
| `builtin_agents` | list | `read_only` | Disables the built-in `build` and `general`; in family mode `plan` and `explore` are also written `disabled: true` (`opencode_vscode/run.sh:33-37,867-874`). |
| `hardening_deny_secrets` | boolean | `true` | Writes the secret-path denies/read shell rules and the non-overridable policies (`opencode_vscode/run.sh:39`, merge program). |
| `seed_agents_md` | boolean | `false` | Not seeded in family mode (`opencode_vscode/run.sh:917`). |
| `install_opencode_extension` | boolean | `false` | Not installed (and not started, `opencode_vscode/run.sh:254`). |
| `assist_agent_enabled` … `image_agent_enabled` | boolean | `false` | All shipped agents except `atelier` are disabled (`config.yaml:20-31`; merged/removed by `opencode_vscode/run.sh`). |

The OpenCode configuration generated by `run.sh` also writes
`username: "opencode"` at the root (`opencode_vscode/run.sh:815-817`), and every
portal call to OpenCode sends Basic auth with
`Accept: application/json` (`family-portal.mjs:3426`);
`opencode_assist` sends the same header (`integrations/opencode_assist/api.py:166-173`,
`integrations/opencode_assist/config_flow.py:48-53`). These are the OpenCode
2.6.x prerequisites (ADR-0051); the default `opencode_version` stays empty and
follows the image pin (ADR-0037).

## First start

1. Install the app, set `opencode_password` and `portal_admin_password` (≥ 16
   characters each), start.
2. Open the **HTTPS** address you created, e.g. `https://famille.orcel.org`
   (browser access is HTTPS only: the portal sets `secureCookies: true` at
   `family-portal.mjs:8627`, so `fp_session`/`fp_csrf` are
   `Secure` cookies and a direct `http://…:4100` login fails). The portal
   bootstraps a single `admin` account
   when no accounts file exists (`family-portal.mjs:3306-3330`).
3. Log in as `admin`; TOTP enrolment is mandatory: the page shows a QR code
   (`qrencode`), the base32 secret and **10 one-time backup codes**. The plain
   codes stay in the server's in-memory `pendingBackupPlain` Map until TOTP is
   confirmed (`family-portal.mjs:2903`) and are re-displayed on
   every `/setup/totp` view while the account is pending
   (`family-portal.mjs:5302-5337`); only their hashes are
   written to `accounts.json` and the Map entry is deleted at confirmation
   (`family-portal.mjs:443-447,5317,5421`). Store them somewhere
   safe.
4. Enter a 6-digit code to activate TOTP; you land on `/admin`
   (`family-portal.mjs:5355-5431`).
5. In `/admin`, create the member accounts — in practice `lea`, `tom` and
   `maman` (usernames `a-z 0-9 _ -`, 2–32 characters; initial password ≥ 12
   characters; `family-portal.mjs:6437-6499`). Only the
   bootstrap `admin` account name is hard-coded (`family-portal.mjs:3030-3043`);
   no member name is hard-coded.
6. Each member logs in, enrols TOTP once (same page, own backup codes) and
   lands on `/app`.

## Accounts, MFA and sessions

- **Passwords**: stored as scrypt hashes (`N=16384, r=8, p=1`, 64-byte key,
  random salt, constant-time compare)
  (`family-portal.mjs:155,262-268,413-429,431-466`).
- **TOTP**: 6 digits, 30 s step, SHA-1, ±1 step tolerance, replay rejected
  (`family-portal.mjs:123-125,508-581`). Mandatory before any
  application access; the pre-MFA session lasts 10 minutes and cannot open
  `/app`, `/app/files` or the `/api/me/*` routes
  (`family-portal.mjs:118,6485-6493,8100,8209`).
- **Backup codes**: 10 codes, stored hashed, single use
  (`family-portal.mjs:439-473,5302-5337,5421`). The plain codes are
  kept only in the server's `pendingBackupPlain` Map until TOTP confirmation,
  re-displayed on each `/setup/totp` page while pending, and deleted from the
  Map at confirmation (`family-portal.mjs:2903,5302-5337,5421`).
  Losing the authenticator is recovered with a backup code; losing all of them
  requires the admin to reset MFA on the account, or a backup restore.
- **Lockout**: progressive per account (from 5 failures, 30 s doubling up to
  15 min) and per socket (30 failures in 60 s, 60 s up to 15 min), keyed on the
  socket address — `CF-Connecting-IP`/`X-Forwarded-For` are logged but never
  trusted for locking (`family-portal.mjs:20-22,3137-3147,3513-3584`).
- **Sessions**: server-side, random token in an `HttpOnly`/`SameSite`/`Secure`
  cookie, only its SHA-256 hash is stored; 12 h, or 30 days with "remember me"
  (`family-portal.mjs:99-101,3109-3193`). Password reset, MFA
  reset and disable invalidate the account's sessions via its epoch
  (`family-portal.mjs:6520-6590,6638-6643`).
- **CSRF/origin**: each state-changing POST checks `Origin` (the parsed host
  must equal the request `Host`) and a per-session CSRF token (form field
  `_csrf` or `X-CSRF-Token`) (`family-portal.mjs:2629-2641,5176-5224`).
  Responses carry `Referrer-Policy: same-origin` so a same-origin form POST
  sends its real `Origin` while cross-origin destinations receive no
  `Referer` (`family-portal.mjs:141-147`, ADR-0052).
- **Pages and member API**: `/login`, `/setup/totp`, `/auth/totp`, `/app`,
  `/app/files`, `/admin`, `/admin/sessions`, `/admin/sessions/<compte>`,
  `/admin/sessions/<compte>/<fil>`, `/admin/files`; member routes under
  `/api/me/*`, including `POST /api/me/threads/<id>/refresh`,
  `POST /api/me/threads/<id>/rename` and
  `POST /api/me/threads/<id>/attachments`, `POST /api/me/threads/delete`,
  `POST /api/me/files/delete` and the admin route
  `POST /api/admin/files/delete`
  (`family-portal.mjs:6831-7246`).
- **Auth journal**: `/data/portal/auth.log`, one JSON record per line (date,
  event, account, result, IP, optional actor). It never records a password, a
  TOTP code, a backup code, a secret, a message body, a thread title, an
  attachment name/content or an OpenCode session id
  (`family-portal.mjs:14-23,3265-3285`).

## Conversations (several threads per account)

- Each account has a persisted list of discussion threads in `accounts.json`
  (opaque `id`, `opencodeSessionId`, `title`, `createdAt`, `lastAt`), capped at
  **40 threads** (`MAX_THREADS_PER_ACCOUNT = 40`, ADR-0105); a 41st creation returns
  `409` with an explicit message (`family-portal.mjs:128,7171-7175,7187-7191`).
  `POST /api/me/threads` creates the thread's OpenCode session immediately
  (`502` on failure); an account with no prior `opencodeSessionId` starts with
  `threads: []`, and the legacy `POST /api/me/messages` creates a default thread
  whose session is created on the first prompt
  (`family-portal.mjs:5333-5340,7036-7078,7080-7121,7141-7187,8289,8307`).
- **Migration**: on load, an existing account's single `opencodeSessionId`
  becomes its first thread titled « Discussion » (same OpenCode session, no
  duplication on restart); the account-level `opencodeSessionId` stays a mirror
  of the latest thread (`family-portal.mjs:112,4221-4284,3058`).
- **Opaque ids**: thread ids are random 12-byte base64url strings generated by
  the server (`THREAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/`); serialized threads
  expose only `id`, `title`, `createdAt`, `lastAt`, `busy`, never the OpenCode
  session id (`family-portal.mjs:113,4183-4197,4286-4294`).
- **Routes**: `GET`/`POST /api/me/threads`,
  `GET /api/me/threads/<id>/state`, `POST /api/me/threads/<id>/messages`,
  `POST /api/me/threads/<id>/refresh`, `POST /api/me/threads/<id>/rename`,
  `POST /api/me/threads/<id>/attachments`, `POST /api/me/threads/delete`,
  `DELETE /api/me/threads/<id>`; only the authenticated account's threads are
  visible (`404` otherwise)
  (`family-portal.mjs:4209-4213,5826-6419,7055-7062,7132-7143`).
  The former routes `/api/me/state`, `/api/me/messages` and
  `/api/me/new-session` are kept and act on the current (latest-activity)
  thread (`family-portal.mjs:6968-7121`).
- **One active turn per account**: a second prompt while a turn runs gets `409`
  — for the busy thread « L'agent travaille encore. », for another thread « Une
  réponse est déjà en cours dans une autre discussion. »
  (`family-portal.mjs:4383-4386,5039-5124,5951-5998`). Creating
  a thread or deleting an idle thread remains allowed during a turn. The
  single request file `.atelier-request.json` of the account directory
  (`opencode_vscode/atelier-create.sh:44-48,382-464`) is thus never contested
  by two concurrent prompts.
- **Hiding a discussion (ADR-0089)**: `DELETE /api/me/threads/<id>` does
  **not** delete the thread data nor its OpenCode session: it moves the thread
  object (`id`, `title`, `opencodeSessionId`, `createdAt`, `lastAt`,
  `titleManual` when set) from `account.threads` to `account.hiddenThreads`
  with an added `hiddenAt` timestamp. It is refused with `409` while that
  thread's turn is active (`handleMeThreadDelete`,
  `family-portal.mjs:7558-7615`; routed `:8429-8441`). The
  handler snapshots `threads`/`hiddenThreads`/`updatedAt`/mirror
  (`:7581-7584`), filters the visible list (`:7586-7588`), appends the same
  object to `account.hiddenThreads` (`:7589-7593`), syncs the mirror
  (`:7595`) and calls `saveAccounts()` once (`:7597`); on save failure it
  restores the previous memory state — including removing `hiddenThreads` or
  restoring its array and `hiddenAt` (`:7598-7606`) — and rethrows (`500`,
  nothing persisted); after success it drops the runtime
  (`dropThreadRuntime`, `:5538-5542`, at `:7611`) and forgets only the local
  session caches (`forgetOpencodeSessionCaches`, `:5607-5612`, at `:7612`),
  logs `thread_delete` and answers `200 {ok:true}` (`:7613-7614`). **No
  `DELETE /api/session/…` is sent** (neither `deleteOpencodeSessionBestEffort`
  nor anything else): the OpenCode session, its history and `opencode.db` are
  kept for the 0.23.0 per-user usage view (ADR-0090).
  `POST /api/me/threads/delete` (ADR-0087) hides a batch from the authenticated
  account only: routed exactly at `:8339-8346` before the `/api/me/threads/`
  prefix (any other method `405`), it requires an authenticated member
  (`requireAuthApi`, `401`), a bounded JSON body (`MAX_API_BYTES` 64 KiB,
  `:117`) and Origin/CSRF (`guardOriginAndCsrfJson`, `403`). The body is
  `{ids: string[]}`: 1 to 40 entries (`MAX_THREADS_PER_ACCOUNT`, `:128`), each
  matching `THREAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/` (`:132`) and unique
  (`validateThreadDeleteIds`, `:5083-5105`); any invalid entry returns `400`
  before any hiding. `handleMeThreadsDelete` (`:7617-7695`) processes each id
  through `findThreadById` scoped to the account (`:5371-5375`): an unknown id
  (including an already hidden one) yields an entry in `errors` (`Discussion
  introuvable.`), a thread whose turn is active (`isThreadBusy`, `:5556-5559`)
  yields an entry in `errors` with the same rule as the single `409` (`Une
  réponse est déjà en cours dans cette discussion.`), otherwise the id is
  queued (`:7646`). If something is hidden, the removed objects are taken from
  the visible list (`:7655-7657`), appended to `account.hiddenThreads` with
  `hiddenAt` (`:7664-7667`), the mirror is synced and `saveAccounts()` runs
  once (`:7669-7671`); on save failure the previous `threads`, `hiddenThreads`
  (including absent), `hiddenAt`, `updatedAt` and mirror are restored
  (`:7673-7679`) and the error rethrown (`500`); only after success are the
  runtimes dropped (`:7681`) and the local caches of each hidden session
  forgotten (`:7684-7686`), with no OpenCode request. `logAuth` records one
  `thread_delete` (`ok` or `error`, `:7688-7693`) and the response is
  `200 {ok:true, deleted:[ids], errors:[{id, error}]}` (`:7694`). Hidden
  threads are invisible everywhere else: `findThreadById` (`:5371-5375`) and
  `latestThreadFor` (`:5361-5369`) read `account.threads` only, so they are
  absent from « Mes discussions », `GET /api/me/threads`, the admin counters
  and answer `404` for state/rename/message/attachment/delete; they free a
  slot under `MAX_THREADS_PER_ACCOUNT = 40` (`:128`, checked on
  `account.threads` at `:7172,7187`) and `syncLegacyMirror` (`:5377-5381`)
  follows the latest visible thread (or `null`) only. Hiding deletes no file
  or account directory (attachments and produced files stay; deletion remains
  limited to the explicit gallery/admin routes, ADR-0069); disabling an account
  or its admin session reset still clears session mappings for **visible and
  hidden threads** (`clearAccountThreadSessions`, `:5647-5662`, called at
  `:7837,7869`) and calls `deleteOpencodeSessionBestEffort` for each session
  without removing files
  (`family-portal.mjs:7827-7838,7847-7871`).
- **Messages in memory, history reloaded from OpenCode**: conversation messages
  live only in the in-memory `appStates` map (`family-portal.mjs:3185`),
  with per-thread state created on demand (`:5505-5527`);
  `accounts.json` persists the thread list, not its messages. On
  `GET /api/me/threads/<id>/state` (`handleMeThreadState`, `:7233-7245`) and
  `GET /api/me/state` (`handleMeState`, `:6968-7014`), when the thread is idle,
  has a session and has no messages or is `recovering`,
  `hydrateThreadHistory` (`:5775-5994`) reads
  `GET /api/session/<id>/message?order=desc&limit=50` server-side
  (`fetchOpencodeMessages`, `:4493-4505`, URL `:4501`) with a short timeout
  `min(requestTimeoutMs, historyTimeoutMs)` (`historyTimeoutMs` 4 s by default,
  constant `:37`, option `:2852-2853`, used at `:4644,4658`), a per-thread TTL
  `historyRefreshMs` (10 s default, `:38,2853`), in-flight deduplication
  (`:4608-4617,4789-4790`) and TTL check (`:4618-4622`). A
  generation/busy/session guard (`safeToApply`, `:4668-4672`) after the `await`
  drops a stale result if a turn started or finished meanwhile; a partial
  non-empty list keeps `recovering` true while the session is still busy; when
  the list contains an assistant reply after the last user message
  (`messagesHaveAssistantReply`, `:913-928`) the messages are replaced and
  `recovering`/`lastError` cleared (`family-portal.mjs:4693-4701`), and with no assistant reply
  on an idle session (or exhausted unknown-state bound) `recovering` clears
  with `NO_REPLY_WARNING` (`:4733-4742`, forced branch `:4718-4724`; ADR-0058).
  A failed read sets `historyUnavailable` (`:4684-4688`)
  and the UI shows « Historique indisponible pour le moment. » instead of
  « Aucun message. » (`opencode_vscode/family-portal/app.js:4377-4380,4592-4601,4993-5011`,
  `family-portal.mjs:1776-1796,1877-1878`; `.empty`/`.empty-state` styled
  as a welcome empty state, `opencode_vscode/family-portal/app.css:1340-1360`).
  A `404` (session gone, `family-portal.mjs:4675-4682`) clears the mapping, deletes the session
  best effort, empties the messages and sets a non-blocking error without
  looping on `historyUnavailable` (`family-portal.mjs:4675-4688`).
  `POST /api/me/threads/<id>/refresh` (`handleMeThreadRefresh`, `family-portal.mjs:5930-5949`;
  ADR-0063) calls the same hydration with `{ force: true }`: it bypasses the
  early return, the TTL (`family-portal.mjs:4600-4607,4618-4622`) and `warningSettled`, probes the
  OpenCode session unless `recoveryUnknownProbes >= recoveryMaxProbes`
  (`family-portal.mjs:4628-4650`), within the `recoveryMaxProbes` bound as in ADR-0063, and
  then either replaces the messages with an assistant reply and clears
  `lastError`/`recovering` (`family-portal.mjs:4693-4701`), marks `recovering: true` with
  `lastError: null` while the session is busy (`family-portal.mjs:4711-4717`), sets
  `NO_REPLY_WARNING` with `warningSettled: true` on an idle session without a
  reply (`family-portal.mjs:4718-4724`), or keeps a bounded recovery (`family-portal.mjs:4725-4731`). A thread
  already busy locally skips hydration and the session probe and returns its
  state through `threadStatePayload` (`family-portal.mjs:5875-5913`): when `promptAccepted` is
  true it still performs only the bounded, cached activity/draft read
  (`fetchThreadActivity`, `family-portal.mjs:4507-4576`, `limit=10`), otherwise `activity` and
  `draft` are `null`.
- **Turn timeout (15 min) and recovery**: a turn is bounded by `taskTimeoutMs`,
  default `DEFAULT_TASK_TIMEOUT_MS = 900000` ms (15 min, raised from 10 min
  with `steps: 90` and `batch`; ADR-0096)
  (`family-portal.mjs:36,3013,5679-5769`); `requestTimeoutMs`
  stays 15 s per OpenCode call. The long-poll `POST /wait` is split into slices
  `waitSliceMs` (default `DEFAULT_WAIT_SLICE_MS = 120000` ms, capped at
  `MAX_WAIT_SLICE_MS = 240000` ms, under Node/undici's 300 s
  `headersTimeout`) and looped until the turn deadline, without sending a
  second `POST /prompt` (`50-54,2852-2856,4944-4967`; ADR-0062). A slice
  timeout before the deadline continues the loop; a `fetch` rejection named
  `TimeoutError`, `HeadersTimeoutError` or `BodyTimeoutError` (directly or in
  `err.cause`) is classified `timeout`, not `unavailable` (`3326-3333`), as is
  a `response.text()` failure with those names (`3351-3353`). A timeout or
  transient error no
  longer clears the session mapping or calls `DELETE /api/session/<id>`: only
  `sessionGone`/`404` (`gone`) does (`4985-4995`). The thread keeps
  its messages and records a non-fatal `lastError` (`4980-5009`), and the busy
  flag is released in `finally` (`5010-5013`). Only a timeout
  (`err.kind === 'timeout'`) sets `recovering: true` (`5000-5005`) and arms
  the hydration recovery; a non-timeout transient error
  (`unavailable`/`http`/`409`) keeps the session/mapping/messages and sets
  `lastError` without automatic recovery (if the thread was already
  `recovering`, it stays so because `startPromptInThread` does not clear it,
  `5016-5101`, commentaire `5046-5047`). The bounded `409` retry remains (`4914-4917`). The UI shows
  « Réponse en attente de l'agent… » while `recovering` or while
  `awaitingReply` is set without `busy`/`accountBusy`/`recovering`
  (`opencode_vscode/family-portal/app.js:3092-3143`,
  `family-portal.mjs:1795-1798`). Status and error writes are
  conditional (`setText`, `app.js:1903-1907`); polling shows the offline state
  « Connexion perdue, nouvelle tentative… » once in `#status` (`role=status`)
  on a network failure, clears it as soon as an HTTP response arrives
  (including 404) while ignoring stale thread/generation responses
  (`app.js:1995-2008,3179-3235`), and never creates an offline toast.
- **Stop during a turn (ADR-0104)**: `#stop-turn` (« Arrêter », `aria-label`
  « Arrêter la réponse de l'atelier ») sits in the composer just before the
  send button and is `hidden` in the served markup
  (`family-portal.mjs:1890`); `app.js` shows it only while the server reports
  the thread `busy` (`if (stopBtn) stopBtn.hidden = lastBusy !== true;`,
  `app.js:4697`) — never for `awaitingReply` alone nor for `accountBusy`.
  A click posts `POST /api/me/threads/<id>/stop` with `X-CSRF-Token`
  (`app.js:5425-5478`) and clears the local reply wait; the route checks the
  authenticated session (401), then `Origin` and CSRF (`guardOriginAndCsrfJson`,
  `403`, `family-portal.mjs:7392`), then looks the thread up among the caller's
  own threads (`findThreadById`, `404` otherwise,
  `family-portal.mjs:7393-7397`); the router answers `405` for any other method
  (`family-portal.mjs:8404-8407`). It marks the turn stopped
  (`family-portal.mjs:7410`), releases the account and aborts the turn
  signal (`turn.controller.abort()`, which drops the `/wait` long-poll and any
  in-flight `/prompt`), and puts the thread at rest via
  `resetStoppedThreadState` (`family-portal.mjs:7415-7418`, `:6191-6201`) —
  before any network call. It then calls the only interruption route of the
  OpenCode 2.7.0 server, `POST /api/session/<id>/interrupt` — there is no
  `abort` route — best effort and bounded to `DEFAULT_STOP_TIMEOUT_MS = 5000`
  ms (`family-portal.mjs:58,3150,5630-5642`, `:7419-7434`), holding a per-thread
  lock (`runtime.stoppingThreads`, a `Set`, `:6159-6169`, taken at `:7427` and
  released at `:7433` in a `finally`): while it is held, both write routes
  answer `409` "L'arrêt de l'atelier est en cours…" on that thread —
  `POST /api/me/threads/<id>/messages` (`family-portal.mjs:7295-7301`) and the
  legacy `POST /api/me/messages`, which targets the account's latest thread
  (`family-portal.mjs:7057-7064`) — because the interrupt targets the session
  and would kill a new turn's `/prompt`; the account's other threads stay free.
  The settled turn's second `interrupt` takes no lock, so a message sent after
  the stop response is accepted at once; that second call happens only when the
  session id is known (`if (!sessionId) return;`, `family-portal.mjs:6218`).
  Answer: `{ok:true, stopped:true, interrupted}` for a running turn
  (`interrupted` is the OpenCode boolean, `false` on failure or timeout — a
  response field only, the journal keeps `result:'ok'`), `{ok:true,
  stopped:false}` in `200` when nothing was running (idempotent,
  `family-portal.mjs:7404-7407`); the journal records `thread_stop` with no
  OpenCode session id (`family-portal.mjs:7435`). Both endings of a stopped
  turn — the catch branch (`err.kind === 'stopped'`,
  `family-portal.mjs:6325-6331`) and the nominal path when the interruption
  makes `/wait` answer `200` — share one checkpoint after the message read that
  follows the loop (`turn.stopped`, `family-portal.mjs:6307-6310`, which keeps
  the `NO_REPLY_WARNING` of `:6317` from being written) and call
  `settleStoppedTurn` (`family-portal.mjs:6212-6252`). Because the state is per
  thread and the account is released at once, every write there is guarded by
  the **monotone, per-thread** turn identity: `state.turnSerial` counts the
  turns of that thread (`createTurn`, `:6178-6182`; distinct from
  `state.turnSeq` which numbers the `turnId`), and `isCurrentTurn()` is
  `state.turnSerial === turn.seq` (`:6213-6214`, checked at `:6215` and
  `:6239`), so a turn that started — and even finished — during the settlement
  never becomes "current" again, and a turn on **another** thread of the same
  account does not cut this settlement short; the state generation is read
  before the interruption (`:6221`) and the re-read applies only if generation
  and turn are unchanged (`:6245`); a turn start that fails restores the
  counter (`state.turnSerial = prevTurnSerial`, `:6448`), so it cannot
  invalidate a settlement still in flight. `resetStoppedThreadState` also sets a
  `stoppedTurn` marker
  (`:6199`, memory only: a portal restart loses it) that makes the later
  re-reads of the thread skip the `NO_REPLY_WARNING` conclusion of
  `hydrateThreadHistory` (`:5888`, `:5922`, `:5942`, `:5958`, `:5972`) and keeps
  the thread at rest even when OpenCode still reports the session busy
  (`state.recovering = !stoppedByUser`, `:5913`); the marker falls on a real
  assistant reply (`:5899`), at the next turn start (`:6410`) and in
  `resetThreadRuntimeState` (`:5502`). The `finally` of `runPromptTask` writes
  nothing unless the turn is still the current one, `promptAccepted` included
  (`family-portal.mjs:6362-6371`).
- **Turn without an assistant reply**: when a turn ends (`wait` 200 and
  messages reloaded) without an assistant message after the last user message
  (`messagesHaveAssistantReply`, `907-922`; `messagesAwaitAssistantReply`,
  `930-934`), `runPromptTask` (`5627-5717`) sets a non-fatal `lastError` to
  `NO_REPLY_WARNING` (`926-927`): « L'agent s'est arrêté sans répondre (limite
  d'étapes ou outil bloqué). Reformulez ou simplifiez la demande. ». Hydration
  of a non-busy thread holding at least one user message poses the same warning
  only when `lastError` is empty (`4739-4748`); an assistant reply replaces the
  messages and clears the warning (`4670-4678`). While the thread carries only
  this warning, hydration re-queries OpenCode at the TTL (`4580-4587,4598-4602`); it
  probes `GET /api/session/<id>` before reading messages
  (`fetchOpencodeSessionBusy`, `4449-4468`; busy/idle from `time.busy` /
  `time.idle`, `936-964`), reads messages after the probe and re-checks the
  generation/busy/session guard (`4645-4649`). In `recovering` or under the
  warning, an idle session without any assistant reply concludes once
  (`4710-4724`, branche forcée `4695-4701`): `recovering` is cleared with the warning, or `warningSettled`
  stops further periodic reads while keeping the warning; a busy session keeps
  retrying; an unknown state is bounded by `recoveryMaxProbes` (default 30,
  `2857`). `resetThreadRuntimeState` (`4299-4309`) resets messages,
  `lastError`, `recovering`, `historyUnavailable` and the probe/warning
  counters on `POST /api/me/new-session` (`5713-5821`) and on a gone session
  (`4652-4659`); a turn start resets those counters and restores them if
  saving fails (`5044-5062,5070-5092`).
- **UI**: `/app` is a chat interface with a « Mes discussions » sidebar (drawer
  on mobile), selection also via `#thread=<id>`, a per-thread rename/delete
  pair (delete disabled while the thread is busy), a header « Rafraîchir »
  button (`#refresh-btn`) that forces a history refresh without posting a
  message (`opencode_vscode/family-portal/app.js:5357-5403`; ADR-0063) and
  « Nouvelle discussion » (`family-portal.mjs:1781-1877`; details
  in « Portal interface (/app) » below). Polling reads the selected
  thread's state, shows the account-busy or recovery message, shows
  « Historique indisponible pour le moment. » when the history could not be
  read, and disables the composer accordingly (`opencode_vscode/family-portal/app.js`).
- **Live activity status**: while a turn is busy and its prompt has been
  accepted, the state payloads expose an `activity` label derived by the pure
  `deriveActivityFromMessages` (`family-portal.mjs:1220-1269`)
  from the newest OpenCode 2.6.4 messages
  (`GET /api/session/<id>/message?order=desc&limit=10`, read by
  `fetchThreadActivity`, `family-portal.mjs:4507-4576`; the read limit is `DRAFT_READ_LIMIT`,
  `:49`, for the accumulated draft, ADR-0080, ADR-0082). It reads the first assistant message
  after the newest `user` (`content`/`parts`, `role`/`type`/`info.role`,
  `{data}`/`{messages}`) and maps its active `tool` parts (`streaming`/
  `running`/`pending`) or `reasoning`/`text` fallbacks through
  `activityForToolPart` (`:1097-1138`): creation types from
  `.atelier-request.json` (presentation, chart, image, HTML page, preview),
  web search/fetch/image from `.atelier-web-request.json`, attachment `read
  upload-*`, `edit`/`write`, `glob`, « Analyse et rédaction… » and
  « Rédaction de la réponse… ». Details (title/query) are sanitized and
  truncated to 60 characters (`ACTIVITY_DETAIL_MAX_CHARS`, `:43`, truncation `:1000-1001`); raw commands, paths and message
  content are never returned by the label. The `activity` and `draft` fields
  are returned by `/api/me/state`, `/api/me/threads/<id>/state` and
  `/api/me/threads/<id>/refresh` (`family-portal.mjs:5653-5699,5875-5949`), only when the
  thread is busy **and** `promptAccepted` is true (set at `family-portal.mjs:4960`, cleared in
  `finally` at `family-portal.mjs:5034`, set false for a new turn at `family-portal.mjs:5068`, restored on local
  failure at `family-portal.mjs:5098`; reset by `resetThreadRuntimeState` at `family-portal.mjs:4330`) so the
  previous turn's status never shows before `POST /prompt` succeeds. Reads
  are cached per session (2000 ms by default, option `activityCacheMs`),
  deduplicated in flight and bounded by
  `activityTimeoutMs` (2000 ms default; `family-portal.mjs:2842-2849,4507-4576`), with the
  session cache purged when the session mapping is cleared/deleted
  (`family-portal.mjs:4401-4413,4441-4450`). A failed read returns `activity: null` and keeps the
  accumulated draft; a late response skips only the cache write and still returns its computed `{ activity, draft }` (`family-portal.mjs:4541-4568`) without affecting messages, `lastError` or `recovering`.
- **Live draft text (`draft`)**: the same `fetchThreadActivity` read and
  cache (one `GET .../message?order=desc&limit=10` with
  `DRAFT_READ_LIMIT = 10`, `:49`, TTL 2 s `activityCacheMs`, in-flight
  deduplication, no extra OpenCode call) runs the pure
  `accumulateDraftFromMessages` (`family-portal.mjs:1442-1543`,
  helpers `:1243-1435`) with a per-session `draftAccumulators` map (`family-portal.mjs:2912`,
  capped at 256 sessions, `family-portal.mjs:1244,4550-4563`). The turn key is the identity of
  the last `user` message in the read window (`id`/`info.id`, else role + text
  with an occurrence index when identical user messages coexist). A new key
  resets to zero, as does a turn whose user message has no assistant newer than
  it, a fallback user key reused with assistant messages overlapping none of
  the stored entries, an `idle` boundary in the window (only assistants newer
  than it are kept, never merged with earlier entries), or a window without user
  whose assistant messages overlap none of the stored entries; a sliding window
  with overlap keeps the turn. The `type === "text"` parts of assistant messages are merged in
  chronological order (identity by `id`/`info.id`, else a distinct fallback
  key per message; messages without text keep their position and are updated
  in place when text arrives or grows, without duplication). Stored structure
  is bounded to `DRAFT_MAX_ENTRIES = 80` entries (oldest dropped) and 12 000
  characters of stored text (`DRAFT_MAX_CHARS`, `:46`; `boundDraftEntries`,
  `:1332-1358`); the draft joins the remembered texts with `\n`, trims the
  result and caps it at 12 000 characters. It is `null` only when no assistant
  text has been seen in the turn or a newer `idle` marker ends it. The map is
  purged with the session mapping (`clearThreadSessionMapping`, `family-portal.mjs:4401-4413`;
  `deleteOpencodeSessionBestEffort`, `family-portal.mjs:4441-4450`) (ADR-0080, ADR-0082). The
  state payloads expose
  `draft` (string or `null`) only under the same gates as `activity` (thread
  busy **and** `promptAccepted` true and a session id), `null` otherwise. The UI keeps
  `lastDraft`, renders a provisional `.msg-draft` bubble after the messages
  (`opencode_vscode/family-portal/app.js:4619-4653,5030-5032`) with header
  « Atelier » and raw `textContent` (no Markdown parser, no copy button, no
  timestamp), removes it as soon as `busy` is false or `draft` is empty, and
  lets the final reply replace it; `announceAssistantUpdates` is unchanged
  (no screen-reader announcement for the draft). The draft bubble counts as a
  `.msg` for auto-scroll (< 80 px) and « Revenir en bas »
  (`app.js:2290-2308,2724-2746`:
  `isNearBottom`, `querySelector('.msg')`, `className = 'msg msg-assistant
  msg-draft'` and `scrollToBottom`; style `app.css:976-999`, animation
  disabled under `prefers-reduced-motion` at `app.css:2824-2841`; ADR-0075).
- **States and live announcements**: `#messages` is `role="log"` with
  `aria-live="off"` (`family-portal.mjs:1841-1846`) so the log
  role is muted; `#live-announcer` (`:1847`) is the single polite live region
  fed by `announceAssistantUpdates` (`app.js:4933-4971`) only for a new
  assistant reply or its stabilized final text (when the computed announcement
  is identical to the previous one, `nextAnnouncementText` at
  `app.js:3001-3004` alternates an invisible `\u200B` suffix — second identical
  occurrence suffixed, third unsuffixed — and `announceReply` uses a fresh span
  node). Errors shown in
  `#error`/`#threads-error` (`role="alert"`) are not duplicated into toasts.
- **Titles**: default « Nouvelle discussion »; the first message derives a title
  of at most 60 characters, ellipsis included (`family-portal.mjs:110-111,251-260,5075-5077`).
  When `titleManual` is not true, the portal reads the OpenCode session title
  server-side from `GET /api/session/<id>` (`extractOpencodeTitle`,
  `syncThreadTitle`), cleans/truncates it to at most 60 characters, ellipsis
  included, refreshes it after
  each completed turn and at load/list for threads whose title is empty,
  « Nouvelle discussion » or the migrated « Discussion »; an absent/error
  answer keeps the stored or derived title silently
  (`family-portal.mjs:262-285,972-986,4812-4891,4999,5595-5651,5808-5824`).
  Sync is bounded per request to 2 OpenCode calls and 800 ms, with a 60 s
  per-thread failure memory whose expired entries are pruned
  (`family-portal.mjs:119-121,4812-4891`); an error on one thread
  does not block another thread or account.
- **Manual rename**: `POST /api/me/threads/<id>/rename` takes a `title` of
  1–60 characters (control characters replaced by spaces, whitespace collapsed,
  trimmed; `400` when empty, too long or not a string), stores
  `titleManual: true` and protects the title from later OpenCode syncs
  (`family-portal.mjs:273-282,4255,4814-4831,6000-6040`). The
  UI uses an inline rename form in the conversation header (`#rename-form`,
  `family-portal.mjs:1828-1840`), opened from the header pencil
  or a sidebar item's rename button (`opencode_vscode/family-portal/app.js`);
  an empty title is reported as a toast (`#toasts`,
  `family-portal.mjs:1862`) and rename errors stay in
  `#threads-error` (single live alert, no duplicate toast) — no
  `window.prompt`. Admin pages display the stored titles read-only and offer
  no rename (`family-portal.mjs:2454-2552,6685-6723`). No
  OpenCode session id is exposed (`serializeThread`,
  `family-portal.mjs:4286-4294`).
- The portal creates each thread's OpenCode session itself with **agent
  `atelier`** and **directory `/data/atelier/<compte>`**; nothing comes from
  the client (`family-portal.mjs:108,4171-4181`). The OpenCode
  service is loopback-only (`opencode_vscode/run.sh:1033-1035`) and the portal
  exposes no relay route to the OpenCode HTTP API: its routes are its public
  assets (`/static/*`, `/manifest.webmanifest`, `/sw.js`), authentication
  (`/login`, `/auth/login`, `/auth/logout`, `/setup/totp`, `/auth/totp`), app
  (`/`, `/app`, `/app/files`, `/api/me/*`) and admin (`/admin*`,
  `/api/admin/files*`) routes (`family-portal.mjs:6831-7246`).
- A vanished OpenCode session (`404`) during a prompt is recreated once in the
  same thread (`family-portal.mjs:4913-4945`); a persistent
  `404`/`sessionGone` (prompt, wait or history hydration) clears that thread's
  mapping and deletes its OpenCode session best effort
  (prompt gone `:5008-5018`, hydration 404 `:4675-4682`); `409` busy retries with a short delay
  (`4914-4917`). A turn timeout never deletes the session mapping.
- The page sends messages up to 4 000 characters (client and server checks:
  `family-portal.mjs:101,1889,7022-7028`); attachment technical lines
  count toward this limit (`opencode_vscode/family-portal/app.js:3799,4655-4662,5562-5570,5630-5638`).

## Portal interface (/app)

- **Layout**: `/app` is rendered by `renderAppPage` inside
  `layout({ wide: true })` (`family-portal.mjs:1598-1652,1781-1877`).
  The page is a full-height flex column (`html`/`body` height 100 %,
  `main` `flex: 1 1 auto; min-height: 0`,
  `opencode_vscode/family-portal/app.css:210-258`); `.chat-shell` and
  `.chat-main` are flex containers with `min-height: 0` and only `.messages`
  scrolls, with no hard-coded `calc(100dvh - …)` (`app.css:622-632,837-845,913-922`).
  The meta viewport includes `viewport-fit=cover`
  (`family-portal.mjs:1634`), `.bar` uses `env(safe-area-inset-top)`
  (`app.css:293-305`) and the composer keeps `env(safe-area-inset-bottom)`
  (`:1386-1394`). On desktop `.chat-shell` is a two-column grid — 300 px
  « Mes discussions » sidebar and conversation — (`app.css:2611-2643`);
  on mobile the sidebar becomes an off-canvas drawer
  (`family-portal.mjs:1808-1824`, `app.css:622-665`) opened by `#drawer-toggle`,
  with `inert` on `.chat-main`, initial focus in `#drawer-close`, Tab trapped
  in `#threads-panel`, focus returned to `#drawer-toggle` on close, and clean
  closure when `matchMedia('(min-width: 860px)')` becomes true; `#drawer-close`,
  the backdrop and Escape also close it (`app.js:4165-4195,5438-5446,5449-5465,5498-5522`).
  The composer is sticky at the bottom of `.chat-main`
  (`opencode_vscode/family-portal/app.css:1386-1394`). Client measurements
  keep floating layers clear of each other: `pwa.js` sets `--bar-h` from the
  measured `.bar` height on every page (with CSS fallback `3.5rem`,
  `pwa.js:177-203`, `app.css:33-34`), and `app.js` sets `--composer-h` to the
  summed heights of the visible `#chat-form`, `#typing` and `#error`
  (`app.js:781-813`). `#scroll-bottom` sits at
  `bottom: calc(var(--composer-h, 7rem) + 0.75rem)` (`app.css:1257-1273`,
  `bottom` at `:1260`);
  `#toasts` sits just above it at
  `bottom: calc(var(--composer-h, 7rem) + 4.25rem)`, anchored right with
  `max-width: min(420px, calc(100vw - 2rem))` (`app.css:1522-1536`,
  `bottom` at `:1526`, `max-width` at `:1533`), so it
  cannot cover the header, menu, composer, attachments, typing/error lines,
  or the back-to-bottom button. No `env(safe-area-inset-*)` is added to these
  computed offsets because the measured heights already include the element
  safe-area paddings. Under 600 px the theme panel is `position: fixed`
  inside the viewport (`left/right: 0.5rem`, top below `--bar-h`, scrollable
  `max-height`, `app.css:2567-2577`); desktop keeps the right-aligned
  dropdown. `.chat-header` and `.chat-header .status` carry `min-width: 0`
  (`app.css:852`, `:885`) and the status truncates with `overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap` (`app.css:882-890`).
- **Navigation and current page**: `layout()` builds the signed-in nav from
  explicit items (`family-portal.mjs:1598-1615`): admin accounts
  see `Administration` (`/admin`), `Fichiers des comptes` (`/admin/files`,
  every account's files), `Discussion` (`/app`) and `Ma galerie`
  (`/app/files`, the account's own gallery); members see only `Discussion`
  and `Ma galerie`. The `current` parameter is passed only by the exact
  pages `/app` (`current: '/app'`, `family-portal.mjs:1804`),
  `/app/files` (`renderFilesPage`, `:1879`; `current: '/app/files'`, `:1884`),
  `/admin/files` (`current: '/admin/files'`, `:2062`) and `/admin`
  (`current: '/admin'`, `:2399`): the matching item is a non-clickable
  `<span class="nav-current" aria-current="page">` (styled like a link,
  `opencode_vscode/family-portal/app.css:330-341`), the others stay links.
  Admin subpages `/admin/sessions*` pass `current: ''`
  (`family-portal.mjs:2481,2510,2534`) and the status page defaults to empty
  (`renderStatusPage`, `:2554-2562`), so no false `aria-current="page"` appears and
  `Administration` remains a link back to `/admin`. The redundant
  « Voir les fichiers des comptes » link was removed from `/admin`
  (`2012`); the nav carries `Fichiers des comptes` and
  « Voir les sessions OpenCode » stays.
- **Mobile targets and motion**: autonomous interactive controls (buttons,
  form controls, thread/file/folder actions, theme options) have a clickable
  area of at least 40x40 px in the base stylesheet, and 44 px under 860 px
  (ADR-0100); inline links inside Markdown text stay inline (see below).
  Base controls: `.theme-options button` (`app.css:424-434`),
  `.copy-btn`/`.code-copy` (`:1057-1070`), `.attach-remove` (`:1522-1530`),
  `.toast-close` 40x40 (`:1582-1596`), `button.usage-chart-mode`
  (`:1995-2005`), `button.usage-chart-legend-item` (`:2018-2033`),
  `.file-download` (`:2470-2481`), `.attach-label` (`:1454-1459`),
  `.folder-open` (`:2290-2305`), `.folder-crumb` (`:2380-2392`),
  `.action button` (`:2228-2231`), `.threads-panel summary` (`:2736-2742`),
  `button.linklike` (`:538-549`, natural text width);
  `.thread-select-label` carries the 40x40 target while the native
  `.thread-select` checkbox itself stays small (`:723-743`). Under 860 px the
  controls listed in the `@media (max-width: 859px)` block
  (`opencode_vscode/family-portal/app.css:3184-3262`, selectors `:3185-3221`,
  declarations `:3222-3223`) have a 44 px clickable area
  (`min-height`/`min-width: 44px` for buttons, nav links, the theme summary and
  options, thread items/actions, copy/attach/toast/scroll controls, admin and
  gallery action links, `main p a`/`.file-name`/`.thread-admin-item a` and
  `label.check`; visible fields are at least 44 px high, `:3226-3230`); inline
  links rendered inside Markdown text (`li`/`th`/`td`/headings) remain inline
  (`markdown.js:556-568`; contexts `:576,598-610,629-638`,
  `.markdown-body a` `app.css:1215-1224`). Desktop
  keeps the base 40 px thread actions (`app.css:813-835`) and
  `prefers-reduced-motion` disables animations, smooth scrolling and
  spinner/refresh animations (`app.css:3387-3404`).
- **Thread list**: each item shows the thread title, date, active marker
  (`aria-current="true"`), rename and delete icon actions (delete disabled
  while the thread is busy) and the « Nouvelle discussion » button
  (`family-portal.mjs:1758-1779`; `app.js:4810-4897`).
  The rename/delete `.thread-actions`/`.thread-action` controls stretch to
  the full height of the `.thread-item`/`.thread-open` block
  (`align-items/align-self: stretch`, `height: auto`, matching 10 px radii
  and transparent border, `opencode_vscode/family-portal/app.css:813-835`);
  the base target is 40 px on desktop (the former 36 px override was removed)
  and 44 px under 860 px (`app.css:3184-3262`), and no
  `flat`/`3d`/`glass`/`paper` block reimposes height, alignment or flex on
  those controls (`app.css:2755-3102`).
  Selection also accepts `#thread=<id>` (`app.js:2010-2041`); `refreshThreads`
  relaunches polling after a selection reset (`app.js:3145-3161`).
- **Multiple selection and deletion of threads (0.21.0)**: in the
  « Mes discussions » sidebar (`/app`), each `li.thread-item` starts with
  `<label class="thread-select-label" title="Sélectionner <titre>">` wrapping
  `<input type="checkbox" class="thread-select" data-thread-id="…"
  aria-label="Sélectionner <titre>">`
  (`family-portal.mjs:1766-1768`), and a
  `#threads-selection` bar sits between `#threads-error` and `#threads-list`
  (`:1817-1822`): `button#threads-select-all` (« Tout sélectionner »),
  `span#threads-selected-count[aria-live="polite"]` (« 0 sélectionné »),
  `button#threads-delete-selected.danger[disabled]` (« Supprimer la
  sélection ») and `span#threads-action-status[role="status"]`.
  Usage path: open `/app`, show the sidebar (« Mes discussions »), tick one or
  more cases, click « Supprimer la sélection », then confirm in the
  `#confirm-dialog` modal. The client keeps a `selectedThreads` `Set`
  (`opencode_vscode/family-portal/app.js:3765`) and re-renders the cases from
  it in `renderThreads` (`:4810-4897`), so the selection survives polling and
  re-renders while disappeared ids are purged; a busy thread's case is
  disabled (`selectBox.disabled = Boolean(thread.busy)`, `:4837`), « Tout
  sélectionner » applies only to the non-busy threads and flips to « Tout
  désélectionner » when all are selected, the counter reads `n sélectionné(s)`
  and the delete button is disabled at zero or while a request is in flight
  (`updateThreadSelectionUI`, `app.js:3965-3998`; listeners `:5404-5428`). Clicking
  delete opens the existing `#confirm-dialog` through `askConfirm`
  (`:3381-3403`) with a count-aware `#confirm-title` (set by
  `askConfirm` from `threadDeleteConfirmTitle`: « Supprimer N discussions ? »
  for N > 1, « Supprimer cette discussion ? » otherwise, `app.js:2111-2113`) and
  `Supprimer N discussion(s) ? Elle n'apparaîtra plus dans vos discussions.
  (<up to 5 titles>, …)` in `#confirm-text` (`threadDeleteDialogMessage`,
  `app.js:2097-2109`; same wording for the single delete in `deleteThread`,
  `app.js:3421-3422`), keeping the same focus on Annuler, Tab trap, `inert`
  background, Escape/backdrop close and focus restoration. Confirmation posts
  JSON `{ids}` to `POST /api/me/threads/delete` with `X-CSRF-Token`,
  `Content-Type` and `Accept: application/json`, `credentials: same-origin`
  (`deleteSelectedThreads`, `app.js:2129-2233`, request `app.js:2153-2162`); `401`
  redirects to `/login`, `400`/`403`/`405` and network errors are shown in
  `#threads-error` (`role="alert"`). On `{deleted, errors}` the hidden ids
  leave `threads` for `account.hiddenThreads` and the selection, `#threads-action-status` shows
  `N discussion(s) supprimée(s).` (+ `X erreur(s).`), per-entry errors are
  written in `#threads-error` after the refresh (`app.js:2213-2219`). Deleting the
  active thread clears the selection, resets the view and removes its hash
  before `refreshThreads` selects a surviving thread or the existing empty
  state (`app.js:2205-2211`); focus then moves to `#threads-select-all` when it is
  enabled, else `#new-thread` (`focusThreadsAfterDelete`, `app.js:2115-2127`).
  CSS: `.threads-selection` (flex-wrap), `.threads-selection button`,
  `.thread-select-label`, `.thread-select` and `.thread-select:disabled`
  (`opencode_vscode/family-portal/app.css:710-743`); base 40 px and 44 px
  mobile targets are kept for `.thread-select-label` and
  `.threads-selection button` (`:3184-3262`, `.thread-select-label`
  `:3192,3214`, `.threads-selection button` `:3193`). Tests:
  `scripts/test-family-portal.mjs:13190-13376` (HTTP route, persistence, cap),
  `:13378-13475` (markup, CSS), `:13879-14180` (VM `initChat`
  selection/modal/focus), `:14182-14277` (failed save keeps API, memory,
  `accounts.json` and hidden state intact, then retry hides) and
  `:14683-14757` and `:14759-14833` (hiding keeps `hiddenThreads` and the
  OpenCode session; admin disable/reset purges visible and hidden sessions).
- **Conversation and Markdown**: user bubbles render with `textContent`
  (`app.js:2642-2645`); assistant bubbles go through the local parser
  `opencode_vscode/family-portal/markdown.js` (`renderMarkdown`,
  `markdown.js:578-586`) for headings, ordered and unordered lists,
  bold/italic, inline code, fenced code blocks, blockquotes, horizontal rules
  (`hr`), line breaks (`br`) and `http(s)`-only links (`markdown.js:289-456,462-576`;
  `safeUrl`, `markdown.js:10-16`; links use `target="_blank"` and
  `rel="noopener noreferrer"`, `markdown.js:494-497`). Every node is built with
  `createElement` / `createTextNode` / `textContent`
  (`markdown.js:462-576`); raw HTML, `<img onerror>`, `javascript:` URLs and
  entities stay text. Roles are always shown; a local timestamp (`<time>`) is
  shown only for messages observed live: a sent user message is stamped from
  the send via `pendingSent` with its send base, and an assistant reply is
  stamped on its first live appearance during the current turn wait, while
  hydrated history has no known time and shows no timestamp. Stamps
  `{role, stamp, text, live}` are reused only for the same role when live or
  with the same text (`app.js:2471-2556,2601-2617,2699-2708,3760-3776`). The
  conversation scrolls automatically only when the user was already near the
  bottom (less than 80 px, `app.js:2290-2293,2482,2696`). Assistant replies carry a
  « Copier » button; code blocks get their own « Copier » button using
  `navigator.clipboard.writeText` as the primary path, falling back to a
  `<textarea>` and `document.execCommand('copy')` when the API is absent or
  rejects, with the helper removed in a `finally` (`app.js:124-156,2386-2422,2470-2711`).
  Reply style (ADR-0088, `opencode_vscode/config/atelier-agent.json:191`):
  by default a lively Markdown answer — warm tone, short hook, short
  `##`/`###` sections, 1–3 sentence paragraphs, bullet lists with **bold**
  keywords, a `>` quote for a tip, a table for a comparison, `---` sparingly
  and code only when useful, plus a few relevant, varied emojis (never in
  code, a command or an identifier). **Exception**: when the user explicitly
  asks for a simple text, without formatting, « à copier-coller », or without
  emoji/image, the answer is strict raw text — no Markdown syntax (`#`, `*`,
  `_`, `-`/`1.` lists, `>`, `|`, backticks, `~~`, links), no emoji, no image
  (so no web `image` call), no decorative title — and stays readable for a
  child as for an adult. The exception is recalled in « Question simple ou
  création » and in the « Images du web » default rule, both pointing to the
  « Style de la réponse » section. `.markdown-body` styles are enriched
  (`opencode_vscode/family-portal/app.css:1061-1253`): accented headings
  (`h1` accent rule `:1086-1090`, `h2` border `:1092-1096`, `h3` left accent
  `:1098-1102`), tinted framed blockquote on `--accent-soft` (`:1125-1133`),
  airier lists (`:1110-1123`), `strong` in `--fg` (`:1225-1228`), links with a
  soft transition and hover colour (`:1192-1201`), `img.markdown-image` with a
  soft transform/shadow transition on hover (`:1203-1217`), and tables with a
  contrasted `--accent-soft` header and alternating rows (`:1234-1253`); no
  external resource, no `@import`. **Arrival animation** (one single time per
  new assistant reply): `renderMessages` rebuilds the whole DOM on every
  render, so a `Set` per thread records every assistant key already rendered
  (`assistantEnterSeen`, `opencode_vscode/family-portal/app.js:1880`; key =
  text length + 32-bit hash, `assistantMessageKey`, `:2454-2461`). The turn
  boundary is **server-anchored**, never derived from a user text: at prompt
  acceptance the server tags the turn (`turnId`, `turnBoundary` = index of
  the pushed user message, `family-portal.mjs:5057-5082`), keeps the boundary
  of the current turn's user message when history is replaced
  (`setStateMessages`, `:4314-4320,4989`, last user message index), exposes
  `turnId`/`turnBoundary` in the state payloads (`:5693-5694,5905-5906`) and
  returns `turnId` in the `202` message response (`:5759-5761,5994-5996`).
  The client stores that `turnId` in `awaitingContext` (`app.js:3763-3769`)
  and the latest payload values in `lastTurnId`/`lastTurnBoundary`
  (`:1867-1868,3096-3097`); an assistant message receives `.msg-enter`
  (`:2599`) only while `awaitingReply` is true, when the payload's
  `turnId` equals `awaitingContext.turnId` (a stale pre-send payload carries
  the previous turn's id) and for an index **after** `turnBoundary` whose key
  is not seen yet (`:2567-2593`). A homonymous user text in the history
  therefore never creates a boundary, late-loaded history is never animated,
  and a poll from before the send (old or absent turnId) animates nothing;
  keys are marked seen in the same pass, so re-renders and polls never replay
  the animation; the set is purged above `ASSISTANT_ENTER_MAX = 200`
  (`:1880-1881,2463-2469`) and cleared by `resetAssistantEnter()`
  (`:2450-2452`) on a thread reset and in the no-thread view
  (`:2873,3082`, resets `:2867-2868,3076-3077`). CSS `@keyframes msg-enter`
  (`app.css:937-953`: opacity 0 + `translateY(4px)` to visible, `0.2s ease-out`)
  is neutralised under `prefers-reduced-motion` (`:2824-2841`, `.msg-enter` at
  `:2837`); the `.msg-draft` bubble keeps its raw `textContent` and never
  carries the class (`app.js:4619-4653`). Tests in the VM harness include a
  thread whose `messages` is empty at send and whose complete history plus
  the new reply arrive during `awaitingReply`, with and without homonymous
  user texts: only the current turn's reply is marked `msg-enter`.
  The static parser adds pipe tables (bounded to 8 columns), `~~del~~`
  strikethrough and `data-lang`/`language-x` code blocks with a muted language
  label and reserved right padding for the Copy button
  (`markdown.js:226-276,355-378,480-486,511-550`, `app.css:1061-1253`); the
  static file is listed in `STATIC_FILES` and loaded before `app.js`
  (`family-portal.mjs:149-159,1874-1875`). When the user is not
  near the bottom and messages exist, `#scroll-bottom` (« Revenir en bas »)
  scrolls smoothly, or instantly under `prefers-reduced-motion`
  (`app.js:2290-2333,2471-2711`, `family-portal.mjs:1849`, `app.css:1257-1273`).
- **Busy state and composer**: the textarea, send and attach controls are
  disabled whenever `isBlocked()` is true — `uploading`, `lastBusy`,
  `lastAccountBusy` or `awaitingReply` (`app.js:2764-2775`). The spinner and
  `#typing-label` (inside `#typing`, `aria-hidden="true"` so only `#status`
  `role="status"` announces) are shown only when `lastBusy` or `awaitingReply`
  is true (`updateTyping`, `app.js:4700-4704`), not for `accountBusy` alone or a
  bare upload; `#typing-label` displays the current `activity` or falls back to « L'atelier travaille… »; inside `#typing`, three `.typing-step` bars and `#typing-elapsed` follow the real phase
  of the turn (one current bar with `shimmer`, passed bars solid, `data-phase` sent|working|active, seconds from `updateTypingSteps`, `app.js:5819-5846`, ADR-0109), and the status line reports the activity while
  busy, the account-busy message, « Réponse en attente de l'agent… »
  (including `awaitingReply` without busy/recovering) or « Prêt. », writing
  only when the value changes (`app.js:1902-1906,2777-2781,3121-3131`;
  `family-portal.mjs:1833,1848`). `lastActivity` is updated
  from `data.activity` and cleared on reset/no-thread views
  (`app.js:3123,2865,3074`). `awaitingReply` is cleared
  (`clearAwaitingReply`, which also clears `pendingSent`) on a live assistant
  reply, `lastError`, `busy`/`accountBusy`/`recovering` seen true then false, a
  `409` response, or the `AWAITING_MAX_MS = 960000` cap (15 min server turn
  timeout plus margin, ADR-0096; `app.js:2426`, used at `:2968`). Enter sends,
  Shift+Enter inserts a newline, the textarea grows up to 200 px
  (`app.js:2783-2788,3625-3636`; `opencode_vscode/family-portal/app.css:1412-1424`).
  Inside `#chat-form.composer`, the `#attach-list` (`<ul>`) sits before
  `.composer-box`; in `.composer-box` the hidden `#attach-input` (`class="sr-only"`,
  `accept` images + `.txt,.md,.csv`, `multiple`) and its sibling
  `<label for="attach-input">` (« Joindre ») expose the file picker next to the
  textarea and send button; at most 3 files per message
  (`family-portal.mjs:1851-1858`; `app.js:1892,2804-2856`).
  An empty thread shows a welcome block with three clickable chips
  (suggestions, `.suggestion`: radius 14, hairline then raised on hover/focus, `pop-in` stagger, ADR-0109);
  a history read failure still shows « Historique indisponible pour le moment. » in a styled `.empty` state
  (`family-portal.mjs:1776-1796,1874-1878`; `app.js:4241-4273,4377-4380,4592-4601`;
  `app.css:1340-1360,3613-3642`).
- **Rename, delete, refresh, feedback**: rename uses the inline `#rename-form`
  in the header (`family-portal.mjs:1828-1840`), opened from the
  header pencil or a sidebar item (`app.js:3296-3361,3558-3571`); deletion uses
  the in-page `#confirm-dialog` modal (`family-portal.mjs:1862-1873`;
  `app.js:3363-3448,3573-3590`); successful results and copy errors use
  toasts in `#toasts` (`family-portal.mjs:1862`;
  `app.js:1951-2008`), while thread/form errors stay in `#threads-error` or
  `#error` without a duplicate toast; no `window.prompt` or
  `window.confirm`. The modal adds
  `aria-describedby="confirm-text"`, marks `.chat-main`, the sidebar and
  `.bar` `inert`, locks page scroll with `body.modal-open`, keeps focus on
  Cancel, traps Tab and restores the trigger (`family-portal.mjs:1862-1873`,
  `app.js:1909-1922,3363-3403`, `app.css:231-233`). Toasts are capped at 3,
  expose a « Fermer la notification » button and pause on hover/focus
  (`app.js:1894,1924-1993`); the container `#toasts` is the only live region.
  The header `#refresh-btn` (`family-portal.mjs:1831`) posts to
  `/api/me/threads/<id>/refresh` with the CSRF token and no message; `app.js`
  spins the icon (`is-refreshing`), re-renders the returned state when the
  thread is still selected, and toasts « Discussion actualisée. » on success,
  a `historyUnavailable` message, or the network error; `lastError` is already
  shown in `#error` without a duplicate toast
  (`app.js:5357-5403`; `app.css:572-574`; ADR-0063). The route requires an
  authenticated session, `Origin` and CSRF token, returns `404` for another
  account's thread, and forces hydration without any `POST /prompt`
  (`family-portal.mjs:5930-5949,7093-7105`). Admin and gallery pages share the
  same CSS variables and visual language
  (`family-portal.mjs:2023-2552`).
- **Themes, palettes and design styles**: light / dark / system (default
  `prefers-color-scheme`) and blue / violet / amber accents are CSS custom
  properties (`opencode_vscode/family-portal/app.css:1-204`), including
  dark-accent blocks for `:root:not([data-theme])[data-accent="violet"|"amber"]`
  (`:160-176`); `--border-strong` is `#8a8a80` in light (`:14`) and `#6b7280`
  in dark (`:80,136`), applied to meaningful borders (`:482,516,548,1428`).
  A separate device preference (`atelier-style`, default `classic`) selects
  one of five design styles: `classic` (the base, redesigned by ADR-0109: radii 6/8/10/14, hairline/raised/overlay shadows, one easing, 2 px accent rule on assistant bubbles, steps and chips), `flat`
  (2 px radii, strong borders, no shadow/gradient), `3d` (relief shadows,
  subtle gradients, short transitions and `:active` sink), `glass`
  (translucent panels with `backdrop-filter: blur(...) saturate(...)` and
  `-webkit-backdrop-filter`, highlight borders, decorative radial background,
  opaque `@supports not (backdrop-filter: blur(1px))` fallback) and `paper`
  (warm CSS washes, soft sheet shadow, 4 px radii, system serif titles)
  (`app.css:2755-3102`, base refondue `:3458-3746`, gouttières alignées `:3666-3705`, libellé « Joindre » sur une ligne `:3707-3729`, ADR-0109). En thème système sombre, les mêmes variables sont
  reprises sous `@media (prefers-color-scheme: dark)` pour
  `:root:not([data-theme])[data-style="3d"|"glass"|"paper"]`
  (`app.css:177-203`), avec un bloc sans effet pour `flat`.
  La barre `.bar` en style glass reste translucide par la couleur, sans
  `backdrop-filter` (`app.css:2917-2926`), et porte `z-index: 105`
  (`app.css:308-311`) au-dessus des toasts (`z-index: 100`,
  `app.css:1546-1560`) pour que le panneau thème mobile fixe reste positionné
  par le viewport et au-dessus des toasts ; ni `.bar` ni `body` n'utilise
  `transform`/`filter`/`perspective`/`contain`. Styles are scoped to
  `:root[data-style="…"]` and
  change only structure/shadows/radii/decorative backgrounds/typography —
  never the text colour variables; glass surfaces are composited over
  `--bg` and the two decorative gradient colours in the AA test
  (`scripts/test-family-portal.mjs:9415-9453`). The Design buttons form a
  three-column grid (`app.css:419-422`) and `prefers-reduced-motion` (`:3387-3404,3649-3664`)
  neutralises the added transitions, including the `.msg-enter` arrival
  animation (`:958-959`). The header « Thème » menu
  (`themeMenuHtml`, `family-portal.mjs:1568-1596`) is present
  on signed-in pages and on the anonymous login/TOTP/setup pages (`layout`,
  `1396-1450`); `theme.js` is loaded in `<head>` before `app.css`, without
  `defer` (`family-portal.mjs:1641-1643`), reads/validates `atelier-theme`,
  `atelier-accent` and `atelier-style` from `localStorage`, sets
  `data-theme`/`data-accent`/`data-style`, `colorScheme` and the initial
  `theme-color` before first paint (`theme.js:1-138`; `AtelierThemeCore`
  exposes `normalizeStyle`/`applyStyle`/`currentStyle`/`setStyle`).
  `pwa.js` shares that logic via `AtelierThemeCore`, wires the
  `[data-style-option]` buttons and their `aria-pressed`/click state
  (`pwa.js:13,41-49,70-76,118-128,157-171`), keeps the menu,
  `aria-pressed`, system-change listener and service-worker registration, and
  returns focus to the menu `<summary>` when a click or Escape closes the
  `<details>` (`pwa.js:78-138,205-209`). The UI uses
  the self-hosted Inter/JetBrains Mono fonts (ADR-0108) and the portal type scale, defined as tokens in `:root`
  (`--fs-meta: 0.8rem`, `--fs-body: 1rem`, `--fs-h3: 1.25rem`,
  `--fs-h2: 1.5625rem`, `--fs-h1: 1.953rem`, ratio 1,25 on a 16 px base,
  `app.css:32-37`; ADR-0100); every `font-size` uses one of these tokens,
  with four explicit exceptions (ADR-0100): the `html, body` 16 px base
  (`app.css:225`), `.admin-usage-svg text` at 10 px for the SVG chart
  geometry (`app.css:1739-1744`), `.viewer-glyph` at
  `calc(var(--fs-h1) * 1.5)` (`app.css:2669-2673`) and
  `pre code { font-size: inherit }` (`app.css:1201-1206`), with
  `text-wrap: balance` on headings and `text-wrap: pretty` on paragraphs
  (`app.css:279-287,1093-1097`). Chat
  controls use inline SVG icons built in DOM (`svgIcon`,
  `app.js:99-122`) while gallery file icons are emoji glyphs (`iconFor`,
  `app.js:48-58`; rendered with `textContent` in `renderGallery`,
  `app.js:532-650`). No external font, icon library or network resource, and
  no inline script (CSP `script-src 'self'`,
  `family-portal.mjs:135-138`).
- **Accessibility details**: visible focus is kept on the textarea and the
  « Joindre » label (`#attach-input:focus-visible + .attach-label`,
  `aria-label="Joindre un fichier"`, `app.css:1471-1475`,
  `family-portal.mjs:1855`); base 40x40 px and 44 px mobile targets, the type
  scale and reduced-motion rules are described in « Layout » and
  « Themes » above; screen-reader announcements use
  `#live-announcer` only (`family-portal.mjs:1847`, `app.js:4933-4971`).
  `#typing` is `aria-hidden="true"` (its moving label, the three `.typing-step` bars
  and `#typing-elapsed` are not a second live region); only `#status` (`role="status"`) announces the current activity or
  its fallback.

## Attachments (pièces jointes)

- **Upload route**: `POST /api/me/threads/<id>/attachments` requires an
  authenticated session, `Origin` and `X-CSRF-Token`, and the thread must belong
  to the authenticated account (`404` otherwise)
  (`family-portal.mjs:5210-5224,6042-6075`). The body is the raw
  file; the original name is read from `?name=…` or the encoded `X-File-Name`
  header and validated as untrusted input (≤ 255 characters, no control
  character, slash, backslash, `..` or leading dot; `400` otherwise,
  `family-portal.mjs:284-312,6058-6075`).
- **Accepted types**: raster images `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`
  and text documents `.txt`, `.md`, `.csv` only
  (`family-portal.mjs:143-154`). Any other extension (`.svg`,
  `.html`, `.pdf`, `.docx`, `.zip`, `.exe`, …) returns `415` with an explicit
  message; content must match the declared kind — PNG/JPEG/WEBP/GIF magic
  bytes or strict UTF-8 text without NUL/forbidden control byte; an empty file
  is `400`, a mismatched content `415`
  (`family-portal.mjs:284-372,6132-6136`).
- **Limits**: 5 Mio per file; `Content-Length` above the limit returns `413`
  early and `readBodyBuffer` enforces the limit on the actual bytes when the
  header is absent or understated; errors on this route are JSON
  `{ok:false,error:…}` (`family-portal.mjs:114,2671-2743,6086-6131`).
  Quota per account: 100 `upload-*` files or 100 Mio cumulated in the account
  directory, checked before reading the body and re-checked before writing
  (`409` JSON); one upload at a time per account (`429` JSON otherwise); body
  timeout 15 s with `aborted`/`close` handling, releasing the account slot in
  a `finally` (`family-portal.mjs:115-118,3761-3807,6076-6261`).
- **Storage**: written in the account directory (realpath confined) under a
  generated `upload-<16 hex>.<ext>` name (never the client name), created
  exclusively (`wx`), regular file checked by `fstat`, mode `644`; response
  JSON `{ok,name,size,kind}` with `kind` `image` or `document`
  (`family-portal.mjs:3559-3581,3809-3845,6152-6258`).
- **UI**: `/app` integrates « Joindre » in the sticky composer: the hidden
  `#attach-input` (`accept` images + `.txt,.md,.csv`, `multiple`,
  `family-portal.mjs:1851-1860`), `#attach-list` with a remove
  button, at most 3 files per message (`MAX_ATTACHMENTS = 3`),
  uploaded sequentially with the session CSRF token (`app.js:1892,2804-2856,3638-3813`).
  The message receives one line per attachment:
  `[Pièce jointe : upload-….ext — utilise read pour la consulter]`. Empty
  submit, too-long message and overflow fill `#error` only (single live alert,
  no duplicate toast); the composer and attach controls are disabled during
  upload or a busy turn (`app.js:2764-2775,2841-2857,3648-3666`); server errors
  appear in `#error` without clearing the message; all rendering uses
  `createElement` / `textContent` (`app.js:3638-3814`).
- **Agent prompt**: the `atelier` system prompt has a « Pièces jointes »
  section: read attached `upload-*` images and text documents with `read`
  (images may be visible), use their content, cite the exact file name, do not
  rename, move or delete them, keep everything in the session directory;
  permissions gain only the literal `/etc/atelier-files.sh` allow
  (`opencode_vscode/config/atelier-agent.json:5-190,191`).
- **Gallery**: uploaded raster images are listed and served inline
  (`image/jpeg`, `image/webp`, `image/gif`, `image/png`) through the existing
  gallery; `.txt/.md/.csv` attachments are not in the gallery allowlist
  (`family-portal.mjs:166-176,1962-1998,3583-3591`).
- **Lifecycle**: attachments stay in `/data/atelier/<compte>/` after thread
  deletion and account disabling (no file cleanup on those actions) and count
  against the account quota until removed from the filesystem
  (`family-portal.mjs:6264-6343,6551-6591`). No PDF, Office,
  SVG, HTML or archive is accepted; no vision model is forced by the profile
  (the agent reads an image only if its model supports it); quotas are code
  constants, not options.

## The `atelier` agent and its four wrappers

`atelier` (`opencode_vscode/config/atelier-agent.json`) is a `primary` agent,
`steps: 90` (raised from 45 in ADR-0096), with a global `deny` first; `read`, `glob` and `edit` are allowed
on `*` but every sensitive path is denied afterwards (`/data/*`, `/config/*`,
`/etc/*`, `/proc/*`, `/sys/*`, `/root/*`, `/share/*`, `/data/bin/*`,
`/data/options.json`, OpenCode config/state, `*secrets.yaml`, `.storage`,
`.git*`, `.env`, project config, absolute paths, `..` traversals). It has **no**
MCP tool, no `skill`, no `subagent`, no `external_directory`; `webfetch` and
`websearch` are denied (`opencode_vscode/config/atelier-agent.json:3-4,5-191`).
Its four shell rules are the exact literals `/etc/atelier-create.sh`,
`/etc/atelier-image.sh`, `/etc/atelier-web.sh` and `/etc/atelier-files.sh`
(`atelier-agent.json:184-187`). Its prompt states a quality flow for creation
— clarify, brief plan, create, `preview` (mandatory for `pptx` and for `html`
structured or `content`, optional for `svg`/`image`, not needed for `chart`
whose PNG is read directly with `read`), read the `REPORT:` line and re-read
the PNGs only when `preview` ran, applying the 8-axis visual review grid and
noting PASS, FAIL or n/a per axis (`atelier-agent.json:191`, ADR-0099),
correct with a new request if needed, list
the produced files — a « Question simple ou création » rule (a simple question
gets an illustrated text answer by default — web images for a real or existing
subject, 3 relevant web images, maximum 4, through the web `image` type, and a
generated image for a created illustration — without creating a document or
calling the creation wrapper; a document is created only when the request
produces one), a
« Style de la réponse » section (ADR-0088: by default a lively Markdown answer
— warm tone, short hook line, short `##`/`###` sections, 1–3 sentence
paragraphs, bullet lists with bold keywords, a `>` quote for a tip or « à
retenir », a table for a comparison, `---` sparingly for long answers, code
only when useful, one idea per block; a few relevant varied emojis, one per
title or key point, never in code, a command or an identifier; **exception
texte simple**: when the user explicitly asks for a simple text, without
formatting, « à copier-coller », or without emoji/image, the answer is
**strict raw text** — no Markdown syntax (`#`, `*`, `_`, `-`/`1.` lists, `>`,
`|`, backticks, `~~`, links), no emoji, no image, hence no web `image` call,
no decorative title, only simple sentences and line breaks; the supported
rendering is headings, bold/italic/strikethrough, lists, quotes, `---`,
tables, code blocks, `http(s)` links and local `![](/api/me/files/…)` images,
no HTML, readable for a child as for an adult; the same exception is recalled
in « Question simple ou création » and in the « Images du web » default rule,
both pointing to « Style de la réponse »), a
« Pièces jointes » section telling it to read attached images and text
documents with `read`, cite their names and leave them in the session
directory, a « Grille de relecture visuelle (8 axes) » section
(`atelier-agent.json:191`, ADR-0099) applied to every `preview` review — an
axis is judged only on evidence seen in the PNG (no assumed defect, no taste
correction): readability and contrast (body text ≥ 4.5:1, large text and UI
elements ≥ 3:1, no pale text on a light background or the reverse), hierarchy
(title read first, then the single focal point), grid and alignment, overflows
(no clipped text, no covered image or label, no horizontal scrollbar), states
and focus (interactive HTML only; PPTX and document: not applicable — hover,
visible keyboard focus, active, disabled, loading, empty, error, any touch
target ≥ 40×40 px), motion (no animation under `prefers-reduced-motion`,
never `transition: all`, 150–250 ms micro-interactions), consistency (same
colour roles and type scale across slides, pages and documents), export and
print (stable margins, clean pagination, nothing clipped); a FAIL means one
localised correction, a new request and a new preview, re-captured before
declaring PASS — a « Direction visuelle » section (ADR-0101,
`atelier-agent.json:191`, decoded prompt lines 94-105, placed before « Règles
de design simples ») asking for one line of direction first (audience, format,
intention), a **named theme** preferred to invented hex colours
(`"theme": "foret"`, twelve names, `papier` and `sable` in serif) with the
object `theme` still accepted when the user imposes colours, four colour roles
only (background, text, primary, rare accent), one signature element held
throughout (the template master already carries the accent bar and footer
rule), one theme per document, three looks to avoid (purple gradient with
frosted glass, flat grey with no hierarchy, overloaded neon) and no invented
effects or sizes since the layout comes from the templates (`layout`) and the
8-axis grid stays the verification after `preview`; the theme line of the
schema section (`atelier-agent.json:191`, decoded line 36) now reads « un nom
parmi les douze … ou un objet », and the `pptx` example uses
`"theme":"foret"` — and a « Génération d'images (par défaut pour les
illustrations) » section (request `{"type":"image","prompt":"…","name":"…"}`,
optional `quality: "best"` for an explicit best-quality request; description
only, no personal data, `.atelier-image-request.json`, only
`/etc/atelier-image.sh`, read the PNG with `read`; generated images are the
**default answer** for a created illustration or photo — « dessine »,
« génère », « crée une image de… »; web images remain for real or existing
subjects (place, person, object, work, news) and on explicit request; schemas,
icons and charts stay SVG/`chart`, never a generated image, paid or free; a
quota failure warns the user clearly — e.g. « quota quotidien d'images haute
qualité atteint : 10 par jour et par compte, réessayer demain » — without
looping, and answers in text or with relevant web images; ADR-0085 amended by
ADR-0103), a « Images du
web et affichage dans la réponse » section (by default every answer, unless
refusing sensitive/dangerous content or an explicit user request « sans
image », presents 3 relevant web images, maximum 4 for real or existing
subjects; one single `image` call
per answer with `max` 3 or 4; fewer than 3 relevant images means showing only
the relevant ones; type web `image` for an existing and real image — person,
place, object, work, news — or to illustrate a document with real images; a
created illustration goes through generation by default;
sources Commons first then Openverse as a complement; the `image` query is
subject keywords only, never a name, first name or personal data; PNG re-read
and refusal, source/author/licence citation, inline
`![description](/api/me/files/<nom-du-fichier>)` display; **placement**: each
image is placed **just after the paragraph or sentence it illustrates**, alone
on its own line between two paragraphs, with a short caption — never
mid-sentence, never all in a block at the end — the text stays fluid and
images follow the order in which they are cited, credits (source page, author,
licence) staying near the image or at the end of the answer), and a
« Budget d'étapes (impératif) » section
(`opencode_vscode/config/atelier-agent.json:191`): only the four wrappers are
allowed in shell (never `magick`, `convert`, `identify`, `python3`, `ls`,
`cat`…), at most 4 web calls per answer (at most 1 `image` call with `max`
1–4 and 4 images total maximum), exact request file names
`.atelier-request.json` / `.atelier-image-request.json` /
`.atelier-web-request.json` / `.atelier-files-request.json` without a `-2`
suffix, no identical retry after an error or refusal, always finish with a
text answer (even short), and one image read is usually enough. A dedicated
section « Ranger, déplacer, supprimer » (`:191`) documents the file
organisation wrapper: exact schemas and examples (including `batch` and
`rmdir` with `recursive:true`), the optional strict boolean `recursive` on
`rmdir` (default `false`; unknown fields refused),
`{"type":"rmdir","path":"exposes/abeilles","recursive":true}`, the
`batch` schema (`{"type":"batch","ops":[…]}` 1 to 50 simple operations, no
nested batch), grouped usage advice (all `mkdir` then all `move` in one or two
batches, order respected, read `OK`/`ERR` lines and retry only failures),
4-segment and 240-character
limits, naming rules (no hidden segment, no segment containing `..`, no
`upload-*` segment at any level), `mkdir` before a move when the destination folder is missing,
destination checked by `lstat` before `renameSync` (race window assumed
without `RENAME_NOREPLACE`: the portal writes and deletes in this folder, but
no concurrent writer can create a valid destination, `upload-*` names being
refused as destination), preserved file extension, the recursive-`rmdir`
warning (suppression définitive de tout le contenu, uniquement sur demande
explicite de l'utilisateur, jamais `upload-*` ni fichiers cachés, préflight
complet et plafonds), a `jq` refusal left in place while a Node execution
refusal consumes the request, move/delete only on an explicit user request
or to reorganise files created in the same exchange, announce each deletion,
inspect with `glob`/`read` first and finish by listing relative paths. Inline
Markdown images stay limited to root files `/api/me/files/<nom>`; a nested
file uses the segment-encoded gallery/download URL
`/api/me/files/dossier/image-web.png` (`:191`).
`scripts/check-writer-agents.sh:1386-1387` asserts `steps == 90` and
`:1388-1564` asserts the key substrings of those sections in the prompt (including
the image generation policy assertions at `:1394-1421` — generated images by
default for illustrations, web images for real or existing subjects,
`quality:"best"`, quota warning — ADR-0103, the image placement clauses at
`:1440-1446`, ADR-0086, the batch prompt and
recursive `rmdir` clauses at `:1538-1564`, the style section at `:1455-1478`,
the heading layout checks at `:1483-1487` — `\n\n## Style de la réponse\n\n`,
clean separation before `## Protocole`, no glued heading and no triple blank
line — the 8-axis visual review grid checks at `:1490-1493` (`## Grille de
relecture visuelle`, its application at step 6 « Relire » and `40×40`,
ADR-0099), the named-theme and visual-direction checks at `:1497-1516`
(`## Direction visuelle` placed before `## Règles de design simples`, the exact
form `"theme": "foret"` and the twelve theme names, ADR-0101) and the scope
coherence checks at `:1521-1537` asserting inside the
extracted « Question simple ou création », « Images du web » and « Style de la
réponse » sections the plain-text exception, `texte brut strict`, no web
`image` call and the pointer to « Style de la réponse », ADR-0088).

The four wrappers take **no argument** and read a JSON request in the current
directory of the session (`.atelier-request.json`, `.atelier-image-request.json`,
`.atelier-web-request.json` or `.atelier-files-request.json`). For the
creation, web and files wrappers the cwd must be a direct subdirectory of
`/data/atelier` named `[A-Za-z0-9_-]+`
(`opencode_vscode/atelier-create.sh:375-377,379-389`,
`atelier-web.sh:149-163`, `opencode_vscode/atelier-files.sh:158-169`); the image wrapper also
accepts the main-app mode when its real cwd is exactly `/share/opencode`, with
the request in `/share/opencode/images/.atelier-image-request.json` (images
directory created mode `755` if missing, symlink refused)
(`atelier-image.sh:118-150`). The request must be a regular non-symlink file
(2 MiB max for creation, 64 KiB for image, web and files), is validated with
`jq` before Node (`atelier-create.sh:403-406`, `atelier-image.sh:163-171`,
`atelier-files.sh:182-185`), then moved to a private temporary file and
consumed (`atelier-create.sh:471-474`, `atelier-image.sh:184-194`,
`atelier-web.sh:166-229`, `atelier-files.sh:210-217`). A `jq` refusal leaves
the request in place; once validated and moved, a Node execution refusal also
consumes it (`atelier-files.sh:10-14,171-178`).

### Creation — `/etc/atelier-create.sh`

Accepted request `type` (`atelier-create.sh:13-18,133-139,414-444`,
`atelier-create.mjs:45,479-500`): `pptx`, `chart`, `image`, `html`,
`preview`. Requests are validated by `jq` before Node and re-validated by Node
(`atelier-create.mjs:123-500`).

- **`pptx`** — title, optional subtitle, 1–20 slides, optional `theme`
  (a named theme among the twelve below, or an object: `primary`, `accent`,
  `background`, `text` as `#rrggbb`, `font` among
  `Inter`, `JetBrains Mono`, `DejaVu Sans`, `Liberation Sans`,
  `Liberation Serif`; the named themes use Inter, `papier` and `sable` keep
  Liberation Serif, ADR-0108). Each slide has an
  optional `layout` (default `bullets`): `title` or `section` (title required),
  `bullets` (0–12 bullets as strings or `{text, level}` with level 0–2),
  `two-columns` (2–3 columns with title/bullets), `image` (inline `svg` ≤
  131 072 bytes or relative `file` `.png/.jpg/.jpeg/.webp/.svg`, optional
  `caption`), `image-text` (image on the left at ≈ 45 % of the content width,
  bullets on the right; same `svg`/`file` and `caption`, optional 0–12
  `bullets`), `quote` (`text` ≤ 500, optional `author` ≤ 200), `table`
  (`headers` 2–6 columns ≤ 120 chars, `rows` 1–20 rows of the same width,
  cells ≤ 120) and `chart` (embedded `chart` object). Optional `notes` ≤ 500;
  texts ≤ 300 except as stated (`atelier-create.sh:103-292`,
  `atelier-create.mjs:46,251-270,332-398`). Rendered with **PptxGenJS**
  (pinned in `opencode_vscode/package.json` and `package-lock.json`; ADR-0070)
  as a themed 16:9 deck: a `defineSlideMaster` content master carries the
  background, top accent bar and footer rule; the per-slide page number is
  « x / n » (n = cover + content slides); table text/header/zebra/border colors
  derive from the theme; bullet sizes decrease by level (base, base−2, base−4,
  floor 10) with distinct glyphs (bullet, dash, dot); columns and quotes use
  the theme (`opencode_vscode/Dockerfile:111-147`,
  `atelier-create.mjs:1670-1782,1848-2011,2013-2287`). A table that cannot fit
  fails with an explicit message (`atelier-create.mjs:1938-1970`).
- **`chart`** — `bar`, `line`, `pie`, `doughnut`, `area` or `stacked-bar`
  (pie/doughnut: exactly one series), 1–50 labels (≤ 300), 1–3 series with
  finite values `|v| ≤ 1e12`, optional `title`, `xLabel`/`yLabel` (≤ 100),
  `unit` (≤ 20), `legend`, `palette` (1–8 `#rrggbb`), `width` 640–2048,
  `height` 480–1536, `scale` 1–2 (default 2); output PNG per side ≤ 4096 px
  (`atelier-create.sh:177-225`, `atelier-create.mjs:46-48,72-97,272-330,1240-1376,1623-1625`).
- **`image`** — SVG ≤ 131 072 bytes, written as `.svg` or rendered as PNG
  (`format` `png` default or `svg`; `width`/`height` 200–2048, default
  1280×800); SVG `viewBox` must be four finite numbers with positive size
  (`atelier-create.sh:65-84,293-302`, `atelier-create.mjs:216-220,400-410,726-744`, controls `:732-743`).
- **`html`** — two exclusive forms (`atelier-create.sh:303-340`,
  `atelier-create.mjs:412-455,2295-2463`):
  - legacy `content`: raw HTML ≤ 262 144 bytes, written as-is;
  - structured: `title`, optional `subtitle`/`theme` (named theme or object,
    as for `pptx`), 1–20 `blocks` with
    `heading`, `paragraphs` (1–20, ≤ 400), `bullets` (0–12), `image` (inline
    `svg` or relative `file`, optional `caption`), a `table` block (`headers`
    2–6 columns ≤ 120 chars, `rows` 1–20 rows of the same width, cells ≤ 120)
    and `callout` (≤ 400). Text is escaped, local images are embedded as
    `data:` URIs, tables are escaped and themed (primary header with contrast
    text, primary-derived zebra, derived borders), CSS and print rules are
    embedded (`@page` margin, `print-color-adjust: exact`, `break-inside: avoid`
    on tables), and the page keeps the same `default-src 'none'` CSP, with
    `font-src data:` (`atelier-create.mjs:106-107,2295-2463`): a sans-serif theme
    carries the variable Inter (weight 100–900) inlined as a base64 `@font-face`
    (`atelier-create.mjs:2348-2361,2785-2806`, +459 KiB per page) — the **only** embedded face; a serif theme (`papier`, `sable`) or a custom `JetBrains Mono`/`DejaVu Sans`/`Liberation Sans`/`Liberation Serif`
    carries none and falls back to the reader's stack — `'X', 'DejaVu Sans', Arial, sans-serif`, or `'Liberation Serif', 'DejaVu Serif', Georgia, serif` for a serif family (ADR-0108); the image installs `fonts-inter` and `fonts-jetbrains-mono`
    (`opencode_vscode/Dockerfile:41-45`, `fc-cache`) so the PPTX preview renders
    the same family.
- **`preview`** — renders a file of the session directory to PNG(s)
  (`atelier-create.sh:342-356`, `atelier-create.mjs:457-477,2483-2621,2623-2689`):
  - `source`: simple relative name, extension `.html`, `.htm`, `.svg`, `.png`,
    `.jpg`, `.jpeg`, `.webp`, `.pptx` or `.odp`;
  - options: `pages` (1-based, 1–20, no duplicate; `.pptx`/`.odp`), `dpi`
    72–200 (default 110), `width` 320–2048 (default 1280), `fullPage`
    (HTML), `scale` 1–2;
  - HTML/SVG/images: Chromium with `javaScriptEnabled: false`, offline mode,
    requests limited to `data:`, `blob:`, `about:blank` and `file:` inside the
    session directory, WebSockets closed (`atelier-create.mjs:1412-1460,1472-1570`);
  - `.pptx`/`.odp`: LibreOffice headless with an isolated profile, then
    `pdfinfo`/`pdftoppm` (`atelier-create.mjs:2483-2621,2499-2523,2540-2550,2571-2583`);
  - PNGs `<name>-<page>.png` (default `apercu`, base suffix `-2`, `-3`… on
    collision); all output sides ≤ 4096 px, oversized pages/HTML refused
    (`atelier-create.sh:450-462`, `atelier-create.mjs:557-593,2567-2569`,
    bounds `:1548-1551,1577-1578,1599-1600,2643,2658-2659,2670-2671`);
  - LibreOffice temporaries (copied source, profile, conversion directory)
    are created with `mkdtemp` under `os.tmpdir()` (`/tmp`) and deleted in a
    `finally` block; Chromium is launched headless without a persistent profile
    and closed after the run (`atelier-create.mjs:2484,2610-2620,1384-1410,2769-2771`).
    On failure, the office path deletes outputs already recorded in `produced`,
    but a `pdftoppm` failure or timeout on the current page can leave a partial
    `<name>-<page>.png` (`outPath` is recorded only after `pdftoppm` succeeds,
    `atelier-create.mjs:2567-2594,2605-2609`); the non-office path removes its
    `outPath` on failure (`atelier-create.mjs:2683-2686,2729-2732`).
  - after the PNG paths, Node prints a last line `REPORT: {json}` with `pages`,
    optional `title` and `warnings` (`atelier-create.mjs:2760-2764`).

**Named themes (ADR-0101).** For `pptx` and structured `html`, `theme` accepts
a **string** naming one of twelve palettes (`"theme": "foret"`) or, as before,
an **object** (`primary`, `accent`, `background`, `text`, `font`)
(`opencode_vscode/atelier-create.mjs:49-71,198-205,1647-1659`,
`opencode_vscode/atelier-create.sh:103-120`). The wrapper's `jq` program
accepts exactly the same twelve names and the same object (strict parity with
Node `--validate`, asserted in `scripts/test-atelier-create.sh:390-409,642-655`);
an unknown name is refused (`theme : theme inconnu: <nom>`), and a neither
string nor object `theme` (number, list) is refused (`objet attendu`). Six
themes are inspired by public palettes (Nord, Gruvbox light, Dracula, Catppuccin
Mocha, Solarized dark, One Dark), six are original; all twelve are verified for
WCAG AA contrast — text/background and primary/background ≥ 4.5:1, and the
derived header ink `contrastText(primary)` ≥ 4.5:1 on the primary — by an
inline Node check in `scripts/test-atelier-create.sh:722-803` reading the
`--themes` output of `atelier-create.mjs:2744-2748` (JSON on stdout, no side
effect; the wrapper always calls the four-argument mode, so the agent cannot
reach `--themes` or `--validate`). `solaire`'s primary is lightened to
`#4ec3b9` (Solarized's `#2aa198` fails the derived-ink check).

| name | background | text | primary | accent | font |
| --- | --- | --- | --- | --- | --- |
| `foret` | `#f0f7f0` | `#102a1a` | `#1f6f43` | `#a16207` | Inter |
| `ocean` | `#f0f6f9` | `#0d2b3a` | `#0e6b85` | `#b45309` | Inter |
| `sable` | `#f7f1e3` | `#2b241b` | `#7c5a2a` | `#b23a48` | Liberation Serif |
| `nuit` | `#0f172a` | `#e6edf7` | `#7aa2ff` | `#fbbf24` | Inter |
| `futuriste` | `#0b1020` | `#e5f2ff` | `#22d3ee` | `#ff5cf0` | Inter |
| `papier` | `#faf6ec` | `#1f1b16` | `#1f4e79` | `#9b1c1c` | Liberation Serif |
| `nord` | `#2e3440` | `#d8dee9` | `#88c0d0` | `#ebcb8b` | Inter |
| `retro` | `#fbf1c7` | `#282828` | `#076678` | `#af3a03` | Inter |
| `aubergine` | `#282a36` | `#f8f8f2` | `#bd93f9` | `#ff79c6` | Inter |
| `moka` | `#1e1e2e` | `#cdd6f4` | `#89b4fa` | `#fab387` | Inter |
| `solaire` | `#002b36` | `#839496` | `#4ec3b9` | `#b58900` | Inter |
| `ardoise` | `#282c34` | `#abb2bf` | `#61afef` | `#e5c07b` | Inter |

Optional `name` matches `^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$` (defaults
`presentation`, `graphique`, `image`, `page`, `apercu`); an existing name
becomes `-2`, `-3`… (`atelier-create.sh:450-462`, `atelier-create.mjs:557-573`).
Files are written only in the
session directory; the produced absolute paths are printed on stdout, one per
line, followed by `REPORT:` for `preview` (`atelier-create.mjs:2758-2767`).

The Chromium renderer runs with `javaScriptEnabled: false`, allows only
`data:`, `blob:`, `about:blank` (and, for `preview`, `file:` under the session
directory) requests, aborts the rest and closes WebSockets; the HTML wrapper
and generated pages carry a CSP with `default-src 'none'`
(`atelier-create.mjs:106-107,1412-1460,1472-1570`). Creation performs no network access
(`atelier-create.mjs:1412-1460,1472-1570`).

### Filtered web — `/etc/atelier-web.sh`

- `search` — `query` 1–200 printable characters; DuckDuckGo Lite with
  SafeSearch forced (`kp=1`), at most 12 results, hosts that are blocked or not
  publicly resolvable are discarded, output ≤ 12 000 characters
  (`atelier-web.mjs:64,65,104,129-143,813-926`).
- `fetch` — `https://` only, URL ≤ 2 048 characters, no credentials, no literal
  IPv4/IPv6, no port other than 443; body ≤ 1 MiB, content types
  `text/html`, `application/xhtml+xml`, `text/plain`, `application/json`,
  `text/markdown`, text output ≤ 20 000 characters
  (`atelier-web.sh:91-115`, `atelier-web.mjs:79-85,172-202,600-663,777-792`).
- `image` — `{"type":"image","query":"…","max":3}`: `query` follows the same
  1–200 printable-character rule, optional `max` is an integer 1–4 (default 3),
  unknown fields and any agent-supplied `url` are refused
  (`atelier-web.sh:20-23,32-47,116-123`, `atelier-web.mjs:204-229,1667`). It is
  used to find an **existing and real** image (person, place, object, work,
  news) or to illustrate a document with real images; it is presented by
  default (3 relevant images, max 4, one `image` call) in every answer unless
  the user asks « sans image » for real or existing subjects; a created
  illustration or photo goes to `/etc/atelier-image.sh` by default, and an
  explicit best-quality request carries `quality: "best"` → Muse direct
  (ADR-0103, amending ADR-0085, ADR-0084 and ADR-0083). It queries the Wikimedia Commons API
  without a key (`action=query&generator=search&gsrnamespace=6`,
  `prop=imageinfo`, `iiprop=url|size|mime|extmetadata`, metadata filtered to
  `Artist|LicenseShortName|LicenseUrl|ObjectName|Credit`; bounded retries on
  `cirrussearch-too-busy-error`), with the descriptive User-Agent
  `AtelierFamilial (family portal; https://github.com/Edenglish92/ha-opencode)`
  (`atelier-web.mjs:91`), and examines at most 12 candidates
  (`atelier-web.mjs:930-1064`). Only if
  Commons produced fewer than `max` valid images does it query Openverse
  without a key (`https://api.openverse.org/v1/images/?q=…&page_size=12&mature=false`,
  at most 12 candidates, no retry loop); an Openverse item keeps `thumbnail`
  (served by `api.openverse.org`), `foreign_landing_url` (or `detail_url` as a
  fallback) as `source`, `creator` as `author` (fallback `auteur inconnu`),
  and `license` + `license_version` formatted as `CC BY-SA 2.0`, `CC0`,
  `PDM`… (license code cleaned and bounded to 40 characters by
  `cleanMetadata`, `formatOpenverseLicense`, `atelier-web.mjs:1068-1080`);
  `mature: true` items are refused. An Openverse item is kept only if its
  `id` is a strict 36-character lowercase UUID and its `thumbnail` is
  exactly `https://api.openverse.org/v1/images/<id>/thumb/` (same `id`, no
  query or fragment; `openverseThumbnailGuard`, `openverseCandidate`,
  `atelier-web.mjs:100,1100-1147`). That host+path guard is re-applied to the
  initial thumbnail URL and to every redirect target (`enforceUrlGuard`,
  `atelier-web.mjs:594-598,603,639`). Openverse thumbnails are fetched with
  `Accept: image/jpeg, image/png, image/webp` (with spaces) because Openverse
  answers HTTP 406 to the comma-separated list without spaces (measured
  2026-12-24; `OPENVERSE_IMAGE_ACCEPT`, `atelier-web.mjs:1234-1248`). Any
  Openverse failure (network, HTTP 403/429, quota, unreadable response, no
  usable candidate) is non-fatal: a clear `[atelier-web] Openverse ignore: …`
  message goes to stderr and the Commons images already acquired are kept;
  zero total images still fails clearly
  (`atelier-web.mjs:1187-1232,1625-1651`). The allowed hosts are
  `commons.wikimedia.org` (Commons API), `upload.wikimedia.org` (Commons
  files) and `api.openverse.org` (Openverse API and thumbnails), including
  across redirects (`atelier-web.mjs:86-102,588-663,1005-1032,1100-1147,1234-1248`). Files
  must really be JPEG, PNG or WebP (magic bytes and dimensions checked, not
  just Content-Type), ≤ 2 MiB and ≤ 2048 px per side (refused above, never
  resized); Chromium applies EXIF orientation, so declared and decoded
  dimensions may be swapped and each pair is bounded to 2048 px rather than
  required equal. They are loaded without a data URL: the Chromium context
  keeps `setOffline(true)` and a `context.route` handler intercepts the
  synthetic URL `https://atelier-web.invalid/image` (`IMAGE_ROUTE_URL`, `:77`),
  answers it in memory with `route.fulfill({ status: 200, contentType: mime,
  body: imageBuffer })` (`:1434-1439`), lets `data:`, `blob:` and `about:blank`
  continue and aborts every other URL, so no network request leaves the
  context; `route.fulfill` under `setOffline(true)` was verified with
  Playwright. This avoids Chromium's ~2 MiB data-URL limit. JavaScript is
  disabled; the 30 s deadline bounds the network calls and every Chromium wait
  — `import`, launch, context, `setOffline`, `route`, `newPage`, `setContent`,
  decode, viewport and capture — via `withDeadline`, converted to 8-bit PNG
  and verified (`atelier-web.mjs:1250-1509,1585-1623`). It writes at most `max`
  PNGs in the session directory: `image-web.png`, then `image-web-2.png`…
  (mode `644`, temporary file then atomic exclusive `link`/`unlink`, never
  overwriting an existing file). Local file steps are awaited to completion
  (not raced against 30 s): remaining time is checked before `writeFile`,
  `chmod` and `link` only (`atelier-web.mjs:1554,1556,1558`); the temporary
  removal (`await fs.rm(tmp, { force: true })`, `:1571`) is not subject to the
  deadline and always executes. The normal removal is asynchronous and awaited
  (`:1571`); only the failure fallback (`cleanupTmp` with `rmSync`,
  `:1533-1539`) is synchronous. No partial/temporary/unnamed file survives an
  expiry. Context/browser closures always run with a fresh independent 5 s
  budget each (`SHUTDOWN_CLOSE_MS`; at most 10 s after the 30 s deadline, errors
  swallowed) even when the main deadline is expired. The hard external
  `timeout -k 5 45` around Node is the final filet for a pathological local
  block (`atelier-web.mjs:68,76,1328-1358,1527-1583,1653-1674`,
  `atelier-web.sh:75-76,219-229`). stdout prints one absolute path per line,
  then a last line
  `IMAGES: {"images":[{"file":…,"source":…,"author":…,"license":…}]}` so the
  agent can cite the page source, author and licence
  (`atelier-web.mjs:1625-1651`).
- DNS resolution is explicit via **Cloudflare for Families** `1.1.1.3` /
  `1.0.0.3` (A and AAAA); every resolved address must be public (loopback,
  RFC1918, link-local, CGNAT, ULA, multicast, unspecified, 6to4/Teredo and
  documentation ranges are refused); the HTTPS connection is pinned to the
  resolved IP while SNI/certificate still verify the hostname; each redirect
  (max 5) is revalidated, re-resolved and (for `image`) re-checked against the
  host allowlist; the whole request has a ~15 s deadline (30 s for `image`)
  (`atelier-web.mjs:67-68,78,353-354,379-425,429-440,442-576,600-663`).
- `search` and `fetch` do no file writes: result on stdout
  (`atelier-web.mjs:791,925`), errors on stderr
  (`atelier-web.mjs:1679-1685`, `atelier-web.sh:144-147`). `image` is the
  only writer (above).

**Filter limits**: this is a domain/resolver-level filter (family DNS,
SafeSearch, blocked result filtering), not a content filter. Openverse has no
SafeSearch equivalent: the wrapper sends `mature=false` and drops items marked
`mature: true`, but no content filter applies to thumbnails. Pages are not
inspected; DuckDuckGo Lite markup changes could degrade search parsing
(`docs/adr/0049-atelier-wrappers.md`; ADR-0077, ADR-0083, ADR-0085).

### Inline images in the portal — `![alt](/api/me/files/<file>)`

`opencode_vscode/family-portal/markdown.js` renders `![alt](url)` as an image
only when the URL is the existing gallery route `/api/me/files/<file>`
(`opencode_vscode/family-portal/app.js:834,537`;
`family-portal.mjs:7006-7013,3936-3955`): the decoded file name
is ≤ 120 characters, has no leading dot, `..`, slash, backslash, query,
fragment or control character, and ends with a gallery raster extension
(`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`) (`markdown.js:20-45`). Any other
URL (`http(s)://`, `data:`, another path, `.svg`, `.html`, query string) stays
literal text (`markdown.js:104-123`); the HTML is never interpreted. A line
holding only an image becomes its own paragraph block
(`markdown.js:493-509`), so an image can be placed between any two paragraphs
without a portal change (`markdown.js:104-123,545-555`; ADR-0086). The node
is created with `createElement` as `<img class="markdown-image"
loading="lazy">`, its `alt` is escaped plain text (`decodeAltText`,
`markdown.js:48-52,545-555`), and the responsive style
(`max-width: 100%; height: auto`) is in
`opencode_vscode/family-portal/app.css:1203-1217` (hover transition and shadow
at `:1214-1217`). CSP is unchanged, with
`img-src 'self' data:` (`family-portal.mjs:143-147`). Tests:
`scripts/test-family-portal.mjs:5841-6072`.

### Image generation — `/etc/atelier-image.sh`

- **Request and policy**: generated images are the **default answer** for a
  created illustration or photo (« dessine », « génère », « crée une image
  de… »); web images remain for real or existing subjects (place, person,
  object, work, news) and on explicit request; schemas, icons and charts stay
  SVG/`chart`, never a generated image paid or free (ADR-0085 amended by
  ADR-0103, `opencode_vscode/config/atelier-agent.json:191`). If generation
  is unavailable or fails on quota the agent does not loop: it warns the user
  clearly (e.g. « quota quotidien d'images haute qualité atteint : 10 par jour
  et par compte, réessayer demain ») and answers in text or with relevant web
  images; example « dessine un dragon qui lit » ⇒ generation. In family mode
  it reads `.atelier-image-request.json` (regular non-symlink, ≤ 65 536 bytes,
  one direct level below `/data/atelier`); in the main app (same wrapper, cwd
  exactly `/share/opencode`) it reads `images/.atelier-image-request.json`,
  creates `/share/opencode/images` mode `755` if missing and refuses a
  symlinked directory; output lands in `<name>.png` there (family: in the
  session directory) (`opencode_vscode/atelier-image.sh:118-150`). It
  validates the request with `jq` (`opencode_vscode/atelier-image.sh:67-105,152-171`)
  before Node; the request is moved and consumed (`:177-194`). Schema:
  `{"type":"image","prompt":"…","name":"…","quality":"best"}` — `prompt` 1–500
  printable characters without control characters, optional `name`
  (`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`), optional `quality`, sole admitted
  value `best` (an explicit « meilleure qualité » request goes straight to
  Muse); unknown fields refused; strict `jq`/Node parity
  (`opencode_vscode/atelier-image.sh:93-103`,
  `opencode_vscode/atelier-image.mjs:93-125`). Only the description is sent,
  never the conversation thread, account name or personal data.
- **Provider and routing (family; same routing in the main app since
  0.35.0)**: `/etc/atelier-image.mjs` reads
  `atelier_image_token` and `atelier_image_account_id` (32 hexadecimal
  characters) from `/data/options.json`, both empty by default (disabled);
  the token is never in the environment, `argv` or logs (`:154-183`). Workers
  AI calls the fixed host `api.cloudflare.com` with `POST
  /client/v4/accounts/<account_id>/ai/run/@cf/black-forest-labs/flux-1-schnell`
  and `{"prompt":…,"steps":4}` (`:312-407`), bounded to 30 s, JSON response
  ≤ 4 MiB, decoded base64 ≤ 3 MiB, JPEG signature `FF D8 FF`, dimensions
  ≤ 4096 px (`:46-77,409-461`). The JPEG is converted to PNG by Chromium in
  the image (offline, JavaScript disabled, `data:`/`blob:`/`about:blank` only,
  `:478-521`), verified, and written `<name>.png` (default `name` = `image`,
  `-2`, `-3`… on collision, mode `644`, delete on failure, `:523-541`); the
  absolute path is printed on stdout. The routing
  (`planRoute`, `:731-737`; `main`, `:809-840`) is: `quality: "best"` →
  **Muse direct** (does not consume the Workers AI quota); otherwise Workers
  AI while the local daily quota remains, and **fallback to Muse** when the
  local Workers AI quota is reached or the provider answers HTTP 429
  (`shouldFallbackToMuse`, `:727-729`); any other Workers AI failure (network,
  HTTP 400, content refusal) fails without Muse. The quota fallback requires
  Workers AI to be configured: for a non-`best` request the configuration
  check runs before Muse (`main`, `:825-831`), so with empty Cloudflare
  credentials only an explicit `quality: "best"` reaches Muse. If Muse is
  required but the key is missing or its cap is reached (family only), an
  explicit error is returned on stderr (`[atelier-image] erreur: …`, non-zero
  exit) with no other fallback.
- **Muse call and key**: `POST https://opencode.ai/inference/openai/v1/images/generations`,
  `Authorization: Bearer <key>` built in memory, body
  `{"model":"muse-image-2.0","prompt":…,"size":"1024x1024","output_format":"png"}`
  (`buildMuseRequest`, `:543-563`), 30 s timeout, response ≤ 4 MiB
  (`:565-625`); `data[0].b64_json` decoded, PNG signature and dimensions
  ≤ 4096 px verified (`:649-676`), written `<name>.png` with the same helper
  (exclusive `wx` creation, collision suffix, mode `644`, delete on failure,
  absolute path on stdout; the atomic write applies to the quota file only);
  no Chromium conversion for Muse. The Muse quota is counted and persisted
  right after the 2xx status, **before any body parsing** and before PNG
  decode/write (`callMuse`/`generateMuse`, `:627-647,765-791`): even a 2xx
  with invalid JSON or without image keeps the quota counted; a rejected PNG
  or a write failure keeps it counted and deletes only the local file; a
  `writeQuota` failure propagates and no image is written. The key is the
  active OpenCode API key from
  `opencode auth export` (array entry `active === true`, `value.type ===
  "key"`, `integrationID` `opencode` or `opencode-go`, key matching
  `^[A-Za-z0-9._-]+$`), read by `spawnSync('/data/bin/opencode', ['auth',
  'export'])` with a bounded timeout/maxBuffer and only `PATH`/`HOME` in env
  (`:678-725`); read only when Muse is needed, held in memory only, never
  printed, passed in env or `argv`; **no new app option**. If `opencode` is
  missing or no key is found, Muse fails closed with an explicit message.
- **Quota and failure**: `/data/portal/image-quota.json` (mode `600`, atomic
  write, UTC date reset at 00:00 UTC) enforces 8 Workers AI images/day per
  account and 30/day globally in family mode, and **20 images/day in total**
  in the main app mode (per-account and global caps both 20;
  `globalLimitForOutDir`/`accountLimitForOutDir`, `:217-223`; main-mode key
  `images`); Muse counters (`museGlobal`, `museAccounts`) enforce **10
  images/day per account and 40/day globally** in family mode only, backward
  compatible with an existing file without Muse fields (`normalizeQuota`,
  `:189-215`; `assertMuseQuotaAvailable`, `:252-263`; `incrementMuseQuota`,
  `:272-279`). In the **main app mode** since 0.35.0 the Muse limits are
  `Infinity` (`museGlobalLimitForOutDir`/`museAccountLimitForOutDir`,
  `:225-231`; explicit user decision of 2026-12-28): there is **no daily
  Muse spending cap**; the counters are still incremented for information
  (`:778-781`). At the family Muse cap the wrapper returns an explicit error
  naming the daily high-quality quota (10/day per account and 40/day global)
  and does not fall back further. The quota file read-modify-write is **not
  locked** (ADR-0079 limit; `readQuota`/`writeQuota`, `:281-310`): two
  concurrent accounts may lose an increment (under-count) or slightly exceed
  the cap; no lock is added. The missing `/data/portal` directory is created
  mode `700` (`:299-309`). In the **main app mode** the routing is the same
  as family since 0.35.0: Workers AI 20/day then Muse fallback, `quality:
  "best"` → Muse direct, with no daily Muse cap (`planRoute`, `:731-737`;
  `main`, `:809-840`). Moderation relies on provider filters and prompt rules
  (refusal of sexual, violent or dangerous content); the produced image is
  not content-inspected (ADR-0049 limit), the wrapper prints its path on
  stdout (`atelier-image.mjs:758,786`) and the agent re-reads the PNG with
  `read` when vision is available
  (`opencode_vscode/config/atelier-agent.json:191`).
- **Gallery unchanged**: `ALLOWED_FILE_EXTS`
  (`family-portal.mjs:190-199`) already accepts `.pptx`,
  `.png`, `.svg`, `.html`, `.jpg`, `.jpeg`, `.webp` and `.gif`; no allowlist
  change is needed and the wrapper still emits PNG to stay within the
  `image`/`pptx`/`html` conventions and not depend on the provider's JPEG
  encoding.

### File organisation — `/etc/atelier-files.sh`

- **Request**: `/etc/atelier-files.sh` (no argument) organises files and
  folders inside the direct session directory `/data/atelier/<compte>`
  (`opencode_vscode/atelier-files.sh:1-36,170-181`); any other cwd, argument,
  missing/symlink/over-size request, invalid JSON, unknown field or invalid
  path refused by `jq` leaves the request in place (`:164-167,186-200`). It pins
  `#!/bin/bash -p`, frees `PATH`, drops exported environment/functions,
  sets `umask 077` and `HOME=/data/home` (`:45-68`), validates with `jq`
  (`:75-160,197-200`), then moves the request to a private temporary and
  consumes it before calling Node (`:225-233`). A Node execution refusal
  (existing target, non-empty folder, symlink, extension…) also consumes the
  request, so a new request is required before retrying (`:10-14,225-233`).
  Errors are prefixed `[atelier-files]` on stderr with code 1 (`:164-167,233-235`). Accepted
  request (≤ 65 536 bytes, one simple operation or a `batch` of 1 to 50
  simple operations, unknown fields refused and no nested `batch`):
  `{"type":"mkdir","path":"exposes/abeilles"}`,
  `{"type":"move","from":"presentation.pptx","to":"exposes/abeilles.pptx"}`,
  `{"type":"delete","path":"exposes/vieux-brouillon.png"}`,
  `{"type":"rmdir","path":"exposes/vide"}`,
  `{"type":"rmdir","path":"exposes/abeilles","recursive":true}` and
  `{"type":"batch","ops":[…]}` (`:105-160,206-213`). `rmdir` accepts an
  optional strict boolean `recursive` (default `false`; non-boolean and
  unknown fields refused by `jq` and Node: `:126-132`,
  `opencode_vscode/atelier-files.mjs:125-161`). A single invalid operation
  rejects the whole request before anything executes and leaves the request in
  place. Paths: relative, 1–4 segments, each
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` anchored strictly with `\A…\z` in `jq`
  (a trailing newline is refused like Node), ≤ 240 characters, no hidden
  segment, no segment containing `..`, no `upload-*` segment at any level
  (validation refuses `upload-x/...` for every operation, move source/target
  and batch included; each segment is checked, not only the last one;
  `atelier-files.sh:79-99`, `atelier-files.mjs:113-121`).
- **Operations and containment**: `/etc/atelier-files.mjs` re-validates the
  request (`opencode_vscode/atelier-files.mjs:125-161,163-180`), opens the real session
  root with `O_DIRECTORY|O_NOFOLLOW` and verifies it through `/proc/self/fd`
  (`:275-289`), opens each intermediate folder through
  `/proc/self/fd/<parent>/<segment>` with `O_RDONLY|O_DIRECTORY|O_NOFOLLOW`
  and `fstat` (`:296-346`) and acts on the final component via
  `/proc/self/fd/<parentfd>/<base>` (`:371-671`), closing every descriptor in
  `finally`. `mkdir` creates missing parents and fails when the final target
  exists (file, folder or link) (`:371-393`); `move` moves/renames a regular
  file or a real folder, requires the destination parent to exist, checks the
  destination with `lstat` then renames with `renameSync` (race window
  assumed without `RENAME_NOREPLACE`: the portal does write and delete in
  this folder (`upload-*` attachments, deletions), but no concurrent writer
  can create a valid destination, `upload-*` names being refused as
  destination), refuses an existing destination at that check, symlink
  source/target, source = destination, a folder moved into itself or a
  descendant, and a file whose extension changes (case-insensitive
  comparison) (`:400-458`); `delete` removes one regular file only
  (`:460-485`); `rmdir` without `recursive` (or with `recursive:false`) reads
  the directory and removes it only when empty, never recursively, never the
  account root, a symlink, a hidden name or `upload-*`; with `recursive:true`
  validation refuses any `upload-*` segment at any level for every operation
  (`mkdir`, `move` source/target, `delete`, `rmdir`, `batch`); root
  `upload-*.ext` attachments stay valid in the account but are never touched
  by the agent (`opRmdir` keeps the same target refusal as defence in depth,
  `:651-653`). For `recursive:true`, `rmdir` runs the complete
  preflight `scanFolderTree`, `:495-575`, before any deletion: bounded
  `opendirSync`/`readSync`, one `lstat` per entry, descriptor reopen with
  `O_DIRECTORY|O_NOFOLLOW`/`fstat`/`readlink`, refusing a symlink, an
  unexpected type, a hidden or `upload-*` name at any level, more than
  `MAX_FOLDER_DELETE_ENTRIES = 2000` entries or more than
  `MAX_FOLDER_DELETE_DEPTH = 16` segments (`:73-74`) with nothing deleted;
  then `deleteFolderTree` (`:580-607`) unlinks files and `rmdir`s sub-folders
  post-order through `/proc/self/fd/<dirfd>/<name>` before removing the target
  via `/proc/self/fd/<parentfd>/<base>` (`:609-671`). stdout prints the
  absolute affected path, one line for a simple operation (`:673-680`); a
  `batch` runs every pre-validated operation in order with the same
  containment, continues after an execution error, prints
  `OK <n> <absolute path>` or `ERR <n> <message>` per operation then
  `BATCH: <ok> ok, <erreurs> erreur(s)` and exits 0 only if all succeed
  (`:682-725`); `countOpenFds` (`:259-265`) verifies `/proc/self/fd` before
  the lot, after each operation and at the end and fails on any descriptor
  growth (recursive `rmdir` included). A symlink at an intermediate or final
  component is refused, so nothing leaves `/data/atelier/<compte>`
  (`:275-671`), including `..` segments refused by both validators
  (`atelier-files.sh:102-157`, `atelier-files.mjs:125-161,163-180`).
  `Dockerfile` copies both files into `/etc`
  (`opencode_vscode/Dockerfile:176-177`), checks the `.mjs` with
  `node --check` (`:181`) and makes the `.sh` executable (`:190`);
  `scripts/test-atelier-files.sh` covers the wrapper, parity, batch,
  recursive `rmdir` and real operations/confinement (`:1-770`).

## Gallery and files

- Each member's **gallery** is `/app/files`, labelled `Ma galerie` in the
  navigation: it lists the account's files served through `/api/me/files/…`,
  opens them in the integrated viewer and offers a direct download link on
  every card; the admin's `/admin/files` is labelled `Fichiers des comptes`
  and shows every account's files without the viewer
  (`family-portal.mjs:1947-2026,2188-2283,4170-4279`).
  Both render shared `.files` grid tiles (`opencode_vscode/family-portal/app.css:1870-1879`)
  with bounded previews (`max-height: 220px; object-fit: cover`,
  `app.css:2030-2041`) and the same escaped `Aperçu de <name>` alt/title
  (`app.js:781-782`; `family-portal.mjs:2199-2201`); member
  cards add `.file-actions`/`.file-download` (`app.css:2042-2059`,
  `app.js:794-821`).
- **Filter and sort in `Ma galerie`**: `renderFilesPage` adds a server-rendered
  `.gallery-controls` block above `#gallery`
  (`family-portal.mjs:1958-1979`): `#gallery-type` (Tous,
  Images, Présentations, Pages web) and `#gallery-sort` (Plus récents
  d'abord by default, Plus anciens d'abord, Nom A→Z, Nom Z→A, Taille gros →
  petits, Taille petits → gros). The client keeps the full `allFiles` list,
  derives categories by extension (case-insensitive: `.png`, `.jpg`,
  `.jpeg`, `.webp`, `.gif`, `.svg` → `image`; `.pptx` →
  `presentation`; `.html` → `web`; any other extension → `other`, never
  listed by a filter) and sorts stably: `recent`/`oldest` on the parsable
  `modified` date (invalid dates last, ties broken by name),
  `name-asc`/`name-desc` with `localeCompare('fr', { numeric: true,
  sensitivity: 'base' })`, `size-desc`/`size-asc` on the numeric size
  (`opencode_vscode/family-portal/app.js:368-465`). `initGallery` binds the
  two `change` events and keeps a `loaded` flag so a change before the
  initial fetch completes leaves « Chargement… » and nothing misleading; once
  loaded, the current select values are applied
  (`app.js:1270-2036`). Status text (`galleryStatusText`, `app.js:453-465`) is
  `N fichier(s).` when everything is shown (including a sort-only change),
  `n fichier(s) affiché(s) sur N.` only while the Type filter is active,
  `Aucun fichier.` for an empty complete list and
  `Aucun fichier pour ce filtre.` when the filter leaves nothing (empty
  list, visible message). Errors stay in `#gallery-error` and a `401`
  still redirects to `/login`; everything is built with
  `createElement`/`textContent`, no `innerHTML`. The controls are a wrapping
  flex row (`opencode_vscode/family-portal/app.css:1850-1856`), readable in
  all five styles and two themes without changing base text colours, and
  `select` keeps its 44 px mobile height (`app.css:3226-3230`).
- **Selection and deletion (0.14.6)**: `renderFilesPage` adds a
  `.gallery-selection` bar above `#gallery` (`#gallery-select-all`,
  `#gallery-selected-count` `aria-live="polite"`,
  `#gallery-delete-selected.danger[disabled]`, `#gallery-action-status`
  `role="status"`; `family-portal.mjs:1980-1986`) and a
  confirmation modal `#gallery-delete-dialog` (`.modal`, `role="dialog"`,
  `aria-modal="true"`, backdrop, `.modal-panel`, `#gallery-delete-text`,
  `#gallery-delete-cancel.ghost`, `#gallery-delete-confirm.danger`;
  `:1994-2004`). Each card renders a `.file-select-label` wrapping
  `input.file-select[type=checkbox]` (`aria-label="Sélectionner <nom>"`) and a
  `.file-delete` trash button (`aria-label="Supprimer <nom>"`) after the direct
  download link (`opencode_vscode/family-portal/app.js:587-601,640-658`).
  Selection is limited to the displayed files, the counter reads
  `n sélectionné(s)`, the select-all box supports `indeterminate`, selected
  cards carry `.selected`, and the selection is cleared on any filter/sort
  change and after reload (`updateSelectionUI`, `app.js:1292-1329`;
  `renderCurrent`, `app.js:1373-1386`). The shared `createDeleteDialog`
  controller (`app.js:664-789`) shows `Supprimer N fichier(s) ? Cette action est
  définitive.` plus up to five names and `…`, focuses Annuler first, traps Tab,
  marks the background `inert`, toggles `body.modal-open`, closes on
  Escape/backdrop/Annuler and restores focus only to an attached trigger
  (`isNodeAttached`, `app.js:504-515`). Confirmation posts JSON `{names}` to
  `POST /api/me/files/delete` with `X-CSRF-Token`, `Content-Type` and `Accept`
  (`app.js:1437-1446`), redirects to `/login` on `401`, reports errors in
  `#gallery-error`, closes the viewer if its file was deleted, shows
  `N fichier(s) supprimé(s).` (+ `X erreur(s).`) in `#gallery-action-status`,
  and reloads through `loadFiles()` (`app.js:1388-1426`). After an individual
  deletion focus moves to the `.file-name` of the next card (same index), else
  the previous card, else `#gallery-select-all` (`focusGalleryAfterDelete`,
  `app.js:1349-1371`); a batch deletion returns focus to
  `#gallery-delete-selected`.
- **Selection download as ZIP (0.25.0, ADR-0093)**: each selection bar adds a
  `Télécharger la sélection` button before the delete button
  (`#gallery-download-selected`, `family-portal.mjs:1983`;
  `#admin-files-download-selected`, `:2261`) and the containers carry
  `data-download-url` (`/api/me/files/download` at `:1987`,
  `/api/admin/files/download` at `:2267`). `POST /api/me/files/download`
  (`handleMeFilesDownload`, `:4838-4855`, routed at `:7786-7792`) takes
  `{names}` and `POST /api/admin/files/download` (`handleAdminFilesDownload`,
  `:4857-4872`, routed at `:7656-7659` after the admin gate) takes
  `{items:[{account,name}]}`, with the deletion controls (1–100 unique
  entries, `isValidFileName`, existing account, CSRF/Origin, `405` other
  method for the member route). The admin branch intercepts `POST` only, so
  `GET /api/admin/files/download` keeps falling back to `/api/admin/files*`
  (account named `download`). One ZIP download at a time per account
  (`MAX_CONCURRENT_DOWNLOADS_PER_ACCOUNT`, `:133`, `acquireDownloadSlot`
  `:4305-4310`, slots released in a `finally` `:4534-4536`); a second request
  gets `429`. `sendZipSelection` (`:4328-4537`) streams a stored ZIP
  (method 0, no dependency): the preflight opens each file with
  `openAccountFile` (`:3991-4026`) and closes the descriptor immediately
  (`:4362-4366`), then each file is reopened just in time for its entry
  (`:4409-4413`) and closed before the next one (O(1) descriptor; a reopen
  failure destroys the response); CRC32 (`crc32Update` `:2127-2133`), local
  headers with data descriptor and UTF-8 flags, DOS date/time
  (`zipDosDateTime` `:2135-2142`), back-pressure (`writeZipChunk`
  `:2159-2186`), central directory and EOCD; entry names re-checked
  (`isSafeZipEntryName` `:2147-2156`, `:` rejected). Missing, symlink,
  directory or unsafe entries are skipped and counted in `X-Files-Skipped`,
  none left → `404`, total over `MAX_DOWNLOAD_TOTAL_BYTES` (`:131`, 100 MiB)
  → `413` before any byte; the header is present on the `200` stream and on
  the `404`/`413` JSON responses; `Content-Type: application/zip`,
  `Content-Disposition` attachment (`atelier-fichiers.zip` /
  `atelier-fichiers-comptes.zip`), no `Content-Length`; no new `auth.log`
  event. Client `triggerBlobDownload` (`app.js:953-980`) and
  `downloadSelectedFiles` (`app.js:982-1074`) post JSON, redirect on `401`,
  show errors in `#gallery-error` / `#admin-files-error` (`HTTP <status>`
  fallback for a non-JSON body, ` M fichier(s) ignoré(s).` appended when the
  header is `> 0`), read the filename and `X-Files-Skipped`, show
  `N fichier(s) téléchargé(s).` (+ ` M fichier(s) ignoré(s).`), keep the
  selection and restore the button; `app.css` unchanged (`.primary` and the
  44 px mobile `button` rule). Tests `scripts/test-family-portal.mjs:2803-3200`
  (ZIP parser, member/admin routes), `:3225-3370` (descriptor bounds, chunked
  stream, client cut-off, per-account limit) and `:14026-14452` (markup, VM).
- **Nested folders and relative paths (0.26.0, ADR-0094)**: the gallery and
  `/admin/files` list files placed in subfolders as relative names
  `dossier/sous-dossier/fichier.ext` up to 4 segments (3 folder levels,
  `MAX_FILE_SEGMENTS`, `MAX_FILE_PATH_CHARS`; `family-portal.mjs:103-104`).
  `isValidPathSegment` applies the existing name rules segment by segment
  (including refusing a segment containing `..`) and `isValidFilePath`
  requires 1–4 valid segments, an allowed final extension and ≤ 240
  characters; `isValidFileName` is unchanged for flat uploads
  (`:3807-3834`). `listAccountFiles` opens each directory by descriptor
  (`O_DIRECTORY|O_NOFOLLOW`) and enumerates it in bounded fashion with
  `opendirSync` + a `readSync` loop entry by entry (no `readdirSync`
  materialising the folder, `Dir` closed in `finally`), inspects each entry
  with a single `lstat` through `/proc/self/fd/<dirfd>/<name>` (no
  `openAccountFile` per file), skips symlinks, hidden/invalid names and
  disallowed extensions, and returns sorted relative names with the `lstat`
  size/date (`:4170-4280`). Two explicit caps stop the walk:
  `MAX_LISTED_FILES = 500` collected files and
  `MAX_LIST_ENTRIES_VISITED = 2000` visited entries, the visited-entries cap
  checked before each `readSync` (`:4189-4192`) and the collected-files cap
  just after `out.push(...)` (`:4251-4254`; options for tests `:108-109`,
  `:3064-3069`, loop `:4187-4254`); files beyond a cap stay on disk and are
  served by their relative path but are not listed.
  Opening a relative file walks each intermediate folder by descriptor
  (`O_DIRECTORY|O_NOFOLLOW`, `fstat`, `readlink`; `openAccountParentDir`,
  `:3937-3989`) then opens the final component with `O_NOFOLLOW`
  (`:3991-4026`); deletion follows the same walk then `lstat`+`unlink` on
  `/proc/self/fd/<parent>/<base>` (`:4034-4065`). `GET /api/me/files/<chemin>`
  decodes each URL segment separately (rejects a decoded `/`, `\` or NUL;
  `decodeFilePath` `:4578-4593`, handler `:4595-4613`);
  `GET /api/admin/files/<compte>[/<chemin>]` splits the account before
  decoding (`:4632-4672`). Deletion bodies keep `{names}` /
  `{items:[{account,name}]}` with relative paths (`:4762-4833`); selection
  ZIP entries are the relative path for a member and `<compte>/<chemin>` for
  admin (`:4838-4872`, `sendZipSelection` `:4328-4537`). Admin card links
  encode each path segment (`encodeFilePath` `:2099-2104`, `:2195`); the
  client builds card, preview, download and viewer URLs with `filePathUrl`
  (`opencode_vscode/family-portal/app.js:727-735,742,1494`) while `data-name`
  and displayed names carry the relative path. Inline Markdown images remain
  limited to root files (`markdown.js` unchanged; see the agent prompt).
  Tests `scripts/test-family-portal.mjs:18126-18239` lower both caps and check
  the bounded listings, the absent leaked descriptors and (with
  `opendirSync`/`readSync` counting) the stop mid-enumeration for member and
  admin listing.
- **Navigable folders in the gallery and admin files (0.28.0, ADR-0096)**:
  `listAccountFiles` returns `{files, folders}`
  (`family-portal.mjs:4489-4599`): folders are real relative paths of 1–4
  valid segments (empty included, hidden/symlink excluded, a 4-segment folder
  listed but not traversed, deeper ignored), sorted, with
  `MAX_LISTED_FOLDERS = 200` (`:110`, option `:3095`) stopping the walk; APIs
  `GET /api/me/files` and `/api/admin/files/<compte>` expose `folders`
  (`:4874-4884,4951-4991`). `renderFilesPage` and `renderAdminFilesPage`
  receive folders and render `<nav class="folder-breadcrumb">`,
  `ul.folders` and escaped `li.folder > button.folder-open[data-path]` entries
  with recursive counters (`:1903-1948,1955-2045,2207-2313`). Client helpers
  (`opencode_vscode/family-portal/app.js:467-629`) build folders and
  breadcrumbs with `createElement`/`textContent` (click and Enter/Space,
  `aria-label="Ouvrir le dossier …"`, `0 fichier`); Ma galerie
  (`initGallery`, `:1266-2032`) navigates an in-memory `currentPath`, applies
  Type/Sort to the current view with folders kept visible, limits select-all
  to current visible files, clears selection on folder change, shows
  `Aucun fichier listé dans ce dossier.` for an empty folder, bounds the viewer to current
  visible files, keeps relative ZIP/delete payloads and reloads in the
  current folder; admin (`initAdminFiles`, `:2034-2806`) keeps an independent
  path and breadcrumb per account, clears only the navigating account's
  selection on folder change (a Type or Sort change clears the whole
  selection as before ADR-0069), keeps multi-account selection across folder
  views and applies global filters to current views; nested admin `li.file`
  rows are rendered `hidden` initially so the server markup matches the root
  view, and empty states are adapted to the current view. CSS adds
  `.folders`/`.folder-open`/breadcrumb
  styles, 40 px base controls and 44 px mobile targets
  (`opencode_vscode/family-portal/app.css:2282-2411,3184-3262`);
  tests `scripts/test-family-portal.mjs:18647-19313`.
- **Confirmed recursive folder deletion in `Ma galerie` and `Fichiers des
  comptes` (0.29.0, ADR-0097, amending ADR-0094/0096)**: the 0.28 limitation
  “folder actions remain only on files / aucune action sur un dossier” is
  replaced. New routes `POST /api/me/folders/delete` (`{path}`,
  `handleMeFoldersDelete`, `family-portal.mjs:5222-5248`) and
  `POST /api/admin/folders/delete` (`{account, path}`,
  `handleAdminFoldersDelete`, `:5253-5292`) reuse the deletion controls
  (401/403 Origin+CSRF, `MAX_API_BYTES`, 405 other methods, 400 invalid
  body/path, 404 missing folder) and log `folder_delete` /
  `admin_folder_delete` with result only, no path or content. `isValidFolderPath`
  (`:3941-3951`) accepts 1–4 valid segments without a final extension and
  refuses any `upload-*` segment. `deleteAccountFolder` (`:4352-4448`) opens
  the target by descriptor and runs a complete preflight before any
  deletion (`scanFolderForDeletion`, `:4194-4290`; bounded
  `opendirSync`/`readSync`, one `lstat` per entry, descriptor reopen with
  `O_DIRECTORY|O_NOFOLLOW`, `fstat`/`readlink`, all descriptors closed in
  `finally`): a symlink, unexpected type, hidden or `upload-*` name at any
  level, more than `MAX_FOLDER_DELETE_ENTRIES = 2000` entries or more than
  `MAX_FOLDER_DELETE_DEPTH = 16` segments (`:114-115`, options `:3100-3106`)
  refuses the whole folder with nothing deleted (`Dossier refuse (…)`,
  `Dossier trop volumineux à supprimer.`, `Dossier trop profond à supprimer.`);
  post-order deletion (`executeFolderDeletion`, `:4233-4280`) removes files
  and sub-folders through `/proc/self/fd` and returns
  `{ok:true, deletedFiles, deletedFolders}` (target included). Both pages
  render `.folder-delete` (`renderFolderItem`, `:1937-1948`; client
  `opencode_vscode/family-portal/app.js:535-600`) with trash icon,
  `aria-label`/`title` `Supprimer le dossier <chemin>`, `data-path` (and
  `data-account` admin), plus dedicated modals `#gallery-folder-delete-dialog`
  and `#admin-files-folder-delete-dialog` (`family-portal.mjs:2013-2023,2300-2310`):
  `createFolderDeleteDialog`/`folderDeleteMessage` (`app.js:524-533,984-1105`)
  keep the dialog contract (`role=dialog`, `aria-modal`,
  `aria-labelledby`/`aria-describedby`, `inert` background, Tab trap,
  Escape/backdrop/Cancel, focus on Cancel and restoration, all
  `textContent`) and show the path, recursive listed-file count when > 0 and
  « Le dossier et tout son contenu seront supprimés définitivement. ».
  `renderGallery` creates a single `.file-meta` per card (`app.js:793`),
  which wraps a long MIME type with `overflow-wrap: anywhere` in `--fs-meta`
  (`opencode_vscode/family-portal/app.css:2445-2449`; ADR-0100).
  Confirmation sends `POST` JSON with `X-CSRF-Token`/`Accept`; 401 redirects
  to `/login`, HTTP/network errors go to `#gallery-error` /
  `#admin-files-error`, success sets `Dossier supprimé.` in
  `#gallery-action-status`/`#admin-files-action-status`, reloads the gallery
  list in the current folder (admin removes the account's folder and prefix
  files from the DOM, keeps other accounts and unrelated selection, updates
  counters/empty states and selection) and moves focus
  (`app.js:1572-1576,1698-1735,1895-1955,2217-2315,2616-2692`). CSS adds
  `.folder` (`2282-2288`) and `.folder-delete` with focus-visible outline, base
  40 px controls (`.folder-open`, `.folder-crumb`, `2316-2328`) and 44 px mobile
  targets (`app.css:3184-3262`); no dependency, CSP unchanged, no
  `innerHTML`, no persistent state. Tests `scripts/test-family-portal.mjs:19319-20188`
  (six new tests, suite 163 green).
- **Server-side deletion routes (0.14.6)**: `POST /api/me/files/delete`
  (`handleMeFilesDelete`, `family-portal.mjs:4643-4670`, routed
  at `family-portal.mjs:7658-7665` before the GET `/api/me/files/` download route) requires an
  authenticated member, a bounded JSON body (`MAX_API_BYTES`, `:104`), Origin
  and CSRF (`guardOriginAndCsrfJson`), and `{names}` with 1–100 entries
  (`MAX_DELETE_BATCH`, `family-portal.mjs:4555`), unique names validated by `isValidFilePath`
  (`family-portal.mjs:3727-3736`, allowed extensions at `:190-199`); any invalid entry returns
  `400` before any deletion (`validateDeleteNames`, `family-portal.mjs:4557-4579`). Each name
  goes through `deleteAccountFile` (`family-portal.mjs:3936-3967`): the account directory is
  opened by descriptor with `O_DIRECTORY|O_NOFOLLOW` (`openAccountDirFd`,
  `family-portal.mjs:3778-3821`), the file is inspected with `lstat` through
  `/proc/self/fd/<dirfd>/<name>` (symlink, directory or other non-regular type
  refused), then removed by `unlink` on that path; a missing file yields a
  per-entry error while the other valid names are still deleted, response
  `200 {ok:true, deleted, errors}`. `logAuth` records `file_delete`
  (`family-portal.mjs:3090-3110`). `POST /api/admin/files/delete`
  (`handleAdminFilesDelete`, `family-portal.mjs:4672-4714`, routed at
  `family-portal.mjs:7533-7540` after the admin role check; only `POST` is
  intercepted, `GET /api/admin/files/delete` falls back to `/api/admin/files*`
  as the account named `delete` or 404 « Compte introuvable. », other methods
  405, `:7530-7552`) accepts `{items:[{account,name}]}` with the same batch,
  validation and descriptor checks, an existing account required
  (`validateAdminDeleteItems`, `family-portal.mjs:4605-4641`), logs `admin_file_delete` and
  returns `{ok:true, deleted:[{account,name}], errors}`. `GET
  /api/me/files/delete` has no file-name collision (only `POST` is intercepted
  at `:7658-7665`, and a valid gallery name keeps an allowed extension
  `:3727-3736`).
- **Integrated viewer in `Ma galerie`**: a plain left click on `.file-name`
  or the preview link `.file-preview-link` (which wraps the `<img
  class="file-preview">`, `app.js:610-628`) opens `#viewer-dialog`
  (`family-portal.mjs:1941-1959`; `isPlainViewerClick`,
  `opencode_vscode/family-portal/app.js:275-284`), while Ctrl/Cmd/Shift/Alt
  and middle clicks keep the native `<a download>` link. The card's
  `.file-download` link (`app.js:633-639`) and `#viewer-download` in the viewer
  (`app.js:1181-1183`) download directly without opening the modal.
  The hidden modal (`.modal.viewer`, `role="dialog"`, `aria-modal="true"`,
  `aria-labelledby="viewer-title"`, `#viewer-backdrop`, `.viewer-panel`
  `role="document"`, `#viewer-close`, `#viewer-body`, `#viewer-meta`,
  `#viewer-position`, `#viewer-prev`/`#viewer-next`/`#viewer-download`) is
  rendered outside `.bar` with no inline script. Raster images
  (`.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`) display in
  `<img class="viewer-image" decoding="async">` (`viewerKind`,
  `app.js:340-347`; `showViewerAt`, `app.js:1167-1213`, image branch
  `:1190-1200`); an image error or 401 shows
  `Aperçu indisponible pour ce fichier.` (`role="alert"`) and tries a
  same-origin fetch to redirect to `/login` on 401 (`handleViewerImageError`,
  `app.js:1050-1064`; card previews use `showCardPreviewError`,
  `app.js:313-338`). `.svg` files are fetched same-origin (`loadSvgPreview`,
  `app.js:1121-1165`; the download service stays `application/octet-stream` +
  `attachment`), with `Chargement de l'aperçu…` while waiting, `401` →
  `/login`, non-OK/network/over-1-MiB → error message and download kept, then
  shown as `<img class="viewer-image" decoding="async">` with
  `src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text)`
  (`app.js:1150-1158`) and the same `onerror` handling. `.html` files are fetched
  same-origin (`loadHtmlPreview`, `app.js:1066-1119`), capped at 1 MiB of UTF-8
  bytes (`viewerTextBytes`, `app.js:256-273`, plus declared `file.size` and
  `content-length`), then shown in `<iframe class="viewer-frame"
  sandbox="allow-same-origin" referrerpolicy="no-referrer" title="<name>">`
  with `srcdoc` (`app.js:1095-1112`): `allow-same-origin` is present **without**
  `allow-scripts` (nor forms/popups), and `viewerSrcdocWithCsp`
  (`app.js:224-254`) injects via `DOMParser` the meta
  `default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline';
  font-src 'self' data:; navigate-to 'none'; base-uri 'none'; form-action 'none'`
  (`app.js:194-198`) into the head, removes `<base>` and
  `<meta http-equiv="refresh">` (`stripViewerDocumentNavigation`,
  `app.js:200-216`; regex fallback `app.js:218-222`), then serialises. The
  portal CSP grants `frame-src 'self'` and `font-src 'self' data:` so the
  `about:srcdoc` frame and its fonts are allowed
  (`family-portal.mjs:143-147`). Once loaded, keydown is relayed
  from `iframe.contentDocument` (`app.js:1101-1111`) so `Escape`, `ArrowLeft` and
  `ArrowRight` work inside the frame, and capture `click`/`auxclick` listeners
  (`blockViewerFrameNavigation`, `app.js:293-311`) prevent clicks whose target
  has an `a`/`area` ancestor (including SVG anchors without `href`, with a
  `parentNode` fallback) from navigating the frame away; arrows are ignored in
  `INPUT`/`TEXTAREA`/`SELECT`/contentEditable (`isEditableViewerTarget`,
  `app.js:286-291`; `onViewerKeydown`, `app.js:1251-1281`). Loading shows
  `Chargement de l'aperçu…`; a failed or
  oversized fetch shows the error message and keeps the download. `.pptx` and
  other formats show `.viewer-info` (glyph, file name,
  `Aperçu intégré indisponible pour ce format.`) with the download button
  (`renderViewerInfo`, `app.js:1030-1048`). Navigation follows the currently
  displayed (filtered and sorted) list, `#viewer-prev`/`#viewer-next` are
  disabled at the bounds, `#viewer-position` reads `i sur N`, and a `viewerSeq`
  token drops stale responses (`showViewerAt`, `app.js:1167-1213`; `viewerSeq`
  guards `:1051,1077-1078,1093,1115,1132,1148,1161`). `Escape`
  and the backdrop close the viewer (`closeViewer`, `app.js:1215-1232`), while
  `ArrowLeft`/`ArrowRight` navigate between the displayed files, bounded at the
  ends (`showViewerAt`, `app.js:1167-1213`; `onViewerKeydown`,
  `app.js:1251-1281`); Tab is trapped inside the modal (`trapFocus`,
  `app.js:165-188`), initial focus goes to `#viewer-close`
  (`app.js:1242-1248`) and returns to the triggering link (`.file-name` or
  `.file-preview-link`) on close (`closeViewer`, `app.js:1215-1232`), while the
  background becomes `inert` and
  `body.modal-open` locks scrolling (`setViewerBackgroundInert`,
  `app.js:993-1019`; `app.css:231-233`). Long titles keep a full `title`
  attribute (`app.js:1176-1179`) and wrap (`white-space: normal;
  overflow-wrap: anywhere`, `app.css:2619-2625`); meta wraps with
  `overflow-wrap: anywhere` (`app.css:2695-2702`). The viewer styles
  (`app.css:2587-2714`) respond in all five design styles (`flat`, `3d`,
  `glass` with opaque fallback, `paper`, default `classic`), keep base 40 px
  and 44 px mobile targets for
  `.file-download`/`.viewer-download`/`.viewer-actions button`
  (`app.css:3184-3262`), fit a 600 px viewport (`app.css:3106-3132`),
  neutralise motion under `prefers-reduced-motion` (`app.css:3387-3404`) and
  reference no external resource. Limits: no rendered `.pptx` preview, HTML
  and SVG previews capped at 1 MiB, iframe keyboard relay and
  click/auxclick interception silently disabled if `contentDocument` is
  inaccessible, no browser/screen reader in the test suite; tests are
  static/VM; the 0.14.5 tests span `scripts/test-family-portal.mjs:10459-11855`
  and the 0.14.6 tests add 7 tests (2 route tests at `:2221-2390,2396-2551` and
  5 UI tests at `:12176-13166`; suite of 108 tests, all green). ADR-0068,
  ADR-0069.
- Regular files with an allowed final extension (`.pptx`, `.png`, `.svg`,
  `.html`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `ALLOWED_FILE_EXTS`
  `family-portal.mjs:190-199`) are listed, at the account root or up to 3
  folder levels deep; each path segment follows the existing rules (≤ 120
  characters, no leading dot, `..`, backslash or control characters), paths
  ≤ 240 characters (`:3706-3736,4055-4171`). Hidden folders/files, symlinks
  and folders beyond the limit are ignored. Uploaded `.txt`, `.md` and `.csv`
  attachments are readable by the agent but absent from the gallery; `upload-*`
  attachments remain flat at the account root.
- Raster images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`) are served inline
  with their image `Content-Type`; other listed files are downloaded as
  `application/octet-stream` attachments
  (`family-portal.mjs:2001-2005,4175-4194,3893-3928`).
- Reads resolve the account directory with `O_DIRECTORY|O_NOFOLLOW`, walk each
  intermediate folder by descriptor with `O_DIRECTORY|O_NOFOLLOW` and `fstat`,
  open the final file with `O_NOFOLLOW`, verify `fstat`, then stream it with
  `Content-Length`, `nosniff` and `Content-Disposition`
  (`family-portal.mjs:3834-3928,2001-2005,4175-4194`). A member only reaches
  its own directory (`/data/atelier/<compte>`).

## Administration (`/admin`)

Administrator-only pages (`family-portal.mjs:6492-6510,8427-8523`):

- `/admin` — account list (role, state, TOTP enrolled or not, thread count) and
  actions: create a member, reset a password (≥ 12 characters), reset MFA,
  disable/enable (disabling your own account is refused; disabling while a turn
  is active is refused with `409`), start a new OpenCode session (refused while
  a turn is active), links to the account's discussions
  (`family-portal.mjs:2633-2717,7678-7871`); secondary actions
  use `button.ghost`, destructive disable uses `button.danger` and re-enable
  uses `button.primary` (`family-portal.mjs:2647-2669`,
  `opencode_vscode/family-portal/app.css:495-521`).
- **Usage par compte (0.23.0, ADR-0090)** — the bottom of `/admin` (before the
  create-member form, `family-portal.mjs:2676,2697-2698`) renders
  `renderAdminUsageSection` (`:2573-2631`): a `<section class="admin-usage">`
  table with one sorted row per account
  (`tr.admin-usage-row[data-account]`, `:2595-2607`) and a global
  `tr.admin-usage-total` row (`:2608-2617`), columns **Compte, Sessions,
  Entrée, Sortie, Raisonnement, Cache lu, Cache écrit, Total** (`:2624`);
  figures are space-separated integers (`formatUsageNumber`, `:2327-2329`),
  all text escaped, no `innerHTML`, no CSP or `app.js` change; the table
  wrapper is `.table-wrap.admin-table-wrap` and the table `.admin-table`
  (`:2622`). The section is rendered only when `usage` is an object
  (`:2573-2576`): the admin POST error renders
  (`handleAdminAccountsCreate`/`handleAdminAccountAction` error paths, e.g.
  `:7689,7743,7763,7793,7807,7841`) pass no `usage` and show no usage block at all, hence no
  misleading « indisponible » next to « Ce compte existe déjà. » ;
  « Usage OpenCode indisponible (serveur injoignable ou réponse invalide). »
  (`:2583`) appears only for the `{available:false}` object returned by a
  real `fetchOpencodeUsage` failure.
  Sessions counted are the distinct non-empty `opencodeSessionId` values of
  the account's visible `threads` **and** `hiddenThreads`
  (`accountOpencodeSessionIds`, `:671-688`, ADR-0089), so a hidden thread
  still counts; an id absent from OpenCode (session gone) is ignored (0 token,
  not counted), sessions with no thread mapping cannot be attributed and are
  ignored, an account with no session shows `0`, and a disabled account stays
  listed. Tokens are the sum of the session summary counters `input`,
  `output`, `reasoning`, `cache.read`, `cache.write`
  (`parseOpencodeUsageSession`, `:626-641`; negatives/non-numeric/missing → 0,
  `nonNegativeCount`, `:615-618`), `Total = input + output + reasoning +
  cacheRead + cacheWrite` (`opencodeTokensTotal`, `:690-699`), aggregated per
  account and globally with session-id deduplication
  (`summarizeAccountUsage`, `:709-737`). **Period**: cumulative since the
  creation of each attached OpenCode session (the 30-day window is a separate
  series below). `cost` (measured `0` on the current provider) and `model`
  (can mix across sessions) are not displayed; no title, message content or
  secret is read, kept, displayed or logged.
  Source: one paginated `GET /api/session?limit=200` (max 10 pages = 2000
  sessions, `USAGE_PAGE_LIMIT`/`USAGE_MAX_PAGES` `:64-65`) via `opencodeRequest`
  (GET only, Basic auth), now `fetchOpencodeSessionIndex` (`:3680-3726`,
  keeping `{id, tokens, time}` per session) and its thin wrapper
  `fetchOpencodeUsage` (`:3728-3734`). **Global budget**:
  `deadline = Date.now() + usageTimeoutMs` (`:3686`) shared across pages,
  remaining time checked before each page (`:3691-3692`), per-request timeout
  `min(requestTimeoutMs, remaining)` (`:3697`), default `usageTimeoutMs`
  4000 ms (`:62,3151-3152`); `/admin` cannot block beyond the budget. Pagination
  stops only on `!cursor.next` or an empty page (`:3714-3717`), never on a
  short page (a page under 200 with `cursor.next` still has its next page
  read); `seenCursors` (`:3687`,`:3718-3719`) and the 10-page cap bound a
  loop. Any incomplete pagination (error, timeout, invalid payload, cursor
  loop, global deadline, 10-page cap with a next cursor) returns
  `{available:false}` — no silent partial result, no cache; the complete
  success is cached in one in-memory entry for 60 s (`usageCacheMs`, `:63`,
  `:3152,3200,3682-3683,3715`).
  On error the page still answers `200` with « Usage OpenCode indisponible
  (serveur injoignable ou réponse invalide). » (`:2583`);
  `handleAdminPage` (`:7881-7917`, route `await` at `:8434`) passes the
  summary to `renderAdminPage` (`:2633-2717`). Admin only: same `/admin` gate
  (`requireAdminPage`, `:6492-6513`), no new route, member `403`.
- **Évolution des tokens sur 30 jours (0.24.0, ADR-0091 ; lectures parallèles
  bornées et plafonds relevés en 0.27.0, ADR-0095 ; enrichissement client en
  0.30.0, ADR-0098)** — under the usage
  table, `renderAdminUsageChart` (`:2378-2571`) renders a server-side SVG
  figure (no library, CSP unchanged; server fallback without JavaScript, then
  enriched in the browser by `app.js`, see the 0.30.0 note below): `<figure class="admin-usage-chart">`
  with `<figcaption>`, `<svg class="admin-usage-svg" viewBox="0 0 380 250"
  role="img" aria-labelledby="usage-chart-title usage-chart-desc">`,
  `<title>`/`<desc>`, 30 `<g class="usage-chart-day" data-date>` columns and
  stacked `<rect class="usage-chart-seg chart-cN">` per account (day with no
  token = empty column), each rect carrying a `<title>` (day, account, tokens),
  Y axis with **5 grid lines/ticks** (loop `step = 0..4`, `:2427-2436`):
  minimum scale 4 and integer steps so the labels stay strictly increasing and
  aligned on the grid (`usageChartAxisMax`, `:2345-2359`), formatted in short
  k/M (`formatCompactTokens`, `:2332-2343`), X labels every 5 days and the
  last day, an `<ul class="admin-chart-legend">` (swatch + escaped account
  name + total) and a collapsible `<details class="admin-chart-data">` table
  (same `data-label` cards and explicit ARIA `role`s, see below). Beyond 8
  accounts the palette repeats but a distinct SVG hatch pattern is overlaid
  (8 colours × 1 solid + 6 hatches = 56 unique combinations; repeated beyond
  56): `USAGE_CHART_PATTERNS` (`:85-92`), style mapping (`:2394-2399`),
  `<defs><pattern id="usage-chart-p-N">` (`:2437-2444`), overlay `<rect
  class="usage-chart-hatch-overlay" fill="url(#usage-chart-p-N)">` (`:2471`),
  legend swatch with its own `usage-chart-legend-p-<index>` pattern (`:2505-2507`),
  CSS hatch/swatch (`app.css:1737-1749`, `:1769-1785`). Palette
  `--chart-1..8` per theme, contrast AA (`app.css:36-43`, `:89-96`,
  `:141-148`); chart styles `app.css:1696-1806,1947-2172` (`max-width: 560px`,
  `width: 100%`, `height: auto`). If every account is 0 the figure shows
  « Aucune consommation de tokens sur les 30 derniers jours. » (`:2403`) with no
  SVG; a failed read shows « Évolution indisponible (lecture des messages
  OpenCode incomplète ou en erreur). » (`:2376`) with no partial chart and the
  table stays intact. `renderAdminUsageSection` passes the series at `:2571`
  and inserts the figure after the table at `:2621`; error renders pass no
  `series` to `renderAdminPage` (e.g. the admin POST error render
  `:7686,7740,7760,7790,7804,7838`), so the chart helper returns no figure, and
  `renderAdminUsageSection` returns `''` when `usage` is absent (`:2569`).
  Aggregation (`buildUsageSeries`, `:839-905`) covers the 30 local calendar
  days **Europe/Paris including today**: `usageWindowDays` (`:776-783`),
  `usageDayKey` via `Intl.DateTimeFormat` with `timeZone: 'Europe/Paris'`
  (`:754-767`, same mechanism as `atelier-web.mjs:756-773`), `localDayStartMs`
  by binary search over the day key so DST is exact (`:787-800`). Per account
  (visible + hidden, `opencodeSessionId` deduplicated, gone session ignored,
  unmapped session ignored) and per day, the metric is the sum of the five
  counters of each **assistant** message with a non-empty `finish` and a
  `tokens` object (`parseOpencodeUsageMessage`, `:804-822`; in-progress
  assistant without tokens/finish ignored). Only `type`, `time.created` and
  the counters are kept; content, title, model and cost are dropped (the
  message payload still carries `content`, never stored, displayed or logged).
  Fetch (`fetchOpencodeUsageSeries`, `:3727-3857`): shares the session index
  cache, keeps mapped sessions present in the index with
  `time.updated >= startMs` (`:3736-3747`), requests
  `GET /api/session/<id>/message?order=desc&limit=200&type=assistant` then
  cursor pages without `order` (`:3788-3792`, `:3791-3792`; the API rejects
  `order` combined with `cursor`), stops on empty page, page under 200, oldest
  `time.created` before the window, or no next cursor (`:3822-3829`), with 8
  pages max per session (`:3771`), **200 pages total** (`:3775`,
  `USAGE_SERIES_MAX_PAGES` `:77`), and `usageSeriesTimeoutMs` default
  **12000 ms** (`:71`, option `:3144-3147`); the overall `/admin` usage budget
  `adminUsageTotalMs` default **16000 ms** (`:72`, option `:3148`,
  `handleAdminPage` `:7621`, `seriesBudget` `:7621`) gives the series only the
  time left after the table read. **Bounded concurrency (0.27.0, ADR-0095)**:
  sessions are read by a worker pool of `USAGE_SERIES_CONCURRENCY = 4` (`:74`)
  sessions in flight at most (`worker` `:3759-3844`, `workerCount`/`Promise.all`
  `:3845-3846`); the pages of one session stay sequential through the cursor
  (`:3788-3792`, `:3835-3836`). A global page slot is reserved before the
  request (`:3784-3786`) so the cap holds strictly under concurrency; the
  global deadline is checked before every request (`:3779-3783`) and each
  request timeout is `min(requestTimeoutMs, remaining)` (`:3797`). Once any
  read fails or the deadline passes, `aborted` (`:3770`, `:3772`, `:3776`,
  `:3781`, `:3832`, `:3840`) stops every worker from launching a new read.
  Any error, timeout, invalid payload (`:3806`), cursor loop (`:3831-3834`),
  page cap or exhausted budget makes the worker set `aborted = true` then
  return (`:3839-3841`, `:3771-3774`, `:3775-3778`, `:3779-3783`); once the
  in-flight reads settle inside `Promise.all`, the one
  `{available:false, series:null}` return (`:3847`) discards the partial
  collection — no partial chart, never cached; a complete success is cached
  separately for 60 s (`usageSeriesCache`, `:3192`, `:3729-3730`, `:3855`).
  Same admin-only `/admin` route; no new endpoint.
  Tests: `scripts/test-family-portal.mjs:16581-17940` (parsing, Paris day
  shift 23:30 UTC → next day, 30-day boundaries, visible+hidden+dedup+gone,
  incomplete assistant ignored, sum of 5 fields, SVG columns/segments/ratios/
  legend/escape/`<title>`/`<desc>`/empty state, HTTP pagination desc+cursor,
  cache/TTL, error/timeout/cursor loop degradation with table intact,
  admin-only, 17-account pattern combinations and Y-axis scales 1–3/large;
  `:17556-17940` for 0.27.0/ADR-0095: 85 sessions beyond the old 80-page cap
  with the series complete, fake OpenCode with an N-in-flight barrier proving
  the concurrency bound and the deadline, a delayed parallel session error
  returning `{available:false}` with no partial series and no cache, the 8-pages
  per-session cap and the 200-pages global cap each returning indisponible with
  at most 200 pages served and nothing cached).
- **Interactive usage chart and collapsible `/admin` sections (0.30.0,
  ADR-0098, amending ADR-0091)** — the server figure remains the no-JS
  fallback and now also embeds the series in a non-executed
  `<script type="application/json" id="admin-usage-chart-data">` block
  produced by `escapeJsonForScript` (`<`, `>`, `&`, U+2028/2029 replaced by
  `\uXXXX`; `opencode_vscode/family-portal.mjs:250-258,2531-2559`); each
  positive server segment keeps a 0.4 px height floor and stacks on the
  **rendered heights** (floor included): `h = roundChart(Math.max(0.4, value
  * ratio))`, `y = roundChart(baseY - cumulativePx - h)`,
  `cumulativePx = roundChart(cumulativePx + h)` (`:2449-2470`), the overlay
  reusing the same `y`/`h` (`:2465-2468`), so the segment above touches
  (never covers) the top of the one below and the pile bottom stays on
  `baseY`; without the floor the geometry is unchanged (100/25 fixtures).
  `renderAdminPage` loads `<script src="/static/app.js" defer></script>`
  (`:2712`) and wraps the three blocks in closed-by-default
  `<details class="admin-section">` with `<summary>` headings and badges:
  « Gestion des comptes » (account count, `:2683-2692`), « Usage par compte »
  (badge « 30 jours », `#admin-usage-title` kept for `aria-labelledby`,
  `:2573,2578,2616`), « Créer un compte membre » (`:2694-2711`); notices and
  the « Voir les sessions OpenCode » link stay above (`:2682`, styled as a
  discreet pill by `app.css:1922-1945`). `initAdminUsageChart`
  (`opencode_vscode/family-portal/app.js:2876-3724`, helpers/comment from
  `:2808`, called at `:5820`) exits when `#admin-usage-chart-data` is
  absent and rebuilds the SVG with
  `createElement`/`createElementNS`/`textContent` only (no `innerHTML`):
  accessible Barres (stacked, default) / Courbes (monotone cubic, no
  overshoot) buttons with `aria-pressed` (`:3046-3078,3281-3289,3326-3377`),
  clickable legend buttons per account (swatch, name, total, `aria-pressed`,
  greyed when hidden, `aria-live` announcement `:3111-3155,3147-3155,3298-3311`;
  names, total and tooltip wrap with `min-width: 0` / `overflow-wrap:
  anywhere` `app.css:1993-2008,2027-2039,2136-2155`, and
  `.admin-chart-legend li` is capped at 100 % `app.css:1761-1767`),
  automatic Y scale recomputed on each mode/selection change (bars: max daily
  sum of visible accounts; curves: max daily visible account; floor 4,
  5 strictly increasing integer ticks, compact format
  `formatCompactTokenCount` `:2833-2858,3379-3401`), « Aucun compte
  sélectionné. » inside the figure when all accounts are hidden
  (`:3437-3441`; the SVG is hidden with the `hidden` attribute,
  `setAttribute('hidden','')` at `:3438` / `removeAttribute('hidden')` at
  `:3443`, not `svg.hidden`), rounded-top bars with per-account vertical
  `<linearGradient>` stops mapped to `--chart-N` (`:3448-3471`,
  `app.css:2041-2048`), smooth lines with subtle points and an accent hover
  point (`app.js:3326-3377,3638-3658,3660-3681`); the curve never
  paints below the zero axis — the monotone slope bound is taken on the
  absolute value (`3 * Math.abs(run)`, `app.js:3351`, ADR-0106) and the line,
  its markers and the focus point carry a `clip-path`
  (`app.js:3490-3497,3653,3667,3679`) whose rect stops at `baseY` (216),
  trimming the 1.8 px round half-stroke and any marker bottom; hover day zones
  (`:3616-3627,3689-3702`) and HTML `.usage-chart-tooltip` (date, visible
  account values, total; `aria-hidden`, `textContent`;
  `:3081-3088,3172-3177,3179-3236,3238-3264,3379-3380`, CSS
  `app.css:2136-2155`), hatches beyond 8 accounts kept as `<pattern>`
  overlays in bars and mapped to distinct `stroke-dasharray` on curves
  (`USAGE_PATTERN_SHAPES`, `USAGE_LINE_DASHES`;
  `:2812-2822,3594-3612,3645-3656`; overlay `x/y/width/height` identical to
  its segment), updated `<title>`/`<desc>` (visible accounts, total,
  selection maximum; `:3415-3432`) and animations disabled under
  `prefers-reduced-motion` (JS class `usage-chart-reduced`
  `:2942-2948,3383-3384`; CSS `app.css:2162-2172,3356-3373`).
  `renderChart` starts with `hideTooltip()` (`app.js:3379-3380`) so a
  mode/legend change never keeps a stale tooltip; `placeTooltip`
  (`:3179-3236`) targets the real column (`x = left + dayIndex * column +
  column / 2`, `pct = x / width * 100`): in a real browser it anchors on
  the centred SVG's rects (`svg.getBoundingClientRect()` and
  `figure.getBoundingClientRect()`), `center = svgRect.left - figRect.left +
  (x / width) * svgRect.width`, clamp width `figRect.width`, falling back
  to `figure.clientWidth` then to `left: pct%` + `translateX(-pct%)`
  clamped 0..100; clamp `[tipW/2 + 4, figW - tipW/2 - 4]` with
  `translateX(-50%)`, or `left: 0; transform: none` when
  `tipW + 8 > figW` (CSS caps the box at 100 %). CSS defaults to
  `left: 50%; transform: translateX(-50%); min-width: 0; max-width:
  min(250px, 100%); overflow-wrap: anywhere` (`app.css:2136-2155`). The
  client bar floor also stacks on rendered heights
  (`segH = chartRound(Math.max(0.4, segValue * ratio))`,
  `segY = chartRound(baseY - cumulativePx - segH)`,
  `cumulativePx = chartRound(cumulativePx + segH)`, `app.js:3562-3570`),
  overlay on the same `itemSeg.y`/`itemSeg.h` (`:3594-3612`): bottom of
  the pile on `baseY` (216), bas du segment du dessus == haut du petit,
  aucun recouvrement. `.admin-section` / `main > .admin-section` carry
  `flex-shrink: 0` without `overflow: hidden` (`app.css:1810-1823`) so a
  tall open section is not compressed and focus/tooltip are not clipped;
  `.admin-section > summary:focus-visible` uses `outline-offset: -2px`
  (`app.css:1848-1850`). CSS adds card relief and animated chevrons for the
  sections (`app.css:1809-1920`) and chart controls (`app.css:1952-2172`),
  with 44 px mobile targets for the new buttons inside the preserved
  ADR-0092 block (`app.css:3267-3385`; buttons `:3373-3376`,
  `.admin-usage-svg { max-width: 100%; }` at `:3369-3371`, session link
  `:3382-3384`). Routes, OpenCode reads, budgets, caches and privacy are
  unchanged; no dependency, no persistent state. Tests:
  `scripts/test-family-portal.mjs:20330-20991` adds 4 tests (JSON escaping
  and structure, three closed `/admin` sections with `app.js` and JSON,
  CSS/JS without `innerHTML` plus flex/focus/wrap static checks, VM client
  bars/curves/legend/auto scale/tooltip anchoring position and hiding/empty
  state with SVG `hidden` attribute, stacking/occlusion and zero/huge
  values, patterns/reduced motion/guard); existing markup assertions were
  adapted and the full suite is green.
- **Mobile administration cards (0.24.0, ADR-0092)** — on
  `@media (max-width: 859px)` (`app.css:3267-3385`), both admin tables
  (`.admin-table` on Comptes `family-portal.mjs:2690-2694` and Usage
  `:2622-2626`, plus the chart data table `:2529-2532`) become stacked cards:
  `thead` kept in the DOM and visually hidden (`position: absolute; 1px;
  clip`, not `display: none`), each `tr` a bordered card, each `td`/`th` a
  block whose label comes from `data-label` (`content: attr(data-label)`),
  `td.actions` loses its 220 px min-width, `.action` forms stack full width,
  inputs/buttons/links are full width with `min-height: 44px`, and
  `.table-wrap` wrappers use `overflow-x: visible`. Every **body/foot** cell
  carries a `data-label` (Compte, Rôle, État, MFA, Discussions, Actions ;
  Compte, Sessions, Entrée, Sortie, Raisonnement, Cache lu, Cache écrit,
  Total, including the `tfoot` Total row); header cells keep `scope`/`role`
  only. Explicit ARIA roles preserve the table semantics when `display:block`
  replaces the native table layout: `<table role="table">` on the two admin
  tables and the chart data table (Comptes `<caption>` at `:2691`, Usage
  `<caption>` at `:2623`, chart `aria-label` at `:2529`), `role="rowgroup"`
  on `thead`/`tbody`/`tfoot` (`:2624-2626`, `:2692-2693`, `:2530-2531`),
  `role="row"` on every `tr`, `role="columnheader"` on `th scope="col"`,
  `role="rowheader"` on `th scope="row"` (Compte `:2596`,`:2609`, Date
  `:2526`), `role="cell"` on every `td` (`:2597-2603`, `:2610-2616`,
  `:2523,2526`); identical to the native desktop semantics. A global
  `.admin-section` / `main > .admin-section { flex-shrink: 0; }`
  (`app.css:1810-1823`) keeps each open admin section unshrunk in the flex
  column `main`; `main > .table-wrap { flex-shrink: 0; }` (`app.css:1691-1693`)
  stays for pages with a direct table wrapper of `main`.
  Desktop is unchanged (tables stay tables); measured Chromium 390×844 and
  1280×900 in ADR-0092. Tests:
  `scripts/test-family-portal.mjs:17105-17415` (data-label coverage, ARIA
  roles, thead preserved, CSS block rules, theme palette variables, chart
  responsiveness), and `:16581-17415` for the chart/mobile suite plus the
  17-account pattern and Y-axis scale tests.
- **Usage tests (0.23.0/0.24.0)**: `scripts/test-family-portal.mjs:14839-15198`
  (parsing, aggregation visible+hidden+gone+no-session, admin-only access, no
  content leak, OpenCode failure, 60 s cache/TTL, cursor pagination, admin POST
  error render without « indisponible » `:15095-15117`, short page with
  `cursor.next`, global budget cut and cursor loop bounded `:15119-15198`).
- `/admin/sessions` and `/admin/sessions/<compte>` — every account's discussion
  threads with stored titles (including manual renames) and activity, no rename
  control (`family-portal.mjs:2454-2517,6685-6723`).
- `/admin/sessions/<compte>/<fil>` — read-only view of that thread's OpenCode
  messages (up to 100), read directly from OpenCode with the bounded
  `historyTimeoutMs` timeout (no OpenCode session id rendered); `404` for an
  unknown account or thread. It renders the same escaped roles and bubbles as
  the conversation in a `.admin-thread-messages` container, displays the
  thread's created/activity dates as `<time datetime>` elements, and has no
  inert Copy button
  (`family-portal.mjs:2519-2552,2536-2550,6725-6785`,
  `opencode_vscode/family-portal/app.css:2182-2188`).
- `/admin/files` — files of all accounts (`family-portal.mjs:2023-2111,3956-4008`);
  its nav label is `Fichiers des comptes` and it passes `current: '/admin/files'`
  (`1852`). It now carries the same Type/Sort controls (`#admin-files-type`,
  `#admin-files-sort`, `:2065-2086`), the selection bar
  (`#admin-files-select-all`, `#admin-files-selected-count`,
  `#admin-files-delete-selected`, `#admin-files-action-status`,
  `:2087-2092`), `#admin-files-status`/`#admin-files-error` (`:2093-2094`),
  the account container `#admin-files` (`:2095-2097`), the confirmation modal
  `#admin-files-delete-dialog` (`:2098-2108`) and loads `/static/app.js`
  (`:2323`); each `section.card.admin-files-account` has `data-account`
  (`:1859-1861`) and each `li.file` has `data-account`, `data-name`,
  `data-size`, `data-modified`, a `.file-select` case and a `.file-delete`
  button (`:1843-1854`).
  `initAdminFiles` (`opencode_vscode/family-portal/app.js:2034-2806`) filters
  and sorts each account's `li` in place, toggles the per-account empty
  messages (`Aucun fichier.` / `Aucun fichier pour ce filtre.`), updates the
  global counter (`galleryStatusText`), supports a multi-account selection
  keyed by account+name, posts `{items:[{account,name}]}` to
  `/api/admin/files/delete` (`app.js:1654-1663`), removes deleted `li` from
  the DOM and recalculates; `401` redirects to `/login`, `403`/errors show in
  `#admin-files-error`; after an individual deletion focus moves to the next
  (or previous) `.file-name` of the same section, else
  `#admin-files-select-all` (`focusAdminAfterDelete`, `app.js:1606-1640`).
  The `/admin` page no longer repeats a « Voir les fichiers des comptes »
  link (`family-portal.mjs:2633-2717`; the remaining top-level
  link is « Voir les sessions OpenCode » at `:2686`); `/admin/sessions*` and
  status pages carry no `current` (`family-portal.mjs:2747,2776,2800`; `renderStatusPage`
  default `current = ''`, `family-portal.mjs:2820`).

**Admin recovery**: the `admin` account has its own TOTP and 10 backup codes;
use a backup code if the authenticator is lost. The password can be reset from
a logged-in admin session; if the admin password is lost *and* no session is
available, recovery is a restore of `/data/portal/` — changing
`portal_admin_password` in the app options does not rewrite an existing
`accounts.json` (`family-portal.mjs:3306-3330,8591,8618-8619,8627`).

## PWA

The portal serves `/manifest.webmanifest`, `/sw.js` and the icons without a
session; the service worker (`CACHE_NAME = 'atelier-static-v6'`) keeps the
network-first static assets (`app.css`, `theme.js`, `markdown.js`, `app.js`,
`pwa.js`) and cache-first icons and fonts, and caches no API response or page
(`opencode_vscode/family-portal/sw.js:7-24`,
`family-portal.mjs:149-164,6787-6828,6852-6859`). `theme.js`
is loaded in `<head>` before `app.css` without `defer`
(`family-portal.mjs:1641-1643`) and applies the stored `atelier-theme` /
`atelier-accent` / `atelier-style` choices before first paint: validation,
`data-theme` / `data-accent` / `data-style`, `colorScheme` and the initial
`meta[name="theme-color"]` (`theme.js:1-138`). `pwa.js` shares that core,
keeps the menu and `aria-pressed` controls, wires the design buttons, follows
system changes, restores focus to the menu `<summary>` on close, measures
`.bar` into `--bar-h` on every page and registers `/sw.js`
(`opencode_vscode/family-portal/pwa.js:6-209`). The layout keeps
the default `theme-color` `#2563eb` (`family-portal.mjs:1635-1636`)
and the manifest keeps `display: "standalone"`, `background_color: "#f4f4f1"`
and `theme_color: "#2563eb"`
(`opencode_vscode/family-portal/manifest.webmanifest`). Opening the portal in a
mobile browser allows installing it as "Atelier Famille".

## Network exposure

- OpenCode API: `127.0.0.1:4099` inside the container, never published
  (`opencode_vscode/run.sh:1033-1035`).
- Portal: `0.0.0.0:4097` in the container (`opencode_vscode/run.sh:1116-1118`,
  `family-portal.mjs:7324-7437`). The portal sets
  `secureCookies: true` (`family-portal.mjs:8627`): `fp_session` and `fp_csrf`
  are `Secure`, so **browser access is HTTPS only**; direct HTTP on port `4097`
  does not work (the browser drops the cookies and the login ends in a 403 CSRF
  failure). No HTTP LAN access is supported.
- Create the Cloudflare route yourself, e.g. `famille.orcel.org` →
  `http://<conteneur>:4100` (for instance
  `http://3b6e2a1f-opencode-vscode-famille:4100`; the container name is shown in
  the app screen). The `http://<conteneur>:4100` target is **internal** to the
  tunnel, not a browser URL; the browser always uses
  `https://famille.orcel.org`. The broker does not create that route and the app
  has no option to do so. Add rate limiting on the login paths as for the other
  apps.
- The page is public once routed (certificate transparency); the login, TOTP and
  lockouts are the barrier.

## Locations

| Path | Content | Exposed |
| --- | --- | --- |
| `/data/portal/accounts.json`, `sessions.json`, `auth.log` | Portal state (hashes, TOTP, sessions, account threads, auth journal), dir `700`, files `600` | no |
| `/data/atelier/<compte>/` | Account files (workspace of its OpenCode sessions) | no (portal gallery only) |
| `/data/home/.config/opencode/opencode.json` | Generated OpenCode config (`username: "opencode"`, agent `atelier`, rules) | no |
| `/data/home/.config/opencode/service.json` | OpenCode service config (loopback host, port 4096, password) | no |
| `/etc/atelier-create.sh`, `/etc/atelier-web.sh`, `/etc/atelier-files.sh` | Wrappers called by the agent | container |
| `/etc/atelier-create.mjs`, `/etc/atelier-web.mjs`, `/etc/atelier-files.mjs` | Node implementation of the wrappers | container |
| `/etc/family-portal.mjs`, `/etc/family-portal/` | Portal server and static/PWA assets | container |
| `/data/options.json` | App options (passwords in clear, as for the other apps) | no |

## Security and limits

- **No Home Assistant access**: no `/config`, no `/share`, no tunnel, no
  HA-MCP option or MCP server, and no HA tools in `atelier`.
- **Same agent for every account**: isolation is by directory under
  `/data/atelier` and by the portal, not by OS user; the agent runs as root in
  the container and its tool rules are guardrails, not a sandbox
  (`docs/adr/0048-family-profile.md`).
- **No content filter**: the gallery restricts extensions, not content; the web
  path filters domains via Cloudflare for Families DNS and SafeSearch, not page
  content (`docs/adr/0049-atelier-wrappers.md`,
  `docs/adr/0050-family-portal.md`).
- **One active turn per account**: parallel prompts would contest the single
  `.atelier-request.json` of the account directory; the portal serializes turns
  and returns `409` (`opencode_vscode/atelier-create.sh:44-48,382-464`,
  `family-portal.mjs:4383-4386,5039-5124,5951-5998`).
- **Secrets**: `opencode_password` and `portal_admin_password` live in the app
  options (`/data/options.json`); the portal reads them itself, they are never
  passed on a command line or logged (`opencode_vscode/run.sh:19-22,138`,
  `family-portal.mjs:7324-7437`). `auth.log` never contains a secret
  (`family-portal.mjs:3265-3285`). Rotate both if one may have leaked.
- **Backups**: HA backups include `/data`, hence `/data/portal` and
  `/data/atelier` (accounts, TOTP hashes, sessions, thread list, files).
- The three apps (`opencode_vscode`, `opencode_vscode_ro`,
  `opencode_vscode_famille`) share one image and one version; a code change
  applies to all three.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| App refuses to start | `opencode_password` or `portal_admin_password` missing or shorter than 16 characters (`opencode_vscode/run.sh:110-126`); or `atelier_agent_enabled` is `false` (`run.sh:9-12`). |
| Portal unreachable | Check the app log for `portail famille demarre sur :4097` (`opencode_vscode/run.sh:1117`); check the Cloudflare route targets the container on port `4097` over HTTPS (`https://famille.orcel.org`). |
| Login fails (403 CSRF) on `http://…:4097` | Expected: browser access is HTTPS only; the portal sets `secureCookies: true` (`family-portal.mjs:8627`), so use the HTTPS route. |
| Login locked | Wait for the `Retry-After` seconds; the lock is progressive per account and per socket (`family-portal.mjs:20-22,3137-3147,3513-3584`). |
| Member lost authenticator | Admin → `/admin` → "Réinitialiser MFA" for that account; the member enrols TOTP again (`family-portal.mjs:6542-6549`). |
| « Limite de 40 discussions atteinte » | Delete an old discussion from « Mes discussions » (individually or with the selection bar « Supprimer la sélection ») to create a new one; the cap is 40 threads per account (`family-portal.mjs:128,7171-7175,7187-7191`). |
| A message is refused with `409` | A turn is already running for this account (same or another thread); wait for it to end (`family-portal.mjs:5951-5998`). |
| Thread deletion or admin disable refused with `409` | A turn is active for that thread/account; retry after the turn ends (`family-portal.mjs:6280-6290,6566-6579`). In a batch, the busy thread is reported per entry in `errors` while the other valid threads are still hidden (`:6360-6425`). |
| Member cannot download a file | Only `.pptx`, `.png`, `.svg`, `.html`, `.jpg`, `.jpeg`, `.webp`, `.gif` regular files in its own `/data/atelier/<compte>` (up to 4 path segments, no hidden segment, no segment containing `..`, no symlink; listing capped at 500 files / 2000 entries) are listed; uploaded `.txt/.md/.csv` are for the agent, not the gallery (`family-portal.mjs:190-199,3706-3736,4055-4171`). |
| Agent cannot organise a file or folder | Check the `.atelier-files-request.json` path and wrapper stderr (`[atelier-files]`): paths are relative, 1–4 segments, no hidden segment, no segment containing `..`, no `upload-*` segment at any level (root included; every operation, `move` source/target and `batch` refused); `move` checks an existing destination before renaming (race window assumed without `RENAME_NOREPLACE`: the portal writes and deletes in this folder, but no concurrent writer can create a valid destination, `upload-*` names being refused as destination) and refuses an extension change, `delete` refuses folders/symlinks and `rmdir` a non-empty folder unless `recursive:true` (strict boolean, explicit user request, full preflight, no symlink/hidden/`upload-*` at any level, entry/depth caps, post-order deletion); a `jq` refusal leaves the request in place while an execution refusal consumes it (`opencode_vscode/atelier-files.sh:16-36,102-157`, `opencode_vscode/atelier-files.mjs:125-161,163-180,460-671`). |
| Attachment refused (`413`, `415`, `409`, `429`) | Check size (5 Mio max), extension and real content (PNG/JPEG/WEBP/GIF magic bytes or UTF-8 text, no SVG/HTML/PDF/Office/archive), account quota (100 `upload-*` files or 100 Mio) and whether another upload is already in flight for the same account (`family-portal.mjs:114-118,284-372,6042-6261`). |
| Upload times out | A body that stops arriving is closed after 15 s (`UPLOAD_BODY_TIMEOUT_MS`, `family-portal.mjs:118,2671-2743`); the account upload slot is released in `finally`. |
| Agent cannot create or search | Check its request JSON in the session directory and the wrapper error on stderr (`atelier-create.sh:360-396`, `atelier-web.sh:144-147`). |
| `preview` returns no PNG or a `409` page error | Read the `REPORT:` line and stderr: `.pptx`/`.odp` need `pages` 1–20, an output side is capped at 4096 px, and a too-long document only renders the first 20 pages with a warning (`atelier-create.mjs:2483-2621,2643,2758-2764`). |
| Web content missing | The filter refuses a blocked or non-public host (`atelier-web.mjs:347-354,379-425`); no bypass exists. |
