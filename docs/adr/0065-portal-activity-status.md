# ADR-0065 — Family portal: live activity status during a turn

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.3
- Supersedes: — · Superseded by: —

## Context

While an OpenCode turn runs, `/app` only showed the static status
« L'agent travaille encore… » and the generic typing line
« L'atelier travaille… » (`opencode_vscode/family-portal/app.js:1940-1947`,
`opencode_vscode/family-portal.mjs:1123,1138`). OpenCode 2.6.4 exposes the
current assistant message and its parts through
`GET /api/session/<id>/message?order=desc&limit=3`
(`{data:[...]}` or `{messages:[...]}`): a part `{type:"tool", name, state}`
carries `state.status` (`streaming`, `running`, `pending`, `completed`,
`error`) and `state.input`, alongside `reasoning` and `text` parts. The
portal is the only interface for the family; a readable label of what the
`atelier` agent is doing (creating a presentation, searching the web, reading
an attachment…) makes a long turn understandable without exposing raw shell
commands, paths or message content.

Two correctness traps matter: a new user message at the top of the history
must not reuse the previous assistant reply as the current status, and a
thread is marked `busy` before `POST /prompt` is accepted (including its
bounded `409` retries), during which the previous turn's parts must not be
shown as the new activity. The activity read also runs on every state poll,
so it must stay bounded, cached and deduplicated.

## Decision

### Pure extraction and mapping

`deriveActivityFromMessages` (`opencode_vscode/family-portal.mjs:791-840`) is
a pure, exported extractor over the newest messages (first 5 entries, newest
first). It accepts `{data}`, `{messages}` and a bare array
(`:792-798`), reads the role/type from `message.role ?? message.type ??
message.info?.role` (`:805`), accepts `content` or `parts` (`:810-815`), stops
on `{type:"idle"}` (`:804`), and returns `null` if a `user` message appears
before any assistant message (`:806-808`). It picks the first assistant
message with parts; the last `tool` part whose `state.status` is `streaming`,
`running` or `pending` is the active action (`:820-832`); otherwise the last
`reasoning` part yields « Analyse et rédaction… » and the last `text` part
« Rédaction de la réponse… » (`:833-838`).

`activityForToolPart` (`:748-789`) maps the active tool without ever
returning the raw command, path or content:

- `shell` with `/etc/atelier-create.sh` reads the last preceding
  `edit`/`write` part whose `path`/`filePath` ends with
  `.atelier-request.json` (`findPreviousRequestInput`, `:734-746`) and
  extracts JSON from `newString`/`content`: `pptx` → « Création de la
  présentation », `chart` → « Création du graphique », `image` → « Création
  de l'image », `html` → « Création de la page HTML », `preview` →
  « Génération de l'aperçu » (`CREATE_ACTIVITY_LABELS`, `:707-713`,
  `createActivityFromRequest`, `:715-722`); unknown or unparseable requests
  fall back to « Création du document… ».
- `shell` with `/etc/atelier-web.sh` reads `.atelier-web-request.json`:
  `search` → « Recherche sur le web », `fetch` → « Lecture d'une page web »,
  otherwise « Recherche sur le web… » (`webActivityFromRequest`, `:724-732`).
- An unexpected `shell` command or an empty streaming input yields
  « Préparation de l'action… ».
- `read` with a basename starting `upload-` → « Lecture d'une pièce jointe… »,
  otherwise « Lecture d'un fichier… »; `edit`/`write` on the request files →
  « Préparation de la création… » / « Préparation de la recherche… » (or the
  parsed type label), otherwise « Écriture d'un fichier… »; `glob` →
  « Recherche dans les fichiers… »; any other tool → « Traitement en cours… »
  (`:764-788`).

Optional details (request `title`, web `query`) pass through
`cleanActivityDetail` (`:644-653`): control/bidi characters removed,
whitespace collapsed and the detail truncated to 60 characters with `…`
(`ACTIVITY_DETAIL_MAX_CHARS`, `:43`). Labels are fixed strings; no raw
command, path or message content is returned. `threadStatePayload` and
`handleMeState` only expose `activity` while the thread is `busy` **and**
`state.promptAccepted === true` (`opencode_vscode/family-portal.mjs:4099-4106`,
`:4294-4300`).

### Server read, cache and prompt-acceptance flag

- **Prompt acceptance**: each thread state carries `promptAccepted: false`
  (`:2863-2874`), reset by `resetThreadRuntimeState` (`:2849-2858`).
  `startPromptInThread` records the previous value at `:3522` then sets it
  false at the start of a turn (`:3532`),
  `runPromptTask` sets it true only after `submitPromptToOpencode` returned
  (`:3425-3427`) and clears it in `finally` (`:3500-3502`); a local failure
  restores the previous value (`:3558`). A failed or pending `POST /prompt`
  therefore shows `activity: null`, never the previous assistant's status
  (`:4081-4106`, `:4291-4316`).
