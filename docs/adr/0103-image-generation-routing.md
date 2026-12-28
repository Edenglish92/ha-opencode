# ADR-0103 — Image generation routing: Workers AI by default, then Muse Image 2

- Status: accepted
- Date: 2026-12-28
- Release: 0.34.0 (family atelier), 0.35.0 (main app)
- Supersedes: — · Superseded by: —
- Amends: ADR-0079, ADR-0081, ADR-0085

## Context

The user decision of 2026-12-28 follows a dated measurement of image
generation. The free web image APIs stay limited — Wikimedia Commons and
Openverse, with an anonymous Openverse search quota of 10/day measured on
2026-12-24 (ADR-0085) — and « SVG stays basic » and that limit are user
observations, not independent measurements. The test of 2026-12-28 compares
two models on two identical prompts, 1024×1024, four images plus one PNG
control:

- **Cloudflare Workers AI `flux-1-schnell`**, free, within the current app
  quotas: 20/day for the main app, 8/day per account and 30/day global in the
  family app (ADR-0079, ADR-0081).
- **Muse Image 2** (`muse-image-2.0`, Meta), 0.01 $/image **observed over 3
  calls** (not a contractual rate: Muse is absent from the pricing page and
  the provider gives no guarantee), charged to the paid OpenCode balance
  (billing `balance`), 4.4–6.3 s, WebP by default, `output_format: "png"`
  accepted and validated.

The two prompts, identical for both models:

- **A, animal**: « A red fox sitting in fresh snow at dawn, looking at the
  camera, soft rim light, shallow depth of field, detailed fur, wildlife
  photography, 50mm lens, no text, no watermark »
- **B, tennis**: « A young tennis player serving on a clay court in a Parisian
  tennis club, green metal fence and Haussmannian buildings in the background,
  late afternoon sunlight, slight motion blur on the racket, sports
  photography, 50mm lens, no text, no watermark »

Results:

- **Tennis**: Muse ahead — the ball is visible, the service motion and the
  anatomy are correct; `flux-1-schnell` omits the ball, draws an oversized
  racket and a child in suspension.
- **Animal**: Muse slightly ahead (richer scenery); `flux-1-schnell` is clean.
- **Muse defect**: invented markings on clothes and shoes despite « no text ».
- **Cost measured**: 0.02 $ for the two images plus 0.01 $ for the PNG control
  (total 0.03 $).
- No official quality ranking in the OpenCode documentation; Muse is absent
  from the pricing page (live catalogue and Meta documentation only).

Measurement limits: **one single run per prompt and per model** (no repeat, no
dispersion), **non-blind judgement** (user and orchestrator), and Workers AI
durations were **not measured**; « SVG stays basic » and the web image limits
are user observations, not measurements.

Measures of the Muse calls:

| File | Bytes | Duration | Format |
| --- | ---: | ---: | --- |
| `test-animal-muse.webp` | 281 018 | 4 411 ms | WebP, 1024×1024 |
| `test-tennis-muse.webp` | 435 756 | 6 341 ms | WebP, 1024×1024 |
| `test-animal-muse-png.png` | 1 487 199 | 4 921 ms | PNG, 1024×1024, valid signature |

The workspace script `/share/opencode/scripts/generate-image.sh` (workspace
only, not in the app image) makes one single call, no retry, reads the key
through `opencode auth export` without ever printing it, writes atomically,
checks the magic bytes, derives `output_format` from the file extension and
refuses a missing parent directory or an existing directory as target. It was
read by `reviewer` (verdict « clos », 2026-12-28).

## Decision

1. Generated images become the **default answer** to illustration and photo
   needs, instead of depending on the free web image APIs.
2. **Workers AI `flux-1-schnell` by default**, until the daily quota
   (ADR-0079/ADR-0081 limits).
3. Beyond the quota, **fall back to Muse Image 2** (0.01 $/image observed,
   paid balance) instead of the current fail-closed refusal (amends ADR-0079
   and ADR-0081).
4. An explicit **best-quality request** goes straight to Muse, without trying
   Workers AI.
5. Icons, schemas and charts stay SVG/`chart` (ADR-0079): never an AI image,
   paid or free, for them.
6. This amends the « generation only on explicit request » policy of ADR-0085
   for illustration needs.

### Scope: family atelier delivered in 0.34.0, main app delivered in 0.35.0

The decision applies to the two image-generation environments, delivered in
two releases:

