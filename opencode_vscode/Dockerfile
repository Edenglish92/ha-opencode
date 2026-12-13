ARG BUILD_FROM
# hadolint ignore=DL3006
FROM ${BUILD_FROM}

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Le builder Home Assistant fournit BUILD_VERSION. On la fige dans un fichier
# plutot que dans une variable d'environnement : un ENV serait herite par le
# service puis par le shell des outils, comme l'etait OPENCODE_PASSWORD.
ARG BUILD_VERSION="inconnue"
RUN printf '%s\n' "${BUILD_VERSION}" > /app.version

# hadolint ignore=DL3008
RUN apt-get update \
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

# ShellCheck, exactement la version de la CI (Lint, job ShellCheck) : bookworm
# n'en fournit pas, et une version differente jugerait autrement qu'en CI.
# Sommes : asset digest GitHub de la release v0.12.0, recalculees localement
# avec sha256sum sur les deux archives. Une archive non conforme fait echouer
# le build, pas le lint.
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
COPY github-api.sh /etc/github-api.sh
COPY git-writer.sh /etc/git-writer.sh
COPY memory-writer.sh /etc/memory-writer.sh
COPY review-gate.sh /etc/review-gate.sh
COPY review-gate-risks.txt /etc/review-gate-risks.txt
COPY review-gate-docs-prompt.txt /etc/review-gate-docs-prompt.txt
COPY run.sh /run.sh
RUN chmod +x /run.sh /etc/git-writer.sh /etc/memory-writer.sh /etc/github-api.sh /etc/review-gate.sh

CMD ["/run.sh"]
