# ADR-0067 — Family portal: clarified navigation, stretched thread actions and gallery filters

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.4
- Supersedes: — · Superseded by: —

## Context

Three usability defects remained in the family portal after 0.14.3:

- the signed-in navigation used the ambiguous labels `Galerie` for the
  member's own `/app/files` and `Fichiers` for the admin's `/admin/files`,
  and nothing marked the current page; the `/admin` page also carried a
  redundant « Voir les fichiers des comptes » link duplicating the nav;
- in the conversation list, `.thread-actions` was vertically centred and
  `.thread-action` had a fixed height, so on a two-line title the
  rename/delete buttons were shorter than the `.thread-open` block (visible
  especially with the `3d` style and on mobile); a `min-width: 860px` media
  rule also reduced them to 36 px;
- `Ma galerie` (`/app/files`) listed files in server order only: members with
  mixed images, presentations and web pages had no type filter and no sort,
  and no explicit empty-filter state.

## Decision

### Clarified navigation and current page

`layout()` (`opencode_vscode/family-portal.mjs:895-949`) now builds the
signed-in nav from explicit items (`:899-912`):

- admin accounts: `Administration` → `/admin`, `Fichiers des comptes` →
  `/admin/files`, `Discussion` → `/app`, `Ma galerie` → `/app/files`;
- members: `Discussion` and `Ma galerie` only.

A `current` parameter (`family-portal.mjs:895`) is passed only by the exact
pages: `/app` (`:1100`), `/app/files` (`:1174`), `/admin/files` (`:1351`) and
`/admin` (`:1449`). When an item's `href` equals `current`, the nav renders
a non-clickable `<span class="nav-current" aria-current="page">` instead of
an `<a>` (`family-portal.mjs:906-912`), styled with the same inline-flex,
40 px min-height, padding and 8 px radius as the links, a `--accent-soft`
background, `--fg` text and `cursor: default`
(`opencode_vscode/family-portal/app.css:303-314`); mobile keeps 44 px targets
including `.bar nav .nav-current` (`app.css:2373-2407`, `.bar nav .nav-current`
at `:2375`).

Admin subpages `/admin/sessions*` (`family-portal.mjs:1503,1532,1556`) and
the status page (`renderStatusPage`, `:1576-1584`) pass `current: ''`: they
never emit a false `aria-current="page"` and `Administration` stays a link
back to `/admin`. On `/admin`, the redundant « Voir les fichiers des comptes »
link is removed (`family-portal.mjs:1453`); the nav carries
`Fichiers des comptes` and « Voir les sessions OpenCode » remains.

### Conversation actions stretched to the block height

`.thread-actions` uses `align-items: stretch; align-self: stretch` and
`.thread-action` uses `align-self: stretch; height: auto` with
`box-sizing: border-box`, `min-width`/`min-height: 40px`, a transparent
1 px border and a 10 px radius matching `.thread-item`/`.thread-open`
(`opencode_vscode/family-portal/app.css:734-756`). The former
`@media (min-width: 860px)` rule reducing `.thread-action` to 36 px is
removed, so the desktop target stays 40 px; under 860 px `.thread-action`
keeps `min-height`/`min-width: 44px` (`app.css:2373-2407`, entries at
`:2379-2380`, values at `:2405-2406`). No `flat`, `3d`, `glass` or `paper`
block reimposes height, max/min size, alignment or flex on `.thread-action`,
`.thread-actions` or `.thread-open` (`app.css:1944-2291`), so both one-line
and two-line titles give the same height to the open block and its two
action buttons.

### Gallery: type filter and sorting

`renderFilesPage` (`opencode_vscode/family-portal.mjs:1169-1242`) adds a
server-rendered `.gallery-controls` block above `#gallery`
(`:1177-1198`) with `<label for="gallery-type">Type</label>` and
`<select id="gallery-type">` (`all` Tous, `image` Images, `presentation`
Présentations, `web` Pages web), and `<label for="gallery-sort">Trier</label>`
with `<select id="gallery-sort">` (`recent` Plus récents d'abord, default;
`oldest` Plus anciens d'abord; `name-asc` Nom (A→Z); `name-desc` Nom (Z→A);
`size-desc` Taille (gros → petits); `size-asc` Taille (petits → gros)).
`#gallery`, `#gallery-status`, `#gallery-error` and `#gallery-list` are
unchanged (`:1205-1209`); there is no inline script and no `innerHTML`.

The client keeps the complete `allFiles` list
(`opencode_vscode/family-portal/app.js:835`, filled at `:1264`) and applies
the pure helpers before `renderGallery` inside `initGallery`
(`app.js:815-1420`; `sortGalleryFiles(filterGalleryFiles(allFiles, type),
sort)` at `:1237`):

- `galleryCategory` (`app.js:368-388`): case-insensitive extension mapping
  `png/jpg/jpeg/webp/gif/svg` → `image`, `pptx` → `presentation`,
  `html` → `web`; any other extension (or none) → `other`, never listed by a
  filter;
- `filterGalleryFiles` (`app.js:403-409`): `all` returns everything, a
  category returns matching files only;
