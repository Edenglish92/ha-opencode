# ADR-0058 — Atelier : budget d'étapes et avertissement de tour sans réponse

- Status: accepted
- Date: 2026-12-19
- Release: 0.13.3
- Supersedes: — · Superseded by: —

## Context

In service on 0.13.2 (OpenCode 2.6.4), a « identifie cette voiture » turn with
an attached photo exhausted the `atelier` agent's 30-step budget (`steps: 30`):
the agent tried `shell which magick …` (refused), then looped on repeated web
searches through `.atelier-web-request.json` and `/etc/atelier-web.sh`
(including duplicate `.atelier-web-request-2.json` writes and a failing `edit`),
and stopped with `finish: tool-calls` and no assistant `text` message. The
portal showed « Prêt. » with no answer and no explanation.

Two causes, both independent of the model: the agent prompt did not warn
against wasting steps on forbidden shell tools, repeated web calls or request
files with a `-2` suffix; and the portal treated a completed turn (`wait` 200)
whose OpenCode history contained no assistant reply after the last user message
as a silent success, leaving `lastError: null`. Hydration had two related gaps
introduced by the 0.13.2 recovery work (ADR-0057): a thread whose stored history
ends without an assistant reply kept being re-read every `historyRefreshMs`,
and a `recovering` turn that later finished without any assistant text kept
`recovering: true` forever (« Réponse en attente de l'agent… »).

## Decision

### Agent `atelier`: step budget and prompt rules

`steps` rises from 30 to 45 in `opencode_vscode/config/atelier-agent.json:4`;
permissions are unchanged (`5-187`). The `system` string (`atelier-agent.json:189`)
gains a « Budget d'étapes (impératif) » section before « Limites et sécurité »:

- only `/etc/atelier-create.sh` and `/etc/atelier-web.sh` are allowed in shell;
  it must never try `magick`, `convert`, `identify`, `python3`, `ls`, `cat` or
  any other system tool (all refused). To inspect an image detail it relies on
  what `read` shows, or at most one `preview` / HTML zoom page — no retouching
  tool is available or needed;
- web: at most 2 calls to `/etc/atelier-web.sh` per answer (searches and fetches
  together); if results are insufficient it answers with what it has and states
  what remains uncertain; it does not repeat the same search;
- the request file is always `.atelier-request.json` (creation) or
  `.atelier-web-request.json` (web), exact name, never a `-2` suffix (the `-2`
  suffixes concern creation outputs, not requests); rewrite the same file;
- on any tool error or refusal it does not retry identically: change approach
  or answer;
- always finish with a text answer to the user, even short: after at most a few
  tools, stop and answer; never end the turn on a tool call;
- images: one read of the image is usually enough; answer about what is seen.

`scripts/check-writer-agents.sh:1159-1166` asserts `steps == 45` and the
presence of the key substrings of that section (`## Budget d'étapes`,
`au plus 2 appels`, `Termine toujours par une réponse texte`,
`jamais de suffixe`) in the `system` prompt, in addition to the unchanged
permission checks.

### Portal: warning for a turn without an assistant reply

A module-level constant `NO_REPLY_WARNING` (`opencode_vscode/family-portal.mjs:565-568`)
carries the exact user-visible message:

> L'agent s'est arrêté sans répondre (limite d'étapes ou outil bloqué). Reformulez ou simplifiez la demande.

`messagesAwaitAssistantReply` (`571-575`) detects a thread whose list contains
at least one user message and no assistant message after the last user message.
`runPromptTask` (`2945-2953`), after a successful `wait` (200) and message
fetch, sets `lastError` to `NO_REPLY_WARNING` when
`messagesHaveAssistantReply(state.messages)` is false, and clears it to `null`
otherwise; `recovering` is false and the warning is non-fatal.

Hydration of a non-busy thread (`2595-2767`) applies the same detection when
the fetched list has at least one user message and no assistant reply after the
last user (`2738-2752`); it only poses the warning when `state.lastError` is
empty (`2745`), so an existing error is not overwritten. A list with an
assistant reply replaces `state.messages` and clears the warning and recovery
counters (`2700-2708`).

### Portal: bounded hydration, session probe and race guard

While a thread carries only this warning (last user message without an
assistant reply, thread not busy), hydration may re-query OpenCode at the
existing TTL (`historyRefreshMs`) so a late reply is still recovered
(`waitingWarning`, `2605-2617`).

Recovery and warning hydration probe the OpenCode session **before** reading
messages (`fetchOpencodeSessionBusy`, `2557-2576`). The probe calls
`GET /api/session/<id>` and classifies the session from `Session.Info` in
OpenCode 2.6.4 (`sessionBusyFromInfo` / `toEpochMs`, `577-605`): busy when
`time.busy` exists and is later than `time.idle` (or `time.idle` is absent),
idle when `time.busy` is absent or not later than `time.idle`, unknown when the
probe fails or the shape is unusable (`null`). Because the message read follows
the probe (`2659-2670`) and the generation/thread/busy guard is re-checked after
all awaits (`2675-2679`), an assistant reply published before the probe is seen
by the fresh read and never triggers the warning on a stale snapshot.

- In `recovering` with no assistant reply (`2709-2723`): if the session is idle,
  `recovering` becomes false and `NO_REPLY_WARNING` is set; if the session is
  still busy, `recovering` stays true and the existing error is kept; if the
  state is unknown, `recoveryUnknownProbes` counts attempts.
- With the warning (`2724-2737`): when the session is idle and no reply exists,
  `warningSettled` is set to true and the warning stays displayed, with no
  further periodic message reads; while the session is still busy, retries
  continue at each TTL; an unknown state is counted by `warningUnknownProbes`.
- Unknown-state counters are bounded by `recoveryMaxProbes` (option, default
  30 attempts, `1421-1424`); at the bound the portal stops waiting and applies
  the corresponding conclusion (warning / settled) instead of looping forever.

`resetThreadRuntimeState` (`2445-2453`) resets `messages`, `lastError`,
`recovering`, `historyUnavailable`, `recoveryUnknownProbes`, `warningSettled`
and `warningUnknownProbes` in one place; it is used by `handleMeNewSession`
(`3680-3683`) and the `gone` hydration branch (`2682-2689`). A new thread state
initialises the same fields (`2455-2472`); `dropThreadRuntime` (`2482-2486`,
used by thread deletion) removes the runtime state so it restarts fresh;
migration (`normalizeAccountThreads`) only rewrites `accounts.json` and creates
no runtime state. `startPromptInThread` resets the three probe/settled fields at
a successful turn start and restores their previous values if saving fails
(`3008-3010, 3020-3022, 3036-3041`); `runPromptTask` also resets them on success
and timeout (`2949-2951, 2980-2985`).

## Consequences

- An `atelier` turn that ends without text now shows the explicit
  `NO_REPLY_WARNING` message instead of a silent « Prêt. », both after a turn
  (`wait` 200 without assistant reply) and when reopening a thread whose
  OpenCode history ends with a user message.
- The agent prompt tells the agent not to waste steps on refused shell tools,
  to cap web calls at 2 per answer, to use exact request file names, not to
  retry identical failures and to always end with a text answer; the step
  budget rises to 45 to give room for a vision answer.
- Hydration stops making periodic `GET /message` calls once the session is
  observed idle without an assistant reply (`warningSettled`), while still
  re-querying while the session is busy; an indeterminate session state is
  bounded by `recoveryMaxProbes`.
- A `recovering` turn that finishes without any assistant text no longer shows
  « Réponse en attente de l'agent… » indefinitely; it ends with the warning.
- Limits accepted: after `warningSettled`, a very late reply is no longer read
  periodically without a new message, session or interaction; each recovery /
  warning attempt adds one `GET /api/session/<id>` probe; the busy/idle
  classification assumes the OpenCode 2.6.4 `Session.Info` shape
  (`time.busy` / `time.idle`) and falls back to the bounded unknown path if it
  changes; the state counters are in-memory only, so a portal restart starts
  them at zero.
- No new tool, path or permission is granted to the `atelier` agent; the portal
  still exposes no OpenCode session id.

## Rejected alternatives

- **Raise `steps` only** — a 45-step budget with the same loop of refused shell
  calls, duplicate requests and repeated web searches still burns the budget
  without a reply; the prompt rules address the cause.
- **Let the portal invent or apologise in place of the agent** — the warning
  states what happened without pretending the agent answered; the user can
  reformulate or simplify.
- **Treat a turn with no assistant text as a silent success** — hides the
  failure behind « Prêt. »; a clear non-fatal `lastError` is actionable.
- **Keep re-reading the thread forever under the warning** — one
  `GET /message` every 10 s per viewed thread for a permanently unanswered
  turn; `warningSettled` stops it once the session is seen idle.
- **Read messages before probing the session and conclude on that snapshot** —
  a reply arriving between read and idle probe would be replaced by a false
  warning; probing first and reading after the probe avoids the stale snapshot.
- **Trust `recovering` without a bound** — a turn that ends without text keeps
  the UI waiting forever; the idle probe and the `recoveryMaxProbes` bound
  close it.

## Rollback

Restore `opencode_vscode/config/atelier-agent.json` (`steps: 30`, prompt
without the « Budget d'étapes » section), `scripts/check-writer-agents.sh`
(remove the `45` and substring assertions), `opencode_vscode/family-portal.mjs`
and `scripts/test-family-portal.mjs` to the previous version. No `accounts.json`
schema change is needed: `recoveryUnknownProbes`, `warningSettled` and
`warningUnknownProbes` are in-memory only. Remove this record and its line in
`docs/adr/README.md`; if 0.13.3 is not published, delete its CHANGELOG section
and downgrade the versions as stated in ADR-0048.
