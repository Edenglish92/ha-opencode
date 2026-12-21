# ADR-0079 — Atelier: image generation through Cloudflare Workers AI

- Status: accepted
- Date: 2026-12-21
- Release: 0.16.0
- Supersedes: — · Superseded by: —
- Amends: —

## Context

The family `atelier` produces images from SVG written by the model and
rendered to PNG by Chromium (`validateImage` / `validateSvgString` /
`parseSvgViewBox`, `opencode_vscode/atelier-create.mjs:182-186,366-376,692-710`;
image output branch `createFile`, `:2667-2678`, through `renderHtmlToPng`,
`:1581-1585`; documented in `opencode_vscode_famille/DOCS.md:782-785`), from
code-generated `chart` PNGs, or by reusing attachments. Creation performs no
network access: the Chromium context is offline and accepts only
`data:`/`blob:`/`about:blank` (`installLocalOnlyRoutes`, `:1378-1425`;
`captureHtml`, `:1438-1454`, `javaScriptEnabled: false` at `:1445`,
`setOffline(true)` at `:1448`). The filtered web wrapper returns text only
(allowed text-based content types, `opencode_vscode/atelier-web.mjs:47-53`,
text output at `:697-700,834`).

The login options measured on 2026-12-21 do not provide image generation:
OpenCode issue #66303 (25 Nov 2026) reports that « Sign in with ChatGPT »
exposes chat models only and points image generation to an OpenAI API key;
issue #73172 (18 Dec 2026) reports `generate_image` failing with « This
ChatPass credential is not authorized for the requested operation ».

Among the official image APIs reviewed on 2026-12-21, only **Cloudflare
Workers AI** offered a free programmable tier: 10 000 Neurons/day, reset at
00:00 UTC, including `@cf/black-forest-labs/flux-1-schnell` and other models
(Cloudflare documentation consulted on 2026-12-21). Gemini API, OpenAI API,
Together, Hugging Face free accounts and fal.ai offered no free image API
tier.

A real test on 2026-12-21 with a Cloudflare « Workers AI » token (Workers AI
Read + Edit, whole account) sent `POST
https://api.cloudflare.com/client/v4/accounts/<id>/ai/run/@cf/black-forest-labs/flux-1-schnell`
with `{"prompt":"…","steps":4}`. The response was a JSON payload of about
776 KB whose `result.image` is base64 **JPEG** (`/9j/4AAQSkZJRg` header, JFIF).
The free tier was therefore validated, and the account is on Workers Free
(no billing).

Adding an external image model keeps the existing boundaries: the agent has
no free network tool, `webfetch`/`websearch` are denied, the family portal
remains the only browser entry point (ADR-0050), and no secret appears in the
environment or `argv` (ADR-0010). No content inspection or moderation of a
generated image is available (the same domain/resolver-level limit as
ADR-0049).

## Decision

### Third wrapper and options

- `/etc/atelier-image.sh`, backed by `/etc/atelier-image.mjs` (created from
  `opencode_vscode/atelier-image.sh` and `opencode_vscode/atelier-image.mjs`),
  is an argument-free wrapper with the same protocol as the existing
  wrappers: request JSON in `.atelier-image-request.json` in the session
  directory (65 536 bytes max, regular non-symlink file, cwd one direct level
  below `/data/atelier`), validated by `jq` then Node, moved and consumed like
  the creation and web wrappers.
- `atelier` (`opencode_vscode/config/atelier-agent.json:184-186`) has three
  **literal** `shell allow` entries: `/etc/atelier-create.sh`,
  `/etc/atelier-image.sh` and `/etc/atelier-web.sh`. The assertions in
  `scripts/check-writer-agents.sh:1305-1308` check the three allows and their
  order.
- `opencode_vscode_famille/config.yaml:11-60` adds two options, both empty by
  default (feature disabled):
  - `atelier_image_token` (`password`);
  - `atelier_image_account_id` (`str`, 32 hexadecimal characters).
  `atelier-image.mjs` reads them from `/data/options.json`; they are never in
  the environment or `argv` (ADR-0010), and never logged.
- `opencode_vscode/Dockerfile:167-179,186` copies `/etc/atelier-image.sh` and
  `/etc/atelier-image.mjs`, runs `node --check` on the script and marks the
  shell wrapper executable. `scripts/test-atelier-image.sh` covers validation
  parity `jq`↔Node, cwd confinement, bounds, environment/token isolation and
  the quota helpers.

### Request and provider call

- Only the image description leaves the container. The request is
  `{"type":"image","prompt":"…","name":"…"}`: `prompt` is 1–500 printable
  characters, with no personal data; the prompt instructs the agent to send
  only the image description, never the conversation thread or the account
  name. The optional `name` follows the creation wrapper's name rules; the
  output file is `<name>.png` in the session directory (default `name` =
  `image`, so `image.png`; with `-2`, `-3`… collision suffixes, mode `644`,
  deleted on failure).
- The wrapper calls the fixed provider host `api.cloudflare.com`, only
  `POST /client/v4/accounts/<account_id>/ai/run/@cf/black-forest-labs/flux-1-schnell`
  with the fixed body `{"prompt":…,"steps":4}`. The token and account id come
  only from `/data/options.json`.

