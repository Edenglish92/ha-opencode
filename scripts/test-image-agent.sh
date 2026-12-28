#!/usr/bin/env bash
# Test hermetique de l'agent image (ADR-0081) et de son integration :
# JSON de l'agent (mode, budget, modele, permissions minimales, prompt),
# options des trois profils, variables/fusion/gate/ask_shell de run.sh,
# COPY Dockerfile, routage de l'orchestrator, et marqueurs du mode principal
# du wrapper atelier-image (le comportement dynamique du wrapper et du quota
# est couvert par scripts/test-atelier-image.sh). Aucun reseau, aucun /data.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

agent=opencode_vscode/config/image-agent.json
orch=opencode_vscode/config/orchestrator-agent.json
wrapper=opencode_vscode/atelier-image.sh
mjs=opencode_vscode/atelier-image.mjs
[ -f "$agent" ] || { echo "agent image introuvable : $agent" >&2; exit 1; }
[ -f "$orch" ] || { echo "orchestrator introuvable : $orch" >&2; exit 1; }
jq -e . "$agent" >/dev/null || { echo "image-agent.json: JSON invalide" >&2; exit 1; }
jq -e . "$orch" >/dev/null || { echo "orchestrator-agent.json: JSON invalide" >&2; exit 1; }

fail=0
err() {
  echo "erreur: $*" >&2
  fail=1
}

jq -e '.mode == "subagent"' "$agent" >/dev/null || err "agent: mode subagent attendu"
jq -e '.steps == 10' "$agent" >/dev/null || err "agent: steps 10 attendu"
jq -e '.model == "opencode-go/deepseek-v4.1-flash#low"' "$agent" >/dev/null \
  || err "agent: modele identique a playwright attendu"
jq -e '((has("variant") or has("request")) | not)' "$agent" >/dev/null \
  || err "agent: variant/request concurrent present"
jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$agent" >/dev/null \
  || err "agent: deny global absent en tete"
jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow")] | length == 1' "$agent" >/dev/null \
  || err "agent: un seul shell allow attendu"
jq -e 'any(.permissions[]; .action == "shell" and .effect == "allow" and .resource == "/etc/atelier-image.sh")' "$agent" >/dev/null \
  || err "agent: allow shell litteral /etc/atelier-image.sh absent"
jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow" and (.resource | contains("*")))] | length == 0' "$agent" >/dev/null \
  || err "agent: wildcard dans le shell allow"
jq -e '[.permissions[] | select(.action == "external_directory" or .action == "subagent" or .action == "skill" or .action == "question" or (.action | startswith("ha-mcp_")) or (.action | startswith("web")))] | length == 0' "$agent" >/dev/null \
  || err "agent: permission externe/sous-agent/skill/MCP/web presente"
for act in read glob; do
  jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow") | .resource] == ["images/*", "/share/opencode/images/*"]' "$agent" >/dev/null \
    || err "agent: allow $act limite a images/ attendu"
done
jq -e '[.permissions[] | select(.action == "edit" and .effect == "allow") | .resource] == ["images/*", "/share/opencode/images/*"]' "$agent" >/dev/null \
  || err "agent: allow edit limite a images/ attendu"
for pat in 'images/.atelier-image-request.json' 'description seule' '/etc/atelier-image.sh' 'preview' 'secret' 'images/' '"quality":"best"' 'Muse Image 2' 'meilleure qualité' ; do
  jq -e --arg p "$pat" '.system | contains($p)' "$agent" >/dev/null \
    || err "agent: consigne absente du prompt : $pat"
done

grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
  || err "config.yaml: image_agent_enabled n'est pas true"
grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_ro/config.yaml \
  || err "config.yaml ro: image_agent_enabled n'est pas false"
grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_famille/config.yaml \
  || err "config.yaml famille: image_agent_enabled n'est pas false"
grep -Eq '^[[:space:]]*atelier_image_token:[[:space:]]*""[[:space:]]*$' opencode_vscode/config.yaml \
  || err "config.yaml: option atelier_image_token absente"
grep -Eq '^[[:space:]]*atelier_image_account_id:[[:space:]]*""[[:space:]]*$' opencode_vscode/config.yaml \
  || err "config.yaml: option atelier_image_account_id absente"
grep -Eq '^[[:space:]]*atelier_image_token:[[:space:]]*password[[:space:]]*$' opencode_vscode/config.yaml \
  || err "config.yaml: schema atelier_image_token password absent"
grep -Eq '^[[:space:]]*atelier_image_account_id:[[:space:]]*str[[:space:]]*$' opencode_vscode/config.yaml \
  || err "config.yaml: schema atelier_image_account_id str absent"
if grep -Eq 'atelier_image_token|atelier_image_account_id' opencode_vscode_ro/config.yaml; then
  err "config.yaml ro: options token/account image presentes"
fi

grep -Fq 'IMAGE_AGENT=' opencode_vscode/run.sh || err "run.sh: IMAGE_AGENT absent"
grep -Fq 'if .image_agent_enabled == true then "true" else "false" end' opencode_vscode/run.sh \
  || err "run.sh: defaut image_agent_enabled false attendu"
# shellcheck disable=SC2016
grep -Fq -- '--argjson image "$IMAGE_AGENT"' opencode_vscode/run.sh || err "run.sh: argjson image absent"
grep -Fq -- '--slurpfile imagefile /etc/image-agent.json' opencode_vscode/run.sh || err "run.sh: slurpfile image absent"
grep -Fq '.agents.image' opencode_vscode/run.sh || err "run.sh: fusion image absente"
# shellcheck disable=SC2016
grep -Fq 'or (.resource == "image" and $image)' opencode_vscode/run.sh || err "run.sh: gate_subagents image absent"
# shellcheck disable=SC2016
grep -Fq '.agents.image |= with_ask_shell(.)' opencode_vscode/run.sh || err "run.sh: with_ask_shell image absent"
grep -Fq 'COPY config/image-agent.json /etc/image-agent.json' opencode_vscode/Dockerfile \
  || err "Dockerfile: COPY image-agent.json absent"
jq -e 'any(.permissions[]; .action == "subagent" and .resource == "image" and .effect == "allow")' "$orch" >/dev/null \
  || err "orchestrator: allow subagent image absent"
jq -e '.system | contains("`image`") and contains("Workers AI") and contains("Muse Image 2") and contains("quality:\"best\"")' "$orch" >/dev/null \
  || err "orchestrator: routage image absent"

grep -Fq 'MAIN_ROOT=/share/opencode' "$wrapper" || err "wrapper: MAIN_ROOT absent"
# shellcheck disable=SC2016  # motif litteral avec variables shell citees
grep -Fq 'images_dir="$main_root_real/images"' "$wrapper" || err "wrapper: dossier images absent"
# shellcheck disable=SC2016  # motif litteral avec variables shell citees
grep -Fq 'mkdir -m 0755 -- "$images_dir"' "$wrapper" || err "wrapper: creation mode 755 absente"
grep -Fq 'lien symbolique' "$wrapper" || err "wrapper: refus du lien symbolique absent"
grep -Fq 'MAIN_DAILY_GLOBAL_LIMIT = 20' "$mjs" || err "node: plafond global 20 absent"
grep -Fq 'globalLimitForOutDir' "$mjs" || err "node: selection du plafond par mode absente"
grep -Fq "MAIN_IMAGES_DIR = '/share/opencode/images'" "$mjs" || err "node: dossier images principal absent"

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "image agent: JSON, permissions minimales, prompt, options, run.sh, Dockerfile, orchestrator et marqueurs wrapper verifies"
