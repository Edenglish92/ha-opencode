# ADR-0068 — Family portal: integrated gallery viewer with sandboxed HTML preview

- Status: accepted
- Date: 2026-12-20
- Release: 0.14.5
- Supersedes: — · Superseded by: —

## Context

`Ma galerie` (`/app/files`) only listed files as links to download: clicking a
file name or its preview triggered the browser download, so members could not
look at an image, a generated web page or check what a presentation was before
downloading it. The gallery is fed from `/data/atelier/<compte>` by the `atelier`
agent (rich HTML pages, images, PPTX decks), so a preview must stay local,
respect the existing CSP (`script-src 'self'`, no external resource) and never
inject untrusted HTML into the portal DOM.

The admin view `/admin/files` groups every account's files and is out of scope
for this viewer (0.14.6 later adds filters, sorting and deletion there,
ADR-0069).

## Decision

### Modal viewer and download entry points

`renderFilesPage` (`opencode_vscode/family-portal.mjs:1169-1242`) embeds a
hidden `#viewer-dialog` (`:1221-1239`): `class="modal viewer"`,
`role="dialog"`, `aria-modal="true"`, `aria-labelledby="viewer-title"`, a
`#viewer-backdrop` (`data-viewer-close`), a `.modal-panel.viewer-panel`
(`role="document"`), the `#viewer-title` heading and `#viewer-close`, the
`#viewer-body`, a footer with `#viewer-meta`, `#viewer-position` and
`#viewer-prev`/`#viewer-next`/`#viewer-download` (`download`). The modal is
rendered outside `.bar` and contains no inline script.

`renderGallery` (`opencode_vscode/family-portal/app.js:532-650`) keeps the
native `<a class="file-name" download aria-haspopup="dialog">` fallback
(`:557-565`) and wraps `<img class="file-preview">` (`:603-612`) in a focusable
`<a class="file-preview-link" href download aria-haspopup="dialog">`
(`:598-616`). A plain left click only (`isPlainViewerClick`,
`app.js:275-284`: `button === 0`, no Meta/Ctrl/Shift/Alt) calls
`preventDefault()` and opens the viewer with the clicked link as trigger;
modifier or middle clicks keep the browser's native link behaviour (new tab,
download). Each card also carries a direct `<a class="file-download" download>`
link (`app.js:621-627`) that never opens the viewer, and the viewer repeats the
download as `#viewer-download` (`app.js:1043-1046`).

### Per-type preview

`viewerKind` (`app.js:340-347`) maps `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`
to `image`, `.svg` to `svg`, `.html` to `html`, `.pptx` to `pptx`, anything
else to `other`. `viewerMetaText` (`app.js:349-366`) composes the size, date
and MIME/type shown as `textContent` in `#viewer-meta`.

- **Raster images** render as `<img class="viewer-image" decoding="async">`
  with the encoded `/api/me/files/<name>` URL and the file name as `alt`
  (`showViewerAt`, `app.js:1029-1075`, `:1052-1063`). An `error` listener calls
  `handleViewerImageError` (`app.js:912-926`): it replaces the body with
  `Aperçu indisponible pour ce fichier.` (`role="alert"`, constant at
  `app.js:191`) and performs a same-origin `fetch` to redirect to `/login` on
  `401`; the download button stays available.
- **SVG** is fetched same-origin with `fetch(url, { credentials: 'same-origin' })`
  by `loadSvgPreview` (`app.js:983-1027`), because `downloadFileSpec` serves
  `.svg` as an `application/octet-stream` attachment with `nosniff`. It shows
  `Chargement de l'aperçu…` while waiting, redirects to `/login` on `401`,
  refuses a non-OK response or more than 1 MiB (`file.size`, `content-length`,
  UTF-8 byte count via `viewerTextBytes`, `app.js:256-273`), and otherwise
  renders `<img class="viewer-image" decoding="async">` with
  `src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text)`
  (`app.js:1011-1020`) and an `error` listener (`handleViewerImageError`), with
  the download button kept available. The card preview has the same error
  behaviour in miniature through `showCardPreviewError` (`app.js:313-338`,
  wired at `app.js:609-611`), replacing the broken preview `<img>` (or its
  `.file-preview-link` wrapper) with a `role="alert"` message.