### Bounds and image conversion

- Bounds for the call: 30 s deadline, JSON response ≤ 4 MiB, decoded base64
  ≤ 3 MiB, JPEG magic bytes checked (`FF D8 FF`), dimensions ≤ 4096 px.
- The base64 JPEG is converted to PNG using the Chromium already in the image
  (offline, JavaScript disabled, no external request), written as
  `<name>.png` in the session directory, verified (PNG signature and
  dimensions) and deleted on any failure.
- The gallery allowlist is **not** changed: `ALLOWED_FILE_EXTS`
  (`family-portal.mjs:134-143`) already accepts `.pptx`, `.png`, `.svg`,
  `.html`, `.jpg`, `.jpeg`, `.webp` and `.gif` (the four documented types in
  `PLAN-ADDON.md` §2.49 plus the raster extensions). The wrapper still emits
  a **PNG** (`<name>.png`) through Chromium to stay within the agent's
  existing conventions (`image`/`pptx`/`html`) and not depend on the
  provider's JPEG encoding.

### Quota and moderation

- The free allocation is shared (10 000 Neurons/day, about 50 images/day
  measured by a third party). `atelier-image.mjs` enforces 8 images/day per
  account and 30/day globally, with the counter written atomically under
  `/data/portal/image-quota.json` (`writeQuota`, temporary file + `rename`,
  mode `600`, outside the session directory), reset at 00:00 UTC.
- **Fail closed**: any quota/billing error (HTTP 429/402, quota exceeded)
  returns an explicit error; there is never a paid fallback.
- Moderation relies on the provider's filters and on the prompt rules
  (refusal of sexual, violent or dangerous content). The produced image is
  not content-inspected (same limitation as ADR-0049); the agent re-reads it
  with `read` when vision is available and may refuse it.
- The prompt instructs the agent to use image generation only when the user
  asks for an image, photo or illustration; schemas, icons and charts remain
  SVG/`chart`.

## Consequences

- A family member can ask for an illustration or photo-style image instead
  of only SVG schemas and charts; the file appears as `<name>.png` in
  the session directory and the existing gallery.
- Nothing is enabled by default: an empty token/account id leaves the option
  disabled, and the provider call is bounded, quota-checked and fail-closed.
- The only external data sent is the 1–500-character image description; the
  conversation and account name stay local. The free Workers AI tier is
  shared and can still be exhausted, in which case the user gets an explicit
  refusal rather than a paid call.
- Cost of implementation: a third wrapper and its tests, two app options, one
  more literal shell allow in the `atelier` agent, a Dockerfile copy/check,
  and documentation updates.
- Limits: no content inspection of the produced image, provider-dependent
  moderation, no local model, and the quota counters are local to this app
  (not a provider-side guarantee). The quota increment is not locked
  (`readQuota` → `assertQuotaAvailable` → `callProvider` → `incrementQuota` →
  `writeQuota`, `opencode_vscode/atelier-image.mjs:482-497`): the file write
  itself is atomic (`:209-220`), but two concurrent accounts can theoretically
  lose an increment and slightly exceed the global 30/day cap.

## Rejected alternatives

- **No image generation (stay with SVG)** — keeps the model-written SVG/PNG
  and charts, but leaves photo/illustration requests unanswered; this
  decision adds an explicitly opt-in path instead.
- **OpenAI or Gemini paid APIs** — no free API tier for images on 2026-12-21;
  a paid plan or billing would be required, contradicting the family free
  budget.
- **ChatGPT Go login in OpenCode** — the login exposes chat/code models only
  (issues #66303, #73172 above); `generate_image` is not available with this
  credential.
- **Scraping a free web image interface** — violates the interface's terms
  (CGU), hits captchas and would need a separate account/session; it is not a
  stable API and exposes credentials.
- **Local diffusion model on the Raspberry Pi 4** — the host has no GPU and
  would not sustain image-generation latency or memory alongside the portal
  and OpenCode.
- **Storing the Cloudflare token in the environment or `argv`** — forbidden
  by ADR-0010 and visible in process listings; `atelier-image.mjs` reads
  `/data/options.json` itself.
- **Enlarging the gallery allowlist to `.jpg`** — the allowlist already
  accepts raster extensions and is left unchanged; converting the JPEG to PNG
  with the Chromium already present keeps the output conventions and avoids
  depending on the provider encoding.

## Rollback

To withdraw the 0.16.0 implementation, remove `/etc/atelier-image.sh` and
`/etc/atelier-image.mjs` (and their Dockerfile copies/checks and
`scripts/test-atelier-image.sh`), remove the `/etc/atelier-image.sh` shell
allow and the prompt sentences from `opencode_vscode/config/atelier-agent.json`,
restore the two-shell-allow assertions in `scripts/check-writer-agents.sh`,
remove `atelier_image_token` and `atelier_image_account_id` from
`opencode_vscode_famille/config.yaml`, and revoke the Cloudflare Workers AI
token. Images already produced stay in the account session directories.
