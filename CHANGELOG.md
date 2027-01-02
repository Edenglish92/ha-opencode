# Changelog

## 0.37.0

- **Family portal: self-hosted Inter and JetBrains Mono fonts (ADR: 0108)**:
  item 22 of `PLAN-ADDON.md` §5, lot 1 (the thread rework lot 3 follows in the
  same 0.37.0 line). Inter 4.1
  (`inter-variable.woff2`, variable weight 100–900) and JetBrains Mono 2.304
  (`jetbrains-mono-regular.woff2` 400, `jetbrains-mono-bold.woff2` 700) are
  vendored in `opencode_vscode/family-portal/fonts/` with their OFL 1.1
  licences (`OFL-Inter.txt`, `OFL-JetBrainsMono.txt`) and served by the
  portal itself through `STATIC_FILES`
  (`opencode_vscode/family-portal.mjs:180-182`, `font/woff2`), so the CSP is
  unchanged (`font-src 'self' data:`, `script-src 'self'`) and nothing leaves
  the origin. `opencode_vscode/family-portal/app.css:5-6` puts the hosted
  families first and keeps the system stacks as fallbacks; three `@font-face`
  blocks with `font-display: swap` are appended at the end of the sheet
  (`app.css:3429-3456`) so no existing line reference moves. The service worker
  caches them cache-first (`opencode_vscode/family-portal/sw.js:15-23`) and its
  cache name goes `atelier-static-v5` → `atelier-static-v6` (`sw.js:7`), so
  installed PWAs drop the old cache. Tests
  (`scripts/test-family-portal.mjs`): the PWA test checks the three fonts
  served without session (200, `font/woff2`, `nosniff`, CSP unchanged, `wOF2`
  magic), the service worker `install` asset list and the `CACHE_NAME`
  assertions (`:7955`, `:10205`, `:22556`, v6); new section 44 (`:22513`) pins the CSS side, the OFL texts
  and a 404 for an unknown font. Docs:
  `opencode_vscode_famille/DOCS.md:886,2329-2334`,
  `opencode_vscode_famille/README.md:122`, `opencode_vscode/DOCS.md:111`.
  Line references into `family-portal.mjs` and `sw.js` were re-pointed (+3
  after `family-portal.mjs:179`, +3 after `sw.js:20`) in ADR-0104, ADR-0105,
  ADR-0106 and the family documentation.

