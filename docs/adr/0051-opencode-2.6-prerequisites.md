# ADR-0051 — OpenCode 2.6.x prerequisites: `username` and `Accept: application/json`

- Status: accepted
- Date: 2026-12-18
- Release: 0.12.0
- Supersedes: — · Superseded by: —

## Context

OpenCode 2.6.0 requires two things from this project's clients:

- a `username` in the server configuration for API clients that authenticate
  with Basic auth (the `opencode-client` wrapper, the `opencode_assist` HA
  integration and the `family-portal` server); the app wrote no `username` key
  into `/data/home/.config/opencode/opencode.json`;
- an explicit `Accept: application/json` header on API calls (aiohttp and some
  HTTP clients otherwise send their own default `Accept`).

Switching the pinned version to 2.6.x would break those clients without both.
`PLAN-ADDON.md` §2.49 and §5 item 15 record the 2.6.3 upgrade as deferred until
these prerequisites are shipped. Both changes are harmless on the current 2.5.x
pin.

## Decision

### `username: "opencode"` in the generated configuration

The `run.sh` jq merge program writes the root key `.username = "opencode"`
unconditionally, for all three profiles, beside `.default_agent` and `.model`
(`opencode_vscode/run.sh:807-809`). The value matches the Basic-auth user
already used by every client (`opencode`).
`scripts/test-ha-write-permissions.sh` asserts `.username == "opencode"` on the
emitted configuration (standard and family mode) and keeps the idempotence
checks green.

### `Accept: application/json` in the clients

- **`opencode_assist` API client**: every request goes through
  `OpenCodeClient._async_request`, which now passes
  `headers={"Accept": "application/json"}` beside the Basic auth on
  `self._session.request` (`integrations/opencode_assist/api.py:166-173`).
  This covers session creation, prompt, wait, message reads and deletes, since
  all routes call that method.
- **`opencode_assist` config flow**: `_async_validate` passes the same header
  on its `GET /api/info` with the Basic auth
  (`integrations/opencode_assist/config_flow.py:48-53`).
- **`family-portal`**: the portal builds every outgoing OpenCode request in
  `opencodeRequest` with both the Basic `Authorization` header (`opencode:` +
  the password read from `service.json`) and `Accept: application/json`
  (`opencode_vscode/family-portal.mjs:1034-1035,1426-1438,3156-3158`).

`scripts/test-assist-accept-header.py` is a hermetic stdlib-only test: it stubs
`aiohttp`, `voluptuous` and `homeassistant.*`, imports `api.py` and
`config_flow.py`, and checks a GET and a POST of `_async_request` plus
`_async_validate` for `Accept: application/json` and Basic auth `opencode`.
`Lint` runs it in the `python` job beside `compileall`.
`scripts/test-family-portal.mjs` asserts on the fake OpenCode server that every
portal request carries `Accept: application/json` and the Basic header
(creation, prompt, wait, messages, DELETE).

## Consequences

- Both 2.6.x client requirements are in the 0.12.0 tree while the version pin
  stays 2.5.1: no change on 2.5.x, and the 2.6.3 switch no longer needs a code
  release for these two points.
- **The HA component must be redeployed** before the 2.6.3 switch: it is not in
  the app image. From the read-write app:
  `/share/ha-opencode/deploy/install-assist.sh`, then restart Home Assistant
  (`PLAN-ADDON.md` §5 item 15, `EXPLOITATION.md`).
- A user configuration that already had a `username` key is overwritten with
  `opencode` at each start, as for the other managed keys.

## Rejected alternatives

- **Write `username` or send `Accept` only when the version is ≥ 2.6**:
  `run.sh` and the component would have to parse the requested version; both
  additions are accepted by 2.5.x and a condition adds branches to test for no
  benefit.
- **Wait for the 2.6.x bump to add them**: a version bump in the same release
  would hide a regression behind the version change and lose the independent
  verification step.
- **Rely on each HTTP client's default `Accept`**: aiohttp sends its own default,
  not `application/json`; the header is set explicitly.

## Rollback

Remove the `.username = "opencode"` line from the jq program in
`opencode_vscode/run.sh` and its assertions in
`scripts/test-ha-write-permissions.sh`; remove the `headers={"Accept":
"application/json"}` argument from `integrations/opencode_assist/api.py` and
`config_flow.py`, delete `scripts/test-assist-accept-header.py` and its `Lint`
step; remove the Accept assertion from `scripts/test-family-portal.mjs`
(the portal header itself stays useful for 2.5.x). Delete the key from existing
`opencode.json` files (or remove it when the next start rewrites the file) and
redeploy the component. Delete this record and its line in
`docs/adr/README.md`; remove `0051` from the `ADR:` line of the 0.12.0 CHANGELOG
section if the release is not published.
