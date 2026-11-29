# ADR-0010 — No secret in the service environment, none in `argv`

- Status: accepted
- Date: 2026-11-17
- Release: 0.8.4 → 0.9.8
- Supersedes: — · Superseded by: —

## Context

The API password has to reach the OpenCode service and the CLI. The first
implementation did it the obvious way: `export OPENCODE_PASSWORD` in `run.sh`,
then start the service. Every child process inherited it, including the agent's
shell — one `env` and the secret was in the model context. The CLI could also
return the stored value on demand.

Log redaction had the same shape: the password was passed to `sed` as an
argument, so it sat in the `argv` of a long-lived process, readable from
`/proc` by anything in the container.

## Decision

- The service configuration is written **directly** to `service.json`
  (mode `600`); nothing is exported.
- Log redaction uses a `600` script file read with `sed -f`, deleted right
  after use.
- `jq` reads the value with `--rawfile` rather than `--arg`, so it never appears
  in a command line.
- The wrappers (`opencode-client`, `opencode-pair`) read the client env file
  (mode `600`) and export the password **in their own process only**, because the
  CLI requires it to authenticate against `--server`.

## Consequences

- The agent's shell no longer inherits the secret; `env` returns nothing useful.
- No durable process exposes it in `argv` or `/proc`.
- The password is still reachable through the CLI: this reduces the surface, it
  does not contain the identity (ADR-0004).
- A wrapper that exports more than it needs re-exposes the secret to that
  process tree; the export stays scoped and short-lived.

## Rejected alternatives

- **Keep the export**: simplest, but hands the secret to every child.
- **Pass the password as a CLI flag**: moves it to `argv`, which is worse — any
  process can read it, and it lands in shell history.
- **Remove the CLI**: it carries status, pairing and MCP checks; the wrappers
  need it.

## Rollback

Restore the export in `run.sh` and restart. Not recommended: it re-opens a
measured leak.