- **Atelier documents: Inter and JetBrains Mono in HTML pages and PPTX
  (ADR: 0108, lot 2)**: `THEME_FONTS` now also allows `Inter` and
  `JetBrains Mono` (`opencode_vscode/atelier-create.mjs:48`, same list in the
  `jq` validator of `opencode_vscode/atelier-create.sh:116`); the ten
  sans-serif named themes take `font: 'Inter'`, `papier` and `sable` keep
  `Liberation Serif` (`:57-70`), and a custom theme without `font` defaults
  to `Inter` (`:1657`). `PAGE_CSP` and `DOC_CSP` go from `font-src 'none'`
  to `font-src data:` (`:106-107`), everything else unchanged (`script-src
  'none'`, no network). A sans-serif HTML fiche embeds the variable Inter
  (weight 100–900, the portal's `inter-variable.woff2`) as a base64
  `@font-face` (`atelier-create.mjs:2348,2361,2785-2806`): **+469 954 bytes
  (≈ +459 KiB) per page**. Inter is the **only** embedded face (guard `font !==
  'Inter'`): a serif theme or a custom theme naming JetBrains Mono, DejaVu Sans
  or Liberation Sans/Serif embeds nothing and falls back to the reader's stack
  — tested (section i of `scripts/test-atelier-create.sh`). PPTX slides already declare `fontFace: theme.font` — now `Inter`.
  The image installs Debian `fonts-inter` and `fonts-jetbrains-mono` and runs
  `fc-cache -f` at build (`opencode_vscode/Dockerfile:41-45`), so LibreOffice
  and Chromium render the same face (`.woff2` files are ignored by fontconfig).
  Skill `design-ui` (workspace): self-hosted fonts instead of system fonts,
  `font-src data:` in the quoted CSP, stale `atelier-create.mjs:79` fixed to
  `:107`, `templates/theme.css` and `references/themes.md` on Inter;
  `atelier-agent.json` prompt: allowed `font` list and direction bullet.
  Tests (`scripts/test-atelier-create.sh`, sections h and i): font per named
  theme, parity `Inter`/`JetBrains Mono`, `THEME_FONTS` and both CSPs, real
  generated HTML (`foret`: `font-src data:`, one `@font-face` `data:font/woff2`,
  > 400 kB; `papier`: no `@font-face`, `Liberation Serif`, < 20 kB) and PPTX
  (`typeface="Inter"` in the slide XML). Docs
  `opencode_vscode_famille/DOCS.md:1157-1160,1203-1209,1259-1270`; line
  references into `Dockerfile` were re-pointed (+2 after `:40`). No line
  reference into `atelier-create.mjs` moves (in-place edits, code appended at
  the end).

- **Family portal: thread visual base, stepped activity indicator, chips
  (ADR: 0109, lot 3 of item 22)**: the `classic` base is restyled by rules
  appended at the end of `app.css` (`:3458-3664,3666-3705,3707-3729,3731-3746`) — no existing line moves:
  radii 6/8/10/14 (`--radius-*`), shadows `--shadow-hairline` /
  `--shadow-raised` / `--shadow-overlay` in light and dark, one easing
  `--ease-standard: cubic-bezier(0.23, 1, 0.32, 1)`, durations 120/200/320 ms,
  keyframes `shimmer`, `fade-up`, `pop-in`, `caret-blink`. Bubbles go to
  14 px radius with a 6 px attached corner and a hairline, and assistant
  bubbles carry the 2 px `--accent` rule (signature; ≥ 3:1 on
  `--assistant-bubble` in light, dark, violet and amber). `#typing` becomes a
  card with three `.typing-step` bars — one current bar per phase (accent +
  `shimmer`), passed bars solid, future bars at `--border` —, a `data-phase` (sent | working |
  active | idle) driven by the real `busy`/`activity`/`awaitingReply` state
  and `#typing-elapsed` in seconds (`family-portal.mjs:1881`,
  `app.js:4700-4704,5819-5846`; one 1 s timer, cleared on hide, no fake
  progress). The draft cursor blinks softly (`caret-blink`) with a halo tail.
  Composer and `#typing` gutters now follow `.messages` padding at every
  width (`:3666-3705`), and the composer label « Joindre » stays on one row
  with its icon — icon only below 600 px by an appended `@media (max-width: 599px)`,
  restored from 600 px by the `@media (min-width: 600px)` already present since
  `origin/main` (`:3134-3143`), 44x44 target at every width —
  (`label { flex-direction: column }` also matched `.attach-label`;
  `:3707-3729`). The empty-state suggestions become chips (radius 14, hairline then raised,
  `pop-in` staggered, 40 px kept, still built with `textContent`), their hover/
  focus/active states lowered with `:where()` so the four style overlays keep
  winning **in those states**; `.empty-mark` stays classic-only (3d/glass/paper
  keep 16 px without shadow, `:3731-3746`). The
  `flat`/`3d`/`glass`/`paper` overlays keep winning by specificity, a second
  `prefers-reduced-motion` block neutralises the new animations (including
  `.typing-step`, `transition: none` and the cancelled hover lift). Tests
  (`scripts/test-family-portal.mjs`): activity test reworked with fake timers
  (idle → working → 3 s → active → sent → idle) and new section 45
  (`:22587`) on tokens, keyframes, base rules, overlays, reduced motion, AA
  contrasts, CSP and no `innerHTML`. Docs
  `opencode_vscode_famille/DOCS.md:787-789,808-812,846-847,854,869,910-912`.
  Capture fixture (outside the repo):
  `/share/opencode/captures/thread-redesign-0.37.0/`.

## 0.36.0

- **Family portal: « Arrêter » button to stop a running turn (ADR: 0104)**:
  new `POST /api/me/threads/<id>/stop` route (`opencode_vscode/family-portal.mjs`),
  `Origin` and CSRF first (`403`), then the thread owner only (`404` for
  another account's thread), `405` for any other method, idempotent (`200`
  `stopped:false` when nothing runs). The route marks the turn stopped,
  releases the account and aborts the turn signal — dropping the `/wait`
  long-poll and any in-flight `/prompt` — and puts the thread at rest
  (`recovering`, `lastError`, `promptAccepted` cleared) **before** the network
  call; it then relays the only interruption route of the OpenCode 2.7.0 server,
  `POST /api/session/<id>/interrupt` (no `abort` route; capped at 5 s, best
  effort), whose `interrupted` boolean is returned in the response. While that
  call is in flight the stopped thread refuses a new message with an explicit
  `409`, on both write routes (`POST /api/me/threads/<id>/messages` and the
  legacy `POST /api/me/messages`), through a per-thread lock bounded by the same
  5 s and released in a `finally`; the other threads of the account stay usable,
  and the settled turn's second interruption takes no lock, so a message sent
  after the stop response is accepted at once. Both endings of a
  stopped turn — abandoned long-poll and nominal path after a `/wait` 200 —
  share one settlement and never write `NO_REPLY_WARNING`; the rest state
  carries a `stoppedTurn` marker (in memory, lost on restart) so a forced
  refresh or a hydration of the stopped thread does not conclude « L'agent
  s'est arrêté sans répondre » either, until a new turn starts. Every write of
  that settlement is guarded by a monotone, per-thread turn identity
  (`state.turnSerial`, restored when a turn start fails), so a turn started — or
  even finished — on the same thread during the stop is neither reset nor
  overwritten, a turn on another thread does not cut the settlement short, and
  the second, idempotent
  `interrupt` is sent only while the stopped turn is still the current one. The
  composer shows `#stop-turn` (« Arrêter ») only while
  the thread is `busy`: 44 px target, AA danger tokens, no inline script, no
  `innerHTML`. Tests: `scripts/test-family-portal.mjs` section 42.

- **Family portal: discussion threads per account raised from 20 to 40
  (ADR: 0105)**: `MAX_THREADS_PER_ACCOUNT = 40`
  (`opencode_vscode/family-portal.mjs:128`), and every use follows the
  constant — the creation cap `POST /api/me/threads` with its message now
  reading « Limite de 40 discussions atteinte » (built from the constant, no
  literal 20 left), checked before and after the OpenCode session creation, and
  the batch bound of `POST /api/me/threads/delete` (1 to 40 ids). The cap still
  counts visible threads only: hiding a thread moves it to `hiddenThreads` and
  frees a slot; its OpenCode session is kept (ADR-0089). No pagination is
  added: the sidebar, the admin per-account view and the client render the
  whole list (40 entries at most), and no other cap bounds it. No data-format
  change. Tests: 40 creations then `409` on the 41st, batch of 40 accepted and a
  41-entry batch refused, hiding frees a slot.

- **Atelier admin: the usage curve never dips below the zero axis (ADR: 0106)**:
  in `/admin` curves mode the monotone spline clamped its tangents with a
  sign-blind bound (`3 * run`; `run` is `delta = (y1 - y0) / h`, so a **rising**
  token segment has a negative delta and the bound came out negative, forcing
  its tangent), which pushed the Bézier control points under the axis after a
  zero plateau and bent every ascending segment — the `Courbes` mode is now
  bounded on the absolute value (`3 * Math.abs(run)`,
  `opencode_vscode/family-portal/app.js:3351`), so the Fritsch–Carlson box
  holds and the curve stays between its endpoints. The line, its markers and
  the focus point also carry a `clip-path` (`app.js:3490-3497,3653,3667,3679`)
  whose rect stops at `baseY`, trimming the 0,9 px half of the 1,8 px round
  stroke and any marker bottom at the axis. No server-side change: the SVG
  fallback renders bars only, already sitting on `baseY`. Tests: a trap series
  0, 0, 5, 2, 0, 0, … in curves mode (every ordinate — endpoints and control
  points — `<= baseY`, clip present), markers and focus on a large scale
  (1000 / 1) with the painted bottom `<= baseY`, and the server fallback
  pinned. Line references into `app.js` were re-pointed to the real lines (the
  insertions shift by +8, +9, +10 or +11 depending on depth, plus item 19
  further down).

- **Memory commits: a successful commit consumes the message file
  (ADR: 0107)**: `opencode_vscode/memory-writer.sh` never touched the message
  file, so a message left in `/tmp/opencode/memory-commit-msg.md` by an earlier
  session passed every check and was committed for whatever the allowlist held
  (measured twice in `/share/opencode`: `c9fa737` with a 0.35.0 release title,
  `ee8c6ff` with another session's wave message, amended by hand). The wrapper
  now deletes the message file right after `COMMITTED=1`
  (`memory-writer.sh:622-667`, `rm -f` at `:663`, best effort: stderr warning,
  exit code untouched), never in `--dry-run` (`exit 0` at `:541`), never on
  failure (the checks `die` before the commit line, so a refused call replays
  with the same message — for the checks before the commit only: the SHA read
  `:669`, `check_no_partial_commit` `:671` and the report `:674-676` run after
  the deletion, ADR-0107 Known limits) and never when the path **given or
  resolved** falls inside the memory repository (`:633-667`: given path,
  resolved parent + name — a symbolic link placed in the repository and
  pointing outside is kept — and resolved target; a failed `realpath -m` keeps
  the file too, fail closed, `:645-646`). A second call with no fresh write
  fails on `fichier de message introuvable` (`:217`). The shipped orchestrator
  prompt (`opencode_vscode/config/orchestrator-agent.json`) gains a routing row
  and a step in « Écritures : trois temps »: `coder` writes the message in
  `/tmp/opencode/memory-commit-msg.md` and rewrites it before every call, the
  orchestrator only reads it back before calling `memory-writer`; the
  `memory-writer` prompt states the file is consumed. Tests
  (`scripts/test-memory-writer.sh:1475-1576`, `:1578-1786`): gone after a
  successful commit, second call refused, `--dry-run` and refusals before the
  commit (empty diff, non-PASS gate) keep it and the replay succeeds, a message
  inside the repository survives, as do a relative path, a path with `..`, a
  symbolic link in the repository pointing outside, a directory symlink outside
  the repository pointing inside it (message given outside, entry resolved
  inside: the entry comparison is the one that keeps it, the given path and the
  resolved target being outside), and a file `rm` cannot remove (`/dev/fd/3`,
  warning on stderr, exit 0); the fail-closed branch is pinned statically and the
  `case "$msg_keep"` is read (the `2)` arm warns and holds no `rm`, the only
  `rm -f` sits in the `*)` arm); the test rewrites the message before each
  invocation (`msg_file_ok`, `:237-240`). No line above `:621` moves
  (`check_message` `:215-230`, read `:519`, gate `:544-608`).

## 0.35.2

- Monthly refresh: base image pinned to the digest resolved at build, apt packages reinstalled, library pins refreshed, rebuilt. ADR: 0016, 0070.

## 0.35.1

- OpenCode: pinned default 2.6.7 → 2.7.0. ADR: 0014, 0018.

## 0.35.0

- **Main app: same image routing Workers AI → Muse Image 2 as the family
  atelier, no daily Muse spending cap (ADR: 0103)**:
  `opencode_vscode/atelier-image.mjs` applies in the main app mode
  (`/share/opencode/images`) the routing already delivered for the family
  atelier in 0.34.0: `quality: "best"` → Muse direct without consuming the
  Workers AI quota (`planRoute`, `:731-737`); otherwise Workers AI while the
  local daily quota remains (20/day total, account and global both 20), then
  fallback to Muse when the quota is reached or the provider answers HTTP 429
  only (`shouldFallbackToMuse`, `:727-729`; `main`, `:809-840`); no other
  Workers AI failure triggers Muse. The non-`best` quota fallback requires
  Workers AI configured, in the main app as in the family mode
  (`:825-831`). **No daily Muse cap in the main app** (explicit user decision
  of 2026-12-28): `museGlobalLimitForOutDir`/`museAccountLimitForOutDir`
  return `Infinity` for `/share/opencode/images` (`:225-231`), so
  `assertMuseQuotaAvailable` never refuses there (`:252-263`) while the Muse
  counters are still incremented for information (`:778-781`); family mode
  keeps 10/day per account and 40/day global. Muse key unchanged: active
  OpenCode API key read through `opencode auth export` (`/data/bin/opencode`),
  never printed, env or `argv`, no new option. `opencode_vscode/atelier-image.sh`
  comment updated (schema `quality` unchanged);
  `opencode_vscode/config/image-agent.json` (`description` line 2, `system`
  line 85) and `opencode_vscode/config/orchestrator-agent.json` (`system`
  line 58) route images through `/etc/atelier-image.sh` (Workers AI then Muse,
  `quality: "best"` on an explicit best-quality request, simple failure
  message without looping), keeping the security rules, permissions and
  `steps: 10`; `opencode_vscode/run.sh` seeded AGENTS.md line updated
  (`:962-963`). Tests: `scripts/test-atelier-image.sh` (main `best` → Muse,
  main quota reached → Muse, no daily Muse cap in main, family 10/40 kept,
  quota fallback configuration check), `scripts/test-image-agent.sh`,
  `scripts/check-writer-agents.sh`. Documentation: `opencode_vscode/DOCS.md`,
  `opencode_vscode_famille/DOCS.md`, `README.md`,
  `opencode_vscode/README.md`, ADR-0103 (main app delivered in 0.35.0).

## 0.34.0

- **Family atelier: image routing Workers AI then Muse Image 2, explicit
  best-quality to Muse, Muse caps 10/40/day (ADR: 0103)**:
  `opencode_vscode/atelier-image.sh` and `atelier-image.mjs` implement the
  routing in **family mode only** (`outDir` under `/data/atelier/<compte>`);
  the main app mode (`/share/opencode/images`) keeps Workers AI, 20/day and
  fail-closed, and refuses `quality: "best"` with a clear message
  (`atelier-image.mjs:722-734`). The request schema gains an optional
  `quality` field, sole admitted value `best`, mirrored strictly between `jq`
  (`atelier-image.sh:93-103`) and Node (`atelier-image.mjs:117-120`);
  unknown fields still refused, `prompt` 1–500 and `name` unchanged.
  Family routing (`planRoute`, `:722-734`; `main`, `:800-836`):
  `quality: "best"` → Muse direct without consuming the Workers AI quota;
  otherwise Workers AI while the local daily quota remains, and fallback to
  Muse when the local quota is reached or the provider answers HTTP 429
  (`shouldFallbackToMuse`, `:718-720`); any other Workers AI failure (network,
  HTTP 400, content refusal) fails with no Muse fallback. A non-`best` quota
  fallback requires Workers AI configured (the configuration check runs before
  Muse, `:816-822`), so with empty Cloudflare credentials only explicit
  `quality: "best"` requests reach Muse. If Muse is required
  and the key is missing or its cap reached, an explicit error is returned
  (existing `[atelier-image]` stderr prefix, non-zero exit).
  Muse call: `POST https://opencode.ai/inference/openai/v1/images/generations`
  with `Authorization: Bearer <key>` built in memory, body
  `{"model":"muse-image-2.0","prompt":…,"size":"1024x1024","output_format":"png"}`
  (`buildMuseRequest`, `:534-554`), 30 s timeout, response ≤ 4 MiB
  (`:556-616`); `data[0].b64_json` decoded, PNG signature and dimensions
  ≤ 4096 px verified (`:640-667`), written `<name>.png` with the same helper
  (exclusive `wx` creation, collision `-2`/`-3`, mode 644, delete on failure;
  the atomic write concerns only the quota file) (`:514-532,762-782`); no
  Chromium conversion for Muse. The Muse quota is incremented and persisted
  right after the 2xx status, **before any body parsing** (`onPaid` callback
  in `callMuse`/`generateMuse`, `:618-638,762-782`): even a 2xx with invalid
  JSON or without image keeps the quota counted; a rejected PNG or write
  failure keeps it counted and removes only the local file; a `writeQuota`
  failure propagates and no image is written. Key: active OpenCode API key from
  `opencode auth export` (`active === true`, `value.type === "key"`,
  `integrationID` `opencode` or `opencode-go`, regex `^[A-Za-z0-9._-]+$`),
  read with `spawnSync('/data/bin/opencode', ['auth', 'export'])` bounded
  timeout/maxBuffer, only `PATH`/`HOME` in env, only when Muse is needed,
  held in memory, never printed, env or `argv`; no new app option
  (`extractActiveOpencodeKey`/`readOpencodeKey`/`requireMuseKey`, `:669-716`).
  Muse quotas: daily UTC counters `museGlobal`/`museAccounts` in
  `/data/portal/image-quota.json` (atomic write mode 600, backward compatible
  with a file without Muse fields; `normalizeQuota` `:189-215`,
  `assertMuseQuotaAvailable` `:244-254`, `incrementMuseQuota` `:263-270`),
  **10/day per account and 40/day global**; explicit message at cap. The
  quota file read-modify-write is not locked (ADR-0079 limit: two concurrent
  accounts may lose an increment or slightly exceed the cap).
- **Atelier prompt: generated images by default for created illustrations,
  web images for real subjects (ADR: 0103; amends ADR-0085)**:
  `opencode_vscode/config/atelier-agent.json` (`description` line 2, `system`
  raw line 191) makes generated images the default answer for a created
  illustration or photo, keeps web images for real or existing subjects
  (place, person, object, work, news) and explicit requests, adds
  `quality: "best"` for an explicit best-quality request, keeps icons,
  schemas and charts SVG/`chart` (never a generated image, paid or free),
  keeps description-only, refusal of sexual/violent/dangerous content and the
  `read` re-read of the PNG, and requires warning the user clearly on a quota
  failure (e.g. « quota quotidien d'images haute qualité atteint : 10 par jour
  et par compte, réessayer demain ») without looping; `steps: 90` and the four
  literal shell allows unchanged. Gate `scripts/check-writer-agents.sh:1394-1421`
  updated accordingly.
  Tests: `scripts/test-atelier-image.sh` adds `quality` parity (accepted /
  refused, `:474-477`), the `quality` wrapper cases (`:290-292,302`), the
  main-mode `quality` schema parity (`:501-502`), ordering checks (`await
  onPaid()` compared before `JSON.parse` in `callMuse`; call → single
  `incrementMuseQuota` → `writeQuota` → `decodePngBase64` in `generateMuse`;
  Workers AI still writes before incrementing), and
  unit checks for Muse constants, quotas 10/40, legacy quota compatibility,
  routing (`best` → Muse, quota reached → Muse, non-quota error → no Muse,
  main mode unchanged and `best` refused), Muse request URL/headers/body,
  PNG signature/dimension checks, key parsing and `opencode auth export`
  spawn bounds (argv/env captured as `spawnSeen` without the fake secret),
  missing key fail-closed with targeted error messages checked not to echo
  the fake secret, and unit output limited to `unite-ok` (no HTTP call is
  made with the fake key) (`:583-739`). Documentation: `opencode_vscode_famille/DOCS.md`
  (options, prompt description, Image generation section) and
  `opencode_vscode/DOCS.md` (image agent and wrapper). ADR-0103 marks the
  family atelier applied from 0.34.0, keeps the main app on ADR-0079/0081
  until release 0.35 (same routing, explicit user decision: no daily Muse
  spending cap for the main app).

## 0.33.0

- **Atelier: named themes and visual direction in the agent prompt (ADR: 0101;
  amends ADR-0053, ADR-0099)**:
  `opencode_vscode/atelier-create.mjs` gains a `THEMES` table
  (`:49-71`) of twelve named palettes `name → { primary, accent, background,
  text, font }` — `foret`, `ocean`, `sable`, `nuit`, `futuriste`, `papier`,
  `nord`, `retro`, `aubergine`, `moka`, `solaire`, `ardoise`; six inspired by
  public palettes (Nord, Gruvbox light, Dracula, Catppuccin Mocha, Solarized
  dark, One Dark), six original — all verified for WCAG AA
  (text/background and primary/background ≥ 4.5:1, and the derived header ink
  `contrastText(primary)` ≥ 4.5:1; `solaire`'s primary is lightened to
  `#4ec3b9` for that last ratio). `theme` now accepts a **string** naming one
  of the twelve (`"theme": "foret"`) or the existing **object**
  (`primary`, `accent`, `background`, `text` as `#rrggbb`, `font` among
  `DejaVu Sans`, `Liberation Sans`, `Liberation Serif`), unchanged:
  `validateTheme` (`:198-214`) refuses an unknown name with
  `theme : theme inconnu: <nom>`, `themeOf` (`:1647-1659`) returns a copy of
  the named row. A local `--themes` mode (`:2744-2748`, documented in the
  header) prints the table as JSON on stdout without side effect; the wrapper
  still calls the four-argument mode only, so the agent cannot reach it. The
  wrapper's `jq` program mirrors the rules exactly
  (`opencode_vscode/atelier-create.sh:103-120`): the same twelve names or the
  same object, strict parity with Node `--validate`.
  `opencode_vscode/config/atelier-agent.json` (`system`, raw line 191) gains
  a « Direction visuelle » section (decoded prompt lines 94-105) placed before
  « Règles de design simples »: one line of direction first (audience, format,
  intention), a named theme preferred to invented hex colours, four colour roles
  only (background, text, primary, rare accent), one signature element held
  throughout (the template master carries the accent bar and footer rule), one
  theme per document, three looks to avoid (purple gradient with frosted glass,
  flat grey with no hierarchy, overloaded neon), no invented effects or sizes
  since the layout comes from the templates (`layout`), and the 8-axis grid
  (ADR-0099) as the verification after `preview`; the theme line of the schema
  section (decoded line 36) lists the twelve names and the `pptx` example
  (decoded line 52) uses `"theme":"foret"`. `steps: 90` and the `permissions`
  list are unchanged. Tests in `scripts/test-atelier-create.sh`: valid `pptx`
  and structured `html` requests with `theme` `foret` and `nuit`
  (`:390-409`), refusals of an unknown name and of a non-string/non-object
  theme (`:296-300`), Node parity on the same cases plus a valid object
  (`:642-655`), and a contrast test (`:722-803`) that runs
  `node atelier-create.mjs --themes` and computes the WCAG ratios and the
  `contrastText` rule for every theme, failing with the theme name. Gate:
  `scripts/check-writer-agents.sh:1489-1511` asserts `## Direction visuelle`
  before `## Règles de design simples`, the exact form `"theme": "foret"` and
  the twelve names. `opencode_vscode_famille/DOCS.md` documents the named
  themes with their table, the « Direction visuelle » section and the shifted
  line ranges.

## 0.32.0

- **Family portal: token type scale, 40 px base targets and `.file-meta`
  wrapping (ADR-0100; amends ADR-0064, ADR-0066)**:
  `opencode_vscode/family-portal/app.css` gains a five-step type scale in
  `:root` (ratio 1,25 on the 16 px base, `:32-37`): `--fs-meta: 0.8rem`
  (12.8 px), `--fs-body: 1rem`, `--fs-h3: 1.25rem`, `--fs-h2: 1.5625rem`,
  `--fs-h1: 1.953rem` (31.25 px). Every `font-size` declaration previously
  written as a literal (`0.72rem` to `1.4rem`, 20+ distinct values) now uses
  one of these tokens: metadata/timestamps/badges/tooltips/chart labels/
  `pre[data-lang]::before`/`.file-meta`/`.file-download`/`.folder-count`/
  `.selection-count`/`.msg-meta`/`.thread-meta`/`.status`/`.small`/`.muted`/
  `.viewer-position`/admin table `data-label` → `--fs-meta`; body, controls,
  fields, suggestions, `.thread-name`, `table`, `pre`, `code`, `.typing`,
  `.attach-*`, `.rename-form`, `.action button`, `.theme-options button`,
  `.threads-selection button`, `.admin-sessions-link` → `--fs-body`;
  `.markdown-body h3`/`.brand`/`.empty-state h3`/`.modal-panel h3`/folder and
  file icons → `--fs-h3`; `h2`/`.markdown-body h2`/`.admin-section-title` →
  `--fs-h2`; page `h1` and `.markdown-body h1` → `--fs-h1`. Explicit
  exceptions (ADR-0100): `.admin-usage-svg text` keeps `10px` (SVG chart
  geometry, commented, `:1739-1744`), `.viewer-glyph` uses
  `calc(var(--fs-h1) * 1.5)` (`:2669-2673`), `pre code` keeps `inherit`, and
  `html, body` keeps `16px` (`:225`). `text-wrap: balance` on `h1, h2, h3` and
  `.markdown-body h1/h2/h3` (`:279-287`), `text-wrap: pretty` on
  `.markdown-body p` and `.msg-bubble p` (`:1093-1097`). Base touch targets
  are raised to at least 40x40 px: `.theme-options button` (38 → 40),
  `.copy-btn`/`.code-copy` (32 → 40), `.attach-remove` (32 → 40),
  `.toast-close` (32x32 → 40x40), `button.usage-chart-mode` (36 → 40),
  `button.usage-chart-legend-item` (36 → 40), plus `min-height: 40px` on
  `.file-download`, `.attach-label`, `.folder-open`, `.folder-crumb`,
  `.action button`, `.threads-panel summary` and `button.linklike`
  (natural text width); the `.thread-select` checkbox itself stays native
  because `.thread-select-label` carries the 40x40 target (`:723-743`,
  commented); the 44 px mobile list (`@media (max-width: 859px)`,
  `:3184-3262`) is unchanged. `.file-meta` keeps `overflow-wrap: anywhere`
  in `--fs-meta` (`:2445-2449`) so a long
  MIME type breaks cleanly. The new static test `design-ui 0.32.0 (statique)`
  (`scripts/test-family-portal.mjs:20993-21154`) asserts the five tokens,
  the absence of literal `font-size` outside the documented exceptions, a
  base height ≥ 40 px for every listed control (width ≥ 40 px only for the
  square controls that declare it: `.toast-close`, `.thread-select-label`)
  and the `.file-meta` wrap; full suite **168 tests green**. Docs:
  `opencode_vscode_famille/DOCS.md` states the base ≥ 40 px rule (44 px under
  860 px), the `--fs-*` scale (ratio 1,25) and the exceptions
  (`:533-559`, `:818-828`, `:1646-1647`). ADR: 0100.

## 0.31.0

- **Atelier: 8-axis visual review grid in the agent prompt (ADR-0099; amends
  ADR-0078)**: `opencode_vscode/config/atelier-agent.json` gains a
  `## Grille de relecture visuelle (8 axes)` section in its `system` prompt
  (single JSON string, raw line 191; decoded prompt lines 102-112) placed
  before `## Génération d'images (si demandée)`, and quality-flow step 6
  « Relire » (decoded prompt line 30) now applies that grid instead of a
  loose list: `6. **Relire** (seulement si `preview` a tourné) : ouvre les
  PNG produits (chemins imprimés) et applique la grille des 8 axes
  ci-dessous ; note pour chaque axe PASS, FAIL ou s.o., et la correction
  localisée s'il y a FAIL.` The grid opens with the proof rule (« Un axe n'est
  jugé que sur une preuve vue dans le PNG : pas de défaut supposé, pas de
  correction de goût. ») and the eight axes: readability and contrast (body
  text ≥ 4,5:1, large text and UI elements ≥ 3:1), hierarchy (title then the
  single focal point), grid and alignment, overflows (no clipped text, no
  covered image or label, no horizontal scrollbar), states and focus
  (interactive HTML only; PPTX and document: not applicable — hover, visible
  keyboard focus, active, disabled, loading, empty, error, any touch target
  ≥ 40×40 px), motion (no animation under `prefers-reduced-motion`, never
  `transition: all`, 150–250 ms micro-interactions), consistency (same colour
  roles and type scale), export and print (stable margins, clean pagination);
  it closes with « Un FAIL = une correction localisée, puis une nouvelle
  demande et un nouvel aperçu ; recapture avant de déclarer PASS. » Nothing
  else changes: `steps: 90` (`.steps == 90` unchanged), no permission added
  (no `skill`, `subagent`, `playwright` or MCP allow; still only the four
  shell wrappers), templates of ADR-0078 untouched. Gate:
  `scripts/check-writer-agents.sh` asserts on the `atelier` `.system` the
  section `## Grille de relecture visuelle`, its application at step 6
  (`applique la grille des 8 axes ci-dessous`) and `40×40`
  (`:1483-1488`). Docs: `opencode_vscode_famille/DOCS.md` states the grid at
  the re-read step (`:892-898`), describes the new prompt section with its
  8 axes (`:921-935`) and updates the assertion line ranges
  (`:1483-1488`, `:1489-1509`, `:1510-1537`); `opencode_vscode/DOCS.md`
  updates the shifted assertion range to `scripts/check-writer-agents.sh:1510-1537`
  (`:736`, ADR-0097 paragraph).

## 0.30.0

- **Family portal: `/admin` interactive 30-day usage chart and collapsible
  sections (ADR-0098; amends ADR-0091)**: the page wraps its three blocks in
  closed-by-default `<details class="admin-section">` with accessible
  `<summary>` headings and badges — « Gestion des comptes » (account count),
  « Usage par compte » (30 jours, `#admin-usage-title` preserved),
  « Créer un compte membre » — while notices/errors and the « Voir les
  sessions OpenCode » link stay above
  (`opencode_vscode/family-portal.mjs:2566-2624,2679-2709`).
  `renderAdminUsageChart` keeps the server SVG as no-JS fallback (same
  `viewBox="0 0 380 250"`, `<title>/<desc>`, stacked segments, 5 ticks,
  `--chart-1..8`, hatch patterns, data table), adds a 0.4 px height floor
  and stacks on the **rendered heights** (floor included):
  `h = roundChart(Math.max(0.4, value * ratio))`,
  `y = roundChart(baseY - cumulativePx - h)`,
  `cumulativePx = roundChart(cumulativePx + h)` (`:2446-2467`), overlay
  reusing the same `y`/`h` (`:2462-2465`), so the segment above touches
  the top of the one below, the pile bottom stays on `baseY` and the 100/25
  geometry is unchanged without the floor. It also embeds the series in a
  non-executed `<script type="application/json"
  id="admin-usage-chart-data">` escaped by `escapeJsonForScript` (`<`,
  `>`, `&`, U+2028/2029 → `\uXXXX`; `:247-255,2528-2556`). `/admin` now
  loads `<script src="/static/app.js" defer></script>` (`:2709`); CSP
  unchanged. `initAdminUsageChart` (`opencode_vscode/family-portal/app.js:2876-3713`,
  helpers from `:2808`, called at `:5745`) exits when the block is absent
  and rebuilds the figure with `createElement`/`createElementNS`/
  `textContent` only (no `innerHTML`): accessible Barres (default,
  stacked) / Courbes (monotone cubic, no overshoot) buttons with
  `aria-pressed` (`:3046-3078,3281-3289,3326-3377`), clickable legend
  buttons per account (swatch + name + total, `aria-pressed`, greyed when
  hidden, `aria-live` announcement; `:3111-3155,3147-3155,3298-3311`),
  automatic Y scale recomputed on every mode/selection change (bars = max
  daily sum of visible accounts, curves = max daily visible account, floor 4,
  5 strictly increasing integer ticks, `formatCompactTokenCount`;
  `:2833-2858,3379-3401`), « Aucun compte sélectionné. » when all accounts
  are hidden with the SVG hidden through its `hidden` attribute
  (`setAttribute('hidden','')` / `removeAttribute('hidden')`,
  `:3437-3443`), rounded-top bars with per-account vertical
  `<linearGradient>` stops mapped to `--chart-N` (`:3448-3471`), smooth
  lines with subtle points and an accent hover point
  (`:3326-3377,3637-3649,3651-3663,3664-3677`), hover day zones
  (`:3608-3619,3678-3691`) and HTML `.usage-chart-tooltip` (date + visible
  accounts + total, `aria-hidden`, `textContent`;
  `:3081-3088,3172-3177,3179-3236,3238-3264,3379-3380`; `renderChart`
  starts with `hideTooltip()`; `placeTooltip` targets the real column
  centre `x = left + dayIndex * column + column / 2` and anchors on the
  centred SVG rects (`svg.getBoundingClientRect()` /
  `figure.getBoundingClientRect()`): `center = svgRect.left - figRect.left +
  (x / width) * svgRect.width`, clamp width `figRect.width`, fallback
  `figure.clientWidth` then `left: pct%` + `translateX(-pct%)` clamped
  0..100; clamp `[tipW/2 + 4, figW - tipW/2 - 4]` with `translateX(-50%)`,
  or `left: 0; transform: none` when `tipW + 8 > figW`),
  hatches beyond 8 accounts kept in bars (`<pattern>` + overlay) and mapped
  to distinct `stroke-dasharray` on curves (`USAGE_PATTERN_SHAPES`,
  `USAGE_LINE_DASHES`; `:2812-2822,3588-3606,3637-3648`; overlay
  `x/y/width/height` identical to its segment), updated
  `<title>/<desc>` (visible accounts, total, selection max;
  `:3415-3432`) and entry/hover animations disabled under
  `prefers-reduced-motion` (JS class `usage-chart-reduced`
  `:2942-2948,3383-3384`; CSS `app.css:2162-2172,3356-3373`). The client
  bar floor stacks on rendered heights too
  (`segH = chartRound(Math.max(0.4, segValue * ratio))`,
  `segY = chartRound(baseY - cumulativePx - segH)`,
  `cumulativePx = chartRound(cumulativePx + segH)`, `app.js:3548-3563`;
  overlay same `itemSeg.y`/`itemSeg.h` at `:3588-3606`): bottom of pile
  on `baseY` (216), no overlap between stacked segments. CSS adds card
  relief, animated chevron and chart controls
  (`opencode_vscode/family-portal/app.css:1809-2172`): `.admin-section`
  and `main > .admin-section` carry `flex-shrink: 0` without
  `overflow: hidden` (`:1810-1823`), summary keyboard focus uses
  `outline-offset: -2px` (`:1848-1850`), legend buttons/names/total wrap
  (`button.usage-chart-legend-item`: `min-width: 0; max-width: 100%`,
  `:1993-2008`; `.usage-chart-legend-name`: `min-width: 0; max-width: 100%;
  overflow-wrap: anywhere`, `:2027-2031`; total: `flex: 0 1 auto;
  min-width: 0; overflow-wrap: anywhere`, `:2033-2039`), tooltip wraps and is bounded
  (`min-width: 0; max-width: min(250px, 100%); overflow-wrap: anywhere`,
  `:2136-2155`; default `left: 50%; transform: translateX(-50%)`), and the
  preserved ADR-0092 block (`@media (max-width: 859px)`, `:3233-3354`)
  gives the new chart buttons `min-height: 44px` (`:3342-3345`), keeps
  `.admin-usage-svg { max-width: 100%; }` (`:3338-3340`) and the session
  link `:3351-3353`. No route, query, budget, cache or privacy change, no
  dependency, no persistent state. Tests:
  `scripts/test-family-portal.mjs:20330-20991` adds 4 tests (JSON
  escaping/inertness and hostile names, `/admin` three closed sections +
  `app.js` + JSON + CSS/JS without `innerHTML` and flex/focus/wrap checks,
  VM client bars/curves/legend/auto scale/tooltip anchoring on SVG rects,
  clamp and wide-box case/hiding/empty state with SVG `hidden` attribute,
  stacking/occlusion with aligned overlay and zero/huge values,
  patterns/reduced motion/guard); full suite green.

## 0.29.0

- **Family portal: confirmed recursive folder deletion in `Ma galerie` and
  `Fichiers des comptes` (ADR-0097)**: new routes
  `POST /api/me/folders/delete` (`{path}`) and
  `POST /api/admin/folders/delete` (`{account, path}`) reuse the file-deletion
  controls (`requireAuthApi`/admin guard, `MAX_API_BYTES`, Origin + CSRF,
  405 on other methods) and expose 401/403/400/404 statuses
  (`opencode_vscode/family-portal.mjs:111-112,3093-3099,3854-3864,4107-4361,5135-5205,7776-7783,7910-7917`).
  `isValidFolderPath` validates 1–4 segments without a final-extension
  requirement and refuses `upload-*`; `deleteAccountFolder` resolves the
  target by descriptor, runs a complete preflight before deleting anything
  (bounded `opendirSync`/`readSync`, one `lstat` per entry, descriptor reopen
  with `O_DIRECTORY|O_NOFOLLOW`, `fstat`/`readlink`, all descriptors closed in
  `finally`), refuses any symlink, unexpected file type, hidden or `upload-*`
  name at any level, more than `MAX_FOLDER_DELETE_ENTRIES = 2000` entries or
  more than `MAX_FOLDER_DELETE_DEPTH = 16` segments with nothing deleted
  (`Dossier refuse (…)`, `Dossier trop volumineux à supprimer.`,
  `Dossier trop profond à supprimer.`), then deletes post-order through
  `/proc/self/fd` and returns `{ok:true, deletedFiles, deletedFolders}`
  (target included in folders). `logAuth` adds `folder_delete` and
  `admin_folder_delete` (`result: ok|error`, no path or content). Both pages
  render a `.folder-delete` button with trash icon, `aria-label`/`title`
  `Supprimer le dossier <chemin>`, `data-path` (and `data-account` admin)
  (`family-portal.mjs:1930-1941`; client `opencode_vscode/family-portal/app.js:535-600`);
  `renderGallery` creates a single `.file-meta` per card (`app.js:793`),
  plus dedicated modals `#gallery-folder-delete-dialog` and
  `#admin-files-folder-delete-dialog`
  (`family-portal.mjs:2006-2016,2293-2303`) with `role="dialog"`,
  `aria-modal`, `aria-labelledby`/`aria-describedby`, `inert` background, Tab
  trap, Escape/backdrop/Cancel, initial focus on Cancel and focus restoration.
  `folderDeleteMessage`/`createFolderDeleteDialog` (`app.js:524-533,984-1105`)
  show the relative path, the recursive listed-file count when > 0 and
  « Le dossier et tout son contenu seront supprimés définitivement. ».
  Confirmation sends `POST` JSON with `X-CSRF-Token`/`Accept`; 401 redirects
  to `/login`, HTTP/network errors go to `#gallery-error` /
  `#admin-files-error`, success sets `Dossier supprimé.` in
  `#gallery-action-status` / `#admin-files-action-status`, reloads the
  gallery list in the current folder (or removes the account folder/files
  from the admin DOM, updates counters/empty states and selection) and moves
  focus to a neighbour folder, breadcrumb or select-all
  (`app.js:1572-1576,1698-1735,1895-1955,2217-2315,2616-2692`). CSS adds
  `.folder` inline layout (`opencode_vscode/family-portal/app.css:1890-1896`),
  `.folder-delete` with focus-visible outline and 44 px mobile targets
  (`:1923-1945,2815,2844`); no dependency, no external resource, CSP
  unchanged, no `innerHTML`, no persistent state.
- **Atelier: recursive `rmdir` with `recursive: true`, any-level `upload-*`
  segment refused (ADR-0097)**: `opencode_vscode/atelier-files.sh:16-36,79-99,123-129`
  and `opencode_vscode/atelier-files.mjs:73-74,102-123,125-161,495-671`
  accept an optional strict boolean `recursive` on `rmdir` (default `false`;
  unknown fields still refused; `--validate` parity) and both validators
  refuse **any `upload-*` segment at any level** for every operation
  (`mkdir`, `move` source/target, `delete`, `rmdir`, `batch`; root
  `upload-*.ext` attachments stay valid in the account but are never touched
  by the agent). `recursive:false` keeps the empty-folder-only behaviour;
  `recursive:true` runs the same complete preflight
  (`scanFolderTree :495-575`; bounded entry/depth caps 2000/16, symlink,
  special type, hidden or `upload-*` name at any level — nothing deleted on
  refusal) and deletes post-order (`deleteFolderTree :580-607`) through
  `/proc/self/fd`, with the existing batch `/proc/self/fd` anti-leak check
  covering recursive operations. The description and « Ranger, déplacer,
  supprimer » prompt of `opencode_vscode/config/atelier-agent.json` document
  the schema, examples, the all-level `upload-*` rule and warning
  (“suppression définitive de tout le contenu ; uniquement sur demande
  explicite de l'utilisateur ; jamais `upload-*` ni fichiers cachés”);
  `steps: 90` and the four-wrapper shell allowlist are unchanged;
  `scripts/check-writer-agents.sh:1504-1531` asserts the new substrings
  (four shell allows at `:1534-1535`).
- `scripts/test-atelier-files.sh` adds jq refusals and parity for `recursive`
  and intermediate `upload-*` segments, real nested deletion, preflight
  refusals (symlink/upload-*/hidden/parent `upload-*`, no partial deletion),
  depth and 2001-entry caps and recursive batches
  (`:193-196,223-232,254-255,332-353,533-611,695-740`).
  `scripts/test-family-portal.mjs` adds six tests for member/admin routes,
  protections and logs, caps, markup/CSS/JS, gallery VM (including a single
  `.file-meta` per card) and admin VM (`:19319-20188`); **163 tests green**.
- `opencode_vscode/DOCS.md`, `opencode_vscode_famille/DOCS.md` and
  `opencode_vscode_famille/README.md` document folder deletion and recursive
  `rmdir`; ADR-0097 added to `docs/adr/README.md`.
- App version bumped to 0.29.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0097.
## 0.28.0

- **Family portal: navigable folders in Ma galerie and Fichiers des comptes
  (ADR-0096)**: `listAccountFiles` now returns `{files, folders}`
  (`opencode_vscode/family-portal.mjs:4147-4256`): `files` stays the sorted
  relative file list; `folders` lists sorted real folder paths of 1–4 valid
  segments, including empty folders, skipping hidden names, invalid segments
  and symlinks, listing a 4-segment folder without traversing it and ignoring
  deeper folders; new cap `MAX_LISTED_FOLDERS = 200` (`:107`, option
  `maxListedFolders` at `:3058`) stops the walk like the existing file/entry
  caps, with the same descriptor-based `opendirSync`/`readSync` enumeration and
  `finally` closes. `GET /api/me/files` and `GET /api/admin/files/<compte>`
  expose `folders` (`:4532-4542`, `:4609-4632`); `renderFilesPage` receives
  files/folders and renders the breadcrumb nav, `ul#gallery-folders.folders`
  and root `li.folder` entries (`:1940-2019`); `renderAdminFilesPage`
  receives per-account files/folders and renders a breadcrumb nav and
  `ul.folders[data-account]` with `li.folder[data-account][data-path]` entries
  (`:2181-2276`), everything escaped with `escapeHtml`; nested admin
  `li.file` rows render `hidden` initially so the server markup matches the
  root view, and folder counters show only `N fichier(s)` (no misleading
  “Dossier vide” since only listed files are counted). Client helpers
  (`opencode_vscode/family-portal/app.js:467-627`) build folder buttons
  (`button.folder-open`, `aria-label="Ouvrir le dossier …"`, recursive
  counters, `0 fichier`) and breadcrumbs with
  `createElement`/`textContent` and click/Enter/Space. Ma galerie
  (`initGallery`, `:1112-1771`) loads files+folders, keeps `currentPath` in
  memory (reset to root on reload or if the folder vanished), shows current
  sub-folders above current files, applies Type/Sort to the current view
  while folders stay visible, limits select-all to current visible files,
  clears selection on folder/Type/Sort change, shows `Aucun fichier listé dans ce dossier.`
  for an empty view, bounds the viewer to current visible files, keeps full
  relative paths for ZIP/delete and segment-encoded URLs, and reloads while
  staying in the current folder after deletion. Fichiers des comptes
  (`initAdminFiles`, `:1773-2337`) keeps an independent current path per
  account, own breadcrumb per account, global Type/Sort on each current view,
  multi-account selection on visible files, select-all across current views,
  and clears only the navigating account's selection on folder change (a
  Type/Sort change clears the whole selection as before ADR-0069); empty
  states are adapted to the current view. CSS adds `.folders`, `.folder`,
  `.folder-open` (focus-visible), `.folder-count`, breadcrumb styles
  (`opencode_vscode/family-portal/app.css:1879-1994`) and 44 px mobile
  targets (`:2780-2827`); no dependency, no external resource, CSP unchanged,
  no `innerHTML`, no persistent state. Tests
  (`scripts/test-family-portal.mjs:18603-19269`) cover server folder listing
  (empty/nested/depth 4/hidden/symlink/cap, API and pages escaped), gallery
  VM (counters, click/keyboard, breadcrumb, empty folder, current-view
  filters/sort, select-all, clearing, ZIP/delete, bounded viewer, return to
  root, hostile-name escaping) and admin VM (independent accounts, filters,
  multi-account selection, Type/Sort clearing all selection, empty states,
  escaping); server markup checks nested admin files `hidden`, the exact
  capped folder set and the non-misleading listed-only labels.
- **Atelier: `batch` file operations and 90-step budget (ADR-0096)**:
  `/etc/atelier-files.sh` and `opencode_vscode/atelier-files.mjs` accept
  `{"type":"batch","ops":[…]}` with 1 to 50 simple `mkdir`/`move`/`delete`/
  `rmdir` operations, no nested `batch`, unknown fields refused
  (`atelier-files.sh:16-36,94-145,191-198`;
  `atelier-files.mjs:57-59,118-158`). Path validation uses strict `\A…\z`
  anchors in `jq` so a segment ending in a newline is refused like Node and a
  `jq` refusal leaves the request in place (`atelier-files.sh:86,182-185`;
  consumption of the validated request by `mv` at `:212`). The whole
  request is validated by `jq`
  before any movement/execution (one invalid op refuses the request and leaves
  it in place), revalidated by Node (including `--validate` parity), then
  operations run sequentially with the existing per-operation descriptor
  containment and `finally` closes; every operation is attempted even after
  an execution error, and a batch snapshots `/proc/self/fd` before, after
  each operation and at the end, failing explicitly on any descriptor growth
  (`atelier-files.mjs:237-243,520-563`). Output for a batch is one
  line per operation (`OK <n> <absolute path>` or `ERR <n> <message>`), then
  `BATCH: <ok> ok, <erreurs> erreur(s)`, exit code 0 only if all succeed
  (wrapper reports failure on stderr without hiding stdout); simple
  operations keep their single path line. Agent prompt updated with the
  schema, example, output reading and advice to group up to 50 operations
  (e.g. all `mkdir` then all `move`) in
  `opencode_vscode/config/atelier-agent.json:191`; `steps` raised from 45 to
  90 (`:4`, amended ADR-0058), `DEFAULT_TASK_TIMEOUT_MS` raised to 900000 ms
  (`family-portal.mjs:36`) and client `AWAITING_MAX_MS` to 960000
  (`app.js:2426`) so a 90-step turn is not cut at 10 min;
  `scripts/check-writer-agents.sh:1386-1387,1504-1531` asserts `steps == 90`
  and the batch prompt substrings. `scripts/test-atelier-files.sh` adds batch
  `jq` refusals/no execution, newline-segment parity, real ordered batch
  (with the internal `/proc/self/fd` check exercised), partial batch
  (continues after errors, exit 1), symlink/traversal confinement and keeps
  simple operations unchanged.
- `opencode_vscode/DOCS.md` and `opencode_vscode_famille/DOCS.md` document
  navigable folders, `batch`, `steps: 90` and the raised turn timeout; ADR-0096
  added to `docs/adr/README.md`.
- App version bumped to 0.28.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0096.
## 0.27.0

- **Atelier admin: bounded parallel usage series and raised budget (ADR-0095,
  amending ADR-0091)**: the 30-day chart of `/admin` showed only « Évolution
  indisponible (lecture des messages OpenCode incomplète ou en erreur). »
  (`opencode_vscode/family-portal.mjs:2334`). `fetchOpencodeUsageSeries`
  (`:3625-3755`) walked the mapped sessions **sequentially** under a 6 s
  series budget (`min(6000 ms, 8000 ms − table read)`, the budget options
  never being passed by `main()` `:7852-7861`), with an 80-page global cap that
  a family above 81 sessions reached even when every session answered a short
  page. Fix: the sessions are now read through a **bounded worker pool** of
  `USAGE_SERIES_CONCURRENCY = 4` sessions in flight at most (`:74`, exported;
  `worker` `:3657-3742`, `workerCount`/`Promise.all` `:3743-3744`), one
  session per worker, the pages of a session staying sequential through the
  cursor (`:3689-3690`, `:3733-3734`). Bounds kept strict under concurrency: a
  global page slot is reserved before the request (`globalPages += 1`,
  `:3682-3685`); the global deadline is checked before every request
  (`:3677-3681`) with per-request timeout `min(requestTimeoutMs, remaining)`
  (`:3695`); an `aborted` flag (`:3651-3652`) set by any error (`:3737-3740`),
  page cap (`:3669-3676`), exhausted deadline (`:3678-3680`) or cursor loop
  (`:3729-3732`) stops every worker from launching a new read (`:3658`,
  `:3668`) while in-flight requests settle inside `Promise.all`; any
  incomplete read still returns `{available:false, series:null}` with no
  partial series and nothing cached (`:3745`, cache `:3090`, `:3626-3629`,
  `:3753`). Semantics unchanged: stop on empty page, page under 200, oldest
  `time.created` before the window or absent `cursor.next`
  (`:3720-3728`), repeated cursor aborts, 8 pages per session (`:3669`),
  200 messages per page, `type=assistant`, `order=desc` then cursor without
  `order`, only `type`/`time.created`/five counters kept (`:3705-3715`), SVG
  rendering `:2329-2484`, 60 s success-only cache, admin-only `/admin` route.
  **Raised defaults** (the only value changes):
  `USAGE_SERIES_MAX_PAGES` **80 → 200** (`:77`),
  `DEFAULT_USAGE_SERIES_TIMEOUT_MS` **6000 → 12000** (`:71`),
  `DEFAULT_ADMIN_USAGE_TOTAL_MS` **8000 → 16000** (`:72`); `usageTimeoutMs`
  (4000 ms, `:59`), `USAGE_SERIES_MESSAGE_LIMIT` (200, `:75`),
  `USAGE_SERIES_MAX_PAGES_PER_SESSION` (8, `:76`) unchanged. Worst case `/admin`
  cold load ~16 s (table + series, series capped at 12 s) and up to 4
  concurrent message payloads on OpenCode instead of 1; ADR-0095 gives the
  bound calculation (`48 pages / 4 × ≈0.5 s ≈ 6 s` for 40 sessions from the
  ADR-0091 latencies) and the rollback. Tests
  `scripts/test-family-portal.mjs`: 0.24.0 default assertions updated to
  12000/16000 (`:16539-16540`); new 0.27.0 block `:17327-17846` — constants
  (`:17494-17499`), 85 mapped sessions (beyond the old 80-page cap) read in
  full with legend and totals (`:17501-17547`), fake OpenCode with a
  deterministic N-in-flight barrier (safety timeout armed at the first message
  request only) proving `maxInFlight === USAGE_SERIES_CONCURRENCY` and real
  parallelism, then a 250 ms series budget on 40 sessions × 100 ms pages
  yielding « indisponible » with lower bounds (`total >=
  USAGE_SERIES_CONCURRENCY`, `maxInFlight === USAGE_SERIES_CONCURRENCY`, no
  request started more than 250 ms + margin after the first message request)
  and bounded elapsed time (`:17549-17647`), parallel session error (a delayed
  HTTP 500 on a non-first session while other reads are in flight; no request
  left in flight when the page returns) returning `{available:false}` with no
  partial SVG, no new session launched and no cache (next load retries,
  `:17649-17726`), the 8-pages per-session cap exceeded returning indisponible
  after exactly 8 pages and no cache (`:17728-17793`), and the 200-pages global
  cap exceeded (201 sessions, exactly 200 pages served) returning indisponible
  with no cache (`:17795-17846`); 153 tests green (`node
  scripts/test-family-portal.mjs` and `node --check
  opencode_vscode/family-portal.mjs`).
- `opencode_vscode_famille/DOCS.md` documents the bounded concurrency, the
  raised caps and the new tests; ADR-0095 added to `docs/adr/README.md`.
  `opencode_vscode/DOCS.md` did not repeat the series section.
- App version bumped to 0.27.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0095.

## 0.26.0

- **Atelier: organisation of files and folders inside the account directory
  (ADR-0094, amending ADR-0049 and ADR-0093)**: new wrapper
  `/etc/atelier-files.sh` (no argument, cwd a direct real
  `/data/atelier/<compte>` sub-directory, request
  `./.atelier-files-request.json` regular non-symlink ≤ 65 536 bytes, `jq`
  validation before Node, `jq` refusal left in place, validated request moved
  and consumed before Node, a Node execution refusal also consuming it
  (`opencode_vscode/atelier-files.sh:10-14,203-217`), `[atelier-files]` errors
  on stderr, `umask 077`, fixed `PATH`,
  purged environment, `HOME=/data/home`; `opencode_vscode/atelier-files.sh:1-220`)
  with Node implementation `opencode_vscode/atelier-files.mjs:1-598`. Four
  single-operation schemas (unknown fields refused, one operation per
  request): `mkdir` (creates parents, fails if the final target exists as file,
  folder or symlink), `move` (regular file or real folder, destination parent
  must exist, destination checked by `lstat` then `renameSync` (race window
  assumed without `RENAME_NOREPLACE`: the portal does write and delete in this
  folder (`upload-*` attachments, deletions), but no concurrent writer can
  create a valid destination, `upload-*` names being refused as destination),
  extension preserved case-insensitively, folder not
  into itself/descendant, source = destination refused), `delete` (one regular
  file, never folder/symlink/hidden/`upload-*`), `rmdir` (one empty folder,
  never recursive, never the account root/symlink/hidden/`upload-*`). Paths:
  relative, 1–4 segments, each `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, ≤ 240
  chars, no hidden segment, no segment containing `..`, no final `upload-*`;
  validated by `jq` (`atelier-files.sh:71-90`) and re-validated by Node
  (`atelier-files.mjs:93-116`). Containment: session root opened with
  `O_DIRECTORY|O_NOFOLLOW` and verified through `/proc/self/fd`
  (`atelier-files.mjs:253-267`), each intermediate folder opened by descriptor
  (`:274-324`), final operations on `/proc/self/fd/<parentfd>/<base>`
  (`:349-509`), every descriptor closed in `finally`; symlinks at intermediate
  or final components are refused (`:274-509`). stdout prints one absolute
  path; `--validate` parity mode (`:565-585`). `atelier` agent
  (`opencode_vscode/config/atelier-agent.json:2,187,191`): one new literal
  shell allow `/etc/atelier-files.sh` (four total, no wildcard, `steps` stays
  45), description updated and new prompt section « Ranger, déplacer,
  supprimer » (protocol identical to the other wrappers, exact schemas and
  examples, 4-segment/240-char/naming rules (no segment containing `..`),
  destination parent created with `mkdir`, destination checked by `lstat`
  before `renameSync` (window assumed without `RENAME_NOREPLACE`: the portal
  writes and deletes in this folder, but no concurrent writer can create a
  valid destination, `upload-*` names being refused as destination),
  preserved extension, no `upload-*`/hidden names, no recursive deletion,
  move/delete
  only on explicit request or to fix files created in the same exchange,
  `jq` refusal left in place and a Node execution refusal consuming the
  request, announce deletions, `glob`/`read` first, finish with relative
  paths). `Dockerfile` copies both files into `/etc`
  (`opencode_vscode/Dockerfile:174-175`), checks the `.mjs` with
  `node --check` (`:181`) and makes the `.sh` executable (`:190`); new test
  `scripts/test-atelier-files.sh` (fake-node wrapper cases, `jq`↔Node parity
  and real Node operations/confinement) runs in Lint
  (`.github/workflows/lint.yml:159-162`).
- **Family portal: nested files listed and served on relative paths (amends
  ADR-0093)**: `isValidPathSegment`/`isValidFilePath` (1–4 segments, each
  segment following the existing name rules, allowed final extension, 240
  chars max; `opencode_vscode/family-portal.mjs:100-101,3784-3811`) without
  changing `isValidFileName` for flat uploads. `openAccountParentDir` walks
  intermediate folders by descriptor (`O_DIRECTORY|O_NOFOLLOW`, `fstat`,
  `readlink`; `:3914-3966`), `openAccountFile` opens the final component with
  `O_NOFOLLOW` (`:3968-4003`), `deleteAccountFile` uses `lstat`+`unlink` on
  `/proc/self/fd/<parent>/<base>` (`:4011-4042`); `listAccountFiles` recurses
  up to 4 segments, skips symlinks, hidden/invalid names and disallowed
  extensions, opens each directory by descriptor and enumerates it in bounded
  fashion with `opendirSync` + a `readSync` loop entry by entry (no
  `readdirSync` materialising the folder, `Dir` closed in `finally`), inspects
  each entry by a single `lstat` through `/proc/self/fd/<dirfd>/<name>` (no
  `openAccountFile` per file) and returns sorted `{name, size, modified, type}`
  relative names, capped at `MAX_LISTED_FILES = 500` collected files and
  `MAX_LIST_ENTRIES_VISITED = 2000` visited entries with immediate stop before
  reading another entry (files beyond a cap stay on disk, served by relative
  path; `:100-107,3057-3062,4159-4244`). Member and admin delete routes are POST-only: `GET
  /api/admin/files/delete` falls back to `/api/admin/files*` (account named
  `delete` or 404), other methods 405 (`:7373-7392`), and
  `/api/me/files/delete` has no file-name collision (`:7498-7505,
  7516-7523`). Routes:
  `decodeFilePath` splits before decoding, decodes each segment and rejects
  decoded `/`, `\` and NUL (`:4555-4570`); `GET /api/me/files/<chemin>` uses
  it (`:4572-4590`); `GET /api/admin/files/<compte>[/<chemin>]` splits the
  account before decoding (`:4609-4649`). Deletion batches and selection ZIPs
  accept relative paths (`validateDeleteNames` `:4653-4675`,
  `validateAdminDeleteItems` `:4701-4737`, member/admin ZIP handlers
  `:4815-4849`, entries `<chemin>` and `<compte>/<chemin>`); existing
  `/api/me/files/download` and admin `POST /api/admin/files/download` remain
  routed first (`:7377-7380`, `:7507-7514`). Markup and client encode each
  path segment (`encodeFilePath` `:2092-2097`, admin link `:2188`;
  `opencode_vscode/family-portal/app.js:696-704,711,1339`), `data-name` and
  displayed names keep the escaped relative path; filters, sorting, counters,
  dialogs, deletion, ZIP and viewer unchanged on relative names, no
  `innerHTML`, CSP unchanged. `markdown.js` is untouched: inline Markdown
  images stay limited to root `/api/me/files/<nom>` (documented in the agent
  prompt). Tests `scripts/test-family-portal.mjs`: recursive listing and
  hidden/symlink/depth/`..` refusals, nested member/admin download and encoded
  URLs, nested selection ZIPs, nested deletion and refusals, admin markup
  hrefs/data-name, POST-only admin delete route fallback, lowered listing caps
  with member/admin fd-leak checks and `opendirSync`/`readSync` counting proving
  stop mid-enumeration, gallery VM (cards, viewer, selection, ZIP, deletion)
  and admin VM (selection, ZIP, deletion); 147 tests green.
- `opencode_vscode/DOCS.md` and `opencode_vscode_famille/DOCS.md` document
  the wrapper, folder organisation and the gallery on relative paths; ADR-0094
  added to `docs/adr/README.md`.
- App version bumped to 0.26.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0094.

## 0.25.0

- **Family portal: download the selected files as a ZIP archive (ADR-0093,
  amending ADR-0069)**: `Ma galerie` (`/app/files`) and `Fichiers des comptes`
  (`/admin/files`) gain a `Télécharger la sélection` button
  (`#gallery-download-selected` `family-portal.mjs:1908`,
  `#admin-files-download-selected` `:2168`, before the delete button) and two
  POST JSON routes: `POST /api/me/files/download` (`handleMeFilesDownload`,
  `:4472-4489`, routed at `:7167-7174`) with `{names}` and
  `POST /api/admin/files/download` (`handleAdminFilesDownload`, `:4491-4506`,
  routed at `:7037-7040` inside the admin gate, POST only so a GET on that
  path keeps falling back to `/api/admin/files*`) with
  `{items:[{account,name}]}`.
  Same controls as deletion (`requireAuthApi`/admin gate, `MAX_API_BYTES`,
  `guardOriginAndCsrfJson`, `validateDeleteNames` `:4310-4332` /
  `validateAdminDeleteItems` `:4358-4394`: 1–100 unique entries,
  `isValidFileName`, existing account; `405` other method). One ZIP download
  at a time per account (`MAX_CONCURRENT_DOWNLOADS_PER_ACCOUNT` `:116`,
  `acquireDownloadSlot` `:3969-3974`, slots released in a `finally`
  `:4198-4200`, `429` when busy). `sendZipSelection`
  (`:3992-4201`) streams a stored (method 0) ZIP without dependency or `zlib`:
  the preflight opens each file with `openAccountFile` (`:3756-3788`,
  `O_NOFOLLOW`, account directory) and closes the descriptor immediately
  (`:4025-4030`), then each file is reopened just in time during the stream
  (`:4075-4080`) and closed before the next entry (O(1) descriptor per
  request; a reopen failure destroys the response, residual preflight/reopen
  race documented in the ADR); CRC32 table (`crc32Update` `:2040-2046`),
  local headers `0x04034b50` with flags `0x0808` (data descriptor + UTF-8)
  and zeroed CRC/sizes, DOS date/time from `mtime` (`zipDosDateTime`
  `:2048-2055`), `fs.createReadStream({fd, autoClose:true})` with
  back-pressure (`writeZipChunk` `:2072-2099`), data descriptor `0x08074b50`,
  central directory `0x02014b50` and EOCD `0x06054b50` with the real
  CRC/sizes; entry names re-checked (`isSafeZipEntryName` `:2060-2069`,
  `:` rejected), admin entries `<compte>/<nom>`. Headers `Content-Type:
  application/zip`, `Content-Disposition` via `contentDisposition`
  (`:2013-2017`), `X-Content-Type-Options: nosniff`, `Cache-Control:
  no-store`, `X-Files-Skipped: <n>` (also on the `404`/`413` JSON responses),
  no `Content-Length` (chunked); archive names `atelier-fichiers.zip` /
  `atelier-fichiers-comptes.zip`. Missing, invalid, symlink or directory
  entries are skipped (`X-Files-Skipped`); none left → `404` JSON `Fichier
  introuvable.`; total over `MAX_DOWNLOAD_TOTAL_BYTES` (`:114`, 100 MiB) →
  `413` JSON `Sélection trop volumineuse (max 100 Mo).` before any byte, and
  the streamed total is checked again (`:4120-4122`).
  No new `auth.log` event. Client (`app.js`): shared `triggerBlobDownload`
  (`:779-806`, temporary `<a download>`, deferred `URL.revokeObjectURL`, no
  `innerHTML`) and `downloadSelectedFiles` (`:808-900`, JSON POST with
  `Accept: application/zip, application/json` and `X-CSRF-Token`, `401` →
  `/login`, `Téléchargement impossible. …` in `#gallery-error` /
  `#admin-files-error` with an `HTTP <status>` fallback when the error body is
  not JSON, filename from `Content-Disposition`, status
  `N fichier(s) téléchargé(s).` + ` M fichier(s) ignoré(s).`, the skipped
  count also appended to `404`/`413` error messages); buttons enabled with
  the deletion criterion and disabled while preparing (`initGallery`
  `:938-1571`, `initAdminFiles` `:1573-1992`), selection kept after download.
  `app.css` unchanged (`.primary` `:511-521`, 44 px mobile `button` rule
  `:2645-2682`). Tests `scripts/test-family-portal.mjs` (`:2662-3158` ZIP
  parser and member/admin routes, `:3183-3328` descriptor bounds, chunked
  stream, client cut-off and per-account limit, `:13935-14361` markup and
  VM); ADR `docs/adr/0093-portal-download-selection.md`.
- `opencode_vscode_famille/DOCS.md` Gallery and files section documents the
  selection download (button, routes, ZIP, 100 MiB cap); ADR-0093 added to
  `docs/adr/README.md`; suite 141 tests green.
- App version bumped to 0.25.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0093.

## 0.24.0

- **Atelier admin: 30-day token evolution chart (ADR-0091, amending
  ADR-0090)**: under the « Usage par compte » table of `/admin`,
  `renderAdminUsageChart` (`opencode_vscode/family-portal.mjs:2157-2312`)
  renders a server-side stacked bar chart (30 columns, one colour per account,
  legend, Y axis with **5 grid lines/labels** (`usageChartAxisMax`
  `:2124-2138`, loop `:2205-2215`, minimum scale 4 and integer steps so labels
  stay strictly increasing on the lines; `formatCompactTokens` `:2111-2122`
  for `k`/`M`), X labels every 5 days, `role="img"` with `<title>`/`<desc>`,
  per-segment `<title>`, collapsible text table with explicit ARIA roles
  (`:2288-2304`), `aria-labelledby`, `<figure>`/`<figcaption>`; beyond 8
  accounts a distinct SVG hatch pattern (8 colours × 1 solid + 6 hatches = 56
  unique combinations, repeated beyond 56; `USAGE_CHART_PATTERNS` `:74-83`,
  style mapping `:2173-2178`, `<defs>` patterns `:2216-2223`, hatch overlay
  `:2244`, legend pattern swatch `:2279`) distinguishes accounts sharing a
  colour; no library, no JS, CSP unchanged; escaped names; empty state when
  every account is 0 at `:2189`).
  Aggregation is by local calendar day **Europe/Paris, today included**
  (`usageDayKey` `:721-734`, `usageWindowDays` `:743-750`, `localDayStartMs`
  `:754-767`; same `Intl` mechanism as `atelier-web.mjs:756-773`) per account
  (visible + hidden threads, `opencodeSessionId` deduplicated, gone/unmapped
  ignored) using `buildUsageSeries` (`:806-872`): metric is the sum of the
  five counters of each completed `assistant` message (`finish` non-empty and
  `tokens` object, `parseOpencodeUsageMessage` `:771-789`); content, title,
  model and cost are discarded. **Measured on local OpenCode 2.6.7
  (2026-12-25)**: 1915 sessions, 1807 with `time.updated` in the 30-day
  window; `GET /api/session/<id>/message?order=desc&limit=200` returns
  `{data, cursor:{previous,next}}`, max limit 200 (201 → HTTP 400), no time
  filter, `order` rejected with `cursor` (400 `InvalidCursorError`),
  `type=assistant` supported, `cursor.next` present even on the last page
  (stop on empty/short page or old timestamp); sum of assistant message
  tokens equals the session summary exactly (session `ses_d55a4a6f1ffe…`,
  input=125906, output=4621, reasoning=8707, cache.read=1011200,
  cache.write=0; messages at 23:20–23:23 UTC = next Paris day); sample of 25
  in-window sessions = 30 pages / 2056 messages, CLI latencies incl. ~0.44 s
  startup: 1-msg page 473–515 ms, 24–40-msg page 640–776 ms, 200-msg page
  (734 KB) 871–1631 ms, 1915-session list 834–999 ms; scanning all 1807
  sessions (~2200 pages) is infeasible. `fetchOpencodeUsageSeries`
  (`:3441-3548`) shares the session index cache (`fetchOpencodeSessionIndex`
  `:3375-3421`, now keeping `time{created,updated}`), reads only mapped
  sessions updated in the window, first page `?order=desc&limit=200&type=assistant`
  then cursor pages without `order`, stops on empty/short page, oldest
  `time.created` before the window, or cursor loop, with 8 pages per session
  and 80 pages total; budget `usageSeriesTimeoutMs` 6000 ms (`:66`, option
  `:2878-2881`) capped by the remaining overall `/admin` budget
  `adminUsageTotalMs` 8000 ms (`:67`, `:2882`, `:6459-6461`); any failure,
  timeout, cursor loop, page cap or budget returns `{available:false}` (no
  partial chart, table stays, figure shows « Évolution indisponible » at
  `:2162`, nothing cached); success cached separately 60 s (`usageSeriesCache`
  `:2910`, `:3443-3445`, `:3546`). Tests
  `scripts/test-family-portal.mjs:15204-15990`; ADR `docs/adr/0091-atelier-admin-usage-chart.md`.
- **Family portal: mobile cards for the admin tables (ADR-0092, amending
  ADR-0064, ADR-0069, ADR-0090)**: measured at 390×844 in Chromium on the real
  `/admin` HTML, `main` (652 px high) collapsed the first `.table-wrap`
  (Comptes) to **height 0** (`overflow-x:auto` + `min-height:0` +
  `flex-shrink:1`, table 646×1377 clipped and invisible) and the Usage wrapper
  was 358 px wide over a 628 px table (270 px horizontal scroll → left crop
  seen as « ssions »); document `scrollWidth` was already 390. Fix:
  `main > .table-wrap { flex-shrink: 0 }` (`app.css:1691-1693`) plus
  `@media (max-width: 859px)` (`app.css:2714-2822`): admin tables
  (`.admin-table` on Comptes `family-portal.mjs:2424-2427`, Usage
  `:2360-2365`, chart data `:2302-2305`) become cards, `thead` visually
  hidden but kept (`position:absolute; 1px; clip`, not `display:none`),
  explicit ARIA roles preserve table semantics under `display:block`
  (`role="table"` on all three tables, `rowgroup` on `thead`/`tbody`/`tfoot`,
  `row` on every `tr`, `columnheader` on `th scope="col"`, `rowheader` on
  `th scope="row"` Compte/Date, `cell` on every `td`; caption on Comptes at
  `:2425` and Usage at `:2361`, `aria-label` on chart data `:2302`),
  `data-label` on every **body/foot** cell (header cells keep `scope`/`role`:
  `:2379-2384`,`:2335-2342`,`:2348-2355`, total row and `scope="row"`
  preserved), labels via `content: attr(data-label)`, `.action` forms stacked
  full width, inputs/buttons/links full width and ≥44 px, wrappers
  `overflow-x: visible`; desktop unchanged. Measured after fix at 390×844:
  document/body `scrollWidth` 390 = client, admin wrappers
  `scrollWidth` = `clientWidth` = 358, actions 332×44, chart figure 358×396
  with SVG 358×236 (`viewBox 0 0 380 250`), create form 358 wide, dark theme
  no overflow; desktop 1280 keeps `display: table` and SVG 560×368. Tests
  `scripts/test-family-portal.mjs:15727-15842`; ADR
  `docs/adr/0092-portal-admin-mobile-cards.md`.
- `opencode_vscode_famille/DOCS.md` Administration section documents the
  chart, bounds, cache, degradation, privacy, mobile cards and explicit ARIA
  roles with recomputed line references; ADRs 0088, 0089, 0090, 0091, 0092
  recalibrated; suite 134 tests green.
- App version bumped to 0.24.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0092, 0091, 0090.

## 0.23.0

- **Atelier admin: per-account session and token usage (ADR-0090, amending
  ADR-0054 and ADR-0089)**: `/admin` gains a server-rendered
  `section.admin-usage` « Usage par compte » table (`renderAdminUsageSection`,
  `family-portal.mjs:1914-1965`, inserted at `:2025`) with one row per
  account and a global `tfoot` total row: **Compte, Sessions, Entrée, Sortie,
  Raisonnement, Cache lu, Cache écrit, Total** (`:1960`), space-separated
  integers (`formatUsageNumber`, `:1910-1912`), escaped text only, no
  `innerHTML`, no CSP or `app.js`/`app.css` change. The section renders only
  when `usage` is an object (`:1914-1917`): the admin POST error renders pass
  no `usage` and show no usage block (no misleading « indisponible » next to
  « Ce compte existe déjà. »); « Usage OpenCode indisponible (serveur
  injoignable ou réponse invalide). » (`:1919-1923`) appears only for a real
  `fetchOpencodeUsage` failure (`{available:false}`). Sessions are the distinct
  non-empty `opencodeSessionId` values of visible `threads` and
  `hiddenThreads` (`accountOpencodeSessionIds`, `:610-627`, so hidden threads
  kept by ADR-0089 still count); an id absent from OpenCode is ignored (0, not
  counted), unmapped sessions cannot be attributed, an account without a
  session shows `0`, a disabled account stays listed. Tokens come from the
  session summary counters `input`, `output`, `reasoning`, `cache.read`,
  `cache.write` (`parseOpencodeUsageSession`, `:565-580`; negatives /
  non-numeric / missing → `0`), `Total` is their sum
  (`opencodeTokensTotal`, `:629-638`), aggregated per account and globally
  with session-id deduplication (`summarizeAccountUsage`, `:648-676`).
  **Measured on OpenCode 2.6.6 (2026-12-24, local API)**:
  `GET /api/session` returns `{data:[…], cursor:{previous,next}}` (50 by
  default, `limit` accepted, pages chained by `cursor`; measured 1000 + 911 of
  1911 sessions) with per session
  `tokens:{input,output,reasoning,cache:{read,write}}`, `cost`, `model`,
  `time`; `GET /api/session/<id>/message?order=asc&limit=200` returns user
  messages without tokens and assistant messages with the same token shape
  (limit max 200), and the sum of assistant message tokens equals the session
  summary exactly (measured `input=125906, output=4621, reasoning=8707,
  cache.read=1011200, cache.write=0`), so only the session list is read —
  never a message body, title or model. `cost` measured `0` everywhere and
  `model` can mix across sessions, so neither is displayed. **Period**:
  cumulative since the creation of each attached session (no 24 h/7 d window;
  it would need paging all messages). Source: one paginated
  `GET /api/session?limit=200` (max 10 pages = 2000 sessions,
  `USAGE_PAGE_LIMIT`/`USAGE_MAX_PAGES`, `:60-61`) through `opencodeRequest`
  (GET only, Basic auth). **Global budget**: `deadline = Date.now() +
  usageTimeoutMs` (`:2968`) shared by all pages, remaining time checked before
  each page (`:2973-2974`) and passed as per-request timeout
  `min(requestTimeoutMs, remaining)` (`:2979`), default `usageTimeoutMs`
  4000 ms (`:58,2472`), so `/admin` cannot block beyond the budget.
  Pagination stops only on `!cursor.next` or an empty page (`:2995-2998`),
  never on a short page (a page under 200 with `cursor.next` still reads the
  next page); `seenCursors` (`:2969,2999-3001`) and the 10-page cap bound a
  cursor loop. Any incomplete pagination (error, timeout, invalid payload,
  cursor loop, global deadline, 10-page cap with next cursor) returns
  `{available:false}` — no silent partial result, nothing cached;
  `fetchOpencodeUsage` (`:2954-3007`) keeps only `{id, tokens}` and caches a
  complete success in one in-memory entry for 60 s (`usageCacheMs`,
  `:59,2473,2498,2963-2966,2996`). On error `/admin` still answers `200` with
  « Usage OpenCode indisponible (serveur injoignable ou réponse invalide). »
  (`:1919-1923`). Admin only: same `/admin` gate (`requireAdminPage`,
  `:4584`; `handleAdminPage` `:5899-5923`, route await `:6396`), no new route,
  member `403`; no content, title, session id or secret logged or displayed;
  no new storage or secret.
  Tests `scripts/test-family-portal.mjs:14763-15122` (parsing, aggregation
  visible + hidden + disappeared + no-session, admin-only access, no content
  leak, OpenCode 500 degradation, 60 s cache/TTL, cursor pagination,
  admin POST error render without any « indisponible » `:15019-15041`, short
  page with `cursor.next`, global budget cut and cursor loop bounded
  `:15043-15122`; fake OpenCode `GET /api/session` at `:207-227`,
  `sessionList` field at `:102`); suite 127 tests green.
  `opencode_vscode_famille/DOCS.md` Administration section documents the
  table, fields, cumulative period, cache and limits with recomputed line
  references; decision recorded in `docs/adr/0090-atelier-admin-usage.md`
  (accepted).
- **OpenCode: the pin moves from 2.6.6 to 2.6.7** in `OC_PIN`
  (`opencode_vscode/run.sh:25`), following the upstream v2.6.7 release while
  keeping the single-pin contract (`opencode_version` empty follows the
  image pin, ADR-0018/0033/0037); no schema or option change.
- App version bumped to 0.23.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0090, 0089.

## 0.22.0

- **Atelier: lively family replies with a strict plain-text exception
  (ADR-0088, amending ADR-0085 and ADR-0086)**: the `system` string of the
  `atelier` agent (`opencode_vscode/config/atelier-agent.json:190` only;
  description at `:2`, permissions and `steps: 45` unchanged) gains a
  « Style de la réponse » section between « Question simple ou création » and
  « Protocole de création »: by default a lively answer — warm family tone,
  short hook, short `##`/`###` sections, 1–3 sentence paragraphs, bullet
  lists with **bold** keywords, `>` quote for a tip, table for a comparison,
  `---` sparingly for long answers, code only when useful, one idea per
  block — with a few relevant, varied emojis (never in code, a command or an
  identifier); **exception texte simple**: when the user explicitly asks for a
  simple text, without formatting, « à copier-coller », or without emoji/image,
  the answer is **strict raw text** (no Markdown syntax, **no emoji**, **no
  image** — hence no web `image` call — no decorative title, simple sentences
  and line breaks only); the supported rendering (headings, bold/italic/
  strikethrough, lists, quotes, `---`, tables, code blocks, `http(s)` links,
  local `![](/api/me/files/…)` images, no HTML) stays readable for a child
  as for an adult. Every existing rule is kept (3 web images by default,
  maximum 4, placement after the paragraph, credits, generation only on
  explicit request, security); the plain-text exception is explicitly
  recalled in « Question simple ou création » and in the « Images du web »
  default rule (both pointing to « Style de la réponse »), with clean heading
  separations (`\n\n## Style de la réponse\n\n…`, `…\n\n## Protocole…`,
  no glued heading, no triple blank line).
  `scripts/check-writer-agents.sh:1447-1473` adds exact `contains`
  assertions for the new section, `:1474-1482` asserts the heading layout
  and `:1483-1503` asserts the scope coherence inside the extracted
  « Question simple ou création », « Images du web » and « Style de la
  réponse » sections.
  `.markdown-body` CSS enriched (`opencode_vscode/family-portal/app.css:1034-1226`):
  accented headings (`h1` accent rule `:1059-1063`, `h2` border
  `:1065-1069`, `h3` left accent `:1071-1075`), tinted framed
  `blockquote` on `--accent-soft` (`:1098-1106`), airier lists
  (`:1083-1096`), `strong` in `--fg` (`:1198-1201`), links with a soft
  transition (`:1165-1174`), `img.markdown-image` hover transition
  (`:1176-1190`), tables with contrasted header and alternating rows
  (`:1207-1226`); no external resource, no `@import`.
  Arrival animation played **once** per new assistant reply:
  `.msg.msg-enter` and `@keyframes msg-enter` (opacity 0 + `translateY(4px)`,
  `0.2s ease-out`, `app.css:910-926`), neutralised under
  `prefers-reduced-motion` (`app.css:2566-2583`, `:2579`).
  `renderMessages` rebuilds the whole DOM on each poll, so a per-thread
  `Set` (`assistantEnterSeen`, `opencode_vscode/family-portal/app.js:1880`,
  key = text length + 32-bit hash, `:2454-2461`) records every rendered
  assistant key. The turn boundary is **server-anchored**, never derived from
  a user text: prompt acceptance issues a `turnId` and sets `turnBoundary` to
  the index of the pushed user message (`family-portal.mjs:4234-4259`),
  `setStateMessages` keeps the current turn's last user index when history is
  replaced (`:3482-3497,4166`), payloads expose `turnId`/`turnBoundary`
  (`:4841-4842,5047-5048`) and the `202` response returns `turnId`
  (`:4907-4909,5131-5133`), stored in `awaitingContext` (`:3763-3769`) with
  `lastTurnId`/`lastTurnBoundary` refreshed on each render
  (`app.js:1867-1868,3096-3097`). An assistant gets `msg-enter` (`:2599`)
  only while `awaitingReply` is true, when the payload's `turnId` matches
  `awaitingContext.turnId` and its index is after `turnBoundary`
  (`:2567-2593`), then is marked seen at once, so re-renders and polls never
  replay it. A stale pre-send payload (previous turn id) animates nothing, a
  homonymous user text in the history never creates a boundary, late-loaded
  history (even from an empty list at send) stays still, and a new thread /
  next turn animates only its reply once; the set is purged above
  `ASSISTANT_ENTER_MAX = 200` (`:1880-1881,2463-2469`) and cleared by
  `resetAssistantEnter()` (`:2450-2452`) on a thread switch and in the
  no-thread view (`:2873,3082`, resets `:2867-2868,3076-3077`); the
  `.msg-draft` bubble stays raw `textContent` without animation
  (`:2713-2747`), no `innerHTML`. One new hermetic test
  `scripts/test-family-portal.mjs:14174-14572` (prompt, CSS
  rules/keyframes/reduced-motion, VM proof of the one-time animation with a
  new thread, homonymous history cases, late-loaded history, draft exclusion,
  thread reset and bounded purge); suite 121 tests green.
  `opencode_vscode_famille/DOCS.md` documents the reply style, the plain-text
  exception and the styles/animation with recomputed line references; the
  decision is recorded in `docs/adr/0088-atelier-lively-replies.md`.
- **Atelier: hiding a discussion keeps its OpenCode session (ADR-0089,
  amending ADR-0054 and ADR-0087)**: deleting a discussion
  (`DELETE /api/me/threads/<id>` and batch `POST /api/me/threads/delete`) no
  longer removes it from `accounts.json` nor deletes its OpenCode session; it
  **moves the complete thread object** (`id`, `title`, `opencodeSessionId`,
  `createdAt`, `lastAt`, optional `titleManual`) from `account.threads` to
  `account.hiddenThreads` with added `hiddenAt` ISO
  (`family-portal.mjs:5320-5335` single,
  `:5388-5409` batch), saves once (`:5336-5337`, `:5410-5411`) and restores
  memory on save failure including `hiddenThreads`/`hiddenAt`
  (`:5338-5346`, `:5412-5420`); after success it drops the runtime
  (`:5351,5421`) and forgets only local session caches via the new
  `forgetOpencodeSessionCaches` (`:3611-3616`, at `:5352,5424-5426`), with
  **no `DELETE /api/session/…`** — the session, its history and
  `opencode.db` stay for the 0.23.0 per-user usage view (ADR-0090).
  `deleteOpencodeSessionBestEffort` (`:3618-3627`) remains for its other
  callers (hydration/prompt/runPromptTask `404` gone, account new-session,
  creation over the 20-thread cap), and the admin disable/reset actions clear
  the mappings of **visible and hidden threads** through
  `clearAccountThreadSessions` (`:3632-3647`, called at `:5577,5609`). Hidden
  threads are invisible everywhere (`findThreadById` `:3386-3390` reads visible threads
  only → 404 state/rename/message/attachment/delete, absent from
  `GET /api/me/threads` and admin counts), free a slot under
  `MAX_THREADS_PER_ACCOUNT = 20` (`:77`, checked `:4986,5001`), and
  `syncLegacyMirror` (`:3392-3396`) follows visible threads only; no file is
  touched. The confirmation wording in `opencode_vscode/family-portal/app.js`
  becomes « Elle n'apparaîtra plus dans vos discussions. »
  (`:2097-2109,3421-3422`). Tests adapted and added
  (`scripts/test-family-portal.mjs:13081-13266,13269-13366,13770-14071,14073-14168,14574-14648,14650-14724`):
  member list/state 404, hiddenThreads persisted with `opencodeSessionId` and
  `hiddenAt`, no session DELETE on hiding, slot freed, files intact, failed
  save rollback, admin disable/reset purging hidden sessions; suite 121 tests
  green. Decision recorded in
  `docs/adr/0089-atelier-thread-delete-keeps-opencode-session.md`; proposed
  0.23.0 admin usage record in `docs/adr/0090-atelier-admin-usage.md`.
- App version bumped to 0.22.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0089, 0088.

## 0.21.0

- **Family portal: multiple thread selection and batch deletion (ADR-0087,
  amending ADR-0054)**: the « Mes discussions » sidebar of `/app` now renders
  a persistent checkbox `.thread-select` (inside `.thread-select-label`,
  `data-thread-id`, `aria-label="Sélectionner <titre>"`) on each
  `li.thread-item` (`opencode_vscode/family-portal.mjs:1423-1425`) and a
  `#threads-selection` bar above `#threads-list` (`#threads-select-all`
  « Tout sélectionner », `#threads-selected-count[aria-live="polite"]`,
  `#threads-delete-selected.danger[disabled]` « Supprimer la sélection »,
  `#threads-action-status[role="status"]`; `:1474-1479`). The client keeps a
  `selectedThreads` `Set` (`opencode_vscode/family-portal/app.js:1859`) that
  survives polling/re-render, purges vanished or busy ids, disables the case of
  a busy thread (`:2862`), restricts « Tout sélectionner » to non-busy threads
  and toggles it to « Tout désélectionner » (`updateThreadSelectionUI`,
  `:2055-2091`; listeners `:3424-3446`). Deletion uses the existing
  `#confirm-dialog` modal (`askConfirm`, `:3307-3329`) with the title list
  (first five, then `…`, `threadDeleteDialogMessage`, `:2093-2105`) and a
  count-aware `#confirm-title` set from `threadDeleteConfirmTitle`
  (`:2107-2109`: « Supprimer N discussions ? » for N > 1, « Supprimer cette
  discussion ? » otherwise), Annuler focus, Tab trap, `inert`, Escape/backdrop
  and focus restoration, then posts JSON `{ids}` to the new member route
  `POST /api/me/threads/delete` with `X-CSRF-Token`, `Content-Type`/`Accept:
  application/json` and `credentials: 'same-origin'` (`deleteSelectedThreads`,
  `:2125-2229`, request `:2149-2158`). On `{deleted, errors}` the deleted
  threads leave the list/selection, the status shows `N discussion(s)
  supprimée(s).` (+ `X erreur(s).`) and per-entry errors go to
  `#threads-error` (`role="alert"`); deleting the active thread clears the
  dead `#thread=` hash before the refresh or shows the existing empty state;
  focus falls to `#threads-select-all` or `#new-thread` (`:2111-2123`).
  Server (`opencode_vscode/family-portal.mjs`): exact route `:5923-5930`
  (other methods `405`),
  `handleMeThreadsDelete` (`:5257-5320`) requires auth (`401`), JSON body
  bounded to 64 KiB and Origin/CSRF (`403`); `validateThreadDeleteIds`
  (`:3213-3235`) accepts 1–20 (`MAX_THREADS_PER_ACCOUNT`, `:77`) unique ids
  matching `THREAD_ID_RE` (`:81`), refuses anything else with `400` before any
  deletion (`:5265-5269`), scopes each id to the account (`findThreadById`,
  `:3386-3390`), reports unknown and busy threads (`isThreadBusy`,
  `:3539-3542`) per entry in `errors`, queues each removed id and its session
  id (`:5273,5287-5290`), replaces `account.threads` with the filtered list
  and persists once with `saveAccounts()` (`:5292-5303`); on save failure the
  previous `threads` array, `updatedAt` and mirror are restored before the
  error is rethrown (`:5304-5309`). Only after success are the runtimes
  dropped (`dropThreadRuntime`, `:3521-3525`, at `:5310`) and the OpenCode
  sessions deleted best effort (`deleteOpencodeSessionBestEffort`,
  `:3590-3601`, at `:5311`), then it logs one `thread_delete` (`:5313-5318`,
  never a session id) for `200 {ok:true, deleted, errors}` (`:5319`). The single route
  `DELETE /api/me/threads/<id>` is unchanged (`:5224-5255,6000-6011`); CSS in
  `opencode_vscode/family-portal/app.css:667-699` with 44 px mobile targets
  (`:2450-2451,2469,2495`), no external resource or `innerHTML`. Four hermetic
  tests added in `scripts/test-family-portal.mjs:13035-14110` (HTTP route
  `:13053-13224`, markup/CSS `:13226-13323`, VM `initChat` `:13727-14025`,
  failed save + retry `:14027-14110`); suite 118 tests green.
  `opencode_vscode_famille/DOCS.md` documents the usage path and the decision
  is recorded in `docs/adr/0087-portal-thread-multi-delete.md`.
- App version bumped to 0.21.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0087.

## 0.20.1

- **Atelier: inline placement of web images (ADR-0086, amending ADR-0085)**:
  the « Images du web et affichage dans la réponse » section of the `atelier`
  system prompt (`opencode_vscode/config/atelier-agent.json:190` only;
  description at `:2`, permissions and `steps: 45` unchanged) now states that
  each image is placed **just after the paragraph or sentence it illustrates**,
  alone on its own line between two paragraphs, with a short caption — never
  mid-sentence, never all in a block at the end — that the text stays fluid
  and the images follow the order in which they are cited, and that credits
  (source page, author, licence) stay near the image or at the end of the
  answer. Every existing rule is kept (3 relevant web images by default,
  maximum 4, one single `image` call, `max` 3/4, refusal and explicit « sans
  image » exceptions, fewer than 3 when nothing relevant exists, PNG re-read,
  `![description](/api/me/files/image-web.png)`, subject keywords only, Commons
  first then Openverse). No code, portal, bound or permission change: the
  family portal parser already turns a line holding only an image into its own
  paragraph block (`opencode_vscode/family-portal/markdown.js:493-509`) and
  parses `![alt](url)` inline anywhere (`markdown.js:104-123`, rendered at
  `:545-555`).
  `scripts/check-writer-agents.sh:1435-1441` asserts the seven new exact
  clauses inside the images block (`:1417-1446`), which was widened by the
  assertions; `opencode_vscode_famille/DOCS.md:755-760,770-772,1001-1004`
  documents the placement rule, the parser support and recomputed line
  references; `docs/adr/0086-atelier-image-placement.md` records the decision
  and `docs/adr/README.md` lists it.
- App version bumped to 0.20.1 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR: 0086, 0085.

## 0.20.0

- **Atelier web: Openverse as a second image source (ADR-0085, amending
  ADR-0083 and ADR-0084)**: `image` now accepts `max` 1–4, default 3
  (`MAX_IMAGE_COUNT = 4`, `DEFAULT_IMAGE_COUNT = 3`, `jq` ↔ Node parity;
  `opencode_vscode/atelier-web.sh:20-23,32-47,116-123`,
  `opencode_vscode/atelier-web.mjs:68-72,204-229,1667`). Wikimedia Commons
  is queried first; only when it produced fewer than `max` valid images does
  the wrapper query Openverse once, without a key
  (`https://api.openverse.org/v1/images/?q=…&page_size=12&mature=false`, at
  most 12 candidates, no retry loop) and complete up to `max` images total
  (`atelier-web.mjs:1068-1248,1585-1623`). Openverse thumbnails are served by
  `api.openverse.org`, the only added host (Commons hosts unchanged, redirects
  revalidated); the original third-party `url` is never downloaded
  (`atelier-web.mjs:86-102,1100-1147`). An Openverse item is kept only if
  `id` is a strict 36-character lowercase UUID and `thumbnail` is exactly
  `https://api.openverse.org/v1/images/<id>/thumb/` (same id, no query or
  fragment), and that host+path guard is re-applied to the initial URL and to
  every redirect target (`openverseThumbnailGuard`, `enforceUrlGuard`;
  `atelier-web.mjs:100,594-598,603,639,1100-1107`). Metadata per image stays `file`,
  `source` (`foreign_landing_url`, fallback `detail_url`), `author`
  (`creator`, fallback `auteur inconnu`) and `license` (code + version
  formatted `CC BY-SA 2.0`, `CC0`, `PDM`…; code cleaned and bounded to 40
  characters, version to 20, `formatOpenverseLicense`,
  `atelier-web.mjs:1068-1080`) in the final `IMAGES: {...}` line;
  `mature: true` items and thumbnails not at the exact item URL are refused.
  Any Openverse failure (network, HTTP 403/429/quota, unreadable response, no
  usable candidate) is non-fatal: a `[atelier-web] Openverse ignore: …`
  message on stderr, Commons images already acquired are kept, stdout is
  normal when at least one image exists, and zero total images still fails
  clearly; no retry loop (`atelier-web.mjs:1187-1232`). File names
  (`image-web.png`, `image-web-2.png`…), 2 MiB body, 2048 px, JPEG/PNG/WebP
  magic, 8-bit PNG conversion, offline `context.route`/`route.fulfill`
  loading (no data URL), 30 s deadline, 5 s closures and 45 s external timeout
  are unchanged (`atelier-web.mjs:1424-1447,1527-1583,1585-1623`,
  `atelier-web.sh:75-76,219-229`). Measured Openverse anonymous quotas:
  `anon_search: 10/day`, `anon_burst: 100/min`, `anon_sustained: 1000/day`,
  `anon_thumbnail: 20000/day`; thumbnails measured 600×398 / 600×399 JPEG
  (~45 KB); documented as limitations (no SafeSearch equivalent, no account
  or key added).
- **Atelier prompt: illustrated answers by default, generation on explicit
  request only (ADR-0085)**: `opencode_vscode/config/atelier-agent.json:2,190`
  (description and system only, permissions and `steps: 45` unchanged) now
  says a simple question gets a text answer illustrated by the web images
  without creating a document or calling the creation wrapper (no
  `sans créer de fichier` / `uniquement en texte` contradiction), the
  description names Openverse, the 3-image default and explicit-only
  generation, every
  answer (unless refusing sensitive/dangerous content or an explicit « sans
  image » request) presents 3 relevant web images (maximum 4) with one single
  `image` call per answer (`max` 3, or 4), fewer than 3 relevant images shown
  without forcing, subject keywords only and never a name/personal data,
  Commons first then Openverse; image generation is strictly on the user's
  explicit request (never automatic, never a fallback when no web image is
  found, never to illustrate an answer) and the 0.19.1 "no suitable free
  image ⇒ generation" clause is removed. The web quota stays 4 calls per
  answer, at most 1 `image` call with `max` 1–4 and 4 images total maximum.
  `scripts/check-writer-agents.sh:1394-1459` asserts the new substrings and
  the removed ones; `scripts/test-atelier-web.sh:104-164,308,316-332,463-468,554-707`
  covers `max` 1–4 default 3, the Openverse host, exact thumbnail path and
  id checks, redirect guard static check, license cleaning/bound, metadata
  mapping, complement only when Commons < `max` and Openverse error
  degradation;
  `opencode_vscode_famille/DOCS.md` web/images/generation sections updated
  with line references; `docs/adr/0085-atelier-openverse-and-auto-images.md`
  records the measurements and decision.
- App version bumped to 0.20.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR-0085 is accepted in `docs/adr/README.md`.
  ADR: 0085, 0084, 0083.

## 0.19.1

- **Atelier image choice (ADR-0084, amending ADR-0083)**: the `system` prompt
  (`opencode_vscode/config/atelier-agent.json:190`) now distinguishes a
  generated image from a real web image; both sections no longer trigger on
  the same wording. `/etc/atelier-image.sh` creates a **new or imagined**
  image (created, invented or drawn, or when no suitable free existing image
  exists and an illustration is acceptable), while `/etc/atelier-web.sh` type
  `image` finds an **existing and real** image or illustrates a document with
  real images; explicit tie-break: real image ⇒ Commons first (source, author,
  licence cited), created or imagined ⇒ generation, Commons finding nothing
  suitable when the user accepts an illustration ⇒ generation, generation
  unavailable (unconfigured, quota reached, service failing) ⇒ no loop, stated
  simply, fallback to a Commons image, SVG/`chart` or text. No code,
  permission, schema, quota or bound change;
  `scripts/check-writer-agents.sh:1404-1409,1421-1422` asserts the new
  substrings; `opencode_vscode_famille/DOCS.md:734-753,883-891,978-991`
  documents the rule; `docs/adr/0084-atelier-image-choice.md` records it.
- App version bumped to 0.19.1 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR-0084 is accepted in `docs/adr/README.md`. ADR: 0084, 0083.

## 0.19.0

- **Family atelier web: Wikimedia Commons images and inline portal display
  (ADR-0083, amending ADR-0049 and ADR-0077)**: new `image` request type in
  `opencode_vscode/atelier-web.sh` / `atelier-web.mjs`:
  `{"type":"image","query":"…","max":2}` (query same 1–200 printable-character
  rule, optional integer `max` 1–2 default 2, no agent-supplied `url`, unknown
  fields refused, `jq` ↔ Node parity with `--validate`;
  `atelier-web.sh:14-43,112-136,182-187`, `atelier-web.mjs:52-91,189-214`).
  The Commons API is called without a key (namespace 6, `iiprop=url|size|mime|extmetadata`,
  filtered metadata, descriptive User-Agent, bounded retries on
  `cirrussearch-too-busy-error`), only `commons.wikimedia.org` and
  `upload.wikimedia.org` are allowed (redirects revalidated); the 30 s deadline
  bounds the network calls and every Chromium wait; local file steps are
  awaited normally, remaining time is checked before `writeFile`, `chmod`
  and `link` only, the temporary removal is not subject to the deadline and
  always executes (normal removal awaited asynchronously, only the failure
  fallback synchronous), context/browser closures always get a fresh
  independent 5 s budget each (up to 10 s after the 30 s deadline), and a
  hard external `timeout -k 5 45` around Node is the final filet; at most 12
  candidates, JPEG/PNG/WebP real bytes ≤ 2 MiB and declared/decoded dimensions
  ≤ 2048 px per side (EXIF orientation applied by Chromium, swapped pairs
  accepted, no resize), bounded offline Chromium decode/conversion to 8-bit
  PNG (loaded through an in-memory `context.route`/`route.fulfill` of the
  synthetic `https://atelier-web.invalid/image` while kept offline, not a data
  URL, avoiding Chromium's ~2 MiB data-URL limit; other URLs aborted), then at
  most `max` files `image-web.png`, `image-web-2.png`… written in the session
  directory (mode 644, temporary then atomic exclusive link, never
  overwriting, removed on failure). stdout gives one absolute path per line
  then `IMAGES: {"images":[{"file":…,"source":…,"author":…,"license":…}]}`
  (`atelier-web.mjs:63-91,913-1302,1320-1431,1444-1450`).
- **Family portal inline images**: `opencode_vscode/family-portal/markdown.js`
  renders `![alt](url)` only for the local gallery route
  `/api/me/files/<file>` with a gallery raster extension and a safe file name;
  any other URL stays literal text. `alt` is escaped plain text,
  `loading="lazy"`, DOM `img` via `createElement`, responsive style in
  `app.css`; CSP unchanged (`img-src 'self' data:`)
  (`markdown.js:18-54,104-123,545-555,656-661`, `app.css:1106-1114`;
  tests `scripts/test-family-portal.mjs:5845-5935`).
- **Atelier prompt and docs**: `opencode_vscode/config/atelier-agent.json:2,190`
  documents the `image` schema, bounds, `IMAGES:` metadata, at most 2 `image`
  calls with `max` 1 or 2 and 4 images total (2 × 2) inside the existing
  4-call web quota, PNG re-read and refusal, source/author/licence citation
  and `![description](/api/me/files/<name>)` display; permissions unchanged.
  `opencode_vscode_famille/DOCS.md:862-959` documents the type and inline
  display; `scripts/test-atelier-web.sh` (including exclusive collision,
  EXIF/WebP dimension, expired-deadline without unhandled rejection and
  closure-budget unit cases, missing-timeout refusal and wrapper timeout codes
  124/137) and
  `scripts/check-writer-agents.sh` (numbers 2/4) add the matching assertions.
- App version bumped to 0.19.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR-0083 is accepted in `docs/adr/README.md`. ADR: 0083.

## 0.18.0

- **Family portal: per-turn draft accumulator (ADR-0082, amending ADR-0080)**:
  the read window stays bounded at `DRAFT_READ_LIMIT = 10`
  (`opencode_vscode/family-portal.mjs:49`, URL at `:3624`) with the same 2 s
  cache, in-flight sharing, late-response guard and `busy && promptAccepted`
  gate, but `fetchThreadActivity` (`:3607-3676`) now keeps a per-session
  accumulator map (`draftAccumulators`, `:2287`, capped at 256 sessions,
  `:901,3650-3663`). The pure `accumulateDraftFromMessages`
  (`:1099-1200`, helpers `:900-1092`) keys the turn on the last `user`
  message (`id`/`info.id`, else role + text with an occurrence index when
  identical user messages coexist), keeps the current key when the window
  slides past the user message with overlap, resets on a new key, a nascent
  turn (no assistant after the user), a repeated fallback user key without
  assistant overlap, an `idle` boundary in the window, or a window without
  user whose assistant messages overlap none of the stored entries. Assistant messages are merged in
  chronological order (identity by `id`/`info.id`, else a distinct fallback
  key per message; growing text updated in place without duplication;
  messages without text keep their position and complete in place). Stored
  memory is bounded to `DRAFT_MAX_ENTRIES = 80` entries (oldest dropped) and
  12 000 characters of stored text (prefix, `DRAFT_MAX_CHARS`, `:46`); the
  draft joins the texts, trims and caps at 12 000 characters. A newer `idle`
  marker or no assistant text yields `null`; the map is purged with the
  session mapping (`clearThreadSessionMapping`, `:3526-3538`;
  `deleteOpencodeSessionBestEffort`, `:3559-3570`). UI unchanged; tests cover
  window overflow, new-turn reset (same-text fallback, nascent turn, `idle`
  boundary, no-overlap window), growing text, no-id assistant messages and
  empty entries completed later, the entry/text caps, session isolation and
  purge.
- **Docs**: ADR-0082 accepted and ADR-0080 updated, `docs/adr/README.md`,
  `opencode_vscode_famille/DOCS.md` live-draft section and line references
  re-based. ADR: 0075, 0080, 0082.
- App version bumped to 0.18.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR-0082 is accepted in `docs/adr/README.md`.

## 0.17.0

- **Main app: dedicated `image` agent for Cloudflare Workers AI (ADR-0081,
  amending ADR-0079)**: new `opencode_vscode/config/image-agent.json:1-86`
  (`mode: subagent`, `model: opencode-go/deepseek-v4.1-flash#low`,
  `steps: 10`, global deny, `read`/`glob`/`edit` only on `images/*` and
  `/share/opencode/images/*`, one literal `shell` allow
  `/etc/atelier-image.sh`, explicit denies after the allows, no
  external_directory/skill/subagent/web/MCP; prompt requires
  `images/.atelier-image-request.json`, description only, wrapper alone, PNG
  re-read, no `preview`). Options `image_agent_enabled` (`true` in the
  read-write app, `false` in read-only and family) plus
  `atelier_image_token` (`password`) and `atelier_image_account_id` (`str`) in
  the read-write app (`opencode_vscode/config.yaml:44-46,75-77`), already
  carried by the family app (`opencode_vscode_famille/config.yaml:35-36,61-62`);
  only the read-only profile has neither token option
  (`opencode_vscode_ro/config.yaml:44,73`). `run.sh` reads the option, merges
  `agents.image`, gates the orchestrator route and converts its shell allow
  under `hardening_ask_shell` (`opencode_vscode/run.sh:90,507,510,530,545,733,851-853,890`);
  Dockerfile copies the agent (`opencode_vscode/Dockerfile:158`); the
  orchestrator grants and routes `image`
  (`opencode_vscode/config/orchestrator-agent.json:19,58`).
- **Image wrapper: main-app mode and 20/day quota**: the shared wrapper keeps
  the family mode unchanged and accepts a real cwd of `/share/opencode`
  (`opencode_vscode/atelier-image.sh:58-59,108-185`): request in
  `/share/opencode/images/.atelier-image-request.json`, directory created mode
  `755` if missing (symlink refused), output `<name>.png` there. The Node
  script selects **20/day in total** for `/share/opencode/images`
  (per-account and global caps both 20) and keeps family mode at 8/day per
  account and 30/day global; the main-mode account key is `images`;
  `/data/portal` is created mode `700` when missing
  (`opencode_vscode/atelier-image.mjs:34-38,177-195,222-233,480-518`).
- Tests: `scripts/test-atelier-image.sh` covers main mode, symlink/cwd
  refusals, jq/Node parity, the 20/day total vs family 8/30 caps and
  `/data/portal` creation; new
  `scripts/test-image-agent.sh` checks the agent, options, `run.sh`,
  Dockerfile, orchestrator and wrapper markers; `scripts/check-writer-agents.sh:820-919`
  asserts the `image` policy, option values and integration; `.github/workflows/lint.yml`
  runs the new test. Docs updated: `docs/adr/0081-main-app-image-agent.md`,
  `docs/adr/README.md`, `docs/adr/0079-cloudflare-image-generation.md`,
  `opencode_vscode/DOCS.md`, `opencode_vscode_famille/DOCS.md`, READMEs.
- App version bumped to 0.17.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR-0081 is accepted in `docs/adr/README.md`. ADR: 0010, 0046,
  0079, 0081.

## 0.16.0

- **Family portal: accumulated draft across assistant messages (ADR-0080,
  amending ADR-0075)**: `deriveDraftFromMessages`
  (`opencode_vscode/family-portal.mjs:797-842`) now collects the `type ===
  "text"` parts of all assistant messages of the current turn (after the last
  `user` message, up to a newer `idle` marker), restores chronological order,
  joins with `\n`, trims and keeps the 12 000-character cap (`DRAFT_MAX_CHARS`,
  `:46`); `fetchThreadActivity` reads up to 10 messages (`DRAFT_READ_LIMIT`,
  `:49`, URL at `:3312`) with the same 2 s cache, in-flight sharing,
  late-response guard and `busy && promptAccepted` gate. The UI bubble is
  unchanged (raw text, no Markdown, no copy button, no screen-reader
  announcement). Tests cover multi-message accumulation, user/idle bounds, the
  cap and `null` before any text (`scripts/test-family-portal.mjs`; `limit=10`).
- **Atelier: Cloudflare Workers AI image generation (ADR-0079)**: new
  argument-free `/etc/atelier-image.sh` and `/etc/atelier-image.mjs`
  (`opencode_vscode/atelier-image.sh:95-153`,
  `opencode_vscode/atelier-image.mjs:30-503`) with request
  `.atelier-image-request.json` (`{"type":"image","prompt":"…","name":"…"}`,
  prompt 1–500 printable characters, description only), options
  `atelier_image_token` (`password`) and `atelier_image_account_id` (`str`)
  read from `/data/options.json` (empty = disabled, never in environment or
  `argv`, ADR-0010) in `opencode_vscode_famille/config.yaml:11-60`. Cloudflare
  provider fixed to `api.cloudflare.com` and
  `@cf/black-forest-labs/flux-1-schnell` (`steps: 4`), bounds 30 s / JSON
  4 MiB / base64 3 MiB / JPEG `FF D8 FF` / 4096 px; JPEG → PNG conversion via
  the image's Chromium (offline, JS disabled), output `<name>.png` (default
  `image.png`)
  (collision `-2`, `-3`…, mode 644, deleted on failure). Quota
  `/data/portal/image-quota.json` (mode 600, UTC reset) 8/day per account and
  30/day global; 429/402/quota errors fail closed with no paid fallback. The
  `atelier` agent gets a third literal shell allow
  `/etc/atelier-image.sh` (`opencode_vscode/config/atelier-agent.json:184-186,190`,
  `scripts/check-writer-agents.sh:1286-1308`) and a « Génération d'images »
  prompt section; Dockerfile copies/checks the wrapper
  (`opencode_vscode/Dockerfile:167-179,186`), new hermetic
  `scripts/test-atelier-image.sh` (+ `lint.yml`), gallery allowlist unchanged
  (`family-portal.mjs:134-143`) and DOCS updated. ADR: 0010, 0049, 0050, 0053,
  0079, 0080.
- App version bumped to 0.16.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`; the four CHANGELOG copies are
  identical. ADR-0079 and ADR-0080 are accepted in `docs/adr/README.md`.

## 0.15.0

- **Family portal: live draft text during a turn (ADR-0075)**: the state
  payloads (`/api/me/state`, `/api/me/threads/<id>/state`,
  `/api/me/threads/<id>/refresh`) now expose a `draft` field (string or `null`)
  holding the assistant text written so far, extracted by
  `deriveDraftFromMessages` (`opencode_vscode/family-portal.mjs:794-833`) from
  the same cached 2 s `GET /api/session/<id>/message?order=desc&limit=3` read
  as `activity` (`fetchThreadActivity`, `:3288-3333`), capped at 12 000
  characters, and only while the thread is busy and `promptAccepted` is true
  (`:4371-4415,4584-4612`). The UI shows it in a provisional `.msg-draft` raw
  text bubble (`opencode_vscode/family-portal/app.js:2455-2489,2838-2840`,
  `app.css:897-920`) removed when the turn ends, with no screen-reader
  announcement, and keeps auto-scroll and « Revenir en bas ». No route relaying
  the OpenCode API (ADR-0050). `opencode_vscode_famille/DOCS.md` documents the
  field; `scripts/test-family-portal.mjs` covers extraction and the payload
  gate.
- **Atelier prompt: preview limited to documents and simple questions answered
  in text (ADR-0076, amending ADR-0053)**: the `system` prompt of
  `opencode_vscode/config/atelier-agent.json:189` now tells the agent to answer
  a simple question directly in text without creating a file or calling the
  wrapper, and makes `preview` mandatory only for `pptx` and `html` (structured
  or `content`), optional for `svg`/`image` and unnecessary for `chart` (the
  PNG is read directly), with `REPORT:`/PNG re-read/correction gated on
  `preview` having run; the « Budget d'étapes » section is untouched.
  `scripts/check-writer-agents.sh:1292-1300` asserts the new prompt phrases and
  keeps `steps == 45`; `opencode_vscode_famille/DOCS.md` describes the narrowed
  flow. App version bumped to 0.15.0 in the three `config.yaml` files and
  `integrations/opencode_assist/manifest.json`.
- **Atelier web: wider bounds, same family filter (ADR-0077, amending
  ADR-0049)**: `opencode_vscode/atelier-web.mjs:39-53` raises search results
  8 → 12 and output 8 000 → 12 000 characters, fetch output 12 000 → 20 000
  characters, body cap 512 KiB → 1 MiB (`MAX_RAW_BYTES = 2 ×`), deadline
  12 s → 15 s, redirects 3 → 5, and adds `application/xhtml+xml` to accepted
  and converted types; the truncation footer becomes `[reponse tronquee a
  1 Mio]`. The Cloudflare for Families DNS/public-address pinning and
  SafeSearch filter are unchanged. The `atelier` prompt allows 4 web calls
  instead of 2 and states the new bounds (`atelier-agent.json:189`);
  `scripts/check-writer-agents.sh:1288` asserts `au plus 4 appels`;
  `scripts/test-atelier-web.sh:100-124` checks the constants and footer;
  `DOCS.md` (« Filtered web ») documents the new numbers.
- **Atelier templates: PPTX content master, theme tables, `image-text` and
  HTML table block (ADR-0078, amending ADR-0053)**: `atelier-create.mjs`
  defines a PptxGenJS content master (`:1811-1861`) for background, top accent
  bar and footer rule, adds « x / n » page numbers per slide (total = cover +
  slides, `:2221-2250`), derives table text/header/zebra/border colors from the
  theme (`:1926-1974`), gives bullets per-level sizes and distinct glyphs
  (`:1645-1714`), adds the `image-text` layout (`:2123-2158`) and a themed,
  escaped HTML `table` block with `@page`/`print-color-adjust`/`break-inside`
  polish (`:2258-2426`). Both `atelier-create.sh` `jq` and
  `atelier-create.mjs` accept `image-text` and HTML `table` with explicit
  bounds; the `atelier` prompt documents both schemas;
  `scripts/check-writer-agents.sh:1292-1300` asserts them;
  `scripts/test-atelier-create.sh` covers valid/invalid/parity/render cases;
  `DOCS.md` describes the new layouts and template. ADR: 0053, 0075, 0076,
  0077, 0078.

## 0.14.12

- **OpenCode: the pin moves from 2.6.4 to 2.6.6** in `OC_PIN`
  (`opencode_vscode/run.sh:25`), following the upstream v2.6.6 release
  (2026-12-20); an empty `opencode_version` option still follows that pin
  (ADR-0037). App patch version bumped to 0.14.12 in
  `opencode_vscode/config.yaml`, `opencode_vscode_ro/config.yaml`,
  `opencode_vscode_famille/config.yaml` and
  `integrations/opencode_assist/manifest.json`. ADR: 0014, 0018, 0037.

## 0.14.11

- **Vulnerability triage after the first Trivy scan (ADR-0074)**: the weekly
  scan of image 0.14.9 (run `50683182510`) failed on 81 fixable
  HIGH/CRITICAL findings per architecture — 18 Debian packages, 35 npm
  node-pkg entries and 28 Go findings in `usr/bin/tempio`.
  - Debian: both apt blocks export `DEBIAN_FRONTEND=noninteractive` at the top
    of their `RUN` (`opencode_vscode/Dockerfile:19-31,37-43`), and the first
    runs `apt-get -y upgrade` before installing packages, amending ADR-0014;
    the attested SPDX SBOM (`build.yml:188-194`) records the installed
    packages, while the provenance predicate (`build.yml:196-234`) records
    only the commit, version, architecture and base digest.
  - npm/node-pkg: Node extraction, `npm ci`, Chromium, the build check and
    the removal now share one `RUN` (`opencode_vscode/Dockerfile:109-145`):
    `/usr/local/lib/node_modules/npm`, `/usr/local/bin/npm` and
    `/usr/local/bin/npx` are deleted and Bash's hash cache is reset with
    `hash -r` on the same line before the layer is committed (`:140`). The
    reset is needed because the whole `RUN` is one Bash process and `npm`
    enters its hash table at `:121-122`; Build #109 (2026-12-20) failed the
    `npm ou npx encore present` check until `hash -r` was added (external
    observation of the run). `corepack` is kept, and the build asserts
    `command -v npm`/`npx` fail (`:141`) after the reset, while
    `node --version` and the playwright/pptxgenjs imports still work
    (`:142-143`). No runtime component used npm, and no published npm embeds
    `tar` ≥ 7.5.24.
  - tempio: `.trivyignore.yaml` lists the 28 Go identifiers for
    `usr/bin/tempio` only, with `expired_at: 2027-03-31`, and
    `.github/workflows/vuln-scan.yml:125` passes it with
    `--ignorefile ./.trivyignore.yaml`; every other finding stays blocking.
  - `scripts/check-writer-agents.sh:722-781` asserts the apt blocks, the
    same-RUN npm removal after `npm ci`, the `hash -r` before the check and
    the npm/npx absence controls statically. ADR: 0014, 0074.

## 0.14.10

- **Robot merges dispatch Build after a green Lint** (ADR-0073): the monthly
  refresh and the weekly OpenCode refresh now wait for the new `Lint` run they
  dispatched on `main` (id different from the previous one for that `sha`,
  `head_sha` checked; `maintenance.yml:606-631`,
  `opencode-refresh.yml:326-351`) to succeed
  (`.github/workflows/maintenance.yml:634-643`,
  `.github/workflows/opencode-refresh.yml:354-363`), then dispatch `Build`
  explicitly with the same `sha` (`maintenance.yml:649`,
  `opencode-refresh.yml:369`) and fail if no new run appears
  (`maintenance.yml:652-666`, `opencode-refresh.yml:372-386`). A `Lint` run
  started by `workflow_dispatch` with `GITHUB_TOKEN` emits no `workflow_run`,
  so the 0.14.9 merge (commit `5ac94b8`, Lint #202 green) created no `Build`.
  `Build` keeps its `workflow_run` trigger for pushes and human merges and its
  green-`Lint` gate (`build.yml:66-71`). ADR: 0073.
- Release chain documented in `README.md:292` and
  `opencode_vscode/DOCS.md:579`.

## 0.14.9

- Monthly refresh: base image pinned to the digest resolved at build, apt packages reinstalled, library pins refreshed, rebuilt. ADR: 0016, 0070.
- Pins refreshed: Playwright 1.66.0 -> 1.66.1.

## 0.14.8

- **Repli automatique des workflows planifiés GitHub** : le déclencheur
  `schedule` de GitHub est best-effort (Q-16 : run du 07/12 en retard de 11 h 34,
  rien le 14/12, un run sur 26 crénaux d'une sonde horaire) ; deux automations
  OpenCode `shell` prennent le relais sans passage de modèle. Nouveau wrapper
  dédié `/etc/github-dispatch.sh` (`<owner/repo> <workflow> --ref main
  [--dry-run|--apply]`, même durcissement que `github-api.sh` : `#!/bin/bash
  -p`, `PATH` figé, environnement assaini, `HOME=/data/home`, PAT lu par `git
  credential fill` et envoyé sur stdin de curl) : dépôt
  `Edenglish92/ha-opencode` seul, workflows `maintenance.yml` et `vuln-scan.yml`
  seulement (slash, `%`, `..` et tout autre nom refusés), `--ref main`
  seulement, aucun `--input` ni argument en trop, `--dry-run` par défaut,
  `--apply` explicite en `POST
  https://api.github.com/repos/Edenglish92/ha-opencode/actions/workflows/<workflow>/dispatches`
  avec le corps `{"ref":"main"}` dans un fichier temporaire ; HTTP 204 à corps
  vide = succès, un échec HTTP affiche le corps capturé sur stderr sans en-tête
  ni jeton, une réponse 2xx à corps non vide est refusée. `github-api.sh` revient
  à `read`, `comment` et `pr` seulement (plus de `dispatch` ni de
  `check_workflow`) et `github-writer` (inchangé, seul allow
  `/etc/github-api.sh *`) n'atteint pas le wrapper de dispatch. Nouveau script
  image `/etc/github-fallback.sh` (`github-fallback.sh monthly|weekly`, tout
  autre argument code 2, `#!/bin/bash -p`, `PATH` figé, chemins des deux
  wrappers en dur) : lit `actions/runs?per_page=100` via `/etc/github-api.sh`
  en paginant `&page=N` (plafond 10 pages), s'arrête dès qu'un run correspondant
  est trouvé sur une page, filtre en jq sur
  `.github/workflows/maintenance.yml` depuis le 1er du mois 00:00 UTC ou
  `.github/workflows/vuln-scan.yml` depuis le jeudi 00:00 UTC le plus récent ;
  un run existant (quel que soit son statut) affiche un résumé et sort 0 sans
  dispatch ; une lecture en échec ou un JSON invalide sort 1 sans dispatch ; un
  échec de dispatch sort 1 ; un plafond de 10 pages sans aucun match et sans
  couvrir la fenêtre sort 1 sans dispatch. Le Dockerfile copie les deux
  wrappers, ajoute `bash -n` sur les trois scripts et les rend exécutables.
  `scripts/test-github-api.sh` reste sur `read`/`comment`/`pr`,
  `scripts/test-github-dispatch.sh` couvre le wrapper de dispatch (dry-run,
  apply avec fichier de corps exact, refus, erreur HTTP, 2xx non vide) et
  `scripts/test-github-fallback.sh` couvre le repli hors ligne (présent/absent,
  jeudi, erreur API, argument, pagination, arrêt page 1, plafond, échec et
  absence du wrapper de dispatch), exécutés par Lint.
- **`image-size` épinglé par override npm (ADR-0072)** : `pptxgenjs@4.0.1`
  déclare `"image-size": "^1.2.1"` (plage qui bloque la montée vers une version
  corrigée et fait échouer Dependabot `update_files`) mais aucun fichier publié
  de `dist/` ne l'importe ni ne le requiert (vérifié sur `npm pack
  pptxgenjs@4.0.1` : `image-size` n'apparaît que dans son `package.json` ;
  preuve externe : gitbrent/PptxGenJS#1474, PR #1473/#1529). Ajout de
  `overrides: { "image-size": "2.4.0" }` (dernière stable, ≥ 2.1.0, engines
  Node ≥ 22) dans `opencode_vscode/package.json` ; `package-lock.json` régénéré
  (lockfileVersion 3, `node_modules/image-size` 2.4.0 avec resolved/integrity,
  plus d'entrée `queue`, 7686 → 7290 octets) ; `scripts/check-pins.sh` vérifie
  l'override exact et son égalité avec le lock. ADR: 0072.
- **Garde d'idempotence mensuelle et entrée `force`** : `maintenance.yml`
  ajoute `workflow_dispatch.inputs.force` (booléen, défaut `false`) ; avant
  `git add`/commit, l'étape `Push the bump on a branch` lit les sujets de
  commits depuis le 1er du mois 00:00 UTC — une lecture de l'historique en échec
  fait échouer l'étape (sortie 1, sans bump) — et, si un commit
  `chore: monthly refresh <version>` existe alors que `FORCE` n'est pas `true`,
  affiche un message, laisse `branch` vide et sort 0 sans pousser. Un run
  `schedule` retardé après le repli ne double-bumpe donc pas ; un
  `workflow_dispatch` d'urgence avec `force=true` passe outre. Le scan
  hebdomadaire n'a pas de garde : un doublon est inoffensif. ADR: 0071, 0070.

## 0.14.7

- **Politique de mise à jour des composants des apps** : image unique et même
  version pour les trois apps, une seule cadence mensuelle (`Monthly refresh`)
  qui porte le bump de version et la section CHANGELOG, la base Debian bookworm
  re-tirée et **épinglée au digest résolu au build**
  (`BUILD_FROM=${{ steps.base.outputs.ref }}@${{ steps.base.outputs.digest }}`
  dans `build.yml`, libellés et provenance inchangés), la réinstallation des
  paquets apt et le rafraîchissement des épingles avant le bump : Node dans sa
  branche majeure courante seulement (un saut de majeure reste humain),
  ShellCheck (tag et sommes des deux archives, alignés sur les trois `version:`
  de `lint.yml`), Playwright et PptxGenJS (dernières versions stables du
  registre npm) ; en cas d'échec ou de valeur invalide, avertissement et épingle
  inchangée, le bump mensuel n'échoue pas. Playwright et PptxGenJS passent par
  `opencode_vscode/package.json` + `package-lock.json` et `npm ci` (plus
  d'`ARG` de version npm dans le Dockerfile). La PR passe par la chaîne
  ADR-0016 et la section CHANGELOG cite les deux records. ADR: 0016, 0070.
- **Contrôle CI des épingles** : `scripts/check-pins.sh`, appelé dans le job
  `versions` de `lint.yml`, vérifie hors ligne que le tag ShellCheck du
  Dockerfile égale les trois `version:` de `lint.yml`, que `package.json` et
  `package-lock.json` existent, portent des versions exactes sans `^`/`~` et
  que le lock correspond à `package.json`. ADR: 0070.
- **Scan de vulnérabilités hebdomadaire** : `.github/workflows/vuln-scan.yml`
  (cron jeudi `41 5 * * 4` + `workflow_dispatch`, `contents: read`) installe
  Trivy épinglé par `TRIVY_VERSION` (l'archive téléchargée est vérifiée par
  `sha256sum -c` contre `TRIVY_SHA256`) et scanne les images publiées
  `amd64-` et `aarch64-opencode-vscode-tunnel:<version>` avec `--image-src
  remote --ignore-unfixed --severity HIGH,CRITICAL --exit-code 2 --no-progress`
  ; un code 2 signale des vulnérabilités HIGH/CRITICAL corrigeables et un autre
  code non nul une erreur d'exécution, tous deux en job rouge, sans aucun
  correctif automatique ; une image dont le tag de version n'est pas encore publié est signalée en avertissement et sautée, et si aucune image n'a pu être scannée le job échoue avec une erreur explicite. ADR: 0070.

## 0.14.6

- **Portail famille — suppression de fichiers (membre et admin)** :
  `POST /api/me/files/delete` (membre authentifié, JSON `{names}` de 1 à 100
  noms uniques validés par `isValidFileName` et `ALLOWED_FILE_EXTS`, doublons et
  entrées invalides refusés en `400` avant toute suppression, Origin/CSRF,
  corps borné à `MAX_API_BYTES`) et `POST /api/admin/files/delete` (admin
  uniquement, `{items:[{account,name}]}`, compte existant requis, mêmes
  contrôles) ; suppression confinée au dossier du compte via
  `openAccountDirFd` (`O_DIRECTORY|O_NOFOLLOW`), `lstat` sur
  `/proc/self/fd/<dirfd>/<name>` et `unlink` sans suivre le composant final
  (symlink, répertoire et non-fichier refusés) ; nom absent → erreur par entrée,
  réponse `200 {ok:true, deleted, errors}`, journal `auth.log` `file_delete` /
  `admin_file_delete` ; routes POST testées avant les routes GET (`405` sinon).
  ADR: 0069.
- **Portail famille — Ma galerie : sélection et suppression** : barre
  `.gallery-selection` (`#gallery-select-all` limité aux fichiers affichés,
  `#gallery-selected-count` `aria-live="polite"`, `#gallery-delete-selected`
  désactivé à zéro, `#gallery-action-status`), case `.file-select` par carte
  dans `.file-select-label`, bouton corbeille `.file-delete`, compteur
  `n sélectionné(s)`, `indeterminate`, carte `.selected`, sélection vidée au
  changement de filtre/tri et après rechargement ; modale
  `#gallery-delete-dialog` (`.modal`, `role="dialog"`, `aria-modal="true"`,
  Annuler focus initial, focus piégé, fond `inert`, `body.modal-open`,
  Échap/backdrop/Annuler, restitution du focus au déclencheur attaché), texte
  `Supprimer N fichier(s) ? Cette action est définitive.` avec noms (max 5 puis
  `…`), POST `/api/me/files/delete` avec `X-CSRF-Token`, `401` → `/login`,
  gestion `{deleted, errors}`, statut `N fichier(s) supprimé(s).` (+ erreurs),
  rechargement par `loadFiles()` avec jeton anti-course, fermeture de la
  visionneuse si le fichier ouvert est supprimé, focus après suppression
  individuelle sur la carte suivante/précédente sinon `#gallery-select-all`
  (lot : retour au bouton) ; 44 px mobiles, cinq styles conservés, aucun
  `innerHTML`. ADR: 0069.
