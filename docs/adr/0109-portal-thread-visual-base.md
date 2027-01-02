# ADR-0109 — Family portal: thread visual base, stepped activity indicator and chips (lot 3)

- Status: accepted
- Date: 2027-01-01
- Release: 0.37.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0066

## Context

`PLAN-ADDON.md` §5 item 22, **lot 3** (arbitrated 2026-12-31): rework the
family portal thread view. The plan fixes the frame: a new visual **base**
inspired by beautifului.dev (an MIT library of AI-chat components — TSX +
Tailwind, nothing installable here), applied to the **`classic` base**, not as
a sixth style; `flat`, `3d`, `glass` and `paper` stay as overlays and must keep
working. It names the pieces: tokens, radii 6/8/10/14, shadows
`hairline → raised → overlay`, easing `cubic-bezier(.23,1,.32,1)` and keyframes
`shimmer`/`fade-up`/`pop-in`/`caret-blink`; a **stepped** activity indicator
instead of the single line (`#typing` in `opencode_vscode/family-portal.mjs:1881`,
`updateTyping()` in `opencode_vscode/family-portal/app.js:4700-4704`); the
streaming cursor (already there, `app.css:1002-1017`) plus a tail; chips.

Constraints, unchanged and non-negotiable for the portal (ADR-0066, ADR-0100):
the DOM is built with `createElement`/`textContent`, **never** `innerHTML`; the
CSP keeps `script-src 'self'` with no inline script
(`family-portal.mjs:157`); AA 4,5:1 in light **and** dark (themes and the blue /
violet / amber accents); 40 px targets; `prefers-reduced-motion` neutralises
every animation; no external resource; offline PWA; mobile-first.

Before this record the base was the 0.14.3 one: `--shadow` everywhere, bubbles
at 16 px radius with a 4 px attached corner, pills at 999 px for the empty-state
suggestions, one blinking bar for the draft cursor (`app.css:973-1017`,
`1305-1401`), and a single line for the indicator.

## Decision

**Restyle the `classic` base with a small token set appended at the end of the
sheet, turn `#typing` into a three-step indicator driven by real turn state,
give the draft cursor a soft tail, and keep the empty-state suggestions as
chips.**

- **Tokens, appended at the end of `app.css`** (`:3464-3485`): radii
  `--radius-xs/sm/md/lg` = 6 / 8 / 10 / 14 px; shadows
  `--shadow-hairline` (rest), `--shadow-raised` (hover/focus),
  `--shadow-overlay`, each with a dark-theme value (`:3481-3485`);
  `--ease-standard: cubic-bezier(0.23, 1, 0.32, 1)` and three durations
  (`--dur-fast: 120ms`, `--dur-base: 200ms`, `--dur-slow: 320ms`); keyframes
  `shimmer`, `fade-up`, `pop-in`, `caret-blink` (`:3487-3528`). Everything is
  **appended**: no existing rule or line number in `app.css` moves.
