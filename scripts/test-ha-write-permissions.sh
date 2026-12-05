#!/usr/bin/env bash
# Test de sortie du programme jq : extrait le programme de run.sh, l execute
# sur des fixtures et verifie le refus, les policies, l idempotence et les
# overrides utilisateur. L application par le runtime OpenCode n est pas testee.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

prog="$(mktemp)"; empty="$(mktemp)"; user="$(mktemp)"; out="$(mktemp)"
idem="$(mktemp)"; nodeny="$(mktemp)"; uout="$(mktemp)"
old="$(mktemp)"; oldout="$(mktemp)"
ask="$(mktemp)"; askout="$(mktemp)"
star="$(mktemp)"; starout="$(mktemp)"
glob="$(mktemp)"; globout="$(mktemp)"
trap 'rm -f "$prog" "$empty" "$user" "$out" "$idem" "$nodeny" "$uout" "$old" "$oldout" "$ask" "$askout" "$star" "$starout" "$glob" "$globout"' EXIT

sed -n '/# BEGIN JQ PROGRAM/,/# END JQ PROGRAM/p' opencode_vscode/run.sh | sed '1d;$d' > "$prog"
grep -q 'def items' "$prog" || { echo "erreur: programme jq non extrait" >&2; exit 1; }

run_prog() {
  local input="$1" output="$2" deny="${3:-true}"
  jq -f "$prog" \
    --arg agent "" --arg model "" \
    --argjson deny_secrets "$deny" --argjson ask_config false --argjson ask_shell false \
    --argjson extra_paths '[]' --argjson previous_paths '[]' \
    --argjson assist true --argjson retrieval true --argjson reviewer true \
    --argjson orchestrator true --argjson coder true --argjson ha_writer true \
    --slurpfile assistfile opencode_vscode/config/assist-agent.json \
    --slurpfile retrievalfile opencode_vscode/config/retrieval-agent.json \
    --slurpfile reviewerfile opencode_vscode/config/reviewer-agent.json \
    --slurpfile orchestratorfile opencode_vscode/config/orchestrator-agent.json \
    --slurpfile coderfile opencode_vscode/config/coder-agent.json \
    --slurpfile ha_writerfile opencode_vscode/config/ha-writer-agent.json \
    "$input" > "$output"
}

expected="ha-mcp_ha_set_integration:*,ha-mcp_ha_reload_core:*,ha-mcp_ha_config_set_automation:*,ha-mcp_ha_config_set_script:*,ha-mcp_ha_config_set_scene:*,ha-mcp_ha_config_set_helper:*,ha-mcp_ha_config_set_dashboard:*,ha-mcp_ha_config_remove_automation:*,ha-mcp_ha_config_remove_script:*,ha-mcp_ha_config_remove_scene:*,ha-mcp_ha_config_remove_helper:*,ha-mcp_ha_config_remove_dashboard:*,ha-mcp_ha_remove_entity:*,ha-mcp_ha_remove_helpers_integrations:*,ha-mcp_ha_set_entity:*,ha-mcp_ha_manage_updates:*,ha-mcp_ha_manage_backup:*,ha-mcp_ha_manage_radio:*,ha-mcp_ha_manage_logs:*,ha-mcp_ha_manage_energy_prefs:*,ha-mcp_ha_manage_theme:*,ha-mcp_ha_manage_security_policy:*,ha-mcp_ha_dev_manage_settings:*,ha-mcp_ha_dev_manage_server:*,ha-mcp_ha_report_issue:*"

printf '{}\n' > "$empty"
run_prog "$empty" "$out" true