- **Portail famille — Fichiers des comptes : filtres, tri et suppression** :
  `#admin-files-type` / `#admin-files-sort` (mêmes options et défauts que la
  galerie), filtre Type et tri par compte côté client (réordonnancement des
  `li`, masquage, messages « Aucun fichier pour ce filtre. » / « Aucun
  fichier. »), compteur global, sélection multi-comptes (clé compte+nom),
  « Tout sélectionner » affiché, suppression individuelle/lot via
  `POST /api/admin/files/delete` avec retrait DOM et recalcul, `401` →
  `/login`, `403`/erreur dans `#admin-files-error`, modale
  `#admin-files-delete-dialog`, focus après suppression individuelle sur le
  fichier suivant/précédent de la même section sinon
  `#admin-files-select-all`, `app.js` chargé sur `/admin/files` (chat et galerie sans effet
  car absents de la page). 7 nouveaux tests (2 routes + 5 UI) (suite 108 verts). ADR: 0069.

## 0.14.5

- **Portail famille — visionneuse intégrée dans Ma galerie** : un clic gauche
  simple sur `.file-name` ou le lien d'aperçu `.file-preview-link` (enveloppant
  `<img class="file-preview">`) ouvre `#viewer-dialog` (`role="dialog"`
  `aria-modal="true"`, `aria-labelledby="viewer-title"`, backdrop, panneau
  `.viewer-panel` `role="document"`, `#viewer-close`, `#viewer-body`,
  `#viewer-meta`, `#viewer-position`, `#viewer-prev`/`#viewer-next`,
  `#viewer-download`) ; Ctrl/Cmd/Shift/Alt et le clic milieu laissent le lien
  `<a download>` natif ; lien direct `.file-download` sur chaque carte et
  `#viewer-download` dans la visionneuse ; images raster
  (`.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`) en `<img>` et `.svg` récupéré par
  `fetch` même origine puis affiché en `<img>` avec
  `src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text)`
  (chargement, 401 → `/login`, réponse non ok/réseau ou > 1 Mio → message
  `Aperçu indisponible pour ce fichier.` en `role="alert"`, téléchargement
  conservé, `onerror` ; erreur ou 401 d'image : même message et redirection
  `/login` sur 401, aperçu de carte traité de même) ; HTML récupéré par `fetch`
  même origine puis `iframe` `sandbox="allow-same-origin"` **sans**
  `allow-scripts`, `referrerpolicy="no-referrer"`, `srcdoc` avec meta CSP
  injectée par `DOMParser` (`default-src 'none'; img-src 'self' data:;
  style-src 'self' 'unsafe-inline'; font-src 'self' data:; navigate-to 'none';
  base-uri 'none'; form-action 'none'`), balises `<base>` et meta refresh
  retirées, clics et clics milieu (`click`/`auxclick`) sur tout ancêtre
  `a`/`area` (y compris ancres SVG sans `href`, repli `parentNode`) interceptés
  dans le cadre, CSP du portail avec `font-src 'self' data:` et
  `frame-src 'self'`, plafond 1 Mio en octets UTF-8 (`TextEncoder`/`Blob`,
  plus `file.size` et `content-length`), relais clavier Échap/flèches depuis
  `iframe.contentDocument` (flèches ignorées dans
  `INPUT`/`TEXTAREA`/`SELECT`/contentEditable) ; `.pptx` et autres formats en
  panneau d'information (glyphe, nom, « Aperçu intégré indisponible pour ce
  format. ») + téléchargement ; navigation sur la liste affichée
  (filtrée/triée), bornes Précédent/Suivant et position « i sur N », jeton
  `viewerSeq`, Échap/backdrop ferment et flèches naviguent, piège de focus
  (`trapFocus`), focus initial sur Fermer et restitution au lien déclencheur
  (`.file-name` ou `.file-preview-link`), fond `inert` + `body.modal-open`,
  titre long avec `title` et retour à la ligne, méta `overflow-wrap`, cibles
  44 px mobiles, styles `classic`/`flat`/`3d`/`glass`/`paper`, aucune ressource
  externe, aucun `innerHTML` ; `/admin/files` inchangé ; 4 nouveaux tests
  (suite 101 verts). ADR: 0068.

