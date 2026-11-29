# ADR-0009 — The app owns its rules and only its rules

- Status: accepted
- Date: 2026-11-17
- Release: 0.8.9
- Supersedes: — · Superseded by: —

## Context

The hardening rules live in the same `opencode.json` as the user's settings, and
the app rewrites them at every start. A naive merge has two failure modes:

- **Duplication.** A rule written at each start without being removed first
  accumulates one copy per boot.
- **Orphans.** A rule emitted by the deny block but missing from the list of
  managed patterns is not recognised as the app's own: it is kept *and* written
  again, so it grows by one copy per start while looking legitimate.

Both are silent. The count of rules is the only visible symptom, and it moves
by one at a time.

## Decision

Every rule the app writes is declared in a `managed_rules` list. At start the app
removes **only** the patterns on that list, then writes them again. Rules that
do not match a managed pattern are preserved as they are. The result is checked
by the rule counters, which must be identical across two consecutive starts.

## Consequences

- The merge is idempotent: restarting is always safe.
- User rules and rules from other tools survive untouched.
- A rule added to the code without being declared managed duplicates silently;
  the declaration and the rule must ship together, in the same change.
- The counters are a real test, not a decoration: a value that grows between
  starts is the signal.

## Rejected alternatives

- **Rewrite the whole file**: destroys user rules and other tools' settings.
- **Write the rules once and never touch them**: an option change would never
  apply, and a removed path would keep its deny (see ADR-0002).
- **A separate configuration file**: OpenCode reads one configuration; a second
  file would have to be merged anyway, with the same problem.

## Rollback

Remove the managed block and restart; the app stops writing rules. Existing
managed rules are removed on the next start because they are on the list.