values="$(jq --arg exp "$expected" '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
($exp | split(",")) as $want
| {
  plan_call: resolve(.permissions; "ha-mcp_ha_call_service"),
  plan_set: resolve(.permissions; "ha-mcp_ha_set_integration"),
  plan_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  plan_security: resolve(.permissions; "ha-mcp_ha_manage_security_policy"),
  # writer_emitted : ordre emis par le programme ; le runtime OpenCode n est pas
  # execute en CI.
  writer_emitted: resolve(.permissions + .agents["ha-writer"].permissions; "ha-mcp_ha_call_service"),
  wildcard_deny: ([.permissions[] | select(.action == "ha-mcp_*" and .resource == "*" and .effect == "deny")] | length),
  policy_deny: ([.policies[] | select(.action == "tool.use" and (.resource | startswith("ha-mcp_")) and .effect == "deny")] | length),
  policy_call: ([.policies[] | select(.action == "tool.use" and (.resource | test("^ha-mcp_ha_call_service(:|$)")))] | length),
  missing: ([ $want[] as $r | select(([.policies[] | select(.action == "tool.use" and .resource == $r and .effect == "deny")] | length) == 0) | $r ] | join(","))
}' "$out")"
echo "sortie {}: $values"

run_prog "$out" "$idem" true
idem_ok=1
if diff -u <(jq -S . "$out") <(jq -S . "$idem") >/dev/null; then
  echo "idempotence: ok"
else
  echo "erreur: la sortie du programme n est pas idempotente" >&2
  idem_ok=0
fi

run_prog "$empty" "$nodeny" false
nodeny_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  plan_call: resolve(.permissions; "ha-mcp_ha_call_service"),
  plan_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  policy_deny: ([.policies[] | select(.action == "tool.use" and (.resource | startswith("ha-mcp_")) and .effect == "deny")] | length)
}' "$nodeny")"
echo "sortie deny_secrets=false: $nodeny_values"

printf '%s\n' '{"permissions":[{"action":"ha-mcp_ha_get_state","resource":"*","effect":"deny"},{"action":"ha-mcp_ha_call_service","resource":"*","effect":"allow"}]}' > "$user"
run_prog "$user" "$uout" true

user_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  user_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  user_call: resolve(.permissions; "ha-mcp_ha_call_service"),
  writer_emitted: resolve(.permissions + .agents["ha-writer"].permissions; "ha-mcp_ha_call_service"),
  user_deny_present: ([.permissions[] | select(.action == "ha-mcp_ha_get_state" and .resource == "*" and .effect == "deny")] | length),
  user_allow_present: ([.permissions[] | select(.action == "ha-mcp_ha_call_service" and .resource == "*" and .effect == "allow")] | length)
}' "$uout")"
echo "sortie utilisateur: $user_values"

# Ancien format sans :* : doit etre purge et remplace par la forme :*.
printf '%s\n' '{"policies":[{"action":"tool.use","resource":"ha-mcp_ha_set_integration","effect":"deny"}]}' > "$old"
run_prog "$old" "$oldout" true

old_values="$(jq '{
  bare_present: ([.policies[] | select(.action == "tool.use" and .resource == "ha-mcp_ha_set_integration")] | length),
  full_present: ([.policies[] | select(.action == "tool.use" and .resource == "ha-mcp_ha_set_integration:*" and .effect == "deny")] | length),
  policy_deny: ([.policies[] | select(.action == "tool.use" and (.resource | startswith("ha-mcp_")) and .effect == "deny")] | length)
}' "$oldout")"
echo "sortie ancien format: $old_values"

# Un ask utilisateur sur une lecture HA passe apres les read allows et gagne ;
# un ask sur ha_call_service est ecrase par ha_write_deny.
printf '%s\n' '{"permissions":[{"action":"ha-mcp_ha_get_state","resource":"*","effect":"ask"},{"action":"ha-mcp_ha_call_service","resource":"*","effect":"ask"}]}' > "$ask"
run_prog "$ask" "$askout" true

ask_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  user_ask_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  user_ask_call: resolve(.permissions; "ha-mcp_ha_call_service"),
  ask_get_present: ([.permissions[] | select(.action == "ha-mcp_ha_get_state" and .resource == "*" and .effect == "ask")] | length),
  ask_call_present: ([.permissions[] | select(.action == "ha-mcp_ha_call_service" and .resource == "*" and .effect == "ask")] | length)
}' "$askout")"
echo "sortie ask utilisateur: $ask_values"