## 0.14.4

- **Portail famille — navigation clarifiée et page courante** : libellés
  `Ma galerie` (`/app/files`, galerie personnelle du compte) et
  `Fichiers des comptes` (`/admin/files`, admin, tous les comptes),
  `Administration` (`/admin`), `Discussion` (`/app`) ; `layout(current)`
  rend la page courante en `<span class="nav-current" aria-current="page">`
  non cliquable (même gabarit et contraste que les liens, 44 px mobile)
  uniquement sur les pages exactes `/app`, `/app/files`, `/admin` et
  `/admin/files`, les autres restant des liens ; sous-pages
  `/admin/sessions*` et page de statut sans `current` (pas de faux
  `aria-current`, `Administration` reste un lien) ; suppression du lien
  redondant « Voir les fichiers des comptes » sur `/admin` ; membres :
  `Discussion` + `Ma galerie`. ADR: 0067.
- **Portail famille — actions de conversation étirées** : `.thread-actions` et
  `.thread-action` prennent toute la hauteur du bloc `.thread-item` /
  `.thread-open` (`align-items`/`align-self: stretch`, `height: auto`,
  rayons 10 px et bordure transparente alignés), cible 44 px conservée sur
  mobile, 40 px sur bureau (override 36 px supprimé), aucun style `flat`,
  `3d`, `glass` ou `paper` ne réimpose hauteur, alignement ou flex.
  ADR: 0067.
