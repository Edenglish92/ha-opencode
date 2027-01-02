ARG BUILD_FROM
# hadolint ignore=DL3006
FROM ${BUILD_FROM}

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Le builder Home Assistant fournit BUILD_VERSION. On la fige dans un fichier
# plutot que dans une variable d'environnement : un ENV serait herite par le
# service puis par le shell des outils, comme l'etait OPENCODE_PASSWORD.
ARG BUILD_VERSION="inconnue"
RUN printf '%s\n' "${BUILD_VERSION}" > /app.version

# Mise a jour des paquets Debian de base avant les installations (ADR-0074,
# amende ADR-0014) : les correctifs publies dans bookworm / bookworm-security
# apres l'image de base sont pris au build. Le SBOM SPDX atteste enregistre les
# paquets installes ; la provenance ne porte que commit, version, arch et base.
# DL3005 : apt-get upgrade est voulu (ADR-0074) ; DL3008 : versions non epinglees.
# hadolint ignore=DL3005,DL3008
RUN export DEBIAN_FRONTEND=noninteractive \
    && apt-get update \
    && apt-get -y upgrade \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        curl \
        git \
        jq \
        qrencode \
        tar \
        xz-utils \
    && rm -rf /var/lib/apt/lists/*

# Poppler (pdftoppm/pdfinfo), LibreOffice Impress (soffice headless) et les
# polices des documents — DejaVu, Inter, JetBrains Mono (ADR-0108) — hadolint:
# versions non epinglees, voulues (paquets Debian bookworm de l'image de base).
# hadolint ignore=DL3008
RUN export DEBIAN_FRONTEND=noninteractive \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        fonts-dejavu-core \
        fonts-inter \
        fonts-jetbrains-mono \
        libreoffice-impress \
        poppler-utils \
    && fc-cache -f && rm -rf /var/lib/apt/lists/*

# Verification de build : les binaires de conversion repondent.
RUN set -eux; \
    command -v pdftoppm; \
    command -v pdfinfo; \
    pdftoppm -v; \
    command -v soffice; \
    tmp_profile="$(mktemp -d /tmp/lo-profile.XXXXXX)"; \
    soffice --headless --norestore "-env:UserInstallation=file://${tmp_profile}" --version; \
    rm -rf "${tmp_profile}"

# ShellCheck, exactement la version de la CI (Lint, job ShellCheck) : bookworm
# n'en fournit pas, et une version differente jugerait autrement qu'en CI.
# ARG SHELLCHECK_VERSION et les deux sommes ci-dessous viennent de la release
# GitHub koalaman/shellcheck (API `releases/latest`, asset `.digest`), que le
# rafraichissement mensuel relit (ADR-0070). Une archive non conforme fait
# echouer le build, pas le lint.
ARG SHELLCHECK_VERSION=v0.12.0
ARG SHELLCHECK_SHA256_AMD64=28827970d4166f58329182a0593f506ea54b40e34f18414ff43392baff9dc754
ARG SHELLCHECK_SHA256_AARCH64=ce1d8583a588c1065afc6808ee2d80746d463228323281e625300b3c5df35491
ARG BUILD_ARCH
RUN set -eux; \
    case "${BUILD_ARCH}" in \
        amd64) sc_arch="x86_64"; sc_sha256="${SHELLCHECK_SHA256_AMD64}" ;; \
        aarch64) sc_arch="aarch64"; sc_sha256="${SHELLCHECK_SHA256_AARCH64}" ;; \
        *) echo "architecture non geree: ${BUILD_ARCH}" >&2; exit 1 ;; \
    esac; \
    sc_archive="/tmp/shellcheck.tar.xz"; \
    curl -sSfL -o "${sc_archive}" \
        "https://github.com/koalaman/shellcheck/releases/download/${SHELLCHECK_VERSION}/shellcheck-${SHELLCHECK_VERSION}.linux.${sc_arch}.tar.xz"; \
    echo "${sc_sha256}  ${sc_archive}" | sha256sum -c -; \
    tar -xJf "${sc_archive}" -C /tmp; \
    install -m 0755 "/tmp/shellcheck-${SHELLCHECK_VERSION}/shellcheck" /usr/local/bin/shellcheck; \
    rm -rf "${sc_archive}" "/tmp/shellcheck-${SHELLCHECK_VERSION}"; \
    shellcheck --version

# Node epingle par version et somme SHA256 par architecture (ARG ci-dessous).
# Sommes publiees dans https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt
# pour node-v${NODE_VERSION}-linux-x64.tar.xz et
# node-v${NODE_VERSION}-linux-arm64.tar.xz ; le rafraichissement mensuel les
# relit dans la branche majeure courante (ADR-0070). Une archive non conforme
# fait echouer le build.
ARG NODE_VERSION=22.24.0
ARG NODE_SHA256_AMD64=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
ARG NODE_SHA256_AARCH64=2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152
#
# Playwright et PptxGenJS sont epingles dans opencode_vscode/package.json et
# package-lock.json (versions exactes et integralite des archives) et installes
# par `npm ci`. Chromium et ses dependances systeme sont ajoutes dans l'image.
# Navigateurs sous /opt/ms-playwright (PLAYWRIGHT_BROWSERS_PATH, pose par le
# wrapper /etc/playwright-capture.sh) ; module resolu depuis /share/opencode/...
# par un lien /node_modules -> /opt/playwright/node_modules. La verification
# de build part de /tmp (hors /share) et echoue si playwright, PptxGenJS ou
# Chromium manquent ; elle genere aussi une diapositive texte + image PNG
# base64 pour couvrir le chemin image (celui qu'un futur pptxgenjs pourrait
# faire passer par image-size, ADR-0072).
#
# Un seul RUN porte l'extraction de Node, `npm ci`, Chromium, la verification
# et le retrait de npm/npx (ADR-0074) : crees puis supprimes avant le commit de
# la couche, les fichiers npm n'existent dans aucune couche de l'image finale.
# corepack est conserve. La verification s'execute apres le retrait et exige
# que `command -v npm` et `command -v npx` echouent, avec node et les imports
# playwright/pptxgenjs toujours fonctionnels.
COPY package.json package-lock.json /opt/playwright/
# hadolint ignore=DL3008
RUN set -eux; \
    case "${BUILD_ARCH}" in \
        amd64) node_arch="x64"; node_sha256="${NODE_SHA256_AMD64}" ;; \
        aarch64) node_arch="arm64"; node_sha256="${NODE_SHA256_AARCH64}" ;; \
        *) echo "architecture non geree: ${BUILD_ARCH}" >&2; exit 1 ;; \
    esac; \
    node_archive="/tmp/node.tar.xz"; \
    curl -sSfL -o "${node_archive}" \
        "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    echo "${node_sha256}  ${node_archive}" | sha256sum -c -; \
    tar -xJf "${node_archive}" -C /usr/local --strip-components=1; \
    rm -f "${node_archive}"; \
    node --version; npm --version; \
    npm ci --prefix /opt/playwright --no-audit --no-fund; \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright /opt/playwright/node_modules/.bin/playwright install --with-deps chromium; \
    rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache; \
    ln -s /opt/playwright/node_modules /node_modules; \
    printf '%s\n' \
      "import { chromium } from 'playwright';" \
      "import PptxGenJS from 'pptxgenjs';" \
      "import fs from 'node:fs';" \
      "const p = chromium.executablePath();" \
      "if (!fs.existsSync(p)) { console.error('Chromium introuvable: ' + p); process.exit(1); }" \
      "const pptx = new PptxGenJS();" \
      "const slide = pptx.addSlide();" \
      "slide.addText('ok', { x: 1, y: 1, w: 2, h: 1 });" \
      "slide.addImage({ data: 'image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n2sAAAAASUVORK5CYII=', x: 3, y: 1, w: 1, h: 1 });" \
      "await pptx.writeFile({ fileName: '/tmp/check-pptxgenjs.pptx' });" \
      "if (!fs.existsSync('/tmp/check-pptxgenjs.pptx') || fs.statSync('/tmp/check-pptxgenjs.pptx').size === 0) { console.error('pptxgenjs: fichier vide'); process.exit(1); }" \
      "console.log('playwright OK; chromium ' + p + '; pptxgenjs OK');" \
      > /tmp/check-playwright.mjs; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; hash -r; \
    if command -v npm >/dev/null 2>&1 || command -v npx >/dev/null 2>&1; then echo "npm ou npx encore present" >&2; exit 1; fi; \
    node --version; \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright node /tmp/check-playwright.mjs; \
    /opt/playwright/node_modules/.bin/playwright --version; \
    rm -f /tmp/check-playwright.mjs /tmp/check-pptxgenjs.pptx

COPY config/assist-agent.json /etc/assist-agent.json
COPY config/retrieval-agent.json /etc/retrieval-agent.json
COPY config/reviewer-agent.json /etc/reviewer-agent.json
COPY config/orchestrator-agent.json /etc/orchestrator-agent.json
COPY config/coder-agent.json /etc/coder-agent.json
COPY config/ha-writer-agent.json /etc/ha-writer-agent.json
COPY config/git-writer-agent.json /etc/git-writer-agent.json
COPY config/github-writer-agent.json /etc/github-writer-agent.json
COPY config/docs-checker-agent.json /etc/docs-checker-agent.json
COPY config/memory-writer-agent.json /etc/memory-writer-agent.json
COPY config/playwright-agent.json /etc/playwright-agent.json
COPY config/image-agent.json /etc/image-agent.json
COPY config/atelier-agent.json /etc/atelier-agent.json
COPY github-api.sh /etc/github-api.sh
COPY github-dispatch.sh /etc/github-dispatch.sh
COPY github-fallback.sh /etc/github-fallback.sh
COPY git-writer.sh /etc/git-writer.sh
COPY memory-writer.sh /etc/memory-writer.sh
COPY playwright-capture.sh /etc/playwright-capture.sh
COPY playwright-capture.mjs /etc/playwright-capture.mjs
RUN node --check /etc/playwright-capture.mjs
COPY atelier-create.sh /etc/atelier-create.sh
COPY atelier-create.mjs /etc/atelier-create.mjs
COPY atelier-image.sh /etc/atelier-image.sh
COPY atelier-image.mjs /etc/atelier-image.mjs
COPY atelier-web.sh /etc/atelier-web.sh
COPY atelier-web.mjs /etc/atelier-web.mjs
COPY atelier-files.sh /etc/atelier-files.sh
COPY atelier-files.mjs /etc/atelier-files.mjs
COPY family-portal.mjs /etc/family-portal.mjs
COPY family-portal/ /etc/family-portal/
RUN node --check /etc/atelier-create.mjs \
    && node --check /etc/atelier-image.mjs \
    && node --check /etc/atelier-web.mjs \
    && node --check /etc/atelier-files.mjs \
    && node --check /etc/family-portal.mjs
COPY review-gate.sh /etc/review-gate.sh
COPY review-gate-risks.txt /etc/review-gate-risks.txt
COPY review-gate-docs-prompt.txt /etc/review-gate-docs-prompt.txt
COPY run.sh /run.sh
RUN bash -n /etc/github-api.sh \
    && bash -n /etc/github-dispatch.sh \
    && bash -n /etc/github-fallback.sh
RUN chmod +x /run.sh /etc/git-writer.sh /etc/memory-writer.sh /etc/github-api.sh /etc/github-dispatch.sh /etc/github-fallback.sh /etc/playwright-capture.sh /etc/review-gate.sh /etc/atelier-create.sh /etc/atelier-image.sh /etc/atelier-web.sh /etc/atelier-files.sh

CMD ["/run.sh"]
