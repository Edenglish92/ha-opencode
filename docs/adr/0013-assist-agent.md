# ADR-0013 — Assist delegates to a read-only OpenCode agent

- Status: accepted
- Date: 2026-11-15
- Release: 0.9.0 → 0.9.4
- Supersedes: — · Superseded by: —

## Context

The native Assist agent only understands a finite set of intents. It can turn a
light off, but it cannot answer "what is the temperature upstairs", "why did the
heating run at 3 a.m." or "which automations use this entity". The data is
there, in states, history and configuration; the native agent has no way to
read it.

OpenCode already has that access through HA-MCP. The question is how to expose
it to Assist without giving a voice assistant the ability to change the house.

## Decision

- The app provisions an OpenCode agent, `assist`: a global `deny`, then 13
  read-only `ha-mcp` tools, a fixed model (Claude Haiku 5.5, independent of
  `default_model`), a French prompt, short answers, no actions.
- A separate Home Assistant component, `opencode_assist`, creates the
  `conversation.opencode_assist` entity and delegates to that agent over HTTP.
- One OpenCode session per HA `conversation_id`, with a 6 h TTL and a 60 s
  timeout, so memory follows the conversation without growing forever.
- The component is **not** installed by the app: it writes to `/config` and
  requires a Home Assistant restart.

## Consequences

- Assist can answer with real state, history and configuration instead of fixed
  phrases.
- Read-only by construction: the agent cannot call a service, so a misheard
  sentence cannot unlock a door.
- The app never writes into `/config` and never triggers a HA restart on its
  own.
- Two agents coexist: OpenCode Assist answers, the native agent acts; the
  read-only agent says so and points to the native one.
- Installation is a manual step with its own failure modes (host, port,
  password); the answers are slower than native intents.

## Rejected alternatives

- **Auto-install the component from the app**: writes executable code into
  `/config` without an explicit gesture, and forces a HA restart from a
  container that must not orchestrate Home Assistant.
- **Replace the native agent**: loses local intents and offline behaviour.
- **Let OpenCode handle actions**: contradicts the read-only premise, and a
  conversation agent is the wrong place for write access.

## Rollback

Set `assist_agent_enabled` to `false` (the key is removed at the next start) and
uninstall the component, then restart Home Assistant.