- **Portail famille — galerie : filtre par type et tri** : contrôles
  `.gallery-controls` dans `Ma galerie` (`#gallery-type` : Tous, Images,
  Présentations, Pages web ; `#gallery-sort` : Plus récents d'abord par
  défaut, Plus anciens d'abord, Nom (A→Z), Nom (Z→A), Taille (gros → petits),
  Taille (petits → gros)), catégories par extension
  (png/jpg/jpeg/webp/gif/svg, pptx, html ; inconnu → autre non listé par
  filtre), tris stables et déterministes (dates invalides en fin, égalités par
  nom, `localeCompare('fr', { numeric: true, sensitivity: 'base' })`),
  statuts `N fichier(s).`, `n fichier(s) affiché(s) sur N.` (seulement si
  filtre Type actif), `Aucun fichier.`, `Aucun fichier pour ce filtre.`,
  `change` avant chargement neutralisé (`loaded`), helpers purs testés en VM,
  aucun `innerHTML` ; vue admin `/admin/files` inchangée (groupée par
  compte, sans filtre). ADR: 0067.

## 0.14.3

- **Portail famille — statut d'activité pendant un tour** : lecture
  OpenCode 2.6.4 (`GET /api/session/<id>/message?order=desc&limit=3`) et
  extraction pure `deriveActivityFromMessages` des parts `tool`
  (`streaming`/`running`/`pending`), `reasoning` et `text` d'un message
  assistant postérieur au dernier `user` (`content`/`parts`,
  `role`/`type`/`info.role`, `{data}`/`{messages}`) ; libellés atelier
  (« Création de la présentation/graphique/image/page HTML », « Génération de
  l'aperçu », « Recherche sur le web », « Lecture d'une page web », « Lecture
  d'une pièce jointe », préparation/écriture, « Analyse et rédaction… »,
  « Rédaction de la réponse… ») avec détail court assaini et tronqué, jamais
  de commande, chemin ou contenu brut. Champ `activity` dans
  `GET /api/me/state`, `GET /api/me/threads/<id>/state` et
  `POST /api/me/threads/<id>/refresh`, exposé seulement si le fil est occupé
  ET que `POST /prompt` a été accepté (`promptAccepted`), cache 2000 ms
  configurable (`activityCacheMs`) dédupliqué en vol, timeout borné
  configurable (`activityTimeoutMs`, 2000 ms par défaut), purge à la
  suppression/remplacement de session ; UI `#typing-label` (dans `#typing`
  `aria-hidden`) et `#status` (`role=status`) = activité ou repli
  « L'agent travaille encore… ». ADR: 0065.