- **Base `classic` rewritten by rules at the end of the sheet**
  (`:3532-3647`), which override the earlier base for equal specificity and
  leave the overlays alone:
  - bubbles: `border-radius: var(--radius-lg)` (14 px), attached corner
    `var(--radius-xs)` (6 px), `--shadow-hairline` at rest (`:3532-3546`);
  - **signature**: a 2 px `--accent` rule on the **left edge of assistant
    bubbles only** (`:3542`), the one recognisable detail of the thread; it is
    an interface element, measured ≥ 3:1 on `--assistant-bubble` in every
    theme and accent (5,17 light, 6,40 dark, 7,10 / 7,09 violet / amber light,
    8,63 / 9,55 dark, asserted by test);
  - empty-state mark `var(--radius-lg)` and `--shadow-hairline` (`:3644-3647`),
    **classic only**: `flat` already resets it (2 px, no shadow) and the
    appended rule `:3731-3746` restores the pre-lot-3 look (16 px, no shadow)
    in `3d`, `glass` and `paper`, which did not list `.empty-mark`;
  - typing panel: `--card` on `--border`, `var(--radius-md)`, hairline,
    `fade-up` entry (`:3557-3566`).
  - **gutters aligned** (`app.css:3666-3705`): the composer's horizontal
    padding and the `#typing` side margins mirror `.messages` padding at each
    breakpoint (0.85rem below 600 px, 1.25rem from 600 to 859, 1.5rem from
    860), so bubble, `#typing` and `.composer-box` share one left edge
    (measured 26.6 px at 390, 391 px at 1280; the composer frame sat at
    11.2 px against 13.6 before).
  - **composer label** (`app.css:3707-3729`): the element rule
    `label { flex-direction: column }` (`:449-454`) also matched the only
    `<label class="icon-btn attach-label">` (`family-portal.mjs:1888`) and
    stacked « Joindre » under its icon at every width — pre-existing, not the
    gutter change. `.attach-label { flex-direction: row; white-space: nowrap }`
    (class beats element selector) puts icon and label on one line; below
    600 px the label text is hidden like `.send-btn .send-label`
    (`:1487-1489`) by an appended `@media (max-width: 599px)`, and the
    `@media (min-width: 600px)` **already present since `origin/main`**
    (`:3134-3143`, declaration `:3140-3143`, `.attach-label span, .send-btn
    .send-label { display: inline }`) restores it from 600 px — it was inert
    while the base declared `display: inline` (`:1461`), so no duplicate
    block was added at the end. The control
    is 44x44 at every width (`.attach-label` base said 40 px at `:1456`, `.icon-btn` 44 px at `:574`: the appended rule now carries `min-width: 44px; min-height: 44px`) plus `title` and `aria-label="Joindre un fichier"`; measured: 44x44, icon only, at 390 px (textarea 132.7 px, placeholder on two lines within 62 px), 96x44 row at 1280 px.
- **Stepped activity indicator.** Markup on the same line
  (`family-portal.mjs:1881`): `#typing` gains `data-phase="sent"`, a
  `.typing-body` holding `#typing-label`, a `.typing-steps` row of three
  `.typing-step` bars and `#typing-elapsed`; everything stays inside
  `#typing aria-hidden="true"`, so only `#status` (`role="status"`) announces.
  The state is **real**, not a progress animation: `updateTyping()`
  (`app.js:4700-4704`, rewritten on the same five lines) calls
  `updateTypingSteps(busy, awaiting, activity)` which sets
  `data-phase` = `busy ? (activity ? 'active' : 'working') : (awaiting ? 'sent' : 'idle')`
  and shows the elapsed time as `N s` (one `setInterval` of 1 s, armed once,
  cleared when the block is hidden — `app.js:5819-5846`; state resolved at
  `app.js:3736`). Phases: **sent** = the message is posted, the server has not
  answered `busy` yet; **working** = `busy` without a server `activity`;
  **active** = `busy` with an `activity` (the label shows it); **idle** =
  hidden. The CSS marks one **current** bar per phase (accent + `shimmer`),
  passed bars solid accent without animation, future bars `--border` (`app.css:3588-3602`): sent → 1 current; working → 1 done, 2 current; active → 1–2 done, 3 current.
- **Streaming cursor**: `.msg-draft .text::after` keeps its geometry and gets
  `caret-blink 1.05s var(--ease-standard)` (soft opacity fade instead of a hard
  `steps(2)`) plus a **tail**: `box-shadow: 0 0 0.35em currentColor` and a 2 px
  radius (`app.css:3549-3555`). The `draft-blink` keyframes stay defined for
  the older rule; `prefers-reduced-motion` already removes the animation.
