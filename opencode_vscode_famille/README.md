# OpenCode Atelier Famille

Same image as **OpenCode VS Code Tunnel**, with a third profile: a family
workshop with **no Home Assistant access** — no `/config`, no `/share`, no VS
Code tunnel, no HA-MCP. The container has no `map:` at all
(`config.yaml:1-10`), the OpenCode service listens on `127.0.0.1:4096`
(`opencode_vscode/run.sh:1019-1021`), and the only entry point is the family
portal on port `4097` (browser access HTTPS only, through the Cloudflare route).

- **Accounts and MFA** — `admin` (bootstrapped from `portal_admin_password`)
  plus member accounts created from `/admin` (in practice `lea`, `tom`,
  `maman`). Passwords are hashed with scrypt; TOTP is mandatory at first login
  and comes with 10 one-time backup codes
  (`opencode_vscode/family-portal.mjs:2015-2058,4003-4038,342-392`).
- **Several discussions per person** — each account keeps persisted discussion
  threads (up to 20), each with its own OpenCode session (created immediately by
  `POST /api/me/threads`, or on the first prompt for a legacy/default thread
  without one) with agent `atelier` and directory `/data/atelier/<compte>`
  imposed by the portal; one active turn per account (15 min budget, `/wait`
  sliced under undici's 300 s `headersTimeout`, a timeout keeps the session and
  resumes by reloading OpenCode history), thread history reloaded from OpenCode
  when a thread is reopened or on demand from the header « Rafraîchir » button
  (`POST /api/me/threads/<id>/refresh`, no message posted), titles followed
  from OpenCode with a manual rename when wanted, and the admin reads every
  account's threads; a turn ending without assistant text shows the warning
  « L'agent s'est arrêté sans répondre (limite d'étapes ou outil bloqué).
  Reformulez ou simplifiez la demande. » instead of staying silent, recovery
  and warning hydration are bounded (session probe, `warningSettled`,
  `recoveryMaxProbes`), and a new session resets the thread state
  (`opencode_vscode/family-portal.mjs:44-48,584-624,1886-1889,3093-3122,3294-3502,3658-3748,4458-4461,4486-4533,4535-4560,4576-4594,5102-5162,5461-5473`).
- **Attachments** — `/app` can join up to 3 images (`.png`, `.jpg`, `.jpeg`,
  `.webp`, `.gif`) or text documents (`.txt`, `.md`, `.csv`) per message; each
  file is validated (extension + magic bytes/UTF-8, 5 Mio max, account quota
  100 `upload-*` files or 100 Mio, one upload in flight) and stored under
  `upload-<16 hex>.<ext>` in `/data/atelier/<compte>`
  (`opencode_vscode/family-portal.mjs:76-80,246-334,2573-2619,2621-2657,4679-4795`).
- **Per-person gallery** — `/app/files` (`Ma galerie` in the nav) lists the
  account's `.pptx`, `.png`, `.svg`, `.html`, `.jpg`, `.jpeg`, `.webp` and
  `.gif` files (uploaded raster images included; `.txt/.md/.csv` attachments
  stay outside the gallery), offers a Type filter (Tous, Images,
  Présentations, Pages web) and six sort orders (recent/oldest, name A→Z/Z→A,
  size large→small/small→large) with a counter and an explicit empty-filter
  state, and opens a plain left click on a file name or preview in the
  integrated viewer (`#viewer-dialog`): raster images directly in `<img>`, SVG
  fetched same-origin into a `data:image/svg+xml` `<img>`, HTML fetched
  same-origin in a `sandbox="allow-same-origin"` iframe **without**
  `allow-scripts` (CSP meta injected with `DOMParser`, 1 MiB UTF-8 cap),
  `.pptx`/other formats in an information panel, keyboard navigation, focus
  trap, `inert` background and direct download links (card `.file-download` and
  viewer `#viewer-download`); Ctrl/Cmd/middle clicks keep the native link. The
  admin's `/admin/files` (`Fichiers des comptes`) now has the same Type/Sort
  controls applied per account, a multi-account selection bar, per-card delete
  buttons and a confirmation modal, with no viewer; members and admins can
  delete files (single or batch, confirmed) through `POST /api/me/files/delete`
  and `POST /api/admin/files/delete`, with confirmation text, focus restoration
  to an attached trigger, and reload or local DOM removal on success
  (`opencode_vscode/family-portal.mjs:128-138,1172-1245,1315-1403,2409-2417,2543-2571,2822-2957,5249-5256,5374-5381`,
  `opencode_vscode/family-portal/app.js:190-366,368-465,532-1807,3478-3481`,
  `opencode_vscode/family-portal/app.css:1655-1908`, ADR-0067, ADR-0068,
  ADR-0069). Folders are navigable since 0.28.0 (breadcrumb, current
  sub-folders shown above the current files, `MAX_LISTED_FOLDERS = 200` at
  `opencode_vscode/family-portal.mjs:107`; ADR-0096) and a folder can be
  deleted recursively with explicit confirmation since 0.29.0 (`.folder-delete`
  button on every folder, dedicated modals, `POST /api/me/folders/delete` and
  `POST /api/admin/folders/delete`, fail-closed preflight refusing symlinks,
  hidden/`upload-*` names, 2000 entries and 16 segments; ADR-0097).
- **Creation, images, filtered web and file organisation** — the agent calls
  only four argument-free wrappers: `/etc/atelier-create.sh` (laid-out PPTX,
  charts, images, structured HTML and local PNG previews),
  `/etc/atelier-image.sh` (generated images by default for created
  illustrations: Workers AI until the quota, then Muse Image 2;
  `quality:"best"` → Muse direct; ADR-0103),
  `/etc/atelier-web.sh` (HTTPS fetch and search through Cloudflare for
  Families DNS, SafeSearch forced) and `/etc/atelier-files.sh` (file
  organisation, one operation or a `batch` of 1 to 50, including recursive
  `rmdir` with `recursive: true` on explicit user request only; ADR-0097)
  (`opencode_vscode/config/atelier-agent.json:184-187`,
  `scripts/check-writer-agents.sh:1563-1566`). The agent has a 90-step budget
  (`opencode_vscode/config/atelier-agent.json:4`) and a 15-minute turn
  (`opencode_vscode/family-portal.mjs:36`), with a « Budget d'étapes
  (impératif) » prompt section (at most 4 web calls per reply, exact request
  file names, no identical retry, always finish with text;
  `opencode_vscode/config/atelier-agent.json:191`,
  `scripts/check-writer-agents.sh:1390`).
- **Chat interface, live activity status and design styles** — `/app` is a
  mobile-first chat interface (sidebar on desktop, drawer on mobile) with
  Markdown replies rendered in DOM by the local parser (`markdown.js`, no
  `innerHTML`; pipe tables, `~~del~~` and code language labels), per-reply and
  code-block « Copier » buttons, a header « Rafraîchir » button forcing a fresh
  history read without posting a message, a sticky auto-growing composer,
  in-page confirmation and toasts, a « Revenir en bas » button, and
  light/dark/system themes with blue/violet/amber accents plus five design
  styles (`classic`, `flat`, `3d`, `glass`, `paper`) stored on the device
  (`localStorage`, applied before the stylesheet by `theme.js` to avoid a
  flash); while a turn is busy the portal derives a readable activity status
  from the OpenCode 2.6.4 assistant parts (creation type, web search/fetch,
  attachment read, reasoning/text) and shows it in `#status` and
  `#typing-label`; among those two, only `#status` (`role=status`) announces
  (`#typing` is `aria-hidden`); other live regions remain, e.g.
  `#live-announcer` (replies), `#toasts`, `#threads-status`, `#attach-list`
  and the `role="alert"` error areas (`#threads-error`, `#error`). It never
  exposes raw commands or paths. The
  0.14.2 accessibility pass adds 44 px mobile targets, WCAG contrast, visible
  focus, reduced-motion support, inert drawer/modal, bounded toasts and a
  single live announcer; 0.14.3 fixes the measured layout (`--bar-h` and
  `--composer-h`), keeps toasts above « Revenir en bas », constrains the
  mobile theme menu to the viewport and truncates long status text; 0.14.4
  clarifies the navigation labels and current page (a non-clickable
  `span.nav-current[aria-current="page"]` only on exact pages, no false
  current on admin subpages) and stretches the thread rename/delete actions to
  the full thread-item height; admin and gallery pages share the same visual
  language
  (`docs/adr/0061-atelier-portal-redesign.md`,
  `docs/adr/0063-portal-refresh-button.md`,
  `docs/adr/0064-portal-a11y-polish.md`,
  `docs/adr/0065-portal-activity-status.md`,
  `docs/adr/0066-portal-design-styles.md`,
  `docs/adr/0067-portal-nav-thread-actions-gallery-filters.md`).
- **Installable PWA** — manifest, icons and a static-only service worker
  (`opencode_vscode/family-portal/manifest.webmanifest`,
  `opencode_vscode/family-portal/sw.js`; `theme.js` and `markdown.js` are
  network-first with the other static assets, `atelier-static-v6`).

## Install

[![Open your Home Assistant instance and show the add app repository dialog with a specific repository URL pre-filled.](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FEdenglish92%2Fha-opencode)

1. Add the repository with the button above, or in Home Assistant: *Settings → Apps → App store → ⋮ → Repositories* → `https://github.com/Edenglish92/ha-opencode`.
2. Install **OpenCode Atelier Famille**.
3. Set **`opencode_password`** and **`portal_admin_password`** — at least 16
   characters each; the app refuses to start otherwise
   (`opencode_vscode/run.sh:106-134`).
4. Start the app, open the **HTTPS** Cloudflare route you created for the
   container on port `4097`, e.g. `https://famille.orcel.org` (browser access
   is HTTPS only: cookies are `Secure`, `secureCookies: true` at
   `opencode_vscode/family-portal.mjs:5717`; direct HTTP is not supported),
   log in as `admin`, enrol TOTP and store the 10 backup codes, then create the
   member accounts (password ≥ 12 characters).
5. Members log in, enrol TOTP once and land on `/app`.

Options, portal routes, wrappers, network exposure and limits:
**[DOCS.md](DOCS.md)**.

## Security

No Home Assistant access: `/config` and `/share` are not mounted, no tunnel and
no MCP server. All accounts share the same `atelier` agent inside the container
and are separated by directory under `/data/atelier` and by the portal, not by
OS users (`docs/adr/0048-family-profile.md`, `docs/adr/0050-family-portal.md`,
`docs/adr/0054-portal-threads.md`, `docs/adr/0055-portal-attachments.md`,
`docs/adr/0056-portal-thread-titles.md`,
`docs/adr/0057-portal-history-timeout.md`,
`docs/adr/0062-portal-wait-slices-timeout.md`,
`docs/adr/0063-portal-refresh-button.md`).
The web filter is a domain/resolver filter, not a content filter
(`docs/adr/0049-atelier-wrappers.md`).