- **Portail famille — styles de design et finitions layout issues des
  captures** : cinq styles mémorisés sur l'appareil (`atelier-style`) —
  `classic` inchangé par défaut, `flat` sans ombre ni dégradé, `3d` en relief
  avec effet enfoncé, `glass` translucide avec `backdrop-filter` et repli
  opaque `@supports`, `paper` en voiles chauds et serif système — appliqués
  avant le CSS par `theme.js` (`data-style`, `AtelierThemeCore`), menu
  « Design » en grille 3 colonnes sur toutes les pages, boutons `pwa.js`
  `aria-pressed`, couleurs de texte jamais redéfinies, contraste AA des
  surfaces glass composées vérifié, mouvement réduit neutralisé et cache
  service worker `atelier-static-v5`. Correctifs visuels : hauteurs mesurées
  `--bar-h` (pwa.js, toutes pages) et `--composer-h` (app.js), toasts placés
  au-dessus du bouton « Revenir en bas », panneau thème fixe dans le viewport
  sous 600 px, plus de double `env(safe-area-inset-*)` dans les positions
  calculées et statut long tronqué avec ellipsis dans l'en-tête. ADR: 0066.

## 0.14.2

- **Portail famille — accessibilité et finitions (0.14.2)** : cibles
  tactiles ≥ 44 px sur mobile (boutons, liens admin/galerie, `label.check`,
  champs et menu thème), `--border-strong` remonté à ≥ 3:1 clair/sombre avec
  test WCAG des six combinaisons thème × accent, focus visible du composer et
  du label « Joindre » (`aria-label`), `prefers-reduced-motion` complet,
  layout flex sans hauteur codée en dur avec `viewport-fit=cover` et
  `env(safe-area-inset-*)`, accents sombres violet/ambre sans `data-theme` et
  `theme.js` bloquant avant `app.css` (fin du flash, partagé avec `pwa.js`),
  service worker `atelier-static-v4` incluant `theme.js`. Tiroir mobile
  (`inert`, focus initial/piégé/restitué, fermeture au retour desktop) et
  modale (`aria-describedby`, `inert`, verrou de scroll), toasts bornés à 3
  avec pause et bouton « Fermer », états d'attente cohérents, hors-ligne
  unique via `#status`, `#messages` en `role="log"` + `aria-live="off"` et
  annonceur `#live-announcer` (réponses identiques ré-annoncées), repli copie
  `execCommand` sur rejet du clipboard, admin/galerie cohérents (alt
  « Aperçu de … », aperçus bornés, hiérarchie des boutons, menu thème sur
  login/TOTP/setup, détail de fil daté et lisible), Markdown étendu (tableaux
  pipe bornés à 8 colonnes, `~~del~~`, `data-lang`/`language-x` et place
  réservée au bouton « Copier ») et bouton « Revenir en bas » respectant
  `prefers-reduced-motion`. ADR: 0064.

## 0.14.1

- **Portail famille — attente des tours longs par tranches** : le long-poll
  `POST /wait` est découpé en tranches `waitSliceMs` (défaut
  `DEFAULT_WAIT_SLICE_MS = 120000` ms, plafond `MAX_WAIT_SLICE_MS = 240000`
  ms) bouclées jusqu'à l'échéance du budget de tour (`taskTimeoutMs`, 600 s),
  sans renvoyer `POST /prompt` ; un timeout de tranche avant l'échéance
  continue l'attente, et un rejet `fetch` `TimeoutError` /
  `HeadersTimeoutError` / `BodyTimeoutError` (direct ou dans `err.cause`) est
  classé `timeout` et non `unavailable` (« injoignable »), comme un échec de
  lecture `response.text()` portant ces noms. Le fil n'est plus classé
  injoignable par le `headersTimeout` de 300 s d'undici. ADR: 0062.
- **Portail famille — bouton « Rafraîchir »** : bouton dans l'en-tête de
  `/app` (`#refresh-btn`) et route `POST /api/me/threads/<id>/refresh`
  (session authentifiée, CSRF/Origin, fil du compte) qui force l'hydratation
  depuis OpenCode sans poster de message : récupère une réponse produite
  pendant une coupure, efface un `lastError` périmé, passe en `recovering` si
  la session travaille encore et pose l'avertissement sans réponse si elle est
  au repos. Toast « Discussion actualisée. », spinner sur l'icône, aucun
  nouveau message posté. ADR: 0063.

## 0.14.0

- **Portail famille — refonte visuelle (phase 1)** : interface de chat inspirée
  de l'application OpenCode — colonne « Mes discussions » (titre, date, fil
  actif, renommer/supprimer, « Nouvelle discussion ») et tiroir sur mobile,
  bulles utilisateur/atelier distinctes (rôle affiché ; horodatage seulement
  pour les messages observés en direct — message user envoyé via `pendingSent`
  avec sa base d'envoi, réponse assistant à sa première apparition pendant
  l'attente ; l'historique rechargé n'a pas d'heure connue ; défilement
  automatique seulement si l'utilisateur était déjà près du bas), bouton
  « Copier » par réponse et sur les blocs de code, rendu Markdown maison
  construit en DOM (`opencode_vscode/family-portal/markdown.js`, titres,
  listes, gras/italique, code inline et blocs, citations, séparateurs, retours
  à la ligne, liens `http(s)` seulement en `rel="noopener noreferrer"`, jamais
  `innerHTML`), indicateur « L'atelier travaille… » (seulement pendant un tour
  actif ou une réponse attendue, avec plafond d'attente `AWAITING_MAX_MS =
  660000` ms — 600 s de timeout de tour serveur + marge — qui libère
  l'indicateur et la saisie), composer collant auto-extensible
  (Entrée = envoyer, Maj+Entrée = nouvelle ligne), pièces jointes intégrées,
  renommage dans l'en-tête, modale de confirmation de suppression, toasts et
  suggestions d'état vide ; thèmes clair/sombre/système et palettes d'accent
  bleu/violet/ambre mémorisés sur l'appareil (`localStorage`, `theme-color`
  synchronisé, polices système, icônes SVG inline pour les contrôles du chat
  et glyphes emoji pour la galerie, aucune ressource externe) ; pages admin et
  galerie harmonisées ; CSP inchangée (`script-src 'self'`, aucun script
  inline), `markdown.js` ajouté aux statiques et au service worker
  (`atelier-static-v3`) ; tests d'échappement hostile Markdown et assertions
  UI. ADR: 0061.
- **Portail famille — hydratation des messages `user` OpenCode 2.6.4** :
  `extractOpencodeMessages` lit le champ plat `text` d'un message
  `{type:"user", text:"…"}` quand `content`/`parts` ne donnent aucun texte ;
  un fil rechargé affiche de nouveau les messages `user` dans l'ordre et la
  détection `NO_REPLY_WARNING` fonctionne pour un tour sans réponse ; tests
  ajoutés sur les formes réelles 2.6.4 (user texte plat + assistant
  `content`/`parts`). ADR: 0060, ADR: 0057.
- **`memory-writer` — `ROTATION-SECRETS.md` dans l'allowlist** : la fiche de
  rotation des secrets peut être commitée par `memory-writer` et passe le
  contrôle documentaire comme `EXPLOITATION.md` ; le reste de l'allowlist et
  des chemins refusés est inchangé. ADR: 0059.

## 0.13.3

- **Agent `atelier` — budget d'étapes et consignes anti-gaspillage** : `steps`
  passe de 30 à 45 ; le prompt (`system`) gagne une section « Budget d'étapes
  (impératif) » : seuls `/etc/atelier-create.sh` et `/etc/atelier-web.sh` sont
  autorisés en shell (jamais `magick`, `convert`, `identify`, `python3`, `ls`,
  `cat`…), au plus 2 appels web par réponse, noms exacts
  `.atelier-request.json` / `.atelier-web-request.json` sans suffixe `-2`,
  aucun réessai identique après une erreur ou un refus, toujours terminer par
  une réponse texte, une lecture d'image suffit le plus souvent. Permissions
  inchangées. ADR: 0058.
- **Portail famille — tour sans réponse assistant** : quand un tour se termine
  sans texte assistant après le dernier message user (limite d'étapes ou outil
  bloqué), le portail pose un `lastError` non fatal « L'agent s'est arrêté sans
  répondre (limite d'étapes ou outil bloqué). Reformulez ou simplifiez la
  demande. » au lieu de laisser « Prêt. » sans explication ; même détection à
  l'hydratation d'un fil non occupé contenant au moins un message user, sans
  écraser une erreur existante. ADR: 0058.
- **Portail famille — reprise et avertissement bornés** : tant qu'un fil ne
  porte que cet avertissement, l'hydratation réinterroge OpenCode au TTL ; en
  reprise comme sous avertissement, une sonde `GET /api/session/<id>`
  (`time.busy` / `time.idle`, schéma `Session.Info` d'OpenCode 2.6.4) précède
  la relecture des messages, avec garde de course ; une session au repos sans
  réponse arrête les relectures périodiques (`warningSettled`, avertissement
  conservé) et une session encore occupée continue d'être interrogée ; un état
  indéterminable est borné par `recoveryMaxProbes` (30 essais par défaut). Le
  fil `recovering` qui se termine sans texte sort de l'attente avec
  l'avertissement. ADR: 0058.
- **Portail famille — remise à zéro de l'état du fil** :
  `resetThreadRuntimeState` remet à zéro messages, `lastError`, `recovering`,
  `historyUnavailable` et les compteurs de sonde/avertissement sur
  `new-session` et sur session disparue (`gone`) ; un tour qui démarre
  réinitialise ces compteurs et les restaure si l'enregistrement échoue.
  ADR: 0058.
- **`check-writer-agents.sh`** : assertions sur l'agent `atelier` mises à jour
  (`steps == 45` et présence des sous-chaînes clés de la section « Budget
  d'étapes » dans le prompt). ADR: 0058.

## 0.13.2

- **Portail famille — historique des fils rechargé depuis OpenCode** : les
  messages d'un fil ne sont plus perdus à l'affichage après un redémarrage du
  portail ; `GET /api/me/threads/<id>/state` et `GET /api/me/state` hydratent
  depuis OpenCode quand `messages` est vide ou `recovering`, le fil n'est pas
  occupé et une session est associée, avec timeout borné `historyTimeoutMs`
  (4 s par défaut, plafonné par `requestTimeoutMs`), mémoire par fil
  `historyRefreshMs` (10 s) et déduplication des appels en vol ; garde
  `generation`/`busy`/session après l'`await` pour ne jamais écraser un tour
  démarré entre-temps ; `messagesHaveAssistantReply` maintient la reprise tant
  qu'aucune réponse assistant n'a suivi le dernier message user ; une session
  disparue (`404`/`sessionGone`) efface le mapping, supprime la session best
  effort et vide les messages sans boucle ; en cas d'échec d'hydratation, l'UI
  affiche « Historique indisponible pour le moment. » au lieu de « Aucun
  message. ». ADR: 0057.
- **Portail famille — timeout de tour non destructif** : un timeout ou une
  erreur transitoire ne supprime plus la session OpenCode ni le mapping (seul
  `sessionGone`/`404` le fait) ; sur un timeout, le fil passe en
  `recovering: true` avec un `lastError` non fatal et la reprise par hydratation
  récupère la réponse dès que la session la produit ; une erreur transitoire
  non-timeout (`unavailable`/HTTP/409) conserve la session, le mapping et les
  messages avec un `lastError` non fatal mais n'arme pas de reprise automatique ;
  le comportement `409` borné est conservé et `recovering` reste vrai pendant un
  renvoi en 409/indisponible lorsque le fil était déjà en reprise. ADR: 0057.
- **Portail famille — plafond de tour porté de 180 s à 600 s** (10 min,
  `DEFAULT_TASK_TIMEOUT_MS`, surchargeable par `taskTimeoutMs`) pour laisser le
  temps aux créations vision + aperçus ; `requestTimeoutMs` (15 s par appel)
  et le `wait` borné par le temps restant sont inchangés. ADR: 0057.
- **Portail famille — libellé d'attente** : « Réponse en attente de l'agent… »
  s'affiche discrètement tant que le fil est en reprise (`recovering`). ADR:
  0057.

## 0.13.1

- **Portail famille — pièces jointes** : images (`.png/.jpg/.jpeg/.webp/.gif`)
  et documents texte (`.txt/.md/.csv`) attachés dans une discussion via
  `POST /api/me/threads/<id>/attachments` (corps binaire brut, auth, CSRF/Origin
  et appartenance du fil, 5 Mio, extension + magic bytes PNG/JPEG/WEBP/GIF,
  texte UTF-8 sans NUL/contrôle, nom stocké `upload-<16 hex>.<ext>` créé en `wx`
  mode 644 dans le dossier du compte, quota 100 fichiers `upload-*` / 100 Mio,
  1 upload en vol par compte, timeout de corps 15 s, rejets JSON) ; UI `/app`
  « Joindre » (3 fichiers max, retrait, ligne technique
  `[Pièce jointe : … — utilise read pour la consulter]` ajoutée au message,
  limite 4 000 caractères respectée) ; prompt `atelier` complété (lire les
  pièces jointes avec `read`, citer leur nom, ne pas les renommer/supprimer) ;
  galerie étendue aux images raster uploadées, textes hors galerie. ADR: 0055.
- **Portail famille — titres des discussions** : reprise du `title` OpenCode
  (`GET /api/session/<id>` côté serveur uniquement, nettoyé/tronqué à 60 car.)
  après chaque tour terminé et au chargement/liste pour les fils vides ou par
  défaut (repli sur la dérivation du premier message en cas d'échec), budget
  de synchronisation 800 ms / 2 appels par requête et backoff par fil 60 s ;
  renommage manuel via `POST /api/me/threads/<id>/rename` (1–60 car.,
  contrôles remplacés par des espaces puis blancs compactés,
  `titleManual: true` prioritaire sur la synchro OpenCode), bouton
  « Renommer » par fil ; aucun id OpenCode exposé. ADR: 0056.
- **OpenCode : le pin passe de 2.5.1 à 2.6.4** dans `OC_PIN`
  (`opencode_vscode/run.sh`) ; une option `opencode_version` vide continue de
  suivre ce pin (ADR-0037). ADR: 0014, 0018.

## 0.13.0

- **Atelier — création enrichie et aperçus locaux** : `atelier-create` accepte
  des schémas enrichis — `pptx` (thème, mises en page `title|section|bullets|
  two-columns|image|quote|table|chart`, puces à niveaux 0–2, images `svg`
  inline ou `file` du dossier de session, citations, tableaux avec refus clair
  si le contenu ne tient pas, graphes intégrés, notes, numéro de page) ; `chart`
  (`bar|line|pie|doughnut|area|stacked-bar`, `xLabel`/`yLabel`/`unit`/`legend`/
  `palette`/`width`/`height`/`scale` 1–2, sortie ≤ 4096 px par côté) ; `html`
  structuré (`title`, `subtitle?`, `theme?`, `blocks` paragraphes/puces/images/
  callout, ancien `content` conservé) ; nouveau type `preview` (`source`
  relatif du dossier de session rendu en PNG via Chromium JavaScript désactivé
  et hors ligne pour HTML/SVG/images, ou LibreOffice headless + `pdfinfo`/
  `pdftoppm` pour `.pptx`/`.odp`, options `pages`/`dpi`/`width`/`fullPage`/
  `scale`, sorties `<name>-<page>.png` dans le dossier de session, dernière
  ligne stdout `REPORT: {json}` avec `pages`/`title`/`warnings`, temporaires
  LibreOffice dans `/tmp` supprimés en `finally`). Prompt de l'agent `atelier`
  passé à `steps: 30` avec un flux qualité (clarifier, plan, créer, `preview`,
  lire `REPORT:`, relire, corriger, lister). ADR: 0053.
- **Portail famille — plusieurs discussions par compte** : fils de discussion
  persistés par compte dans `accounts.json` (migration de l'ancienne session
  en premier fil « Discussion », ids opaques générés côté serveur — ids
  OpenCode jamais exposés —, plafond 20 fils), routes `GET`/`POST
  /api/me/threads`, `GET /api/me/threads/<id>/state`, `POST
  /api/me/threads/<id>/messages`, `DELETE /api/me/threads/<id>` ; les anciennes
  routes `/api/me/state|messages|new-session` restent sur le fil courant. Un
  seul tour actif par compte (`409` sinon, pour la même discussion ou une
  autre ; le fichier de demande unique `.atelier-request.json` n'est jamais
  contesté), suppression d'un fil occupé refusée (`409`), désactivation admin
  d'un compte occupé refusée (`409`) ; UI `/app` « Mes discussions » /
  « Nouvelle discussion » / bascule / suppression ; pages admin
  `/admin/sessions`, `/admin/sessions/<compte>`,
  `/admin/sessions/<compte>/<fil>` en lecture seule. ADR: 0054.

## 0.12.1

- **Portail famille — `Referrer-Policy: same-origin`** : le portail envoyait
  `no-referrer` sur toutes ses réponses ; pour une soumission de formulaire
  (`mode: navigate`, méthode autre que GET/HEAD), le navigateur envoie alors
  `Origin: null`, refusé par le contrôle d'Origine (`parsed.host === Host`,
  `family-portal.mjs:859-871`) — 403 « Origine refusée. » sur le POST de
  connexion de `https://famille.orcel.org`. `same-origin`
  (`family-portal.mjs:62-68`) fait envoyer la vraie origine sur un POST
  same-origin et aucun `Referer` vers une destination externe ; le contrôle
  d'Origine reste inchangé. Test Chromium, ADR-0052 et assertions d'en-tête et
  d'Origine dans `scripts/test-family-portal.mjs`. ADR: 0052.

## 0.12.0

- **Troisième app `opencode_vscode_famille`** : même image et même version,
  profil famille sans accès Home Assistant — aucun montage `/config` ni
  `/share`, pas de tunnel VS Code ni de MCP ; `family_mode`,
  `atelier_agent_enabled` obligatoire, agent par défaut forcé à `atelier` (seul
  agent livré ; `plan` et `explore` désactivés), workspace `/data/atelier`
  (un dossier par compte), service OpenCode sur `127.0.0.1:4096`, portail sur
  `portal_port` (4097). Les workflows et contrôles de version connaissent la
  troisième app (versions, schéma, copies du CHANGELOG, rafraîchissements).
  ADR: 0048.
- **Wrappers `atelier` sans argument** : demande JSON dans le dossier de
  session (`.atelier-request.json`, 2 Mio ; `.atelier-web-request.json`,
  64 Kio), validée par `jq` avant Node puis déplacée/consommée ; création
  `pptx` (PptxGenJS 4.0.1 épinglé), `chart`, `image` et `html`, rendu Chromium
  sans JavaScript ni réseau (CSP `default-src 'none'`), accès web par
  Cloudflare for Families (`1.1.1.3` / `1.0.0.3`), adresses publiques
  uniquement, connexion épinglée, redirections revalidées, SafeSearch forcé
  sur DuckDuckGo Lite ; `webfetch`/`websearch` refusés. ADR: 0049.
- **Portail famille** : comptes `admin` (amorcé par `portal_admin_password`)
  et membres à créer dans `/admin` (`lea`, `tom`, `maman` sur l'installation),
  mots de passe scrypt, TOTP obligatoire avec 10 codes de secours à usage
  unique, verrouillage par compte et par socket, sessions serveur/CSRF/Origine,
  une session OpenCode par compte (agent `atelier` et dossier imposés), aucune
  route de relais de l'API, admin lisant toutes les sessions et tous les
  fichiers, galerie par personne (`O_NOFOLLOW`/`fstat`), journal
  `/data/portal/auth.log`, PWA. ADR: 0050.
- **`username: "opencode"` dans la configuration OpenCode générée** : clé
  racine écrite par `run.sh` pour tous les profils, prérequis de la bascule
  OpenCode 2.6.x pour les clients API Basic (`opencode-client`,
  `opencode_assist`, `family-portal`), sans effet sur le pin 2.5.1. L'agent
  `atelier` n'est fusionné qu'en mode famille. ADR: 0051.
- **`Accept: application/json` sur les appels API** : en-tête ajouté aux appels
  d'`opencode_assist` (`api.py`, `config_flow.py`) et déjà porté par le portail
  famille, second prérequis OpenCode 2.6.x ; test hermétique
  `scripts/test-assist-accept-header.py` exécuté en CI et assertion d'en-têtes
  dans `scripts/test-family-portal.mjs`. Le composant HA n'étant pas dans
  l'image, il doit être **redéployé** (`deploy/install-assist.sh` puis
  redémarrage HA) avant la bascule 2.6.3. ADR: 0051.

## 0.11.27

- **`playwright` élargi aux captures visuelles locales** : le wrapper
  `/etc/playwright-capture.sh` accepte désormais `deck` (implicite, comportement
  historique), `page` (HTML, SVG, images ; Chromium local sans réseau), `pdf`
  (Poppler `pdftoppm`, pages 1-based, 20 max) et `office` (`.pptx`/`.odp` via
  LibreOffice headless isolé puis Poppler), par `/etc/playwright-capture.mjs`.
  Chemins confinés au workspace (`realpath -e`, `.git` et symlinks sortants
  refusés), sortie fixe `/share/opencode/captures/` pour `page`/`pdf`/`office`
  (`deck` garde `shots/`), options bornées et validées avant Node, aucune URL
  réseau (requêtes du contexte limitées à `file:` sous le workspace, `data:`,
  `blob:`, `about:blank` ; popups routées et WebSockets coupés). Noms de sortie
  discriminés par un hash du chemin réel. Motif : le scope limité au deck
  obligeait à passer par `coder` pour toute autre capture locale. ADR: 0047.
- **Image : Poppler et LibreOffice Impress** : `poppler-utils`,
  `libreoffice-impress` et `fonts-dejavu-core` ajoutés à l'image (vérification
  `pdftoppm -v` et `soffice --headless --version` au build) ; le script
  `playwright-capture.mjs` est copié dans `/etc` et contrôlé par
  `node --check`. L'orchestrateur route les captures locales (deck,
  HTML/SVG/image, PDF, PPTX/ODP) vers `playwright`. ADR: 0047.

## 0.11.26

- **Agent `playwright` dédié aux captures locales** : un sous-agent `playwright`
  (`mode: subagent`, `steps: 10`, modèle `opencode-go/deepseek-v4.1-flash#low`)
  exécute seulement `/etc/playwright-capture.sh` — un seul `shell` allow ancré,
  aucun `edit`, aucun outil MCP Home Assistant, `read`/`glob` bornés au
  workspace avec les refus des chemins sensibles. Le wrapper n'accepte que
  `--only <liste>`, `--no-mobile`, `--reduced-motion` et `-h`/`--help` ;
  `--deck` et `--out` sont refusés, le deck et la sortie restent dans
  `/share/opencode` (jamais `/config`). Option `playwright_agent_enabled`,
  `true` par défaut dans les deux profils ; l'orchestrateur route les captures
  vers `playwright`, pas `coder`.
- **Node 22, Playwright 1.66.0 et Chromium dans l'image** : Node 22.24.0
  épinglé par somme SHA256 par architecture, Playwright 1.66.0 installé dans
  `/opt/playwright` avec un lien `/node_modules` pour `import('playwright')`,
  Chromium et ses dépendances système sous `/opt/ms-playwright`
  (`PLAYWRIGHT_BROWSERS_PATH`), vérification au build hors `/share`. Les
  captures ne dépendent plus d'une installation manuelle. ADR: 0046.

## 0.11.25

- **L'orchestrateur rend les dashboards en capture** : `ha_get_dashboard_screenshot` (outil de lecture bêta de ha-mcp) rejoint sa surface, qui compte **seize** outils MCP de lecture nommés un par un ; largeur/hauteur, `full_page`, lots mobile/tablette/bureau, `wait_ms`, `theme`, `language`, formats d'image. Motif : la revue visuelle du 16/12 a montré les limites de `include_screenshot` (1280×800, anglais, sans attente) et l'API HTTP directe de Puppet impose un détour hors MCP. ADR: 0045.

## 0.11.24

- **`ha-writer` peut écrire la configuration d'un tableau de bord** : il reçoit
  `ha_config_get_dashboard` et `ha_config_set_dashboard` (six outils) ;
  `ha_config_set_dashboard` sort des policies `deny` (25 → 24) pour être accordé
  à `ha-writer`, tandis que les trois frères `ha_config_delete_dashboard`,
  `ha_config_set_dashboard_resource` et `ha_config_delete_dashboard_resource`
  entrent dans `ha_write_policies` (24 → 27) ; le `deny` global des permissions
  et son refus par défaut restent. Motif : la revue visuelle du 16/12 a produit
  des corrections que seul un canal d'écriture MCP peut appliquer, les
  dashboards étant en mode storage. ADR: 0044.

## 0.11.23

- **Second créneau de rafraîchissement** : le workflow passe à deux `cron` —
  `12 5 * * 1` et `12 16 * * 1`. Motif mesuré le 14/12 : le déclencheur planifié
  de 05:00 UTC n'a produit **aucun** run (constat à 19:40 heure locale, soit 14 h 40
  après l'échéance), alors que celui du 07/12 était arrivé avec 11 h 34 de retard —
  le planificateur est erratique sur ce dépôt. Le second passage est un no-op
  silencieux dès que le pin a bougé. Réf. Q-16.

## 0.11.22

- **Le rafraîchissement hebdomadaire sort de l'heure ronde** : le `cron` passe de
  `0 5 * * 1` à `12 5 * * 1`. Motif mesuré le 14/12 : le run planifié du 07/12 a
  démarré à 16:34 UTC pour un déclencheur de 05:00, soit onze heures et demie de
  retard, et GitHub documente des retards — voire des abandons — aux heures rondes.
  Aucune autre modification du workflow. Réf. Q-16.

## 0.11.21

- **`memory-writer` peut committer `EXPLOITATION.md`** : la feuille d'exploitation
  rejoint l'allowlist d'ADR-0034, et la gate documentaire la juge comme le plan —
  ses affirmations sont des commandes. Motif : le 14/12, la correction de la route
  `DELETE` des automations est restée non commitée, le wrapper la refusant et aucun
  agent ne pouvant lancer `git` dans le workspace. ADR: 0042.
- **L'orchestrateur lit les tableaux de bord** : `ha_config_get_dashboard` rejoint
  sa surface, qui compte désormais **quinze** outils MCP de lecture nommés un par
  un. Les quatre outils d'écriture voisins (`set_dashboard`,
  `delete_dashboard`, `set_dashboard_resource`, `delete_dashboard_resource`)
  restent sous le `deny` global. Motif : vérifier une carte, une vue ou un
  `tap_action` demandait jusqu'ici une capture ou une réponse de l'utilisateur.
  ADR: 0043.