- **HTML** is fetched with `fetch(url, { credentials: 'same-origin' })` by
  `loadHtmlPreview` (`app.js:928-981`). A `401` redirects to `/login`; a non-OK
  response, a `content-length`, `file.size` or UTF-8 body over 1 MiB
  (`VIEWER_HTML_MAX_BYTES`, `app.js:190`; byte count via `TextEncoder`/`Blob`
  in `viewerTextBytes`, `app.js:256-273`) or a failed fetch shows
  `Aperçu indisponible pour ce fichier.` (`role="alert"`); while loading it
  shows `Chargement de l'aperçu…` (`role="status"`, `app.js:192`). On success
  it creates `<iframe class="viewer-frame">` (`app.js:957-974`) with
  `sandbox="allow-same-origin"` (**without** `allow-scripts`, `allow-forms` or
  `allow-popups`), `referrerpolicy="no-referrer"`, `title` = file name, and its
  content set through the `srcdoc` property, never `innerHTML`. The portal CSP
  now includes `frame-src 'self'` and `font-src 'self' data:`
  (`opencode_vscode/family-portal.mjs:97-101`) so the `about:srcdoc` frame and
  its fonts are allowed.
  `viewerSrcdocWithCsp` (`app.js:224-254`) parses the fetched HTML with
  `DOMParser`, inserts a
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; navigate-to 'none'; base-uri 'none'; form-action 'none'">`
  element first in `doc.head`, removes every `<base>` and
  `<meta http-equiv="refresh">` node (`stripViewerDocumentNavigation`,
  `app.js:200-216`), and serialises `doctype + outerHTML`; without `DOMParser`
  it falls back to a minimal envelope carrying the meta and stripping the same
  tags by regex (`stripViewerHtmlNavigationFallback`, `app.js:218-222`;
  constants at `app.js:194-198`). The sandboxed frame is same-origin so the
  parent attaches, on load, a `keydown` listener on `iframe.contentDocument`
  (`app.js:963-973`, silent fallback if the document is inaccessible) relaying
  `Escape`, `ArrowLeft` and `ArrowRight` to `onViewerKeydown`, and capture
  `click`/`auxclick` listeners (`blockViewerFrameNavigation`,
  `app.js:293-311`) that `preventDefault()` any click whose target has an
  `a`/`area` ancestor (including SVG anchors without an `href` attribute, with
  a `parentNode` fallback) to keep the frame from navigating away; arrows are
  ignored when `event.target` is an `INPUT`, `TEXTAREA`, `SELECT` or
  `contentEditable` (`isEditableViewerTarget`, `app.js:286-291`; guard at
  `app.js:1125-1138`).
- **PPTX and any other format** render `.viewer-info`
  (`renderViewerInfo`, `app.js:892-910`): file glyph, file name and
  `Aperçu intégré indisponible pour ce format.` (constant at `app.js:193`),
  with the download button still available.

### Navigation, keyboard, focus and background

The navigation list is the currently displayed gallery list (filtered by type
and sorted); `initGallery` stores it as `visibleFiles` before rendering
(`renderCurrent`, `app.js:1232-1245`) and passes `openViewerAt`.
`openViewerAt` (`app.js:1096-1111`) un-hides `#viewer-dialog`, marks the outside
background `inert` (`setViewerBackgroundInert`, `app.js:855-881`, walking up
the ancestor chain and adding `body.modal-open`) and places initial focus on
`#viewer-close`. `showViewerAt` updates the title text and its full-name
`title` attribute (`app.js:1038-1041`), meta, download link, position
`i sur N` (`app.js:1049-1051`) and disables `#viewer-prev`/`#viewer-next` at the
bounds (`app.js:1047-1048`). A monotonically increasing `viewerSeq` token
invalidates stale asynchronous responses after navigation or closing
(`app.js:1037`, `:913-1027`, `:1081`).

`onViewerKeydown` (`app.js:1113-1143`) closes on `Escape`, navigates with
`ArrowLeft`/`ArrowRight` and traps `Tab`/`Shift+Tab` inside the modal with the
shared `trapFocus` helper (`app.js:165-188`; `focusableElements` at
`app.js:158-163`). The backdrop closes the viewer
(`app.js:1402`), and `closeViewer` (`app.js:1077-1094`) clears the body, removes
the inert markers and `modal-open`, and restores focus to the triggering link
(`.file-name` or `.file-preview-link`). Button and link handlers are attached
once (`app.js:1401-1416`).

### Styling and accessibility

`opencode_vscode/family-portal/app.css` adds the card download action
(`.file-actions` `:1655-1660`, `.file-download` `:1662-1673`), the preview link
(`.gallery .file-preview-link` `:1688-1691`) and error note
(`.file-preview-error` `:1678-1686`), and the viewer block (`:1778-1908`):
`.modal.viewer` (`:1780-1783`), dimmed `.viewer .modal-backdrop`
(`:1785-1787`), `.modal-panel.viewer-panel` (`:1789-1798`), header and title
(`:1800-1816`, wrapping allowed with `white-space: normal` and
`overflow-wrap: anywhere`, no ellipsis), body (`:1818-1827`), contained image
(`.viewer-image` `:1829-1836`), full-frame iframe (`.viewer-frame`
`:1838-1847`), centered info panel (`:1849-1877`), footer/meta with
`overflow-wrap: anywhere` (`:1876-1891`) and actions (`:1893-1908`). The
panel is styled in all five design styles (`flat` `:1960`/`:1992`, `3d`
`:2035`, `glass` `:2145`/`:2196` with the opaque fallback, `paper` `:2264`),
uses existing colour variables without redefining base text colours, and has
no `backdrop-filter` on the fixed `.modal.viewer` or `.viewer` element
(backdrop-filter stays on `.viewer-panel` under the glass style). Mobile keeps
44 px targets for `.file-download`, `.viewer-download` and
`.viewer-actions button` (`app.css:2395-2400`, values at `:2405-2406`), the
viewer panel fits a 600 px viewport (`:2307-2320`) and
`prefers-reduced-motion` neutralises animations including `.viewer-panel`
(`:2438-2453`). `body.modal-open` locks page scrolling (`:204-206`). No
external font, image, script or stylesheet is referenced.