- **Chips** = the empty-state suggestions, restyled and nothing more:
  `.suggestion` (built in DOM: `SUGGESTIONS` `app.js:3816`,
  `renderEmptyState` `app.js:4254`, `btn.textContent = suggestion`
  `app.js:4292`) takes `var(--radius-lg)`, a hairline, `pop-in` in stagger
  (0 / 40 / 80 ms) and a raised shadow with a 1 px lift on hover/focus
  (`app.css:3613-3642`); its 40 px target is unchanged. The hover/focus and
  active states use `:where()` (`.suggestion:where(:hover:not(:disabled))`,
  `:where(:active:not(:disabled))`), so their specificity stays that of
  `.suggestion` (0,1,0) and the four style overlays (0,3,0) keep winning **in
  those states too** — without `:where()` the later base hover (0,3,0) beat
  the overlay's resting shadow and brought `--shadow-raised` back on `flat`. **Why these chips and
  not action chips**: the empty state is the only place where the user has
  nothing to type, and clicking a chip already fills the composer and gives it
  focus — no new JavaScript. The « Nouvelle discussion » action stays the
  primary button when there is no thread.
- **Overlays win by specificity, not by order**: `:root[data-style="…"] .x`
  (0,3,0) still beats the base (0,1,0 / 0,2,0) even though the base rules come
  later in the file, and it keeps winning in `:hover`/`:focus-visible`/`:active`
  because the base chip states are lowered with `:where()` (see Chips);
  `flat`, `3d`, `glass`, `paper` keep their radii, shadows, gradients and
  transitions on `.msg-bubble`, `.suggestion`, `.empty-mark` (`app.css:2755-3102`,
  `.empty-mark` in `3d`/`glass`/`paper` by `:3731-3746`). A second
  `prefers-reduced-motion` block
  (`app.css:3649-3664`) neutralises the new animations and transitions
  (`.typing`, `.typing-step`, `.suggestion`, `.msg-bubble`, the draft cursor)
  and cancels the hover lift.
- **Tests** (`scripts/test-family-portal.mjs`): the activity test (`:9735`)
  is updated — new markup regex with `data-phase`, `.typing-body`, three
  `.typing-step`, `#typing-elapsed`; regex on the new `updateTyping`; VM run
  with `Date.now` and fake timers covering idle → working → `0 s` → tick
  `3 s` → active (label = activity) → sent → idle, one timer only, timer
  cleared on hide. New section 45 (`:22587`): token values (radii, three
  shadows light/dark, easing, durations), the four keyframes, the base rules
  (radius 14, attached corner 6, 2 px accent rule on assistant bubbles only),
  `caret-blink` and the tail, the typing panel and phase selectors, the three
  steps in the markup, the chip rules (radius, hairline → raised, `pop-in`
  stagger, 40 px kept, `textContent`), the reduced-motion block, the four
  style overlays still present and a **cascade proof** (`specOf` on the base
  chip states `:where()` (0,1,0) against each overlay (0,3,0), reduced motion
  including `.typing-step`, `transition: none` and the cancelled hover lift,
  the `.empty-mark` overlay rule for `3d`/`glass`/`paper`), the AA contrasts (accent on bubble in light,
  dark, violet and amber; `--muted` on `--card` ≥ 4,5:1; active bar
  `--accent` on `--card` ≥ 3:1), the unchanged CSP and the absence of
  `innerHTML`.
- **Documentation** (`opencode_vscode_famille/DOCS.md`, same line count):
  indicator paragraph `:787-789` (real line refs `app.js:4700-4704` and
  `app.js:5819-5846`, the phases and the elapsed time), chips `:808-812`
  (`app.css:1340-1360,3613-3642`), styles `:846-847` and `:854` (`classic` is
  now the redesigned base, `app.css:3458-3746`), reduced motion `:869`
  (`:3387-3404,3649-3664`), accessibility `:910-912` (steps and elapsed are
  not a live region).