1. **Family atelier** (`opencode_vscode_famille`, `atelier` agent and
   `/etc/atelier-image.sh` + `atelier-image.mjs`), **delivered in 0.34.0**:
   - request schema gains an optional `quality` field, sole admitted value
     `"best"`, mirrored strictly between `jq` and Node;
   - routing in family mode: `quality: "best"` → Muse direct; otherwise
     Workers AI while the local daily quota remains, and **fallback to Muse**
     when the local Workers AI quota is reached or the provider answers
     **HTTP 429**; no Muse fallback on any other Workers AI failure (network,
     HTTP 400, content refusal);
   - Muse key = the active OpenCode API key already configured in the family
     app, read through `opencode auth export` (`opencode` or `opencode-go`
     integration, `value.type: "key"`, `active: true`), kept in memory only,
     never printed, placed in the environment or `argv`; if `opencode` is
     missing or no key is found, Muse fails closed with an explicit message;
   - Muse quotas: **10 images/day per account and 40/day global** in
     `/data/portal/image-quota.json` (UTC reset, same atomic write and mode
     600, backward compatible with a file without Muse fields); explicit
     message when the daily high-quality image quota is reached;
   - **no new app option**; `opencode_vscode/atelier-image.sh` and
     `atelier-image.mjs` embed the routing;
   - the `atelier` prompt is updated: generated images are the default answer
     for created illustrations/photos, web images remain for real or existing
     subjects (places, people, news) and on explicit request, an explicit
     « meilleure qualité » request carries `quality: "best"`, icons, schemas
     and charts stay SVG/`chart`, and a quota failure warns the user clearly
     without looping;
   - the main app mode of the same wrapper (`/share/opencode/images`) is
     **unchanged in 0.34.0**: Workers AI, 20/day, fail-closed,
     `quality: "best"` refused with a clear message (changed in 0.35.0, see
     below).
2. **Main app** (`opencode_vscode`, `image` agent and orchestrator),
   **delivered in 0.35.0**: same routing as the family atelier — Workers AI
   by default until the daily quota, then Muse fallback, and explicit
   `quality: "best"` → Muse direct — **with one difference decided explicitly
   by the user on 2026-12-28: no daily Muse spending cap for the main app**.
   Until 0.35.0 the main app stayed on the ADR-0079/ADR-0081 behaviour: the
   `image` agent remained hard-wired to `/etc/atelier-image.sh` in its main
   mode (Workers AI, 20/day, fail-closed) and Muse existed only through the
   workspace script `scripts/generate-image.sh`, which lives in
   `/share/opencode` and is not part of the app image. Only `coder` (`shell *`,
   `opencode_vscode/config/coder-agent.json:13`) and the built-in
   `build`/`general` agents kept active with a broad `shell` access
   (`builtin_agents: full`, `opencode_vscode/config.yaml:26`;
   `opencode_vscode/run.sh:867-868`,
   `docs/adr/0036-builtin-agents.md:13-17`) hold a `shell` allow that covers
   the workspace script directly. The other delivered `shell` allows do not
   name it — literal paths for `image` and `playwright`
   (`opencode_vscode/config/image-agent.json:7,14`;
   `opencode_vscode/config/playwright-agent.json:7,80`) and the orchestrator's
   whitelist (`opencode_vscode/config/orchestrator-agent.json:5,36-56`) — but a
   `*` pattern in a whitelist can reach it indirectly: `*find *` matches
   anywhere (ADR-0030), and the orchestrator's own prompt calls its whitelisted
   shell a diagnostic filter, not a sandbox
   (`opencode_vscode/config/orchestrator-agent.json:58`).
   `hardening_ask_shell: false` in the repository config
   (`opencode_vscode/config.yaml:29`) emits no `ask` rule
   (`opencode_vscode/run.sh:762`), and the user agreement stays an orchestrator
   instruction, not a technical barrier; the generated
   `/data/home/.config/opencode/opencode.json` could not be read, so a residual
   `ask` rule is not excluded.

`opencode_vscode_ro` is **not** concerned: `image_agent_enabled: false`
(`opencode_vscode_ro/config.yaml:44`, ADR-0081).

## Consequences