- `sortGalleryFiles` (`app.js:411-451`): `recent`/`oldest` compare the
  parsable `modified` date returned by `listAccountFiles` (ISO string),
  placing invalid dates last and breaking ties by name; `name-asc`/`name-desc`
  use `localeCompare('fr', { numeric: true, sensitivity: 'base' })`;
  `size-desc`/`size-asc` compare numeric `size`; every tie falls back to a
  deterministic name order;
- `galleryStatusText` (`app.js:453-465`): `N fichier(s).` when everything is
  shown (a sort-only change included), `n fichier(s) affiché(s) sur N.` only
  while the Type filter is active (`type !== 'all'`), `Aucun fichier.` for an
  empty complete list and `Aucun fichier pour ce filtre.` when the filter
  leaves nothing (empty list, visible message).

`initGallery` (`app.js:815-1420`) binds `change` on both selects to the same
render function (`:1381-1382`) and tracks a `loaded` flag (`:837`): before the
initial fetch resolves, `renderCurrent` returns immediately (`:1233`), leaving
« Chargement… » and no misleading empty state; once loaded (`:1265`) the
current select values are applied. Existing `#gallery-error` handling and the
`401` redirect to `/login` are unchanged (`:1247-1285`). Everything is built
with `createElement`/`textContent`.

The controls use a wrapping flex row with `gap: 0.75rem` and flexible
`.gallery-field` columns (`opencode_vscode/family-portal/app.css:1578-1596`),
no text colour override, and the existing mobile rule keeps `select` at
`min-height: 44px` (`app.css:2409-2413`). The admin view `/admin/files`
(`opencode_vscode/family-portal.mjs:1312-1400`) was deliberately left
unchanged in 0.14.4 (files grouped by account, no filter or sort); 0.14.6
later adds Type/Sort controls, selection and deletion there (ADR-0069).

Tests in `scripts/test-family-portal.mjs:9100-9686` cover the nav labels,
current-page span, cross-links and `/admin` link removal (`:9100-9207`), the
stretched actions, style/mobile overrides and 44 px targets (`:9209-9327`),
the server controls and JS wiring (`:9332-9394`), the VM helper tests
(`:9396-9527`), `initGallery` before-load and sort-vs-filter behaviour
(`:9529-9656`) and the gallery CSS (`:9658-9686`); the suite has 97 tests,
all green.

## Consequences

- Members and admins get unambiguous nav labels (`Ma galerie`, `Fichiers des
  comptes`), a visible non-clickable current page, no false current marker on
  admin subpages and one path to `/admin/files` instead of two on `/admin`.
- Rename/delete actions fill the whole conversation row at every width, with
  40 px desktop and 44 px mobile targets, independent of the visual style.
- `Ma galerie` can be filtered by type and sorted by date, name or size,
  with explicit counters and empty-filter feedback; the complete list stays
  in memory, so changing a control never refetches.
- Cost: a few more CSS rules, six pure client helpers (`galleryCategory`,
  `galleryTimestamp`, `compareGalleryNames`, `filterGalleryFiles`,
  `sortGalleryFiles`, `galleryStatusText`), six new tests and a small nav
  markup change on every signed-in page.

### Assumed limitations

- There is no real browser or screen reader in the suite: behaviour is
  verified statically, by HTTP integration and by VM/DOM-simulated helpers.
  Visual verification relies on Playwright captures of the local fixture
  under `/share/opencode/captures/design-fixture/` (3D/violet mobile open
  drawer; light/classic and dark/glass gallery; empty filtered gallery), not
  on a continuous browser test.
- Gallery categories cover only the listed extensions (`.png`, `.jpg`,
  `.jpeg`, `.webp`, `.gif`, `.svg`, `.pptx`, `.html`); any other extension is
  `other` and is not offered as a filter option. Filter and sort choices are
  not persisted across reloads.
- Date sorting uses the client's `Date.parse` on the server's ISO `modified`
  string; an unparsable date is sorted last and then by name.
- `/admin/files` kept its grouped-by-account layout and had no filter or
  sort at this release; 0.14.6 adds filter, sort, selection and deletion
  there (ADR-0069).
- Status wording follows the server count and the active Type filter; a
  sort-only change reports `N fichier(s).` rather than an "affiché sur"
  count.

## Rejected alternatives

- **Mark `/admin/sessions*` with `current: '/admin'`** — would show
  `Administration` as the current page while the user is on a sessions page,
  emit a false `aria-current="page"` and remove the only `/admin` link; an
  empty `current` keeps the link.
- **Filter client-side without server controls** — would require injecting
  controls from JS and leave the page unusable before scripts run; the
  controls are plain server-rendered `<label>`/`<select>` elements.
- **Keep fixed heights or the 36 px desktop override on `.thread-action`** —
  re-creates the height mismatch on two-line titles and shrinks the pointer
  target; stretching the flex items removes the special case.
- **Add filters to `/admin/files` in the same release** — the admin view
  groups files by account with a different structure; keeping it unchanged
  avoids duplicating state and is recorded as an assumed limitation.

## Rollback

Restore `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css` and
`scripts/test-family-portal.mjs` to the previous release; remove this record
and its line in `docs/adr/README.md`; restore the root `CHANGELOG.md` and its
three copies and the four version fields. No persisted state or schema is
involved: the gallery filter/sort is in-memory only and the nav/current markup
is derived on each request.
