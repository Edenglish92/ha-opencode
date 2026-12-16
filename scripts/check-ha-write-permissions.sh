#!/usr/bin/env bash
# Verifie qu aucun agent autre que ha-writer n autorise un outil d ecriture
# ha-mcp, que ha-writer se limite aux siens, et que run.sh declenche le refus.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

shopt -s nullglob
files=(opencode_vscode/config/*-agent.json)
if [ "${#files[@]}" -eq 0 ]; then
  echo "erreur: aucun *-agent.json trouve" >&2
  exit 1
fi

fail=0
read_re='^ha-mcp_(ha_get_|ha_config_get_|ha_config_list_|ha_list_|ha_search$|ha_eval_template$)'
writer_expected="ha-mcp_ha_call_service,ha-mcp_ha_config_get_dashboard,ha-mcp_ha_config_set_dashboard,ha-mcp_ha_get_entity,ha-mcp_ha_get_skill_guide,ha-mcp_ha_get_state"

for f in "${files[@]}"; do
  if jq -e '[.permissions[] | select(.effect == "allow" and .action == "*")] | length > 0' "$f" >/dev/null; then
    echo "erreur: $f autorise action=*" >&2
    fail=1
  fi
  case "$f" in
    *ha-writer-agent.json)
      jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$f" >/dev/null || {
        echo "erreur: $f n a pas son deny global en tete" >&2
        fail=1
      }
      writer_actual="$(jq -r '[.permissions[] | select(.effect == "allow") | .action] | sort | join(",")' "$f")" || {
        echo "erreur jq sur $f" >&2
        fail=1
        continue
      }
      if [ "$writer_actual" != "$writer_expected" ]; then
        echo "erreur: $f autorise un ensemble inattendu: $writer_actual" >&2
        fail=1
      fi
      if jq -e '[.permissions[] | select(.effect == "ask")] | length > 0' "$f" >/dev/null; then
        echo "erreur: $f contient une regle ask" >&2
        fail=1
      fi
      continue
      ;;
  esac
  result="$(jq -r --arg re "$read_re" '[.permissions[] | select(.effect == "allow" and (.action | startswith("ha-mcp_")) and ((.action | test($re)) | not))] | length > 0' "$f")" || {
    echo "erreur jq sur $f" >&2
    fail=1
    continue
  }
  if [ "$result" = "true" ]; then
    echo "erreur: $f autorise un outil ha-mcp hors lecture" >&2
    fail=1
  fi
  if jq -e --arg re "$read_re" '[.permissions[] | select(.effect == "ask" and (.action | startswith("ha-mcp_")) and ((.action | test($re)) | not))] | length > 0' "$f" >/dev/null; then
    echo "erreur: $f contient un ask sur une ecriture ha-mcp" >&2
    fail=1
  fi
done

# Le declencheur doit etre present et effectivement branche dans la condition ;
# l emission est testee par scripts/test-ha-write-permissions.sh.
# shellcheck disable=SC2016  # motif grep litteral, pas une variable shell
grep -Eq '^[[:space:]]*\|\| \[ "\$HA_WRITE_RULES" = "true" \][[:space:]]*\\?$' opencode_vscode/run.sh || {
  echo "erreur: la condition HA_WRITE_RULES n appelle pas le bloc" >&2
  fail=1
}
grep -Eq '^[[:space:]]*HA_WRITE_RULES=true[[:space:]]*$' opencode_vscode/run.sh || {
  echo "erreur: HA_WRITE_RULES n est pas affecte a true" >&2
  fail=1
}

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "HA write tools: refus global present, ha-writer seul autorise"