- **Scope**: (1) the family atelier (`opencode_vscode_famille`: `atelier`
  agent, `/etc/atelier-image.sh` and `atelier-image.mjs`) **applies this
  routing from 0.34.0**, with Muse caps of 10/day per account and 40/day
  global and the key read from `opencode auth export` (no new option);
  (2) the main VS Code app (`opencode_vscode`: `image` agent and
  orchestrator) **is delivered in 0.35.0** with the same routing, with an
  explicit user decision of 2026-12-28: **no daily Muse spending cap for the
  main app**. `opencode_vscode_ro` is not concerned
  (`image_agent_enabled: false`, `opencode_vscode_ro/config.yaml:44`,
  ADR-0081).
- **Current state**: the family atelier generates images by default for
  illustrations, falls back to Muse beyond the Workers AI quota or on HTTP 429,
  and sends an explicit best-quality request straight to Muse. Since 0.35.0
  the main VS Code app follows the same routing (Workers AI 20/day, then Muse
  fallback, `quality: "best"` straight to Muse) **with no daily Muse spending
  cap**; until 0.35.0 it stayed on the ADR-0079/ADR-0081 behaviour (Workers
  AI 20/day, fail-closed, `quality: "best"` refused), and Muse was reachable
  only through the workspace script (`scripts/generate-image.sh`).
- **Implementation**: the family part is delivered in 0.34.0 (wrapper schema
  and routing, `opencode auth export` key source, Muse caps, prompt update,
  tests in `scripts/test-atelier-image.sh`, assertions in
  `scripts/check-writer-agents.sh`, documentation). The main app part is
  delivered in 0.35.0: same routing in `atelier-image.mjs` (main mode uses
  `museGlobalLimitForOutDir`/`museAccountLimitForOutDir` returning `Infinity`,
  so `assertMuseQuotaAvailable` never refuses there and the Muse counters
  stay informational), `image` agent and orchestrator prompts updated
  (`quality: "best"` on explicit best-quality request), tests in
  `scripts/test-atelier-image.sh`, `scripts/test-image-agent.sh` and
  `scripts/check-writer-agents.sh`, documentation in
  `opencode_vscode/DOCS.md` and `opencode_vscode_famille/DOCS.md`.
- Cost: in the family atelier, bounded by the daily Workers AI quota plus the
  Muse caps (10/day per account, 40/day global); each Muse image costs about
  0.01 $ observed on the paid balance. In the main app since 0.35.0, bounded
  by the daily Workers AI quota only — **no daily Muse spending cap**
  (explicit user decision of 2026-12-28); each Muse image costs about 0.01 $
  observed.
- `opencode auth export` is the key source the script uses; it accepts the
  active key of the `opencode` **or** `opencode-go` integration
  (`scripts/generate-image.sh:54-57`), and the key active during this test was
  `opencode-go`; no secret is printed, passed in `argv` or written to a file.
- The local quota counters remain the reference; the provider makes no
  guarantee of the measured quota or price.
- The quota file read-modify-write is **not locked** (same limit as
  ADR-0079): two concurrent accounts may lose an increment (under-count) or
  slightly exceed the cap; no lock is added in 0.34.0 or 0.35.0.
- Muse adds invented markings on clothes and shoes despite an explicit
  « no text »; no content inspection of the produced image (same limit as
  ADR-0049).

## Rejected alternatives

- **Seedream 5.5 as default** — 0.02–0.035 $/image, roughly 2× Muse, and
  secondary benchmarks (Van Data Team) below Muse.
- **GPT Image 2.5 Sunburst** — 1 $/image plus tokens.
- **Nano Banana 3 as default** — about 0.034 $ in 1K, 0.113 $ in 4K.
- **Automatic multi-model router** — premature before implementation and
  measurement.
- **Muse only, without Workers AI** — wastes the free quota.
- **Web images only** — limited quotas (ADR-0085, anonymous Openverse search
  10/day) and limited relevance.

## Rollback

This record is **not deleted** (registry rule: no deletion, no number reuse).
To undo the implementation, revert the family atelier change delivered in
0.34.0 and the main app change delivered in 0.35.0: restore the Workers
AI-only routing with fail-closed quota behaviour (ADR-0079, ADR-0081) and the
« generation on explicit request only » prompt (ADR-0085); before 0.35.0 the
main app used the ADR-0079/ADR-0081 behaviour (Workers AI, 20/day,
fail-closed, `quality: "best"` refused). If the decision itself is withdrawn,
write a **superseding ADR** that cites this one.
Images already produced stay in the account session directories and
`/share/opencode/images/`.
