# ADR-0064 — Family portal: accessibility, contrast and layout polish

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.2
- Supersedes: — · Superseded by: —

## Context

The 0.14.x Atelier portal (ADR-0061, ADR-0063) was readable on desktop and
mobile, but a review of the rendered interface found accessibility and polish
gaps: touch targets below 44 px on mobile, low-contrast non-text borders, a
hidden textarea focus ring, an unreliable theme first paint (a flash before
`pwa.js` ran), a hard-coded `calc(100dvh - …)` chat height that broke when the
admin bar wrapped, an open drawer or modal that did not trap or restore focus,
unbounded toasts and duplicated live announcements (`#messages` was a polite
live region while errors could be announced twice), a hanging "Prêt." status
during awaiting-reply and offline states, a copy fallback that only handled a
missing Clipboard API, and inconsistent admin/gallery details. The portal CSP
stays `script-src 'self'` with no external resource or inline script
(`opencode_vscode/family-portal.mjs:97-100`), and all rendering is DOM /
`textContent` only.

## Decision

### Accessibility and visual polish (CSS, HTML, theme)

- **44 px touch targets on mobile**: `@media (max-width: 859px)`
  (`opencode_vscode/family-portal/app.css:2288-2346`) gives `min-height: 44px`
  and `min-width: 44px` to `.thread-action`, `.thread-open`,
  `.theme-options button`, `.copy-btn`, `.code-copy`, `.attach-remove`,
  `.attach-label`, `.bar nav a`, `.bar nav button`, `.theme-menu summary`,
  `.suggestion`, `button.linklike`, generic `button`, `.new-thread`,
  `.send-btn`, `.icon-btn`, `.action button`, `.file-name`,
  `.thread-admin-item a`, `td.actions a`, `main p a` and `label.check`, plus
  `min-height: 44px` on visible form fields (`:2321-2325`); desktop keeps the
  base 40 px thread action target (`app.css:742-757`; the former 36 px desktop
  override was removed by ADR-0067).
- **Focus**: `.composer textarea:focus { outline: none }` is removed and
  `#attach-input:focus-visible + .attach-label` shows the visible focus ring
  (`app.css:1296-1299`), backed by `aria-label="Joindre un fichier"` on the
  label (`family-portal.mjs:1145`).
- **Reduced motion**: `@media (prefers-reduced-motion: reduce)`
  (`app.css:2348-2363`) zeroes transition/animation durations, `scroll-behavior`
  and removes the spinner, toast and refresh-icon animations.
- **Flex layout + safe areas**: `html`/`body` are full-height flex columns and
  `main` is `flex: 1 1 auto; min-height: 0` (`app.css:183-231`);
  `.chat-shell`/`.chat-main` use flex (`:595-605,776-784`) with no
  `calc(100dvh - …)` height, the desktop grid keeps `grid-template-rows`
  (`:2254-2286`) and only `.messages` scrolls (`:852-861`). `viewport-fit=cover`
  (`family-portal.mjs:931`), `env(safe-area-inset-top)` on `.bar`
  (`app.css:266-278`) and `env(safe-area-inset-bottom)` on the composer
  (`:1235-1243`).
- **Non-text contrast**: `--border-strong` is `#8a8a80` in light
  (`app.css:14`) and `#6b7280` in dark (`:62,109`), applied to inputs,
  `.composer-box`, `button.ghost` and `button.linklike` (`:437,471,502,1251`);
  the WCAG test checks `--border-strong` against `--card`/`--bg-elev` (≥ 3:1)
  and the text pairs (≥ 4.5:1) for the nine theme × accent combinations
  (light, dark and system-dark × blue/violet/amber,
  `scripts/test-family-portal.mjs:6340-6366`, loop `6389-6401`).
- **Dark accents without `data-theme` and first paint**: the
  `prefers-color-scheme: dark` block now also defines
  `:root:not([data-theme])[data-accent="violet"|"amber"]` (`app.css:99-171`).
  `theme.js` is a classic, dependency-free script loaded in the `<head>`
  before `app.css` and without `defer` (`family-portal.mjs:938-940`): it reads
  and validates `atelier-theme` / `atelier-accent`, sets `data-theme` /
  `data-accent`, `colorScheme` and the initial `theme-color`
  (`theme.js:1-138`); `pwa.js` shares that logic through
  `window.AtelierThemeCore`, keeps the menu, `aria-pressed`, system-change
  listener and service-worker registration (`pwa.js:6-209`), and returns focus
  to the menu `<summary>` when a click or Escape closes the `<details>`
  (`pwa.js:78-139`). `theme.js` joins `STATIC_FILES`
  (`family-portal.mjs:111-121`) and the network-first service-worker assets
  with `CACHE_NAME = atelier-static-v4` at that release, then
  `atelier-static-v5` by ADR-0066 (`sw.js:7-21`). The layout exposes the
  theme menu on signed-in pages and on the anonymous login/TOTP/setup pages
  (`family-portal.mjs:895-949`, `themeMenuHtml` at `865-893`).

