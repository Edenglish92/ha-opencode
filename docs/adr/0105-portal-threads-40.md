# ADR-0105 — Family portal: discussion threads per account raised from 20 to 40

- Status: accepted
- Date: 2027-01-01
- Release: 0.36.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0054

## Context

ADR-0054 gave each family account a list of persisted discussion threads in
`accounts.json` and capped it at 20: `MAX_THREADS_PER_ACCOUNT = 20`, now
`opencode_vscode/family-portal.mjs:128`. The cap counts the **visible** threads
only (`account.threads`): deleting a thread moves it to `hiddenThreads`
(`thread.hiddenAt` at `family-portal.mjs:7592`, pushed at `:7593`; same in the
batch path, `:7665-7666`), so hiding frees a visible slot — ADR-0087 and
ADR-0089 describe that model.

20 is low for a family that keeps its conversations: a member reaches the cap
after a few months and must hide old threads before opening a new one, while
ADR-0089 already keeps the OpenCode session of every hidden thread. ADR-0056
(context), ADR-0087 and ADR-0089 quote the same figure; they are not rewritten
(registry rule) — only the bound moves, their model of hidden threads stands.
The cap is one constant, read in five expressions at three sites (the creation
message and its two checks; the batch bound and its message), and nothing else
bounds the list:
`renderThreadsListHtml` (`:1791-1812`) and the page built from it
(`:1856`) render every thread, `GET /api/me/threads` returns them all
(`handleMeThreadsList`, `:7142-7158`, ordered by `sortedThreadsFor`,
`:6923-6924`), and the admin per-account view does the same
(`renderAdminAccountThreadsPage`, `:2754-2783`, fed by
`handleAdminAccountThreads`, `:7952-7978`); the client renders the whole array
in `renderThreads()` (`app.js:4827-4914`, the `threads.forEach` at `:4838`).
There is no paginator and no other cap (the only
`slice(0, …)` on threads truncates the **title** at 60 characters,
`family-portal.mjs:292` and `:303`).

## Decision

**Raise `MAX_THREADS_PER_ACCOUNT` from 20 to 40 and keep every use derived from
the constant. No data-format change, no pagination.**

- Constant: `const MAX_THREADS_PER_ACCOUNT = 40;`
  (`opencode_vscode/family-portal.mjs:128`).
- **Creation** `POST /api/me/threads` (`handleMeThreadsCreate`,
  `:7160-7207`, the `201` at `:7206`): the refusal message is built from the
  constant —
  `` `Limite de ${MAX_THREADS_PER_ACCOUNT} discussions atteinte. Supprimez une
  discussion pour en créer une nouvelle.` `` (`:7171`) — so it now reads
  « Limite de 40 discussions atteinte »; the check runs before (`:7172-7175`)
  and after (`:7187-7191`) the OpenCode session creation, `409` in both cases,
  the fresh session deleted in the race case (`:7188`).
- **Batch delete bound** `POST /api/me/threads/delete`:
  `validateThreadDeleteIds` (`:5083-5105`, the id and duplicate checks at
  `:5094-5104`) refuses more than
  `MAX_THREADS_PER_ACCOUNT` ids (`:5088`) with a `400` whose text is also built
  from the constant (`:5091`), in `handleMeThreadsDelete` (`:7617-7695`, check
  at `:7624-7627`). A batch of 40 visible threads is therefore accepted; a 41st
  id is refused.
- **No other use**: `grep -n MAX_THREADS_PER_ACCOUNT` over
  `opencode_vscode/family-portal.mjs`, `opencode_vscode/family-portal/app.js`
  and `opencode_vscode/*.mjs` returns the declaration (`:128`) and the five
  reads listed above (`:5088`, `:5091`, `:7171`, `:7172`, `:7187`) — nothing in
  `app.js` nor in the wrappers — and no rendering path caps or paginates the
  list.
- **Tests** (`scripts/test-family-portal.mjs`), one reference per case:
  - *creation cap, 40 threads, `409` on the 41st, message* — test
    `discussions : creer, lister, envoyer, supprimer, plafond et CSRF/Origin`
    (`scripts/test-family-portal.mjs:3928`): the 40-creation loop at `:4056-4060`, `threads.length === 40` at
    `:4061`, the extra creation at `:4065`, its `409` and the message
    « Limite de 40 discussions » at `:4066-4067`, the "no OpenCode session
    past the cap" assertion at `:4068-4072`;
  - *hiding frees a slot* — same test, `:4073-4078` (delete → `hiddenThreads`),
    back to 40 at `:4079` (`scripts/test-family-portal.mjs`);
  - *batch of 40 deleted in one `200` batch* — test
    `discussions 0.21.0 : POST /api/me/threads/delete (401/403/400/405, lot
    mixte, busy, persistance, plafond)` (`scripts/test-family-portal.mjs:14617`): the 40-creation loop at
    `:14773-14777`, the 40-thread assertion at `:14778`, the batch call and its
    assertions (`200`, `deleted.length === 40`, no error) at `:14779-14782`;
  - *41-entry batch refused* — same test, `tooMany` built with `length: 41` at
    `:14673`, asserted `400` with the other invalid bodies at `:14689`.

## Consequences

- A member can hold 40 visible discussions instead of 20; the cap still counts
  `account.threads` only, so hidden threads remain free of charge and their
  OpenCode sessions are kept (ADR-0089).
- `accounts.json` grows by at most 20 more thread records per account (a few
  kilobytes: id, session id, title, three timestamps); the file is rewritten on
  each change as before.
- The sidebar, the initial page and the admin per-account page list up to 40
  entries, and the batch delete selects and deletes up to 40 at once. No
  paginator is introduced: with no cap lower than 40 the longest list stays
  short, and the mobile drawer scrolls as it does today.
- The error message and the batch bound follow the constant: no literal 20
  remains in the code (`opencode_vscode/family-portal.mjs`).

## Rejected alternatives

- **Paginating the sidebar / the admin view** — unnecessary at 40, and it would
  change the UI contract and the tests for a list that stays short.
- **A cap per account in bytes or by age** — the thread record is tiny and the
  family decides what to keep by hiding threads.
- **Deleting the OpenCode session when hiding a thread** — already rejected by
  ADR-0089.

## Rollback

Set `MAX_THREADS_PER_ACCOUNT` back to 20 (`family-portal.mjs:128`). No data
migration: an account holding more than 20 visible threads keeps them all and
visible (nothing prunes on load), only the creation of a new one answers `409`
again until the count drops under 20; the batch bound returns to 20 ids. No
stored record is rewritten by the change itself. Reverting the branch restores
the tests and the documentation at once; the ADR itself is not deleted.