- **Endpoint read**: `fetchThreadActivity` (`:3003-3043`) performs one
  `GET /api/session/<id>/message?order=desc&limit=3` read and runs it through
  `deriveActivityFromMessages`. The timeout is the validated
  `activityTimeoutMs` option (default 2000 ms, `:1795-1798`) capped by the
  OpenCode request timeout (`:3016`); errors return `null`. A per-session
  cache uses the validated `activityCacheMs` option (default 2000 ms,
  `:1799-1802`, maps at `:1856-1857`); an in-flight promise is shared per
  session (`:3007-3008,3037-3042`), and a late response only writes the cache
  if its promise is still the registered one (`:3025-3034`), so a purged or
  replaced session is not repopulated. The cache/in-flight entry is deleted
  when the session mapping is cleared or deleted
  (`clearThreadSessionMapping`, `:2924-2935`; `deleteOpencodeSessionBestEffort`,
  `:2956-2966`).
- **Responses**: `GET /api/me/state` (`handleMeState`, `:4081-4122`),
  `GET /api/me/threads/<id>/state` (`handleMeThreadState`, `:4318-4330`) and
  `POST /api/me/threads/<id>/refresh` (`handleMeThreadRefresh`,
  `:4332-4350`) all return the same payload, including `activity` (string or
  `null`); refresh keeps the real activity when the thread is busy instead
  of regressing the label to `null`.
- **UI**: `#typing` is `aria-hidden="true"` and contains
  `<span id="typing-label">` (`opencode_vscode/family-portal.mjs:1138`), so
  `#status` (`role="status"`, `:1123`) is the single live announcement.
  `app.js` keeps `lastActivity` (`opencode_vscode/family-portal/app.js:1002`),
  updates it from `data.activity` in `renderState` (`:1940-1947`),
  sets `#typing-label` with `setText` (`updateTyping`, `:1626-1630`) and uses
  `activity || "L'agent travaille encore…"` for `#status` while busy; reset
  and no-thread views clear it (`:1714,1899`). Tests cover the mapping,
  `parts`/`info.role`, `{messages}`, user-first rejection, cache expiry,
  in-flight deduplication, real bounded timeouts on both state endpoints,
  `promptAccepted` and the UI labels (`scripts/test-family-portal.mjs:6974-7837`).

## Consequences

- A family member sees a plain-language action (« Création de la présentation
  : … », « Recherche sur le web : … », « Lecture d'une pièce jointe… ») while
  the agent works, without leaking shell commands, file paths or content.
- A new turn never displays the previous turn's activity before its own
  `POST /prompt` is accepted; the cache and in-flight sharing add at most one
  bounded OpenCode read per 2 s of polling and no extra read for concurrent
  requests or refresh while cached.
- Cost: one additional OpenCode `GET .../message?order=desc&limit=3` per fresh
  cache window during a busy turn, and a new `activity` field on the state
  payloads (additive, no state migration).

### Assumed limitations

- The extraction follows the OpenCode 2.6.4 message shapes (`role`/`type`/
  `info.role`, `content`/`parts`, `state.status`/`state.input`); a future
  OpenCode schema change falls back to generic labels or `null` rather than
  breaking the state endpoints.
- Labels are generic for unknown or unparseable requests and for tools other
  than the mapped atelier set; details are limited to a 60-character title or
  query.
- Tests are hermetic server/VM tests with a fake OpenCode server; no real
  browser or live OpenCode turn was exercised for the subtitle rendering.

## Rejected alternatives

- **Reuse the assistant message text** — would expose model output and raw
  commands; the mapping keeps only fixed labels and a sanitized short title.
- **Return `activity: null` on `POST .../refresh`** — made the client status
  regress to the generic fallback during a busy refresh; the refresh now uses
  the same gated read as the state routes.
- **Per-request uncached read** — would multiply OpenCode calls at the 1.2 s
  busy poll; the 2 s cache, in-flight sharing and session purge bound it.
- **Expose activity before `POST /prompt` succeeds** — showed the previous
  turn's activity during the acceptance window and 409 retries; the
  `promptAccepted` flag closes that window.

## Rollback

Restore `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css` and
`scripts/test-family-portal.mjs` to the previous version, remove the
`activity` field and `promptAccepted` state, then remove this record and its
line in `docs/adr/README.md`. No persisted-state migration is needed.
