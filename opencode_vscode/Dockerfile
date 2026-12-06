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
    && rm -rf /var/lib/apt/lists/*

COPY config/assist-agent.json /etc/assist-agent.json
COPY config/retrieval-agent.json /etc/retrieval-agent.json
COPY config/reviewer-agent.json /etc/reviewer-agent.json
COPY config/orchestrator-agent.json /etc/orchestrator-agent.json
COPY config/coder-agent.json /etc/coder-agent.json
COPY config/ha-writer-agent.json /etc/ha-writer-agent.json
COPY config/git-writer-agent.json /etc/git-writer-agent.json
COPY config/github-writer-agent.json /etc/github-writer-agent.json
COPY config/docs-checker-agent.json /etc/docs-checker-agent.json
COPY github-api.sh /etc/github-api.sh
COPY git-writer.sh /etc/git-writer.sh
COPY review-gate.sh /etc/review-gate.sh
COPY review-gate-risks.txt /etc/review-gate-risks.txt
COPY run.sh /run.sh
RUN chmod +x /run.sh /etc/git-writer.sh /etc/github-api.sh /etc/review-gate.sh

CMD ["/run.sh"]