### Drawer, modal, toasts and announcements

- **Mobile drawer**: `openDrawer` (`app.js:1206-1220`) marks the rest of the
  interface `inert` (`setInert`/`syncOverlayInert`, `:1041-1054`), moves focus to
  `#drawer-close` (or the first focusable) and traps Tab/Shift+Tab through the
  shared `focusableElements`/`trapFocus` helper (`:158-188`, `trapConfirmFocus`/`trapDrawerFocus` at `:2218-2226`); `closeDrawer`
  (`:1222-1235`) removes `inert` and restores focus to `#drawer-toggle` except on
  the desktop media query, which closes the drawer cleanly (`:2331-2346`).
  Escape, backdrop and thread selection all close the drawer
  (`app.js:1779-1782`, `closeDrawer()` at `:1781`; `:2328-2329,2382-2402`).
- **Delete modal**: `#confirm-dialog` gains `aria-describedby="confirm-text"`
  (`family-portal.mjs:1153-1163`); opening marks `.chat-main`, the sidebar and
  `.bar` `inert` and adds `body.modal-open` (scroll lock, `app.css:204-206`);
  closing removes them (`app.js:2179-2216`), keeping initial focus on Cancel,
  the Tab trap and trigger restoration.
- **Toasts**: max 3 with eviction of the oldest, a keyboard-accessibility
  « Fermer la notification » button, and timer pause on hover/focus with
  resume on leave/blur (`app.js:1056-1125`); the container `#toasts` is the only
  live region (`role="status"`, `aria-live="polite"`,
  `family-portal.mjs:1152`), individual toasts carry no `role`. Error paths
  that already write `#error`/`#threads-error` (`role="alert"`) no longer
  duplicate the same message into a toast.
- **States and network**: awaiting-reply without busy/recovering now shows
  « Réponse en attente de l'agent… » (`app.js:1943-1947`); status/error writes
  are conditional (`setText`, `:1035-1039`); polling marks the session offline
  only on a fetch/network failure (no HTTP status), clears it as soon as an
  HTTP response arrives (including 404/500), ignores stale generation/thread
  responses before touching the state (`poll`, `:1995-2051`), and resets the
  offline status text in `clearOffline` (`:1127-1140`). Offline is announced by
  `#status` (`role="status"`) only; no offline toast is created.
- **Live announcements**: `#messages` is `role="log"` with
  `aria-live="off"` (`family-portal.mjs:1131-1136`) to mute ARIA's implicit log
  announcement; `#live-announcer` (`:1137`) is the single polite live region.
  `announceAssistantUpdates` announces a new assistant reply or its stabilized
  final text only (`app.js:1818-1890`); when the computed announcement is
  identical to the previous one, `nextAnnouncementText` (`app.js:1826-1829`)
  adds an invisible `\u200B` suffix (the second identical occurrence is
  suffixed, the next one is not, alternating), and `announceReply` inserts a
  fresh span node.

### Copy, Markdown, gallery/admin and navigation

- **Copy fallback**: `copyText` falls back to the `<textarea>` +
  `execCommand('copy')` helper when `navigator.clipboard.writeText` rejects as
  well as when the API is absent, and removes the textarea in a `finally`
  (`app.js:124-156`).
- **Markdown**: simple pipe tables with a separator row are parsed into
  `div.table-wrap > table/thead/tbody/th/td`, bounded to `MAX_TABLE_COLUMNS = 8`
  and built from `parseInline` / DOM nodes (`markdown.js:226-276,355-378,524-550`);
  `~~text~~` renders as `del` (`:116-145,480-486`); fenced code carries
  `data-lang` and `language-x` (`:511-523`) with a muted language label and
  right padding reserving room for the Copy button (`app.css:1032-1074`).
  Escape/URL safety stays local (`safeUrl`, `markdown.js:10-16`).