# Le * ask perd sur les lectures HA (ha_read_allows emis apres) et sur les
# ecritures (ha_write_deny) ; il ne conserve d effet que sur les outils non-HA.
printf '%s\n' '{"permissions":[{"action":"*","resource":"*","effect":"ask"}]}' > "$star"
run_prog "$star" "$starout" true

star_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  star_ask_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  star_ask_call: resolve(.permissions; "ha-mcp_ha_call_service"),
  star_ask_present: ([.permissions[] | select(.action == "*" and .resource == "*" and .effect == "ask")] | length)
}' "$starout")"
echo "sortie * ask: $star_values"

# Un deny glob utilisateur (ha-mcp_ha_*) passe apres les read allows et doit
# refuser les lectures.
printf '%s\n' '{"permissions":[{"action":"ha-mcp_ha_*","resource":"*","effect":"deny"}]}' > "$glob"
run_prog "$glob" "$globout" true

glob_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  glob_deny_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  glob_deny_present: ([.permissions[] | select(.action == "ha-mcp_ha_*" and .resource == "*" and .effect == "deny")] | length)
}' "$globout")"
echo "sortie glob deny: $glob_values"

plan_call="$(jq -r '.plan_call' <<<"$values")"
plan_set="$(jq -r '.plan_set' <<<"$values")"
plan_get="$(jq -r '.plan_get' <<<"$values")"
plan_security="$(jq -r '.plan_security' <<<"$values")"
writer_emitted="$(jq -r '.writer_emitted' <<<"$values")"
wildcard_deny="$(jq -r '.wildcard_deny' <<<"$values")"
policy_deny="$(jq -r '.policy_deny' <<<"$values")"
policy_call="$(jq -r '.policy_call' <<<"$values")"
missing="$(jq -r '.missing' <<<"$values")"

nodeny_plan_call="$(jq -r '.plan_call' <<<"$nodeny_values")"
nodeny_plan_get="$(jq -r '.plan_get' <<<"$nodeny_values")"
nodeny_policy_deny="$(jq -r '.policy_deny' <<<"$nodeny_values")"

user_get="$(jq -r '.user_get' <<<"$user_values")"
user_call="$(jq -r '.user_call' <<<"$user_values")"
user_writer_emitted="$(jq -r '.writer_emitted' <<<"$user_values")"
user_deny_present="$(jq -r '.user_deny_present' <<<"$user_values")"
user_allow_present="$(jq -r '.user_allow_present' <<<"$user_values")"

bare_present="$(jq -r '.bare_present' <<<"$old_values")"
full_present="$(jq -r '.full_present' <<<"$old_values")"
old_policy_deny="$(jq -r '.policy_deny' <<<"$old_values")"

user_ask_get="$(jq -r '.user_ask_get' <<<"$ask_values")"
user_ask_call="$(jq -r '.user_ask_call' <<<"$ask_values")"
ask_get_present="$(jq -r '.ask_get_present' <<<"$ask_values")"
ask_call_present="$(jq -r '.ask_call_present' <<<"$ask_values")"

star_ask_get="$(jq -r '.star_ask_get' <<<"$star_values")"
star_ask_call="$(jq -r '.star_ask_call' <<<"$star_values")"
star_ask_present="$(jq -r '.star_ask_present' <<<"$star_values")"

glob_deny_get="$(jq -r '.glob_deny_get' <<<"$glob_values")"
glob_deny_present="$(jq -r '.glob_deny_present' <<<"$glob_values")"

