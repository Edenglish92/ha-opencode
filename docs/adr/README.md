# Architecture decisions

This directory records the decisions that shape the app: what was chosen, why,
and what it costs. One decision per file, short and dated.

An ADR states **why**. `DOCS.md` states **how** — options, paths, commands. A
record that copies the documentation ends up contradicting it.

## What a record contains

| Section | Purpose |
| --- | --- |
| Header | status, date, optional re-evaluation, release, supersedes / superseded by |
| Context | the problem, the constraints, what was measured |
| Decision | what was chosen, in one or two sentences |
| Consequences | what it enables, what it costs |
| Rejected alternatives | what was considered, and why not |
| Rollback | how to undo it |

## Statuses

- `proposed` — under discussion, may still change.
- `accepted` — in effect. The record no longer changes, apart from factual
  corrections.
- `superseded` — a newer record replaces it; the old one stays.
- `rejected` — considered, then dropped before implementation.

An `accepted` record is not rewritten when the decision evolves: it is
superseded by a new record that cites it. History stays readable.

## Numbering

Four digits, assigned at creation, never reused. No file is deleted.

## Index

| No. | Decision | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-policies.md) | Hardening rests on `policies`, not on `permissions` alone | accepted | 2026-11-16 |
| [0002](0002-sensitive-paths.md) | Deny sensitive paths that live outside the main secrets file | accepted | 2026-11-16 |
| [0003](0003-project-config.md) | Refuse project configurations, relative and absolute forms | accepted | 2026-11-16 |
| [0004](0004-identity-separation.md) | No identity separation: residual risk accepted | accepted | 2026-11-16 |
| [0005](0005-ask-shell.md) | `hardening_ask_shell` stays disabled by default | accepted | 2026-11-17 |
| [0006](0006-two-profiles.md) | One image, two profiles (read-write and read-only) | accepted | 2026-11-15 |
| [0007](0007-multi-arch.md) | Multi-architecture: aarch64 and amd64 | accepted | 2026-11-15 |
| [0008](0008-distribution.md) | Distribution through GHCR and a public repository | accepted | 2026-11-15 |
| [0009](0009-managed-rules.md) | The app owns the rules it writes, and only those | accepted | 2026-11-17 |
| [0010](0010-no-secret-in-env.md) | No secret in the service environment, none in `argv` | accepted | 2026-11-17 |
| [0011](0011-checksums.md) | SHA256 is mandatory, fail-closed at install | accepted | 2026-11-17 |
| [0012](0012-provenance.md) | Provenance: keyless signatures, SBOM and attestations | accepted | 2026-11-18 |
| [0013](0013-assist-agent.md) | Assist delegates to a read-only OpenCode agent | accepted | 2026-11-15 |
| [0014](0014-update-policy.md) | Pinned by default, updated on a schedule | accepted | 2026-11-15 |
| [0015](0015-release-chain.md) | A release cannot exist without a verified image | accepted | 2026-11-16 |
| [0016](0016-monthly-refresh-pull-request.md) | The monthly refresh travels through a pull request | accepted | 2026-12-02 |
| [0017](0017-latest-resolution.md) | `latest` means the highest stable v2 release | accepted | 2026-12-03 |
| [0018](0018-weekly-opencode-refresh.md) | The pinned OpenCode default is refreshed weekly by pull request | accepted | 2026-12-03 |
| [0019](0019-helper-agents.md) | Two read-only helper agents (`retrieval`, `reviewer`) are provisioned by the app | accepted | 2026-12-05 |
| [0020](0020-orchestrator.md) | An optional orchestrator and two execution agents are provisioned by the app | accepted | 2026-12-05 |
| [0021](0021-review-gate.md) | A review gate binds a commit and a pull request to a reviewer verdict | accepted | 2026-12-05 |
| [0022](0022-web-reading.md) | The `retrieval` helper reads the public web (`webfetch`, `websearch`) | accepted | 2026-12-05 |
| [0023](0023-ha-write-tools.md) | HA write tools are denied globally; `ha-writer` is the only re-allowed path among the shipped agents | accepted | 2026-12-05 |
| [0024](0024-git-github-writers.md) | `git-writer` and `github-writer` delegate commit/push and the authenticated GitHub API, with the PAT outside the context | accepted | 2026-12-06 |
| [0025](0025-docs-checker.md) | A read-only `docs-checker` verifies documentation claims against the code, before the reviewer | accepted | 2026-12-06 |
| [0026](0026-review-gate-retry.md) | The review gate retries a missing verdict once, and records `last.json` locally | accepted | 2026-12-06 |
| [0027](0027-reviewer-ha-skill.md) | The `reviewer` may call one read-only MCP tool, `ha_get_skill_guide`, to read the Home Assistant skill | accepted | 2026-12-06 |
| [0028](0028-reasoning-budget.md) | The `reviewer` is pinned to a `#low` reasoning variant, on measured cost alone | accepted | 2026-12-06 |
| [0029](0029-review-gate-delta.md) | The review gate reviews only the delta since the previous receipt | accepted | 2026-12-06 |
| [0030](0030-shell-rule-anchoring.md) | `shell` rules are matched at the start of the command, not by substring | accepted | 2026-12-06 |
| [0031](0031-review-gate-prompt.md) | The accepted-risk list is a joined file, not prompt text | accepted | 2026-12-07 |
| [0032](0032-coder-high-variant-trial.md) | `coder` runs on the `#high` variant, as a bounded production trial | accepted | 2026-12-09 |
| [0033](0033-runsh-fallback-pin.md) | The `run.sh` fallback follows the pin, enforced by Lint | superseded | 2026-12-09 |
| [0034](0034-memory-commit-writer.md) | The project memory is committed by a scoped, offline writer | accepted | 2026-12-11 |
| [0035](0035-ask-config-in-rw.md) | The read-write profile asks before a `/config` edit by default | accepted | 2026-12-12 |
| [0036](0036-builtin-agents.md) | A `builtin_agents` option disables `build` and `general` in read-only mode | accepted | 2026-12-12 |
| [0037](0037-opencode-version-follows-image.md) | An empty `opencode_version` follows the image pin | accepted | 2026-12-12 |
| [0038](0038-doc-gate.md) | The review gate is parameterised, so documentation commits can be gated | accepted | 2026-12-13 |
| [0039](0039-step-budgets-and-doc-gate-scope.md) | Step budgets follow the measurement, and the documentation gate judges behaviour only | accepted | 2026-12-13 |
| [0040](0040-step-budgets-from-measurement.md) | Step budgets from measurement: 40 / 24 / 28 / 30 / 16 / 6 | accepted | 2026-12-14 |
| [0041](0041-unstage-on-gate-refusal.md) | A refused documentation gate leaves nothing staged | accepted | 2026-12-14 |
| [0042](0042-exploitation-in-allowlist.md) | The memory writer may also commit the operations sheet | accepted | 2026-12-14 |
| [0043](0043-orchestrator-reads-dashboard.md) | The orchestrator may read a dashboard's configuration | accepted | 2026-12-14 |
| [0044](0044-ha-writer-writes-dashboards.md) | ha-writer may write a dashboard's configuration | accepted | 2026-12-16 |
| [0045](0045-orchestrator-reads-screenshot.md) | The orchestrator may render a dashboard screenshot | accepted | 2026-12-16 |
| [0046](0046-playwright-agent-and-image.md) | A bounded `playwright` agent and Node/Playwright in the image | accepted | 2026-12-17 |
| [0047](0047-playwright-broader-scope.md) | The `playwright` agent also renders local HTML/SVG/images, PDF and PPTX/ODP into the workspace `captures/` | accepted | 2026-12-18 |
| [0048](0048-family-profile.md) | A third profile from the same image: the family workshop, no `/config`, no `/share`, no tunnel or MCP, `atelier` only | accepted | 2026-12-18 |
| [0049](0049-atelier-wrappers.md) | Argument-free creation and filtered-web wrappers for the `atelier` agent | accepted | 2026-12-18 |
| [0050](0050-family-portal.md) | Family portal: per-account sessions, mandatory TOTP, admin views and a per-person gallery | accepted | 2026-12-18 |
| [0051](0051-opencode-2.6-prerequisites.md) | OpenCode 2.6.x prerequisites: `run.sh` writes `username: "opencode"`; clients send `Accept: application/json` | accepted | 2026-12-18 |
| [0052](0052-portal-referrer-policy.md) | Family portal: `Referrer-Policy: same-origin` so same-origin form POSTs keep a real `Origin` | accepted | 2026-12-19 |
| [0053](0053-atelier-quality-tools.md) | Atelier creation: richer schemas, local previews and a quality flow | accepted | 2026-12-19 |
| [0054](0054-portal-threads.md) | Family portal: several discussion threads per account, one active turn | accepted | 2026-12-19 |
| [0055](0055-portal-attachments.md) | Family portal: validated image and text attachments per thread, bounded memory, quota and concurrency | accepted | 2026-12-19 |
| [0056](0056-portal-thread-titles.md) | Family portal: OpenCode thread titles and manual rename with `titleManual` | accepted | 2026-12-19 |
| [0057](0057-portal-history-timeout.md) | Family portal: thread history reloaded from OpenCode and non-destructive turn timeout | accepted | 2026-12-19 |
| [0058](0058-atelier-step-budget-no-reply-warning.md) | Atelier : budget d'étapes et avertissement de tour sans réponse | accepted | 2026-12-19 |
| [0059](0059-rotation-secrets-in-allowlist.md) | The memory writer may also commit the secrets rotation sheet | accepted | 2026-12-19 |
| [0060](0060-portal-history-user-text.md) | Family portal: OpenCode 2.6.4 flat-text `user` message in history extraction | accepted | 2026-12-19 |
| [0061](0061-atelier-portal-redesign.md) | Family portal: visual redesign of the Atelier portal | accepted | 2026-12-19 |
| [0062](0062-portal-wait-slices-timeout.md) | Family portal: sliced `/wait` long-poll and timeout classification | accepted | 2026-12-20 |
| [0063](0063-portal-refresh-button.md) | Family portal: manual history refresh button and route | accepted | 2026-12-20 |
| [0064](0064-portal-a11y-polish.md) | Family portal: accessibility, contrast and layout polish | accepted | 2026-12-20 |
| [0065](0065-portal-activity-status.md) | Family portal: live activity status during a turn | accepted | 2026-12-20 |
| [0066](0066-portal-design-styles.md) | Family portal: selectable design styles and capture-driven layout fixes | accepted | 2026-12-20 |
| [0067](0067-portal-nav-thread-actions-gallery-filters.md) | Family portal: clarified navigation, stretched thread actions and gallery filters | accepted | 2026-12-20 |
| [0068](0068-portal-gallery-viewer.md) | Family portal: integrated gallery viewer with sandboxed HTML preview | accepted | 2026-12-20 |
| [0069](0069-portal-file-deletion-and-admin-filters.md) | Family portal: file deletion, selection and admin file filters | accepted | 2026-12-20 |
| [0070](0070-component-update-policy.md) | Component update policy for the three apps | accepted | 2026-12-20 |
| [0071](0071-scheduled-workflow-fallback.md) | Fallback for the scheduled GitHub workflows: dedicated dispatch wrapper, image fallback script, monthly guard | accepted | 2026-12-20 |
| [0072](0072-image-size-override.md) | Pin `image-size` by an exact npm override to clear the Dependabot failure | accepted | 2026-12-20 |
| [0073](0073-robot-merge-dispatches-build.md) | Robot merges wait for the dispatched Lint to succeed, then dispatch `Build` with the same `sha` | accepted | 2026-12-20 |
| [0074](0074-vulnerability-triage-apt-npm-tempio.md) | Vulnerability triage: `apt-get upgrade` at build (amends ADR-0014), npm/npx removed from the runtime, Trivy exemptions limited to `usr/bin/tempio` until 2027-03-31 | accepted | 2026-12-20 |
| [0075](0075-family-portal-draft-text.md) | Family portal: live draft assistant text from the existing cached activity read | accepted | 2026-12-21 |
| [0076](0076-atelier-preview-documents-only.md) | Atelier: preview limited to documents (mandatory for pptx/html), simple questions answered in text (amends ADR-0053) | accepted | 2026-12-21 |
| [0077](0077-atelier-web-wider-bounds.md) | Atelier web: wider response bounds (12 results, 1 MiB, 20 000 chars, 4 calls), same family filter (amends ADR-0049) | accepted | 2026-12-21 |
| [0078](0078-atelier-template-refresh.md) | Atelier: PPTX content master, theme-derived tables and bullets, `image-text` layout, HTML table block (amends ADR-0053) | accepted | 2026-12-21 |
| [0079](0079-cloudflare-image-generation.md) | Atelier: image generation through Cloudflare Workers AI | accepted | 2026-12-21 |
| [0080](0080-portal-draft-accumulated.md) | Family portal: accumulate draft text across assistant messages of the turn (amends ADR-0075) | accepted | 2026-12-21 |
| [0081](0081-main-app-image-agent.md) | Main app: dedicated `image` agent for Cloudflare Workers AI image generation (amends ADR-0079) | accepted | 2026-12-21 |
| [0082](0082-portal-draft-turn-accumulator.md) | Family portal: per-turn draft accumulator surviving read-window overflow (amends ADR-0080) | accepted | 2026-12-22 |
| [0083](0083-atelier-web-images.md) | Atelier web: Wikimedia Commons images and inline display in the family portal | accepted | 2026-12-23 |
| [0084](0084-atelier-image-choice.md) | Atelier: explicit choice between a real web image and a generated image (amends ADR-0083) | accepted | 2026-12-23 |
| [0085](0085-atelier-openverse-and-auto-images.md) | Atelier: Openverse complement for web images, illustrated answers by default, generation on explicit request only (amends ADR-0083, ADR-0084) | accepted | 2026-12-24 |
| [0086](0086-atelier-image-placement.md) | Atelier: inline placement of web images after the paragraph they illustrate (amends ADR-0085) | accepted | 2026-12-24 |
| [0087](0087-portal-thread-multi-delete.md) | Family portal: multiple thread selection and batch deletion (amends ADR-0054) | accepted | 2026-12-24 |
| [0088](0088-atelier-lively-replies.md) | Atelier: lively family replies (rich Markdown, emojis, one-shot arrival animation) with strict plain-text exception (amends ADR-0085, ADR-0086) | accepted | 2026-12-24 |
| [0089](0089-atelier-thread-delete-keeps-opencode-session.md) | Atelier: hiding a thread keeps its OpenCode session (amends ADR-0054, ADR-0087) | accepted | 2026-12-24 |
| [0090](0090-atelier-admin-usage.md) | Atelier admin: per-user session and token usage | accepted | 2026-12-24 |
| [0091](0091-atelier-admin-usage-chart.md) | Atelier admin: 30-day token usage stacked bar chart | accepted | 2026-12-25 |
| [0092](0092-portal-admin-mobile-cards.md) | Family portal: mobile cards for the admin tables | accepted | 2026-12-25 |
| [0093](0093-portal-download-selection.md) | Family portal: download the selected files as a ZIP archive | accepted | 2026-12-26 |
| [0094](0094-atelier-files-organize.md) | Atelier: file organisation in account folders and portal relative paths | accepted | 2026-12-26 |
| [0095](0095-atelier-usage-series-budget.md) | Atelier admin: bounded parallel usage series and raised budget (amends ADR-0091) | accepted | 2026-12-26 |
| [0096](0096-portal-folders-and-atelier-batch.md) | Family portal: navigable folders; Atelier: `batch` file operations and 90-step budget | accepted | 2026-12-26 |
| [0097](0097-portal-folder-delete.md) | Family portal: confirmed recursive folder deletion; Atelier: recursive `rmdir` (amends ADR-0094, ADR-0096) | accepted | 2026-12-26 |
| [0098](0098-atelier-admin-usage-interactive.md) | Atelier admin: interactive 30-day usage chart and collapsible sections (amends ADR-0091) | accepted | 2026-12-27 |
| [0099](0099-atelier-visual-review-grid.md) | Atelier: 8-axis visual review grid in the agent prompt | accepted | 2026-12-27 |
| [0100](0100-portal-type-scale-and-targets.md) | Family portal: token type scale, 40 px base targets and `.file-meta` wrapping (amends ADR-0064, ADR-0066) | accepted | 2026-12-28 |
| [0101](0101-atelier-named-themes-and-visual-direction.md) | Atelier: named themes and visual direction in the agent prompt (amends ADR-0053, ADR-0099) | accepted | 2026-12-28 |
| [0102](0102-coder-high-trial-conclusion.md) | `coder` keeps `#high`: ADR-0032 trial concluded (amends ADR-0032) | accepted | 2026-12-28 |
| [0103](0103-image-generation-routing.md) | Generated images: Workers AI by default until the daily quota, then Muse Image 2; an explicit best-quality request goes straight to Muse (amends ADR-0079, ADR-0081, ADR-0085) | accepted | 2026-12-28 |
| [0104](0104-portal-stop-turn.md) | Family portal: « Arrêter » button and CSRF-protected stop route to stop a running turn (relays `POST /api/session/<id>/interrupt` and releases the `/wait` long-poll) | accepted | 2027-01-01 |
| [0105](0105-portal-threads-40.md) | Family portal: discussion threads per account raised from 20 to 40 (amends ADR-0054) | accepted | 2027-01-01 |
| [0106](0106-usage-chart-curve-zero-floor.md) | Atelier admin: the usage curve never dips below the zero axis (absolute slope bound and clip to `baseY`) (amends ADR-0098) | accepted | 2027-01-01 |
| [0107](0107-memory-commit-message-consumed.md) | Memory commits: a successful commit consumes the message file (amends ADR-0034) | accepted | 2027-01-01 |
| [0108](0108-portal-self-hosted-fonts.md) | Family portal and documents: self-hosted Inter and JetBrains Mono fonts (amends ADR-0066, ADR-0100, ADR-0101, ADR-0104) | accepted | 2027-01-01 |
| [0109](0109-portal-thread-visual-base.md) | Family portal: thread visual base (`classic`), stepped activity indicator, chips (amends ADR-0066) | accepted | 2027-01-01 |
