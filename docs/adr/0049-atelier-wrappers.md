# ADR-0049 — Atelier wrappers: argument-free creation and filtered web access

- Status: accepted
- Date: 2026-12-18
- Release: 0.12.0
- Supersedes: — · Superseded by: —

## Context

The family `atelier` agent (ADR-0048) must be able to produce files (slides,
charts, images, pages) and to reach the public web without a free shell, without
network access from the renderer, and without handing it the whole Internet.
The image already carries Node 22.24.0, Playwright 1.66.0, Chromium and the
bounded-wrapper pattern of ADR-0046/0047. Two new wrappers, one agent, no
additional service:

- `/etc/atelier-create.sh` — local file creation from a JSON request;
- `/etc/atelier-web.sh` — filtered search/fetch over HTTPS.

## Decision

### Argument-free protocol

Both wrappers refuse any argument (`atelier-create.sh:164-166`,
`atelier-web.sh:117-119`). The request is a JSON file in the **current
directory**: `.atelier-request.json` (create) or `.atelier-web-request.json`
(web). The current directory must be one direct level below `/data/atelier`
with a name matching `[A-Za-z0-9_-]+` (`atelier-create.sh:168-179`,
`atelier-web.sh:121-132`), i.e. one directory per family account.

The request must be a regular non-symlink file at that exact path, of at most
2 097 152 bytes (2 MiB) for create (`atelier-create.sh:9-10,181-190`) or
65 536 bytes for web (`atelier-web.sh:9-10,134-143`). It is validated with a
`jq` program **before** Node is invoked (`atelier-create.sh:49-157,192-201`,
`atelier-web.sh:57-109,145-158`), rejecting unknown fields, wrong types and
out-of-bound values. The validated file is then moved to a private temporary
name (`mktemp` in the same directory, chmod `600`) and passed to Node
(`atelier-create.sh:243-257`, `atelier-web.sh:163-177`) so it is consumed only
once; on validation refusal the request stays in place. The Node scripts
re-validate the request themselves (`atelier-create.mjs:176-240`,
`atelier-web.mjs:115-162`).

The `atelier` agent's only two shell allows are the **literal** wrapper paths
`/etc/atelier-create.sh` and `/etc/atelier-web.sh`
(`config/atelier-agent.json:184-185`); there is no `*` wildcard, no argument,
no `;`, `&&`, pipe, redirection or substitution accepted, and
`scripts/check-writer-agents.sh` asserts those refusals. Both wrappers pin
`#!/bin/bash -p` and a fixed `PATH`, drop all exported variables except the
Bash-managed ones, drop exported functions, fix `HOME=/data/home`; the create
wrapper also sets `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`
(`atelier-create.sh:1,19-41`, `atelier-web.sh:1,30-50`).

### Creation (`/etc/atelier-create.sh` → `/etc/atelier-create.mjs`)

Accepted types (`atelier-create.sh:13-15`, `atelier-create.mjs:10-17`):

- `pptx` — PptxGenJS presentation: title, optional subtitle, 1–20 slides, up to
  12 bullets per slide, optional notes, texts ≤ 300 characters
  (`atelier-create.sh:102-106`, `atelier-create.mjs:111-129`).
- `chart` — bar/line/pie graph rendered as a 1280×800 PNG by Chromium from a
  generated inline SVG; 1–50 labels, 1–3 series (pie: exactly 1), finite values
  ≤ 1e12 (`atelier-create.sh:107-133`, `atelier-create.mjs:130-158`).
- `image` — SVG content ≤ 131 072 bytes written as-is (`format: "svg"`) or
  rendered to PNG (default); width/height 200–2048, defaults 1280×800
  (`atelier-create.sh:134-143`, `atelier-create.mjs:159-170`).
- `html` — HTML content ≤ 262 144 bytes written as-is
  (`atelier-create.sh:144-146`, `atelier-create.mjs:171-175`).

Optional `name` is `^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$` with defaults
`presentation`, `graphique`, `image`, `page`; the extension is imposed by the
type; an existing name gets a `-2`, `-3`… suffix (`atelier-create.sh:83-89,
210-241`). Output stays in the session directory; absolute paths are printed on
stdout, one per line (`atelier-create.mjs:243-256,702-711`).

PptxGenJS 4.0.1 is pinned by `ARG PPTXGENJS_VERSION=4.0.1` and installed in the
same npm call as Playwright into `/opt/playwright` (`Dockerfile:95-105`); the
existing `/node_modules` symlink resolves it. The build verifies that a PPTX is
actually produced and non-empty (`Dockerfile:109-124`).

The Chromium renderer (chart/image PNG) runs with `javaScriptEnabled: false`
and an offline local-only policy: the browser context routes every request and
continues only `data:`, `blob:` and `about:blank`, aborts everything else, and
closes WebSockets (`atelier-create.mjs:511-522,546`); the HTML wrapper carries
a CSP with `default-src 'none'` and no script/connect/frame
(`atelier-create.mjs:291-292`). Chromium adds `--no-sandbox` and
`--disable-dev-shm-usage` when running as root (`atelier-create.mjs:535`).