- **Gallery and admin**: gallery and admin previews use the same
  `Aperçu de <name>` alt/title (`app.js:518-519`, `family-portal.mjs:1303-1305`),
  bounded previews (`max-height: 220px; object-fit: cover`) and shared grid
  tiles (`app.css:1598-1654`); admin actions use `button.ghost`,
  `button.danger` and `button.primary` hierarchy (`family-portal.mjs:1351-1363`);
  the admin thread view renders roles/bubbles with escaped server output,
  `<time datetime>` dates, no inert Copy button and a readable conversation
  container (`family-portal.mjs:1472-1505`, `app.css:1825-1831`), and `.empty`
  is styled as a welcoming empty state (`app.css:1166-1206`).
- **Back to bottom**: `#scroll-bottom` (`family-portal.mjs:1139`, icon `857`)
  appears only when messages exist and the user is not near the bottom; scroll
  updates it, clicking calls `scrollToBottom` with `smooth` unless
  `prefers-reduced-motion` is set (`auto`), and it uses the existing
  `isNearBottom` logic (`app.js:1237-1280`; CSS `app.css:1104-1127`, mobile
  target included at `:2303`).

### Tests

`scripts/test-family-portal.mjs` had **75 tests** at that release (91 in
0.14.3, all green): the
accessibility/contrast/mobile/focus/reduced-motion checks
(`6317-6493`), drawer/modal/toasts/offline/announcer/copy checks
(`6495-6750`), Markdown table/strike/language/hostile-cell checks
(`6752-6853`), and CSS classes/menu/anonymous gallery/scroll-button checks
(`6855-6930`); existing Markdown, `/app` and PWA guards remain
(`5355-5526`, `5528-5819`, `2108-2432`). Test helpers parse the real mobile
CSS rules (`mobileBlockRules`/`assertMobileTapTargets`, `6210-6254`),
`parseRootVars` (`6191-6208`) and WCAG helpers
(`srgbToLinear`/`relativeLuminance`/`contrastRatio`, `6294-6315`), extract
real `showToast(...)` calls (`extractShowToastCalls`, `6256-6286`) and
execute `nextAnnouncementText` in a Node VM.

## Consequences

- The portal is usable with keyboard and assistive technology on a phone: no
  hidden focus ring, 44 px targets, a contained drawer and modal, a single live
  channel for each announcement and an offline state that does not spam.
- Contrast is checked mechanically for the nine theme/accent combinations
  (light, dark and system-dark × blue/violet/amber) and dark accents work
  before JavaScript; theme first paint no longer flashes.
- Markdown tables, strikethrough and code language labels improve assistant
  answers without introducing HTML parsing or external resources; gallery and
  admin views share the same coherent visual details.
- Cost: one extra static file (`theme.js`) in `STATIC_FILES` and the
  service-worker network-first list, a cache-name bump to `atelier-static-v4`
  (then `atelier-static-v5` by ADR-0066),
  and a larger CSS/test surface (still dependency-free and `script-src 'self'`).

### Assumed limitations

- Most accessibility checks are **static** (source/CSS assertions, DOM
  simulation, one VM helper); there is no real browser or screen-reader render
  in the suite.
- `inert` is used without a polyfill (recent Chromium/Firefox/Safari only).
- Pipe tables accept alignment markers (`:---:`) but do not emit
  `text-align` styles; the code-language label is a CSS `::before`
  pseudo-element and is not read by assistive technology.
- The contrast test checks declared hex variables, not alpha-composited
  layers; the reduced-motion behaviour is checked by CSS/JS rules, not by a
  live browser animation.

## Rejected alternatives

- **A polyfill or framework for accessibility** — the portal is plain static
  files under `script-src 'self'`; native `inert`, `role`, `aria-*` and small
  DOM helpers cover the needs without a dependency.
- **Keep the offline toast muted inside `#toasts`** — nested live-region
  suppression is unreliable across screen readers; `#status` alone is the
  single live channel.
- **Rewrite status/error text unconditionally** — caused needless DOM
  mutations every 3 s poll and double announcements; conditional writes and
  the dedicated announcer are simpler and deterministic.
- **Keep `calc(100dvh - …)` for the chat** — breaks when `.bar` wraps on admin
  pages and with safe-area insets; flex with `min-height: 0` is reliable.

## Rollback

Restore the previous `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css`,
`opencode_vscode/family-portal/markdown.js`,
`opencode_vscode/family-portal/pwa.js`, `opencode_vscode/family-portal/sw.js`
and `scripts/test-family-portal.mjs`, remove the added
`opencode_vscode/family-portal/theme.js` and the 0.14.2 test blocks, then
remove this record and its line in `docs/adr/README.md`. No persisted-state
migration is needed.