- **Capture fixture** (outside this repository):
  `/share/opencode/captures/thread-redesign-0.37.0/` — `build.mjs` reads the
  shipped `app.css` and the shipped markup/JS from the repository, refuses to
  build if their SHA-256 changed, and writes `thread-light.html` and
  `thread-dark.html` (thread with user/assistant/draft bubbles, stepped
  indicator, chips, empty state) for the operator to capture with
  `playwright` at 1280×800 and 390×844.

## Consequences

- Visible change in the `classic` base only (the other four styles keep their
  overlays): bubbles 16 → 14 px radius, attached corner 4 → 6 px, resting
  shadow `--shadow` → `--shadow-hairline` (lighter), a 2 px accent rule on
  assistant bubbles, empty-state mark 16 → 14 px, suggestion pills (999 px)
  become 14 px chips with a one-level lift, the typing line becomes a card
  with three bars and a seconds counter, the draft cursor blinks softly with a
  halo.
- Cost: one 1 s interval while the indicator is visible, cleared on hide; no
  new request, no new network, no CSP change, no inline script.
- `app.js` grows 33 lines inside `initChat`, inserted after line 5813
  (`updateTypingSteps`, `resetTypingTimer`, `renderTypingElapsed`,
  `:5819-5846`): every `app.js` line ≥ 5814 moves by +33; lines below (the
  cited `:4700-4704`, `:4697`, `:5425-5478`) do not move. `updateTyping`
  stays on its five lines. `family-portal.mjs` (same line, `:1881`),
  `app.css` (appended `:3458-3664,3666-3705,3707-3729,3731-3746`) and `opencode_vscode_famille/DOCS.md`
  keep their line counts, so no other reference is re-pointed.
- The phases come from the server's `busy`/`activity` and the client's
  `awaitingReply`; a turn that reports neither shows **working** for its whole
  duration — the indicator never invents progress.
- The capture is not produced by this change: the fixture is generated, the
  operator runs `playwright` (`page`), then the 8-axis grid of
  `references/grille-revue-visuelle.md` is applied on the PNG.

## Rejected alternatives

- **A sixth design style (`data-style="…"`)**: the plan arbitrates the base
  (2026-12-31); a sixth style would leave `classic` stale and multiply every
  style-scoped rule.
- **Changing the existing base rules in place**: would move line numbers across
  the sheet and break the references of ADR-0066/0100/0104/0106/0108; rules
  appended at the end achieve the same cascade with no shift.
- **A client-side timer-driven fake progress** (bars filling on a schedule):
  lies about the turn; the three phases are the real signals available
  (`awaitingReply`, `busy`, server `activity`).
- **Adding action chips (new thread, refresh…) to the empty state**: the
  composer already carries send/attach/stop and the sidebar « Nouvelle
  discussion »; duplicating actions as chips would widen the target surface
  without removing a click.
- **A shimmering skeleton for the pending answer** (beautifului-style loading
  cards): the portal already streams a draft bubble (`msg-draft`); two
  placeholders would compete for the same spot.
- **An animated cursor with `steps(2)` hard blink**: kept as `draft-blink` for
  the old rule, but the base uses the softer `caret-blink` and a halo, closer
  to the library's caret while remaining a pure CSS pseudo-element.

## Rollback

Delete the appended blocks `app.css:3458-3664,3666-3705,3707-3729,3731-3746` (tokens, keyframes, base rules,
second reduced-motion block); restore the `#typing` markup on
`family-portal.mjs:1881` (single line: spinner + `#typing-label`); in
`app.js:3736` drop `typingElapsedEl`/`typingShownAt`/`typingTimer`, put back
the two-line `updateTyping` (`:4700-4704`) and delete `updateTypingSteps`,
`resetTypingTimer`, `renderTypingElapsed` (`:5819-5846`, 33 lines — references
into `app.js` go back by 33 for lines ≥ 5814); revert the activity test and
section 45 of `scripts/test-family-portal.mjs`, the `DOCS.md` sentences, this
record and its index line; delete the capture fixture. No data, account, route
or cache is touched; the `atelier-style` preference of a device is unaffected.
