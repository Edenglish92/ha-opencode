# ADR-0006 — One image, two profiles

- Status: accepted
- Date: 2026-11-15
- Release: 0.8.0 → 0.8.1
- Supersedes: — · Superseded by: —

## Context

Two needs contradict each other. One user wants the full tool: VS Code, its
terminal, the agent, all able to edit the Home Assistant configuration. Another
wants a guarantee: nothing may write to `/config`, whatever the tool.

A read-only mount applies to the **whole container**. It cannot be expressed as
a runtime option: it is decided when the container starts. So "the same app with
guardrails for the AI" is not achievable through permissions — VS Code would
keep writing.

## Decision

Ship two apps from a **single image and a single version**:

| App | Folder | `/config` | Default tunnel |
| --- | --- | --- | --- |
| OpenCode VS Code Tunnel | `opencode_vscode/` | read-write | `opencode` |
| OpenCode VS Code Tunnel (read-only) | `opencode_vscode_ro/` | **read-only** | `opencode-ro` |

The `_ro` folder holds only a `config.yaml`: no Dockerfile, no build of its own.
CI builds the image from `opencode_vscode/` only. Default tunnel names differ so
both apps can run side by side without competing for the same tunnel.

The recommended profile is the read-write app with `hardening_deny_secrets`.

## Consequences

- One image to build, sign and scan; no drift between two code paths.
- The user chooses the guarantee level: best-effort rules, or a filesystem
  barrier.
- The read-only app also prevents **manual** editing from VS Code. It is a
  filesystem guarantee, not an AI-specific guardrail, and the documentation
  says so.
- Both `config.yaml` files share the version and must be bumped together; CI
  checks that they match.

## Rejected alternatives

- **Two separate images**: double build, double signing, guaranteed drift.
- **A toggle inside one app**: a mount is decided at container start, not at
  runtime; an option cannot express it.
- **Read-only only**: loses the main use case, editing the configuration from
  VS Code.

## Rollback

Uninstall one app and keep the other; no code change, both consume the same
image.