- **Budgets d'étapes lus sur la mesure** (déjà mergée par la PR #48) :
  `docs-checker` 40, `reviewer` 24, `retrieval` 28, `github-writer` 30,
  `git-writer` 16, `memory-writer` 6. `scripts/agent-step-stats.sh` rejoue la
  mesure depuis l'API locale, `scripts/check-writer-agents.sh` asserte les six
  valeurs, et `Lint` exécute le test. Premier passage de la règle d'ADR-0039.
  ADR: 0040.

## 0.11.20

- **`opencode_version` is no longer mandatory**: `str` → `str?` in the schema of
  both apps. The key stays in `options:` with `""`, and its meaning does not
  change — an empty value follows the image pin (ADR-0037); only the asterisk
  leaves the interface. `run.sh` and the `Pin and schema agree` check are
  unchanged, on purpose. ADR: 0037.
- **The OpenCode pin moves 2.5.0 → 2.5.1** in `OC_PIN` (`opencode_vscode/run.sh`).
  Upstream `v2.5.1` is published and carries a SHA256 digest for both assets.
  This is the first pin move since a configuration may leave the option empty,
  so it is the first real test of that contract: the running version must move
  without the option being touched. ADR: 0014.
- **`memory-writer` no longer leaves the index staged when it fails**: once
  `git add` has run and no commit was written, an `EXIT` trap removes the
  allowlist paths from the index with `git restore --staged` (index only, never
  `HEAD`). A failed cleanup is reported on stderr and does not change the exit
  code. Motif: a documentation-gate refusal left the index staged, and the next
  run was refused by `check_index_clean` — two manual `git reset` on 2026-12-13.
  ADR: 0041.

## 0.11.19

- **Six réglages validés** : `REVIEW_GATE_AGENT` doit respecter
  `[A-Za-z0-9][A-Za-z0-9._-]*` — la valeur part telle quelle à
  `opencode run --agent` — et `REVIEW_GATE_NO_STAGE` n'accepte que `0` ou `1`.
  Toute autre valeur est refusée avant tout appel au modèle, au lieu d'être
  transmise ou ramenée à `0` en silence. L'échec fermé annoncé par ADR-0038
  vaut donc pour les six réglages, comme l'énonce désormais l'en-tête de la
  gate. `scripts/test-review-gate-verdict.sh` couvre les deux refus ((r17),
  (r18)). Motif : le 13/12, la gate documentaire a refusé une entrée du plan qui
  promettait plus que le code — l'en-tête disait « toute valeur invalide » alors
  que deux réglages n'étaient pas validés. ADR: 0038.
- **Contrat commun aux six réglages** : `REVIEW_GATE_AGENT`,
  `REVIEW_GATE_VERDICT`, `REVIEW_GATE_PROMPT`, `REVIEW_GATE_RISKS`,
  `REVIEW_GATE_RECEIPT_DIR` et `REVIEW_GATE_NO_STAGE` suivent tous la même
  règle — **non posé** : le défaut s'applique ; **posé vide ou invalide** :
  échec fermé, avant tout appel au modèle. Motif : la règle n'était uniforme que
  sur deux réglages sur six, et c'est ce que la gate documentaire a relevé en
  refusant une entrée du plan. ADR: 0038.

## 0.11.18

- **Budgets d'étapes relevés** : `docs-checker` 12 → 24, `reviewer` 12 → 16,
  `git-writer` 6 → 12. Motif mesuré (Q-14) : sur une seule journée, « maximum
  steps reached » a arrêté `git-writer` deux fois, `github-writer` une fois,
  `docs-checker` trois fois et `reviewer` une fois, toujours avant le dernier
  appel utile. `scripts/check-writer-agents.sh` asserte les trois valeurs lues
  dans les JSON d'agents ; `DOCS.md` et `README.md` sont alignés. ADR: 0039.
- **Périmètre de la gate documentaire précisé** :
  `opencode_vscode/review-gate-docs-prompt.txt` gagne deux règles — une
  affirmation d'état ou d'historique (date, version installée, hash de commit,
  compteur, « vérifié le … ») ne se prouve pas par un fichier et n'est pas
  jugée ; un chemin refusé par permission est signalé et n'est pas un constat
  bloquant. Seules les affirmations de comportement restent bloquantes sans
  preuve ; la règle d'ADR-0038 et la ligne de verdict ajoutée par la gate sont
  inchangées. `scripts/check-writer-agents.sh` couvre les deux phrases.
  ADR: 0039.

## 0.11.17

- **Gate paramétrée** : six réglages, chacun reproduisant le comportement
  précédent par défaut — `REVIEW_GATE_AGENT` (`reviewer`),
  `REVIEW_GATE_VERDICT` (`REVIEW_GATE`), `REVIEW_GATE_PROMPT` (prompt en dur),
  `REVIEW_GATE_RISKS` (fichier livré ; `none` = aucun fichier joint),
  `REVIEW_GATE_RECEIPT_DIR` (`.review-gate`) et `REVIEW_GATE_NO_STAGE` (`0`).
  Marqueur invalide, répertoire absolu ou avec `..`, prompt ou liste de risques
  illisibles : échec fermé. Sans variable posée, le diff, le prompt et le chemin
  du reçu sont inchangés. `scripts/test-review-gate-verdict.sh` couvre les six
  réglages et leurs refus. ADR: 0038.
- **Gate mémoire** : `memory-writer` appelle la gate avant de committer avec
  `docs-checker` et le marqueur `DOC_CHECK`, quand le diff stagé touche
  `MEMORY/INDEX.md`, ou `PLAN-ADDON.md` dans §2/§3 ; le reçu vit sous
  `.git/doccheck` et n'est jamais indexé ni commité (`REVIEW_GATE_NO_STAGE=1`).
  Un commit limité à `MEMORY/eval/**` ou `MEMORY/QUESTIONS.md` n'est pas gaté ;
  un refus laisse l'index stagé et n'écrit aucun commit. Coût : une invocation
  de gate, jusqu'à deux passes de modèle en cas d'absence de verdict. Couvert
  par `scripts/test-memory-writer.sh` (gate factice par l'ancre `GATE=`) et
  `scripts/check-writer-agents.sh`. ADR: 0038.
- **Fichier de prompt docs livré** : `opencode_vscode/review-gate-docs-prompt.txt`
  est copié dans l'image en `/etc/review-gate-docs-prompt.txt` ; il ne porte pas
  la ligne de verdict, que la gate ajoute avec le marqueur paramétré. ADR: 0038.

## 0.11.16

- **`opencode_version` vide suit le pin de l'image** : le défaut des deux profils passe à `""`, et le pin vit désormais à un seul endroit, `OC_PIN` dans `run.sh` ; une valeur explicite (`x.y.z`, `latest`) reste l'échappatoire. Une mise à jour de l'app déplace donc la version en service au lieu de laisser une valeur stockée figée. Migration : vider l'option une fois, puis redémarrer. ADR: 0037.
- **CI** : « Pin and run.sh fallback agree » devient « Pin and schema agree » (schémas vides, `OC_PIN` semver), et `scripts/check-version-pin.sh` / `scripts/test-version-pin.sh` couvrent le contrat.
- **Workflow** : le rafraîchissement hebdomadaire déplace `OC_PIN` dans `run.sh` au lieu d'écrire `opencode_version` dans les schémas.

## 0.11.15

- **`hardening_ask_config_edit` par défaut dans le profil rw** : l'option passe
  à `true` dans `opencode_vscode/config.yaml` et reste à `false` en `_ro`, où le
  montage `/config` est en lecture seule. La règle racine `edit /config/* ask`
  (`opencode_vscode/run.sh`, ligne 683) couvre les agents sans règle propre ;
  `coder` portait déjà la sienne. Avec `builtin_agents: read_only`, c'est une
  seconde ligne de défense, pas la protection principale. ADR: 0035.
- **Nouvelle option `builtin_agents`** (`full` par défaut, `read_only`), dans les
  deux `config.yaml`, schéma `list(full|read_only)`. La fusion `run.sh` écrit
  toujours `disabled` sur `build` et `general` : `true` en `read_only` (`build`
  étend ses outils hors workspace par défaut et ne porte pas le `deny *` global
  des agents de l'app ; `general` est un sous-agent à large accès), `false` en
  `full`, ce qui efface un `true` résiduel d'un démarrage précédent. `plan` et
  `explore` restent disponibles (lecture seule), ainsi que `compaction`, `title`
  et `summary`, dont la documentation ne dit pas qu'ils acceptent `disabled`, et
  qui ne reçoivent aucune clé. ADR: 0036.
- `scripts/check-writer-agents.sh` vérifie les deux options, leur schéma et les
  lignes de `run.sh` qui les appliquent ; `scripts/test-ha-write-permissions.sh`
  couvre les deux valeurs (`.agents.build` et `.agents.general` à `disabled:
  true` en `read_only`, à `disabled: false` en `full`, retour `read_only` →
  `full` effaçant le `true`, `plan` et `explore` sans clé `disabled`).
- **Correctif de la 0.11.14** : `opencode_vscode/memory-writer.sh` et
  `scripts/test-memory-writer.sh` n'avaient pas été inclus dans le commit de
  release. La 0.11.14 embarque donc un contrôle du `§` qui l'accepte dans le
  seul sujet ; cette version le restreint au corps (après la première ligne) et
  ajoute les deux cas de test correspondants. ADR: 0034.

## 0.11.14

- **Nouveau wrapper `memory-writer`** : chemin d'écriture git dédié à la
  mémoire locale (`/share/opencode`), livré avec l'agent `memory-writer` (option
  `memory_writer_agent_enabled`, `true` en profil standard, `false` en `_ro`) et
  un seul `shell allow`, la commande **littérale**
  `/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md` :
  chemin de message fixe, agent sans `--dry-run`, et toute adjonction
  (`; git push`, `$(id)`) rend la chaîne non correspondante et tombe sur le deny
  global. ADR: 0034.
- L'allowlist est fixe dans le script (`PLAN-ADDON.md`, `MEMORY/INDEX.md`,
  `MEMORY/QUESTIONS.md`, `MEMORY/eval`) : aucune option de fichier, tout autre
  chemin est refusé. Le wrapper refuse un distant, une branche autre que
  `master`, un HEAD détaché, un index sale, un `.git` en fichier, un dépôt
  imbriqué et un message sans `docs(memory):` ni §.
- **Route `memory-writer`** : l'`orchestrator` peut adresser l'agent
  (`subagent`, ressource `memory-writer`) ; la route est filtrée par
  `gate_subagents` et disparaît quand `memory_writer_agent_enabled` est `false`.
  ADR: 0034.
- Sans réseau : aucun chemin de push, `git remote` seulement lu (et refusé s'il
  apparaît) ; hooks neutralisés (`core.hooksPath=/dev/null`, `--no-verify`) et
  config locale refusée (`filter.*`, `include`, `pager.*`, `credential.*`,
  `core.*` exécutants, `core.worktree`), en plus de
  `GIT_CONFIG_GLOBAL=/dev/null` et `GIT_CONFIG_NOSYSTEM=1`.
- `scripts/test-memory-writer.sh` : 79 assertions (interface, préconditions,
  allowlist, config locale, réseau absent, dry-run, hooks) ; exécuté par le job
  `Writer agents gated`. `scripts/check-writer-agents.sh` vérifie l'agent, le
  wrapper, l'image, l'option et la fusion `run.sh`.

## 0.11.13

- OpenCode: pinned default 2.4.5 → 2.5.0 (MCP connection pooling across
  directories, stricter `plugin.use` for Git and URL wildcards; no config
  migration in the upstream 2.5.0 release notes). ADR: 0014, 0018.
- `run.sh`: the fallback version now equals the pinned default (2.5.0) instead
  of trailing it at 2.4.4, so an `options.json` without the key no longer
  installs a server older than the app ships. ADR: 0033.
- `run.sh`: the comment on the `latest` channel no longer claims that
  `/releases/latest` still designates the V1 line — measured false on
  2026-12-09; picking the highest stable `v2.x` from the list is unchanged
  (ADR-0017).
- `DOCS.md`, `README.md`: the default is no longer written by hand; they point
  at the pin in `config.yaml`, so a weekly refresh cannot leave them behind (a
  version is computed, not written).
- `.github/workflows/opencode-refresh.yml`: the weekly refresh moves the
  `run.sh` fallback with the pin and refuses to run when they disagree;
  `Lint` fails when the pin, the read-only app and the fallback diverge.

## 0.11.12

- **`coder` en `#high`** : essai borné en production, relevé du benchmark du
  2026-12-09 (+1,7 % de qualité globale, +3,0 points sur les tests complexes,
  sous la dispersion ; +16 % de raisonnement). La variante est portée par le
  suffixe du modèle dans le fichier d'agent. Durée, mesure et critère de retour
  sont dans l'ADR. ADR: 0032.

## 0.11.11

- OpenCode: pinned default 2.4.4 → 2.4.5. ADR: 0014, 0018.

## 0.11.10

- **Gate prompt**: the accepted-risk list leaves the prompt and becomes a
  `--file`, always the last one (order: full diff, delta if any, risks). The
  prompt drops to 87 words outside the file-order paragraph and keeps its four
  rules, "Pas de style." and "N'écris aucun raisonnement sur le verdict." (in
  the prompt since 0.11.2, unchanged). The test asserts the order, the number
  of attached files, and the absence of the risk text from the prompt.
  ADR 0031.
- ADR: 0031.

## 0.11.9

- **`docs-checker` reads the workspace**: measured on 2026-12-06 — a
  sub-agent's working directory is `/share/opencode`, so its files are
  evaluated under the **relative** form, which no absolute allow covers: the
  relative path, `./path` and the absolute path are all refused, while
  `/share/ha-opencode` passes (the bare-directory forms added in 0.11.8 miss
  that form too). `read *` and `glob *` replace the narrow allows, with 34
  sensitive denies re-declared after them (project config,
  absolute and relative, `.opencode`, `/config`, `/data`, `/etc`, `/proc`,
  `/sys`, secrets, `.storage`, `.git`, `.env`) — the last match is a deny in the
  check's model, and the runtime effect is confirmed after the install.
  ADR-0025's intent is unchanged;
  its implementation was wrong.
- **The check knows its limit**: `scripts/check-writer-agents.sh` asserts the
  deny order and the expected effect on ten paths, and states in the code that
  its model compares strings and cannot represent the workspace-relative
  evaluation — it proves the ordering, not the runtime.
- ADR: 0025 (implementation corrected).

## 0.11.8

- **Shell rules are anchored**: measured on 2026-12-06 — `bash /etc/github-api.sh …` is refused while the same call unwrapped passes, and a `;`-appended segment refuses the whole line. `scripts/check-writer-agents.sh` models the anchor and asserts it in both directions; the "substring" claim of ADR-0002 and ADR-0005 is superseded. A copy of a wrapper at another path no longer matches; the arguments after the path stay unconstrained, which is what the wrappers' own validation holds. ADR 0030.
- **`coder` destructive commands**: `git clean`, `restore`, `checkout --`, `reset`, and `git -c … commit/push` are refused and asserted — the class that can erase untracked files or commit around the wrapper.
- **`docs-checker` reads the workspace**: the bare directory forms join the `/*` ones for `read`, `glob` and `external_directory` on both trees, with assertions on each; a fresh subagent could not read `/share/opencode` before this, and the runtime confirmation comes after the install.
- ADR: 0030.

## 0.11.7

- **Review gate delta**: the receipt now carries a `blobs` map (path → index
  blob). In `precommit` mode only, when a previous receipt — read from `HEAD`,
  so an uncommitted one never counts — has one, the gate joins a second `--file`
  holding only the paths whose blob changed, and the prompt asks for findings on
  that delta except a manifest regression in the full diff. Hash, receipt and CI
  still cover the full diff; `range` keeps a single `--file` and `delta: 0`, and
  a path that leaves the change set is not in the delta (the previous receipt is
  its only trace). ADR 0029.
- **Orchestrator**: `opencode api get /api/config` is refused by a `shell` deny
  placed after the allow, so the MCP URL and its token no longer reach a session
  context. The check models the last-match order and asserts both directions.
- **`github-writer`**: its prompt now states the rule that cost a round on
  2026-12-06 — the wrapper is called alone, first word, with no `cd`, `env`,
  `bash` prefix and no redirection. `scripts/check-writer-agents.sh` asserts the
  sentence.
- **`retrieval` surface**: the check now asserts its whole surface (no shell,
  edit or subagent; `webfetch` on `https://*`, `websearch`, the four `*` allows,
  the `.git` denies), instead of only the two denies.
- **Session discipline**: one deliverable per turn, a fresh session past a size
  threshold, `Esc` on a loop — in the `AGENTS.md` seed and in the workspace
  instructions.
- ADR: 0029.

## 0.11.6

- **`reviewer` reasoning budget**: pinned to
  `opencode-go/deepseek-v4.1-flash#low`. On a frozen 0.11.4 diff, two
  order-inverted pairs: duration 2.2–2.7× and reasoning tokens 2.7–3.2× lower,
  four findings shared by the second pair, no blocking finding in any run. The
  measurement proves the cost, not the sensitivity to blocking defects: none
  occurred. ADR 0028.
- **`REVIEW_GATE_RETRY` reaches the gate**: the wrapper captures it before the
  environment sanitisation and passes it on, as it already did for
  `REVIEW_GATE_TIMEOUT`; `0` disables the retry as documented since 0.11.4, and
  an invalid value falls back to `1`.
- **`merge` check narrowed**: `scripts/check-writer-agents.sh` no longer rejects
  the word anywhere in `github-api.sh`; the assertion reads the usage block and
  the subcommand dispatch, so a comment may say "merging stays human" while a
  `merge)` label or a usage line still fails. The two new assertions read a
  here-string, not a pipe (SC2337).
- **ShellCheck in the image**: the image ships ShellCheck `v0.12.0`, the version
  `Lint` pins, verified by SHA-256 per architecture, so a local run and the CI
  agree. `hadolint` is clean on the added `RUN`.
- **Agent surface test**: `scripts/check-writer-agents.sh` asserts the reviewer's
  `model` and refuses `variant` or `request`, and asserts that neither
  `config.yaml` carries `agent_reasoning_effort`.
- ADR: 0028.

## 0.11.5

- **`reviewer` and the HA skill**: the reviewer may call `ha_get_skill_guide`,
  the read-only MCP tool serving the `home-assistant-best-practices` skill; its
  prompt asks for it only when the diff touches `/config` or a Home Assistant
  YAML, and a failed call does not stop the review. One MCP action is allowed,
  every other `ha-mcp_*` action stays denied; no shell, no edit, no subagent,
  no web.
- **Review gate timeout**: a timeout is not a missing verdict. A `rc 124`
  fails closed at once, on a single attempt: the ceiling stays one
  `REVIEW_GATE_TIMEOUT` (1800 s), not 2 × 1800.
- **`last.json` records the verdict the gate reached**: the file is written for
  each verdict outcome — `BLOCK`, `PASS` once the receipt is validated (and, in
  `precommit` mode, staged), `verdict: null` when no verdict was produced, with
  `reported` carrying the `PASS` the model announced but the gate refused,
  including when the receipt could not be staged. Early exits (empty diff, gate
  not run) write nothing, and so does an outcome where `.review-gate` cannot be
  created. The rest of the format is unchanged.
- **`.git` is not documentation**: `docs-checker`, `reviewer` and `retrieval`
  deny reading `*/.git` and `*/.git/*`; neither `.git/config` nor the history
  belongs to a documentation corpus. `scripts/check-writer-agents.sh` asserts
  both denies for the three; `retrieval`'s wider surface is not asserted.
- **Agent surface test**: `scripts/check-writer-agents.sh` asserts the
  reviewer's surface — global deny first, exactly one `ha-mcp_` allow
  (`ha_get_skill_guide`), `read`/`glob`/`skill`/`external_directory` unchanged,
  no shell/edit/subagent/web.
- ADR: 0027.

## 0.11.4

- **`docs-checker`**: a read-only subagent, behind `docs_checker_agent_enabled`
  (default `true` in both apps), checks that every behavioural claim of a
  modified document is proved by a `fichier:ligne` of code or configuration; a
  missing proof is reported as `AUCUNE PREUVE`, and the answer ends with
  `DOC_CHECK: PASS` or `DOC_CHECK: BLOCK`. `read`, `glob` and
  `external_directory` are limited to `/share/opencode/*` and
  `/share/ha-opencode/*`, with `/config/*`, `/data/*`, the secrets and
  `.storage` denied; no shell, edit, MCP, web or subagent. The orchestrator runs
  it after a documentation change and sends a `BLOCK` back to the `coder`; it
  writes no receipt, the gate keeps the decision. The `coder` and the seeded
  `AGENTS.md` carry the same rule: cite the line that proves a claim, or do not
  write it.
- **Review gate retry**: a missing verdict (empty output, invalid JSON, no
  `REVIEW_GATE` line) gets one second attempt (`REVIEW_GATE_RETRY`, default
  `1`; `0` disables) after 2 s, then fails closed. A present verdict ends the
  loop: a `BLOCK` is never replayed, and a `PASS` with a non-zero exit code or
  invalid JSON is refused, with no receipt.
- **Gate status**: after the last attempt the gate writes
  `.review-gate/last.json` (`{verdict, hash, session, at, attempts}`), now
  git-ignored and never committed. The receipt, its hash and its format are
  unchanged; CI recomputes the diff hash and checks the receipt.
- **Merge stays human**: `github-api.sh` exposes `read`, `comment` and `pr`
  only; the agent opens the pull request, merging into `main` stays a human
  decision. `scripts/check-writer-agents.sh` asserts the absence of a `merge`
  subcommand.
- **Wrapper invocation**: the `git-writer` prompt asks for the wrapper to be
  run from the session directory, without `cd` or `workdir`; the wrapper
  enters the repository itself.
- **Gate risks**: the accepted-risk list is now shipped as
  `/etc/review-gate-risks.txt`, next to the image gate.
- ADR: 0024, 0025, 0026.

## 0.11.3

- **Review gate prompt**: a finding now requires a line of the diff and a
  concrete execution path; an unreachable hypothesis is not a finding and files
  outside the diff are not read. After a full pass over the diff, when no finding
  meets these conditions, the answer is PASS: the reviewer does not hunt for a
  defect so that there is one. Unchanged: at most 8 findings, the mechanical
  verdict rule (BLOCK if and only if at least one finding is `bloquant`, no
  reasoning about the verdict) and the final `REVIEW_GATE:` line.
- **Gate timeout**: the default moves from 1200 s to 1800 s
  (`REVIEW_GATE_TIMEOUT`), aligned with the `git-writer` wrapper; the gate call
  and its expiry message use the same value.
- **`lint.yml`**: the bot-author check no longer pipes `printf` into `grep -q`
  but uses a here-string. Under `set -uo pipefail` a producer killed by
  `SIGPIPE` turned a match into a failure (the `SC2337` class of the 0.11.2
  fix); the workflow holds no other `… | grep -q/-m/-L`.
- **ShellCheck**: `ludeeus/action-shellcheck` now pins ShellCheck `v0.12.0`
  through the action's `version` input, so CI judges with the same release as
  the local checks.
- **`git-writer`**: `check_file` also refuses a **regular file** named
  `.review-gate`; the `.review-gate/*` pattern only covers a directory.
- **Receipt-only commit**: after a successful commit, a second call stages
  nothing (the named files are already committed), the gate runs the reviewer
  again and adds its receipt. The wrapper now counts the staged entries that
  belong to the requested files and refuses the commit when there is none
  (`aucun fichier nomme n'est modifie : pas de commit (recu seul)`), instead of
  publishing a commit that contains only a receipt.
- **Tests**: `scripts/test-review-gate-verdict.sh` asserts statically on the
  gate (perimeter and sufficiency sentences, `Maximum 8 constats`, timeout
  1800); `scripts/test-git-writer.sh` covers the `.review-gate` file, the
  push-only option refused as an unknown argument and the receipt-only second
  call; `scripts/check-writer-agents.sh` checks the same bounds on the sources.
- **Corrections to 0.11.2**: the push-only refusal is now exercised by the test
  as that section announced, and the sentence claiming the reviewer prompt
  states that the gate is the image copy is removed (it did not).
  ADR: 0024.

## 0.11.2

- **Agents**: the app provisions two writer subagents, each behind its own option
  (default `true` in the standard app, `false` in the read-only app):
  **`git-writer`** is wrapper-only: its sole permission is a `shell` allow on
  `/etc/git-writer.sh` (`/etc/git-writer.sh *`). `shell` rules match by
  substring (DOCS, Security), so this is a guardrail, not an isolation boundary
  (ADR-0020): the wrapper's validation is what counts, not the invocation path.
  The agent has no `read`, `glob`,
  `external_directory`, `skill` or `edit`, and no direct git. The wrapper
  requires the repository to be **already** on the working branch — it creates
  and switches no branch — and the requested branch to be the current branch; a
  `main` or detached HEAD stops with an explicit message asking for
  `git switch -c <name>` first. It refuses `main`
  exactly (not `main-fix` or `domain-fix`), `HEAD`, `refs/...`, a leading `-`
  and `..`, resolves each file under `/share/ha-opencode` and refuses `.git/`,
  `.review-gate/`, `secrets.yaml`, `.git-credentials` and `.storage`; it stages
  with `git --literal-pathspecs add --` (so `*`, `:` and `:(glob)*` are literal
  paths, not pathspecs), runs the image gate `/etc/review-gate.sh precommit`
  with `REVIEW_GATE_NO_REUSE=1` (timeout 1800; the repository
  `scripts/review-gate.sh` only relays to the repository copy
  `opencode_vscode/review-gate.sh` for the hook and CI, and the wrapper's image
  constant is immutable only inside the container), and stops without a commit
  unless the gate prints `review-gate: PASS`. It extracts the receipt **from this
  run's gate output** (`review-gate: PASS (…) — .review-gate/<64 hex>.json`, by
  `sed -n`) and stops if there is none; after the PASS it checks the whole staged
  index with `git diff --cached --name-only -z`: only the named files plus
  **that exact** receipt may be staged, otherwise it stops without a commit (a
  pre-written `.review-gate/<other hash>.json` is refused). It then commits and
  pushes `git push -u origin <branch>`; si `git push` échoue après le commit, le
  commit reste local et le push se fait à la main ; le wrapper n'offre pas de
  chemin de push seul, pour qu'aucun commit non gaté ne soit publié par l'agent.
  It never builds
  force, amend, reset, clean, remote, fetch, checkout, switch or a push to
  `main`; `--dry-run` prints the commands. Both wrappers pin `#!/bin/bash -p` (never
  `env`) and an absolute `PATH` including `/data/bin`: the `shell` allow matches
  by substring, so `PATH=/tmp/x:$PATH /etc/git-writer.sh …` is accepted, and
  `env` would otherwise resolve a fake `bash` (fake PASS) or a fake `curl`
  (PAT copied). Just after the `PATH` pin, both wrappers **sanitise the
  environment**: every exported variable except `PATH`/`PWD`/`SHLVL`/`OLDPWD`/`_`
  is removed by enumeration (`compgen -e`), exported functions are dropped
  (`compgen -A function`), `IFS` is reset, and `HOME` is fixed to `/data/home`
  (the value `run.sh` exports), never read from the environment or from
  `/etc/passwd`. This closes
  `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0` (a
  `credential.helper` played by `git credential fill`), `GIT_SSH_COMMAND`,
  `XDG_CONFIG_HOME`, `GIT_DIR` and `GIT_WORK_TREE`; the `bash -p` shebang closes
  `BASH_ENV`, `ENV` and the inherited functions before the first line, and
  `LD_PRELOAD` stays out of a script's reach (ADR-0024).
  `REVIEW_GATE_TIMEOUT` is captured before the sanitation (which erases it), so
  the gate call and its dry-run print the timeout actually used.
  The wanted variables are then set: `GIT_TERMINAL_PROMPT=0`,
  `GIT_ASKPASS=/bin/false`, `SSH_ASKPASS=/bin/false`,
  `SSH_ASKPASS_REQUIRE=never` and `GIT_CONFIG_NOSYSTEM=1`. The wrappers do not set
  `GIT_CONFIG_GLOBAL`; if it is inherited, it is removed, so git uses
  `$HOME/.gitconfig` and `~/.git-credentials`. `github-writer` has no `skill`. **`github-writer`** calls only
  `/etc/github-api.sh` (`/etc/github-api.sh *`) to read, comment or
  open a pull request; the repository allowlist is `Edenglish92/ha-opencode`,
  `--dry-run` is the default and `--apply` explicit, a read path containing `%`
  is refused (encoded traversal), the body must live under `/share/opencode` or
  `/tmp/opencode` and is refused as a secret if named `secrets.yaml`,
  `.git-credentials` or under `.storage`. Its `read` covers
  `/share/opencode/*` and `/tmp/opencode/*` because the comment/PR body path is
  free (no `read *`, no `glob`); explicit
  denies follow the allows (`/config/*`, `/data/*`, `*secrets.yaml`,
  `*/.storage`, `*/.storage/*`, `*/.git-credentials`,
  `/data/home/.git-credentials`), so `/etc` and `/proc` are refused too — not
  an isolation boundary. The
  orchestrator routes commit/push to `git-writer` and
  GitHub operations to `github-writer`; the `coder` no longer commits.
  ADR: 0024.