fail=0
[ "$plan_call" = "deny" ] || { echo "erreur: plan_call=$plan_call (attendu deny)" >&2; fail=1; }
[ "$plan_set" = "deny" ] || { echo "erreur: plan_set=$plan_set (attendu deny)" >&2; fail=1; }
[ "$plan_get" = "allow" ] || { echo "erreur: plan_get=$plan_get (attendu allow)" >&2; fail=1; }
[ "$plan_security" = "deny" ] || { echo "erreur: plan_security=$plan_security (attendu deny)" >&2; fail=1; }
[ "$writer_emitted" = "allow" ] || { echo "erreur: writer_emitted=$writer_emitted (attendu allow)" >&2; fail=1; }
[ "$wildcard_deny" = "1" ] || { echo "erreur: wildcard_deny=$wildcard_deny (attendu 1)" >&2; fail=1; }
[ "$policy_deny" = "25" ] 2>/dev/null || { echo "erreur: policy_deny=$policy_deny (attendu 25)" >&2; fail=1; }
[ "$policy_call" = "0" ] || { echo "erreur: policy_call=$policy_call (attendu 0)" >&2; fail=1; }
[ -z "$missing" ] || { echo "erreur: policies manquantes: $missing" >&2; fail=1; }
[ "$idem_ok" = "1" ] || fail=1

[ "$nodeny_plan_call" = "deny" ] || { echo "erreur: deny_secrets=false plan_call=$nodeny_plan_call (attendu deny)" >&2; fail=1; }
[ "$nodeny_plan_get" = "allow" ] || { echo "erreur: deny_secrets=false plan_get=$nodeny_plan_get (attendu allow)" >&2; fail=1; }
[ "$nodeny_policy_deny" = "25" ] 2>/dev/null || { echo "erreur: deny_secrets=false policy_deny=$nodeny_policy_deny (attendu 25)" >&2; fail=1; }

[ "$user_get" = "deny" ] || { echo "erreur: user_get=$user_get (attendu deny)" >&2; fail=1; }
[ "$user_call" = "deny" ] || { echo "erreur: user_call=$user_call (attendu deny)" >&2; fail=1; }
[ "$user_writer_emitted" = "allow" ] || { echo "erreur: user_writer_emitted=$user_writer_emitted (attendu allow)" >&2; fail=1; }
[ "$user_deny_present" = "1" ] || { echo "erreur: deny utilisateur absent" >&2; fail=1; }
[ "$user_allow_present" = "1" ] || { echo "erreur: allow utilisateur absent" >&2; fail=1; }

[ "$bare_present" = "0" ] || { echo "erreur: ancien format non purge" >&2; fail=1; }
[ "$full_present" = "1" ] || { echo "erreur: forme :* absente apres purge" >&2; fail=1; }
[ "$old_policy_deny" = "25" ] 2>/dev/null || { echo "erreur: ancien format policy_deny=$old_policy_deny (attendu 25)" >&2; fail=1; }

[ "$user_ask_get" = "ask" ] || { echo "erreur: user_ask_get=$user_ask_get (attendu ask)" >&2; fail=1; }
[ "$user_ask_call" = "deny" ] || { echo "erreur: user_ask_call=$user_ask_call (attendu deny)" >&2; fail=1; }
[ "$ask_get_present" = "1" ] || { echo "erreur: ask utilisateur get_state absent" >&2; fail=1; }
[ "$ask_call_present" = "1" ] || { echo "erreur: ask utilisateur call_service absent" >&2; fail=1; }

[ "$star_ask_get" = "allow" ] || { echo "erreur: star_ask_get=$star_ask_get (attendu allow)" >&2; fail=1; }
[ "$star_ask_call" = "deny" ] || { echo "erreur: star_ask_call=$star_ask_call (attendu deny)" >&2; fail=1; }
[ "$star_ask_present" = "1" ] || { echo "erreur: regle * ask absente" >&2; fail=1; }

[ "$glob_deny_get" = "deny" ] || { echo "erreur: glob_deny_get=$glob_deny_get (attendu deny)" >&2; fail=1; }
[ "$glob_deny_present" = "1" ] || { echo "erreur: deny glob absent" >&2; fail=1; }

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "HA write tools: emission OK"