### Tests and documentation

`scripts/test-family-portal.mjs:9692-11088` adds four tests (101 → 108, 7 new
in 0.14.6 (ADR-0069): 2 route tests at `:2108-2277` and `:2283-2438`, 5 UI tests
at `:11409-12399`): server markup of
`/app/files` and unchanged `/admin/files` (`:9692-9740`), static JS/CSS checks
(sandbox without dangerous tokens, `srcdoc` with `navigate-to 'none'`,
`referrerpolicy`, CSP meta, SVG data URI and 1 MiB ceiling,
keyboard/focus/inert, 44 px, styles) (`:9741-9919`), VM helper tests (real
`DOMParser` path with comment trap, malicious meta refresh/base removal,
fallback, link-click interception including SVG anchors and `auxclick`, card
replacement and 401, trigger focus) (`:9920-10390`) and VM `initGallery` tests
(image/SVG/HTML/PPTX/text, SVG same-origin fetch with loading/401/non-OK/size
limits and data URI, HTML loading/error/401, UTF-8 1 MiB ceiling, stale
response discard, iframe keyboard relay, editable targets, click and auxclick
interception, focus trap, backdrop, Escape, reuse) (`:10391-11088`). The suite
had 101 tests at this release (101 → 108, 7 new in 0.14.6 (ADR-0069)), all
green.

## Consequences

- Members can inspect images, SVG, HTML pages and an explicit unsupported-format
  panel from `Ma galerie` before downloading, with a direct download link on
  every card and inside the viewer.
- Untrusted HTML never enters the portal DOM: it lives in a sandboxed iframe
  without script execution and with a restrictive injected CSP; HTML, external
  resources and oversized files stay bounded.
- Cost: roughly 160 lines of viewer client logic, 170 lines of viewer CSS, 19
  lines of modal markup and four tests; the shared focus helpers moved to the
  module scope (still reused by the chat drawer and delete modal).

### Assumed limitations

- There is no real browser or screen reader in the suite: behaviour is checked
  by HTTP integration, static regex checks and a Node `vm` with a minimal
  `DOMParser`/DOM simulation, not by an end-to-end browser test.
- `DOMParser` is a browser API absent from Node; the VM test uses a small
  stand-in for the four targeted cases (normal head, misleading comment,
  missing head, fragment). Real-browser parsing rests on `DOMParser`.
- If `iframe.contentDocument` is refused, the iframe keyboard relay and
  click/auxclick interception are silently disabled; the viewer still closes
  through `#viewer-close` or the backdrop.
- HTML and SVG previews are capped at 1 MiB (declared `file.size`,
  `content-length` and UTF-8 byte count); larger files show the error message
  and remain available for download.
- `.pptx` files have no rendered preview (only the information panel and
  download); `/admin/files` has no player (0.14.6 adds filter, sort and
  deletion there, ADR-0069).
- External resources inside a previewed HTML page are blocked by the injected
  CSP: images are limited to `'self'` and `data:`, styles to `'self'` and
  `'unsafe-inline'` (no `data:`), fonts to `'self'` and `data:`; scripts, forms,
  base URL changes and navigation are refused (`app.js:194-196`).

## Rejected alternatives

- **Open the file in a new tab instead of a modal** — loses keyboard
  navigation, focus restoration and the existing portal styling; mixed formats
  (PPTX) have no browser renderer.
- **Inject fetched HTML into the portal DOM (`innerHTML`)** — would execute or
  expose untrusted markup inside the portal's origin and violate the CSP/no
  `innerHTML` rule.
- **`sandbox=""` instead of `sandbox="allow-same-origin"`** — blocks the
  parent's access to `contentDocument`, so Escape and arrows are lost once
  focus enters the frame; keeping `allow-same-origin` without `allow-scripts`
  lets the parent relay keys while scripts, forms and popups stay blocked.
- **Insert the CSP meta with a `<head>` regex** — a `<head>` in a comment,
  script or text can be matched; `DOMParser` inserts in the real `doc.head`
  and serialises a valid document.
- **Intercept all clicks on the file card** — breaks Ctrl/Cmd/middle-click new
  tab behaviour; only a plain left click opens the viewer and the direct
  download link has its own handler-free anchor.
- **Add the viewer to `/admin/files` in the same release** — the admin view
  groups every account's files and is intentionally left unchanged.

## Rollback

Restore `opencode_vscode/family-portal.mjs`,
`opencode_vscode/family-portal/app.js`,
`opencode_vscode/family-portal/app.css` and
`scripts/test-family-portal.mjs` to the previous release; remove this record
and its row in `docs/adr/README.md`; restore the root `CHANGELOG.md` and its
three copies and the four version fields. No persisted state or schema is
involved: the viewer is entirely client-side.