### Filtered web (`/etc/atelier-web.sh` → `/etc/atelier-web.mjs`)

The built-in `webfetch` and `websearch` tools are denied
(`atelier-agent.json:186-187`); every network request goes through the wrapper.

Accepted requests (`atelier-web.sh:14-21`, `atelier-web.mjs:115-162`):

- `search` — `query` 1–200 printable characters, no control characters; sent to
  DuckDuckGo Lite with SafeSearch forced (`kp=1`), at most 8 results, blocked or
  non-public hosts filtered out, output ≤ 8 000 characters
  (`atelier-web.mjs:46-48,754-830`).
- `fetch` — `https://` URL only, ≤ 2 048 characters, no `user:pass@`, no literal
  IPv4/IPv6 (including decimal/hex forms), no port other than 443; body
  ≤ 512 KiB, only `text/html`, `text/plain`, `application/json` and
  `text/markdown` accepted, rendered to text of at most 12 000 characters
  (`atelier-web.sh:70-94`, `atelier-web.mjs:37-46,508-690`).

Network policy:

- DNS is resolved explicitly by the **Cloudflare for Families** resolver
  `1.1.1.3` / `1.0.0.3`, for A and AAAA (`atelier-web.mjs:45,283-284`);
- every resolved address must be public — loopback, RFC1918, link-local, CGNAT
  100.64/10, ULA, multicast, unspecified, 6to4/Teredo and documentation ranges
  are refused (`atelier-web.mjs:243-350`);
- the HTTPS connection is **pinned** to the resolved IP via a custom `lookup`,
  while SNI and certificate verification still use the hostname
  (`atelier-web.mjs:359-390`);
- redirects are limited to 3, and each target URL is revalidated and re-resolved
  before following (`atelier-web.mjs:508-543`);
- the whole request has a ~12 s deadline, a 512 KiB body cap and a 2× raw read
  cap; gzip/br are handled (`atelier-web.mjs:38-44,440-490`).

### Limits and residual risks

- The web path is a **domain/resolver-level filter** (Cloudflare for Families
  DNS, SafeSearch parameter, blocked/non-public result filtering), not a
  content filter. It does not inspect page text; DuckDuckGo Lite HTML changes
  could degrade the search parser. A site reachable on a family-allowed DNS
  answer is reachable; the resolver policy is the filter.
- The wrapper is a guardrail, not a sandbox: the agent runs as root, and the
  `shell` rule is matched at the start of the command. The wrapper's argument
  and path validation is the real bound (ADR-0048).
- Chromium runs as root with `--no-sandbox` for local files; only `data:`,
  `blob:` and `about:blank` are allowed in the context, no network.
- PptxGenJS and Chromium are pinned in the image; the wrappers refuse an
  absent script, Node or browsers instead of installing anything
  (`atelier-create.sh:232-234`, `atelier-web.sh:160-161`).

## Consequences

- The `atelier` agent has no free shell and no legacy web tools: creation and web
  only go through two argument-free wrappers, one validated JSON request each.
- Files created stay in the account's session directory (`/data/atelier/<compte>`)
  and are surfaced by the portal gallery (ADR-0050).
- Search and fetch are available to children with adult domains blocked at the
  resolver level and SafeSearch forced; no server-side content inspection.
- Cost: two small Node scripts and two Bash wrappers in the image; no new
  service or dependency beyond PptxGenJS.

## Rejected alternatives

- **Accept arguments on the wrapper**: an allowlist of shell commands would
  have to parse arguments; keeping the wrapper argument-free and the request in
  a validated file reduces the agent surface to two literal commands.
- **Let `atelier` call `webfetch`/`websearch` directly**: no SafeSearch or
  resolver-level family filter, no public-address restriction, no redirect
  revalidation.
- **Use the system resolver for the web wrapper**: it would follow the host's
  DNS and could resolve private addresses; explicit Cloudflare for Families is
  both the filter and the address source pinned for the connection.
- **Install a filtering proxy**: a new service, another port and its own
  credentials; the wrapper keeps the filter in the request path without a
  daemon.
- **Use a heavier document library for PPTX**: PptxGenJS is small, pure JS and
  already fits `/opt/playwright` resolution; Office rendering is not needed to
  write a presentation.

## Rollback

Remove `opencode_vscode/atelier-create.sh`, `atelier-create.mjs`,
`atelier-web.sh`, `atelier-web.mjs` and their `COPY`, `node --check` and `chmod`
lines from `opencode_vscode/Dockerfile`; remove the two shell allows and web
denies from `atelier-agent.json`, the `ARG PPTXGENJS_VERSION` and its npm
argument plus the PPTX build verification from the `RUN` block; drop the
`scripts/test-atelier-create.sh`, `scripts/test-atelier-web.sh` tests and the
`Lint` steps that run them; remove `atelier` from the `atelier` checks in
`scripts/check-writer-agents.sh`. Remove this record and its line in
`docs/adr/README.md`. Nothing needs a data migration: created files are plain
files in account directories.