- **Writer bounds**: the index check runs with `git diff --cached --no-renames`
  (a staged rename cannot hide a refused path); `.git` is refused as a file or
  as a directory; the repository and body roots are resolved with `realpath`
  before comparison; API calls are bounded to `--connect-timeout 10 --max-time
  60` and the push to `timeout 120`.
- **Wrappers**: `/etc/git-writer.sh`, `/etc/github-api.sh` and the review gate
  `/etc/review-gate.sh` ship in the image (not in the workspace). Both wrappers
  pin `#!/bin/bash -p` and export
  `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin`
  (`opencode` lives in `/data/bin`), so a `PATH=` prefix accepted by the
  substring `shell` rule cannot resolve a fake `bash`, `git` or `curl`. Both
  neutralise askpass with `GIT_ASKPASS=/bin/false`, `SSH_ASKPASS=/bin/false` and
  `SSH_ASKPASS_REQUIRE=never`: `GIT_TERMINAL_PROMPT=0` alone does not block a
  configured askpass. The GitHub
  wrapper reads the PAT with `git credential fill` and sends it to `curl` on
  stdin (`-H @-`), never in `argv`, a file, a log or the model context; a missing
  credential is a clear error, not a prompt. It
  is the only authenticated **GitHub API** path; the git wrapper lets `git` use
  the credential helper for `git push` (the gate does its own fetch), and
  `retrieval` keeps `webfetch` for public content. Residual: the PAT still lives
  in the app credential store and the wrappers run as the app user;
  `~/.git-credentials` stays denied to the agent shell and to `github-writer`'s
  read. Accepted risk: `LD_PRELOAD` and any code run as the app user are out of
  scope (ADR-0020, ADR-0024) — `bash -p` closes `BASH_ENV`/`ENV`/inherited
  functions, not a loader.
- Disabling `git_writer_agent_enabled` or `github_writer_agent_enabled` removes
  the agent key at the next start; the wrappers stay unused. The read-only app
  ships both at `false`.
- **Tests**: `scripts/check-writer-agents.sh` checks the wrapper-only bounds, the
  documented `shell` substring semantics (a same-named copy elsewhere is
  accepted, ADR-0020), the shebang/PATH pinning and the askpass neutralisation of
  both wrappers, `REVIEW_GATE_NO_REUSE` and the receipt extraction, the `read`
  allowlists of `github-writer` and the denied paths (`/etc/passwd`,
  `/proc/self/environ`, `/data/x`, `/config/secrets.yaml`), the `COPY`/`chmod`
  lines of the image gate and wrappers and the
  option defaults; `scripts/test-git-writer.sh` exercises the dry-run
  (`--literal-pathspecs`), the branch refusals (`main`, `HEAD`, `refs/...`,
  `feat/../x`), the branch prerequisite (current `main` or detached HEAD) and
  acceptances (`main-fix`, `domain-fix`), the file refusals
  in a temporary repository so `secrets.yaml`, `.git-credentials`, `.storage/x`
  and `.review-gate/x` fail with `fichier interdit` rather than `hors depot`,
  the removed push-only option refused as an unknown argument, a nominal gate
  whose receipt is bound to the output (the wrapper commits and pushes to a
  local `origin`), a hostile `PATH` where a fake `bash`/`git`/`curl` is never
  called and where a gate that prints a PASS without a receipt stops the wrapper
  (`PASS sans recu identifiable`), and a
  pre-written `.review-gate/<hash>.json` that `check_index` refuses;
  `scripts/test-github-api.sh` covers the dry-run, the repository/path/body
  allowlists, the encoded-path refusal, a `.git-credentials` body refused as a
  secret, the missing-credential error with no askpass in its environment, a
  hostile askpass that must stay uncalled, a hostile `PATH` where a fake
  `bash`/`git`/`curl` is never called, an environment-sanitation case
  (`GIT_CONFIG_*`, `GIT_SSH_COMMAND`, `HOME`, `XDG_CONFIG_HOME`, `GIT_DIR`,
  `GIT_WORK_TREE`, `BASH_ENV` injected: a fake `git` records its environment, no
  hostile variable reaches it and `HOME` is exactly `/data/home`, and a real
  `BASH_ENV` file that would write a marker is ignored because the wrapper is
  run directly under `bash -p`; `LD_PRELOAD` is out of scope, ADR-0024), and a
  nominal `--apply` where the fake token is on curl's stdin but absent from its
  argv and from stdout/stderr. The `reviewer` accepted-risks prompt lists the
  wrappers as filters, not an isolation boundary (ADR-0020). `main` branch
  protection
  remains the final barrier; the wrapper's branch checks and `push -u origin`
  are the second.
  Verify after install: `/api/agent` shows both agents; `git-writer` refuses a
  branch that is not current, `main`, `HEAD`, `refs/...`, `..` and a file outside
  the repository; a failed push leaves the commit local and the human pushes by
  hand (no push-only path);
  `github-writer` dry-runs a check-runs read and comments only
  after `--apply`; the PAT appears in neither the session, a file nor `ps`.
- **Review gate**: the `reviewer` verdict is mechanical. The agent defines the
  three severities (`bloquant` = a written guarantee is violated *and* the path
  is reachable without already holding write access or code execution in the
  container; `à corriger` = a real gap with no demonstrable exploit in this
  model; `mineur` = documentation, test or wording), runs a single pass (classify
  once, apply the rule, stop — no re-evaluation of the verdict, no reasoning
  about what the user expects) and is capped at 8 findings, 3 lines each. The
  gate prompt keeps a short opening and at most six one-line accepted risks that
  point to the ADRs instead of describing the mechanisms, then states the rule:
  BLOCK if and only if at least one finding is `bloquant`, otherwise PASS. The
  gate now prints `revue expiree (timeout Ns)` on exit 124 and, on a BLOCK whose
  text contains no `bloquant`, `BLOCK sans constat bloquant (regle de verdict non
  respectee)`; both stay fail-closed. `scripts/test-review-gate-verdict.sh`
  covers the parser hermetically (fake `opencode` on `PATH`, temporary
  repository): PASS writes a receipt, BLOCK with and without a `bloquant`
  finding, and a timeout.
- **ShellCheck**: un `PASS` de la gate pouvait être lu comme un échec (`SC2337`,
  `pipefail` + `grep -q`) : les pipelines `grep -q`/`-Fq`/`-Fxq` de
  `git-writer.sh`, `scripts/check-writer-agents.sh` et
  `scripts/test-git-writer.sh` lisent maintenant une here-string, donc un
  producteur tué par `SIGPIPE` ne transforme plus une correspondance en erreur.

## 0.11.1

- **Security**: every `ha-mcp` write tool is denied globally. `plan`, `build` and
  user agents keep the reads (`ha_get_*`, `ha_config_get_*`, `ha_config_list_*`,
  `ha_list_*`, `ha_search`, `ha_eval_template`) but can no longer call a service,
  set an integration or reload the core by default, directly or through Code
  Mode; an agent that explicitly re-allows `ha_call_service` overrides it; the
  25 named write tools are held by non-overridable policies; a future write
  tool is refused by default by the global permission, but an agent `allow` can
  reopen it until it is added to the policies. `ha-writer` re-allows
  `ha_call_service` and remains the shipped HA write path. ADR: 0023.
  Verify after install: `plan` refuses `ha_call_service`; `ha-writer` still
  performs an approved service call (the CI checks the emitted rules, not the
  runtime order); an agent that explicitly allows `ha_set_integration` is still
  refused (policy layer). In the read-only app, `ha-writer` is disabled by
  default; enable `ha_writer_agent_enabled` to restore the service-call path.
- Disabling `hardening_deny_secrets`, `hardening_ask_shell` or
  `hardening_ask_config_edit` stops writing its rules; the rules already
  written stay in `opencode.json` and must be removed manually (an identical
  user rule cannot be told apart). For `hardening_ask_shell`, the root
  `shell * ask` stays; the `orchestrator`/`coder` conversion is re-evaluated at
  each start and disappears with the option (their definitions are rewritten
  from the image).

## 0.11.0

- The app provisions an optional **`orchestrator`** primary and two execution
  subagents: **`coder`** (edits code, scripts and YAML; `/config` edits ask;
  shell allowed) and **`ha-writer`** (one approved `ha_call_service`, no edit).
  The orchestrator routes search to `retrieval`, review to `reviewer`, writes to
  `coder` and HA actions to `ha-writer`; it does not use edit or a service call
  (its diagnostic shell is a filter), asks before an action, and verifies a
  subagent claim by reading. Each has its own option
  (default `true` in the standard app; the read-only app ships `coder` and
  `ha-writer` disabled); the app default agent remains `plan` — set
  `default_agent: orchestrator` to use it. The seeded `AGENTS.md` mentions the
  three. The orchestrator reads integration entries (`ha_get_integration`) but
  not their configuration: an entry reload goes through `ha-writer` and
  `homeassistant.reload_config_entry`, and changing an integration's debug log
  level stays a user click. ADR: 0020.
- Repository: a **review gate**. A local pre-commit hook runs `reviewer` on the
  branch diff against its merge-base and fails closed: it blocks on a
  `REVIEW_GATE: BLOCK` verdict, a missing marker, an unavailable reviewer or an
  invalid receipt, and only a `PASS` carrying a reviewer session writes a
  receipt under `.review-gate/`. The `Review gate` CI job requires a receipt
  whose hash matches the pull request diff; `--no-verify` bypasses the hook
  locally but not CI. Automated pull requests (Dependabot, refresh workflows)
  are excluded; their review remains the maintainer's. ADR: 0021.
- The **`retrieval`** helper reads the public web through `webfetch` (`https://`
  only) and `websearch`: it can open a public PR, an issue or a documentation URL
  and cite it. Web content is untrusted; private GitHub content needs the
  authenticated wrapper (planned, separate). ADR: 0022.
- With **`hardening_ask_shell`**, the app poses a **global** `shell *` ask rule,
  which covers `plan`, `build` and any agent without a shell rule. The shell
  `allow` rules of `orchestrator` and `coder` are turned into `ask`; their `deny`
  rules stay after and win, so an orchestrator command outside its whitelist
  stays denied. User agents are not modified, and nothing persists when the
  option is turned off.

## 0.10.0

- Two read-only helper agents are now provisioned with the app, like `assist`:
  **`retrieval`** (documentary and configuration search: `read`, `glob`,
  `skill`, `external_directory`; no shell, edit, MCP or subagents) and
  **`reviewer`** (adversarial review on a fixed corpus, `steps: 12`, reads only
  the named files). They are controlled by `retrieval_agent_enabled` and
  `reviewer_agent_enabled` (default `true`); disabling removes only the matching
  key. A subagent report is a claim, verified by the parent, and the seeded
  `AGENTS.md` carries the delegation and review rules. ADR: 0019.

## 0.9.12

- New weekly workflow **OpenCode refresh**: it resolves the highest stable
  `v2.x` release, and when it differs from the pinned default it opens a pull
  request that moves `opencode_version`, bumps the app patch version and adds
  the CHANGELOG section — merged once Lint is green, like the monthly refresh.
  The app stays pinned: only the pull request is automatic. It refuses a
  release without an asset digest, never downgrades on its own, and an explicit
  `workflow_dispatch` version is the rollback path. ADR: 0018.

## 0.9.11

- OpenCode: the pinned default moves from 2.3.0 to **2.4.4** (published
  2026-12-03); 2.3.1, 2.3.2 and the 2.4.0 → 2.4.3 releases were never installed.
  ADR: 0014.
- Fix `opencode_version: latest`: it queried `/releases/latest`, which still
  points at the V1 line (v1.19.6), so `latest` would have **downgraded** the
  install instead of updating it. It now takes the highest stable `v2.x`
  release from the release list and keeps that release's asset digest, so the
  version and the checksum can no longer come from two different releases.
  ADR: 0017.

## 0.9.10

- Monthly refresh: image rebuilt from the Debian base and current packages. ADR: 0016.

## 0.9.9

- Docs: fifteen **architecture decision records** now live in `docs/adr/`.
  Each one states the context, the decision, its consequences and how to roll
  it back — from the hardening rules to the release chain.
- Docs: `DOCS.md` for both apps, and the store descriptions, are now in
  English.

## 0.9.8

- Fix `opencode-pair` and `opencode-client` failing with "Server at
  http://127.0.0.1:4096 requires a password; set OPENCODE_PASSWORD". Both
  wrappers sourced the client env file but did not export
  `OPENCODE_PASSWORD`, so the CLI could not authenticate when connecting
  with `--server`. They now export it, falling back to
  `OPENCODE_SERVER_PASSWORD` for older env files.

## 0.9.7

- Each architecture now publishes a signed **SPDX SBOM** and a build
  **provenance** attestation (repository, commit, workflow, base image), using
  cosign keyless like the image signatures.
- CI verifies both attestation types before creating the release.
- Docs: verify or download the SBOM and the provenance.

## 0.9.6

- Every image is now signed with **cosign keyless** (Sigstore): each
  architecture and the multi-arch index. CI verifies the signatures before
  publishing the release, so an unsigned tag cannot be released.
- The base image reference and digest are recorded as OCI labels
  (`org.opencontainers.image.base.name` and `.digest`) for traceability.
- Docs: how to verify an image, and what the signature guarantees (and does
  not: the Supervisor does not check it at install time).

## 0.9.5

- Fix the timeout path of `opencode_assist`: a timed-out turn left the OpenCode
  session cached and busy, so the next question could hit a 409. The session is
  now forgotten and deleted best-effort, and a 409 on prompt creates a fresh
  session and retries once.

## 0.9.4

- New Home Assistant integration **`opencode_assist`**: a `conversation` agent
  that forwards Assist turns to the dedicated OpenCode `assist` agent. One
  OpenCode session per HA conversation (6 h TTL), Basic auth, response timeout,
  administrators only by default, configurable directory and allowed user IDs.
- Deployed with `deploy/install-assist.sh` (`--check`, `--uninstall`). The app
  does not install it: it writes to `/config`, and Home Assistant must be
  restarted. The read-only app cannot deploy it from inside the container.
- The component version is checked against the app version in CI, and its Python
  syntax and JSON files are validated.
- Docs: install, options, failure modes.

## 0.9.3

- The `assist` agent now runs on **Claude Haiku 5.5**. Assist answers are short
  and tool loops are few, so a fast, concise model fits better; Haiku is no
  longer overridden by `default_model`, which stays the coding agent's model.
- Docs: the Assist model is independent from `default_model`.

## 0.9.2

- Fix: the workspace shell patterns are broadened to `*.opencode*`, so
  `ls .opencode` — the directory itself, with no child path — is refused. The
  0.9.1 pattern required a slash after the name, which still let the agent list
  the folder's entries.
- The former pattern stays in the managed list for pruning only, so it is
  removed from the configuration instead of lingering.
- Rule count unchanged; read/edit rules untouched.

## 0.9.1

- Fix: the workspace rules (`opencode.json`, `opencode.jsonc`, `.opencode/`) are
  now also emitted in **relative** form. A session opened in `/share/opencode`
  matches an internal file against its location-relative path, so the absolute
  rules introduced in 0.8.7/0.8.8 never applied: the agent could still read and
  rewrite its own instructions. Measured on a fresh session, which read
  `.opencode/skills/.../SKILL.md` without being stopped.
- The shell patterns follow (`*opencode.json*`, `*.opencode/*`), since shell
  matching works on the raw command text.
- Both forms are kept, so the rule also holds for a session opened outside the
  workspace: relative matches internal paths, absolute matches external ones.

## 0.9.0

- New **`assist` agent**, provisioned by `run.sh` from `config/assist-agent.json`
  (copied into the image): a read-only Home Assistant assistant with a global
  `deny`, an allowlist of 13 read-only `ha-mcp` tools, and a short French prompt.
  It can be selected in OpenCode and driven with `opencode run --agent assist`.
- New option `assist_agent_enabled` (default `true`). The app owns the
  `agents.assist` key: rewritten at every start, removed when disabled; other
  agents are preserved.
- The agent model follows `default_model` when it is set.
- CI validates `config/assist-agent.json`.
- Docs: the agent, its scope, and the fact that the Home Assistant conversation
  integration is delivered separately.

## 0.8.10

- New `/app.version` written at build time from the Home Assistant builder's
  `BUILD_VERSION`, and copied to `~/.app-version` at start. It tells the version
  actually running apart from the one in the repository — reading
  `config.yaml` was not enough, and a version file is one line instead of an
  exported variable inherited by every process.
- The seeded `AGENTS.md` now opens with "before acting": read `PLAN-ADDON.md`
  §1/§5 for the project state, `ROTATION-SECRETS.md` §2/§3 before touching a
  secret, and the CHANGELOG before publishing. Same rule in the workspace copy.
- New `scripts/etat.sh` (workspace): one-shot snapshot of the installed and
  repository versions, CHANGELOG consistency, repository state, rule counts and
  the workspace shell-rule duplicate guard.
- CI: the first CHANGELOG section must match `config.yaml`, so a release can no
  longer be born without notes.

## 0.8.9

- Fix: the two workspace shell rules (`*/share/opencode/opencode.json*` and
  `*/share/opencode/.opencode/*`) are now declared in the managed list, so they
  are pruned before being rewritten. They were emitted in the deny block only,
  which meant **one extra copy at every start** — two copies after two
  restarts, four after four. An existing duplicate is removed at the next start,
  since the rule is now recognised.
- Nothing changes functionally: the same paths stay refused.

## 0.8.8

- Security: `/share/opencode/.opencode/` is refused in read and write, in
  `permissions` and in the non-overridable `policies`. That directory holds the
  project's skills — instructions injected into the agent's own context at the
  next start — so writing there was a way to modify its instruction surface. The
  runtime still loads them: the deny only covers the tools.
- Docs: the reason, and what it costs (the agent can no longer author a skill in
  the workspace; you still can).

## 0.8.7

- Security: the workspace project configuration (`/share/opencode/opencode.json`
  and `opencode.jsonc`) is refused in read and write, through `permissions` and
  the non-overridable `policies`. That was the only path by which the assistant
  could author the configuration loader's input, where a `{file:…}` substitution
  loads a file — a secret — into the system prompt, bypassing every tool rule.
- Security: the app no longer exports `OPENCODE_PASSWORD`. The variable was
  inherited by the managed service and then by the tools' shell, where it could
  be read; nothing else in `run.sh` used it. This reduces the surface rather
  than closing it: `opencode service get password` still returns the stored
  value, so a shell that shares the server's identity can always recover it.
- Security: log redaction no longer carries the password or the MCP URL in the
  arguments of a long-lived `sed`. The substitution script goes to a mode-600
  file, is read with `sed -f`, then deleted.
- Downloads require a published checksum: an archive without one is refused
  instead of installed unverified. Consequence: if the vendor metadata cannot be
  fetched at first start, the binary is not installed and the app stops with an
  explicit message.
- Docs: the three behaviours above, and why they narrow the shared-root exposure
  without pretending to remove it.

## 0.8.6

- New option `hardening_deny_paths`: a list of absolute paths refused in read
  and write, for secrets that live outside `secrets.yaml` — a Zigbee2MQTT
  `configuration.yaml`, an ESPHome `secrets.yaml`. Each path gets `read`/`edit`
  denies in `permissions`, the matching non-overridable `tool.use` policies, and
  a shell pattern on the literal path. Non-absolute entries are reported and
  ignored.
- The app records the paths it applied in `.ha-opencode-extra-paths.json`
  (mode `600`, under `/data`), so removing a path from the option also removes
  its rules at the next start. Without that memory the old denies would stay
  active and invisible, silently blocking a file the option no longer mentions.
- Docs: the option, why it complements moving a secret out of `/config` rather
  than replacing it, and its limits (a shell path relative to `cd`, a glob, or a
  symlink still bypasses the literal shell pattern).

## 0.8.5

- Security: the downloaded binaries are verified before extraction. OpenCode is
  checked against the `sha256` digest GitHub publishes for its release asset,
  and the VS Code CLI against the `sha256hash` of the VS Code update API. A
  mismatch rejects the archive and keeps the installed binary; on a first
  install it stops the app. Archives are no longer extracted unverified as
  root.
- CI: every GitHub Action is pinned by commit SHA instead of a mutable tag
  (Dependabot still updates them).
- Startup: the service is probed for up to 30 seconds instead of a fixed 3, so
  a slow start no longer races with the `serve` fallback on the same port.
- Logs: the app log mirror starts at `tail -n 0`, so a restart no longer
  replays the whole `opencode.log` history into the app log. The full history
  stays in the file.
- Docs: integrity checks, the new log behaviour, and troubleshooting rows.

## 0.8.4

- Security: the critical denies are now written twice — as `permissions` for the
  interactive `ask`, and as **`policies`** (`tool.use`) for the hard `deny`.
  Policies are evaluated after every other rule and after saved approvals, and
  they can never grant, so a project-level `opencode.json` written by the
  assistant can no longer widen them.
- Security: `grep` is denied under `hardening_deny_secrets`. Its permission
  resource is the search pattern, not the path, so a path-based rule never
  applied and the tool could pull `secrets.yaml` values into the model context.
- Security: an invalid `opencode.json` is no longer ignored. It is kept as
  `opencode.json.invalide.<date>` and replaced by a clean file; a failed rewrite
  now stops the app instead of running without rules.
- Security: the app log mirror is filtered on the fly (API password and MCP
  URL), not only cleaned at start; `jq` receives the password and the MCP URL
  through a mode-600 file instead of the process command line; a malformed
  `ha_mcp_url` is rejected before it can reach the logs; a failed
  `service start` is reported instead of being swallowed.
- Docs: **new "What these rules do not protect" section**. Permissions are a
  guardrail against accidents, not a confidentiality boundary: a symlink in the
  workspace reads through a `deny`, `glob` lists names, `shell` rules are
  substring filters, and the read-only app protects integrity only. A secret
  that reached the model must be rotated.

## 0.8.3

- CI: the monthly refresh now triggers the release chain explicitly. A commit
  pushed with `GITHUB_TOKEN` does not start workflows, so the version bump used
  to leave the Supervisor offering a version whose image was never published.
  The chain is now bump → Lint → Build on the same commit; a manual Build run
  is accepted only for a commit that already has a successful Lint run, and a
  final job fails if the version tag is missing from the registry.
- Security: `opencode_password` must now be at least 16 characters long; the
  app refuses to start otherwise. **Breaking** for an existing shorter value.
- Security: `hardening_deny_secrets` now denies **reading** `secrets.yaml` and
  `.storage/*` (it only asked for confirmation before) and denies reading
  `/data`, which holds the API password, the MCP token and the tunnel
  authentication. Shell commands aimed at the app's credential files
  (`~/.config/opencode`, `~/.local/share/opencode`, `~/.vscode/cli`,
  `~/.copilot`, `~/.git-credentials`, `~/.opencode-client.env`,
  `~/.bash_history`, `/data/options.json`) are denied too. `~/.opencode/plan`
  stays readable so the Plan agent can reload its own plan.
- Docs: pairing window of the VS Code tunnel device code, updated permission
  list, and the real release chain.

## 0.8.2

- Security: the API password is no longer passed as a CLI argument, so it is
  no longer written to `opencode.log`. The service configuration is written
  directly to `service.json` (mode `600`), and historical occurrences of the
  password in the service log are redacted at start.
- New option `install_opencode_extension` (default `true`): install the OpenCode
  V2 VS Code extension into the server on first start if missing.
- Docs: password handling, extension installation and troubleshooting.

## 0.8.1

- `hardening_deny_secrets` also denies shell commands that mention
  `secrets.yaml` or `.storage` (targeted and best-effort; `/data` stays
  covered by the `edit` tool only, since the OpenCode binary lives there).
- Docs: permissions are per tool; what the shell rules do and do not cover.
- App icons (`icon.png`, `logo.png`).

## 0.8.0

- Second app `opencode_vscode_ro`: same image and version, `/config` mounted
  read-only. Both apps can be installed side by side.
- New options: `default_agent`, `default_model`, `hardening_deny_secrets`,
  `hardening_ask_config_edit`, `hardening_ask_shell`, `seed_agents_md`.
- `run.sh`: managed OpenCode permission rules rewritten at every start
  (rules targeting other actions or paths are preserved), optional `AGENTS.md`
  seeding when the file is missing, default agent/model merged without
  overwriting other keys.
- Docs: four-layer hardening model, profiles table, managed permissions,
  HA-MCP pointer, explicit note that `AGENTS.md` is advisory.
- CI: lint both apps and check that versions match; the monthly refresh bumps
  both `config.yaml` files.

## 0.6.1

- README, LICENSE (MIT) and CI workflows.
- `DOCS.md`: managed service wording (no more `opencode serve`).

## 0.6.0

- Name without the "POC" suffix.
- Managed OpenCode service (`0.0.0.0:4096`) with watchdog and log mirroring.
- `opencode-pair` helper (API-based pairing) and hardened client wrapper.
- UTF-8 locale, `OPENCODE_PASSWORD` exported for CLI commands.
- VS Code machine settings created on first start (no automatic port forwarding).

## 0.5.0

- `/config` mounted read-write.

## 0.4.0

- Optional `ha_mcp_url` (remote MCP) with targeted merge into the OpenCode config.
- `public_url` option for pairing links.

## 0.3.0

- `opencode_password` option (required), `DOCS.md`.

## 0.2.0

- OpenCode server added alongside the VS Code tunnel.

## 0.1.0

- Initial POC: VS Code tunnel only.
