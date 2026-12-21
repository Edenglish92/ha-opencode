#!/usr/bin/env bash
# Test de sortie du programme jq : extrait le programme de run.sh, l execute
# sur des fixtures et verifie le refus, les policies, l idempotence et les
# overrides utilisateur. L application par le runtime OpenCode n est pas testee.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

prog="$(mktemp)"; empty="$(mktemp)"; user="$(mktemp)"; out="$(mktemp)"
idem="$(mktemp)"; nodeny="$(mktemp)"; uout="$(mktemp)"
old="$(mktemp)"; oldout="$(mktemp)"
retired="$(mktemp)"; retiredout="$(mktemp)"
bare="$(mktemp)"; bareout="$(mktemp)"
ask="$(mktemp)"; askout="$(mktemp)"
star="$(mktemp)"; starout="$(mktemp)"
stard="$(mktemp)"; stardout="$(mktemp)"
globask="$(mktemp)"; globaskout="$(mktemp)"
readask="$(mktemp)"; readaskout="$(mktemp)"
glob="$(mktemp)"; globout="$(mktemp)"
nonha="$(mktemp)"; nonhaout="$(mktemp)"
keep="$(mktemp)"; keepout="$(mktemp)"
noact="$(mktemp)"; noactout="$(mktemp)"
nores="$(mktemp)"; noresout="$(mktemp)"
paskon="$(mktemp)"; paskoff="$(mktemp)"
pdn_on="$(mktemp)"; pdn_off="$(mktemp)"
bro_in="$(mktemp)"; bro_on="$(mktemp)"; bro_off="$(mktemp)"
famout="$(mktemp)"; famout2="$(mktemp)"
trap 'rm -f "$prog" "$empty" "$user" "$out" "$idem" "$nodeny" "$uout" "$old" "$oldout" "$retired" "$retiredout" "$bare" "$bareout" "$ask" "$askout" "$star" "$starout" "$glob" "$globout" "$nonha" "$nonhaout" "$keep" "$keepout" "$noact" "$noactout" "$nores" "$noresout" "$stard" "$stardout" "$globask" "$globaskout" "$readask" "$readaskout" "$paskon" "$paskoff" "$pdn_on" "$pdn_off" "$bro_in" "$bro_on" "$bro_off" "$famout" "$famout2"' EXIT

sed -n '/# BEGIN JQ PROGRAM/,/# END JQ PROGRAM/p' opencode_vscode/run.sh | sed '1d;$d' > "$prog"
grep -q 'def items' "$prog" || { echo "erreur: programme jq non extrait" >&2; exit 1; }

run_prog() {
  local input="$1" output="$2" deny="${3:-true}" ask_s="${4:-false}" ask_c="${5:-false}"
  local mw="${6:-true}"
  local bro="${7:-false}"
  local pw="${8:-true}"
  local atelier="${9:-false}"
  local family_mode="${10:-false}"
  local img="${11:-false}"
  jq -f "$prog" \
    --arg agent "" --arg model "" \
    --argjson deny_secrets "$deny" --argjson ask_config "$ask_c" --argjson ask_shell "$ask_s" \
    --argjson extra_paths '[]' --argjson previous_paths '[]' \
    --argjson assist true --argjson retrieval true --argjson reviewer true \
    --argjson orchestrator true --argjson coder true --argjson ha_writer true \
    --argjson git_writer true --argjson github_writer true \
    --argjson memory_writer "$mw" \
    --argjson docs_checker true \
    --argjson playwright "$pw" \
    --argjson image "$img" \
    --argjson atelier "$atelier" \
    --argjson family_mode "$family_mode" \
    --argjson builtin_read_only "$bro" \
    --slurpfile assistfile opencode_vscode/config/assist-agent.json \
    --slurpfile retrievalfile opencode_vscode/config/retrieval-agent.json \
    --slurpfile reviewerfile opencode_vscode/config/reviewer-agent.json \
    --slurpfile orchestratorfile opencode_vscode/config/orchestrator-agent.json \
    --slurpfile coderfile opencode_vscode/config/coder-agent.json \
    --slurpfile ha_writerfile opencode_vscode/config/ha-writer-agent.json \
    --slurpfile git_writerfile opencode_vscode/config/git-writer-agent.json \
    --slurpfile github_writerfile opencode_vscode/config/github-writer-agent.json \
    --slurpfile memory_writerfile opencode_vscode/config/memory-writer-agent.json \
    --slurpfile docs_checkerfile opencode_vscode/config/docs-checker-agent.json \
    --slurpfile playwrightfile opencode_vscode/config/playwright-agent.json \
    --slurpfile imagefile opencode_vscode/config/image-agent.json \
    --slurpfile atelierfile opencode_vscode/config/atelier-agent.json \
    "$input" > "$output"
}

expected="ha-mcp_ha_set_integration:*,ha-mcp_ha_reload_core:*,ha-mcp_ha_config_set_automation:*,ha-mcp_ha_config_set_script:*,ha-mcp_ha_config_set_scene:*,ha-mcp_ha_config_set_helper:*,ha-mcp_ha_config_delete_dashboard:*,ha-mcp_ha_config_set_dashboard_resource:*,ha-mcp_ha_config_delete_dashboard_resource:*,ha-mcp_ha_config_remove_automation:*,ha-mcp_ha_config_remove_script:*,ha-mcp_ha_config_remove_scene:*,ha-mcp_ha_config_remove_helper:*,ha-mcp_ha_config_remove_dashboard:*,ha-mcp_ha_remove_entity:*,ha-mcp_ha_remove_helpers_integrations:*,ha-mcp_ha_set_entity:*,ha-mcp_ha_manage_updates:*,ha-mcp_ha_manage_backup:*,ha-mcp_ha_manage_radio:*,ha-mcp_ha_manage_logs:*,ha-mcp_ha_manage_energy_prefs:*,ha-mcp_ha_manage_theme:*,ha-mcp_ha_manage_security_policy:*,ha-mcp_ha_dev_manage_settings:*,ha-mcp_ha_dev_manage_server:*,ha-mcp_ha_report_issue:*"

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
  username: .username,
  plan_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  plan_security: resolve(.permissions; "ha-mcp_ha_manage_security_policy"),
  plan_set_dashboard: resolve(.permissions; "ha-mcp_ha_config_set_dashboard"),
  orchestrator_screenshot: resolve(.permissions + .agents["orchestrator"].permissions; "ha-mcp_ha_get_dashboard_screenshot"),
  orchestrator_set_dashboard: resolve(.permissions + .agents["orchestrator"].permissions; "ha-mcp_ha_config_set_dashboard"),
  orchestrator_call_service: resolve(.permissions + .agents["orchestrator"].permissions; "ha-mcp_ha_call_service"),
  other_agent_screenshot: ([ .agents | to_entries[] | select(.key != "orchestrator") | (.value.permissions // [])[] | select(.action == "ha-mcp_ha_get_dashboard_screenshot" and .effect == "allow") ] | length),
  # writer_emitted : ordre emis par le programme ; le runtime OpenCode n est pas
  # execute en CI.
  writer_emitted: resolve(.permissions + .agents["ha-writer"].permissions; "ha-mcp_ha_call_service"),
  writer_set_dashboard: resolve(.permissions + .agents["ha-writer"].permissions; "ha-mcp_ha_config_set_dashboard"),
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

# Policy retiree en 0.11.24 (le deny ha_config_set_dashboard:* emis par les
# versions <= 0.11.23) : purgee d un opencode.json existant, non re-emise, et
# les autres policies emises restent intactes. Une policy utilisateur arbitraire
# presente a cote est conservee.
printf '%s\n' '{"policies":[{"action":"tool.use","resource":"ha-mcp_ha_config_set_dashboard:*","effect":"deny"},{"action":"tool.use","resource":"read:/some/user/path","effect":"deny"}]}' > "$retired"
run_prog "$retired" "$retiredout" true

retired_values="$(jq --arg exp "$expected" '
($exp | split(",")) as $want
| {
  retired_present: ([.policies[] | select(.action == "tool.use" and ((.resource | sub(":\\*$"; "")) == "ha-mcp_ha_config_set_dashboard"))] | length),
  user_policy_present: ([.policies[] | select(.action == "tool.use" and .resource == "read:/some/user/path" and .effect == "deny")] | length),
  policy_deny: ([.policies[] | select(.action == "tool.use" and (.resource | startswith("ha-mcp_")) and .effect == "deny")] | length),
  missing: ([ $want[] as $r | select(([.policies[] | select(.action == "tool.use" and .resource == $r and .effect == "deny")] | length) == 0) | $r ] | join(","))
}' "$retiredout")"
echo "sortie policy retiree: $retired_values"

# Forme nue de la meme policy retiree : purgee aussi, comme la forme :*.
printf '%s\n' '{"policies":[{"action":"tool.use","resource":"ha-mcp_ha_config_set_dashboard","effect":"deny"}]}' > "$bare"
run_prog "$bare" "$bareout" true

bare_values="$(jq --arg exp "$expected" '
($exp | split(",")) as $want
| {
  bare_retired_present: ([.policies[] | select(.action == "tool.use" and ((.resource | sub(":\\*$"; "")) == "ha-mcp_ha_config_set_dashboard"))] | length),
  policy_deny: ([.policies[] | select(.action == "tool.use" and (.resource | startswith("ha-mcp_")) and .effect == "deny")] | length),
  missing: ([ $want[] as $r | select(([.policies[] | select(.action == "tool.use" and .resource == $r and .effect == "deny")] | length) == 0) | $r ] | join(","))
}' "$bareout")"
echo "sortie policy retiree nue: $bare_values"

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

# Un * ask devient allow sur les lectures HA (read allows apres) et deny sur
# les ecritures (ha_write_deny) ; un * deny est ecrase sur les lectures HA.
# Bloquer HA = ha-mcp_ha_* deny ; conditionner = motif de lecture explicite
# (ha-mcp_ha_get_* etc.) ; un ha-mcp_ha_* ask large est ecrase.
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

# Un * deny est ecrase sur les lectures HA par les read allows.
printf '%s\n' '{"permissions":[{"action":"*","resource":"*","effect":"deny"}]}' > "$stard"
run_prog "$stard" "$stardout" true

stard_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  star_deny_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  star_deny_present: ([.permissions[] | select(.action == "*" and .resource == "*" and .effect == "deny")] | length)
}' "$stardout")"
echo "sortie * deny: $stard_values"

# Un ha-mcp_ha_* ask large est ecrase par les read allows : pas un gate.
printf '%s\n' '{"permissions":[{"action":"ha-mcp_ha_*","resource":"*","effect":"ask"}]}' > "$globask"
run_prog "$globask" "$globaskout" true

globask_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  glob_ask_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  glob_ask_present: ([.permissions[] | select(.action == "ha-mcp_ha_*" and .resource == "*" and .effect == "ask")] | length)
}' "$globaskout")"
echo "sortie ha-mcp_ha_* ask: $globask_values"

# Un motif de lecture explicite est deplace apres les read allows et gate.
printf '%s\n' '{"permissions":[{"action":"ha-mcp_ha_get_*","resource":"*","effect":"ask"}]}' > "$readask"
run_prog "$readask" "$readaskout" true

readask_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve($rules; $a): [ $rules[] | select(.action | m(.; $a)) | .effect ] | last;
{
  read_ask_get: resolve(.permissions; "ha-mcp_ha_get_state"),
  read_ask_present: ([.permissions[] | select(.action == "ha-mcp_ha_get_*" and .resource == "*" and .effect == "ask")] | length)
}' "$readaskout")"
echo "sortie ha-mcp_ha_get_* ask: $readask_values"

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

# Un deny non-HA ne doit pas etre deplace apres un allow identique.
printf '%s\n' '{"permissions":[{"action":"read","resource":"/share/opencode/foo","effect":"deny"},{"action":"read","resource":"/share/opencode/foo","effect":"allow"}]}' > "$nonha"
run_prog "$nonha" "$nonhaout" true

nonha_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve2($rules; $a; $r): [ $rules[] | select((.action | m(.; $a)) and (.resource | m(.; $r))) | .effect ] | last;
{
  nonha_pair: resolve2(.permissions; "read"; "/share/opencode/foo"),
  nonha_present: ([.permissions[] | select(.action == "read" and .resource == "/share/opencode/foo")] | length)
}' "$nonhaout")"
echo "sortie non-HA pair: $nonha_values"

# Option off : les regles deja ecrites restent, y compris sur un chemin gouverne.
printf '%s\n' '{"permissions":[{"action":"read","resource":"/config/secrets.yaml","effect":"deny"},{"action":"read","resource":"/share/opencode/foo","effect":"deny"}]}' > "$keep"
run_prog "$keep" "$keepout" false

keep_values="$(jq '{
  keep_secrets: ([.permissions[] | select(.action == "read" and .resource == "/config/secrets.yaml" and .effect == "deny")] | length),
  keep_foo: ([.permissions[] | select(.action == "read" and .resource == "/share/opencode/foo" and .effect == "deny")] | length)
}' "$keepout")"
echo "sortie deny_secrets=false garde: $keep_values"

# Action absente/non textuelle : le programme ne doit pas planter.
printf '%s\n' '{"permissions":[{"resource":"*","effect":"deny"}]}' > "$noact"
run_prog "$noact" "$noactout" true

noact_values="$(jq '{
  noact_present: ([.permissions[] | select(.action == null and .effect == "deny")] | length)
}' "$noactout")"
echo "sortie action absente: $noact_values"

# Policy sans resource : ne doit pas planter, la policy est conservee.
printf '%s\n' '{"policies":[{"action":"tool.use","effect":"deny"}]}' > "$nores"
run_prog "$nores" "$noresout" true

nores_values="$(jq '{
  nores_present: ([.policies[] | select(.action == "tool.use" and .resource == null and .effect == "deny")] | length)
}' "$noresout")"
echo "sortie policy sans resource: $nores_values"

# Persistance : ask_shell/ask_config ecrits restent quand l option repasse a false.
run_prog "$empty" "$paskon" true true true
paskon_values="$(jq '{
  shell_ask: ([.permissions[] | select(.action == "shell" and .resource == "*" and .effect == "ask")] | length),
  edit_ask: ([.permissions[] | select(.action == "edit" and .resource == "/config/*" and .effect == "ask")] | length)
}' "$paskon")"
echo "sortie ask options on: $paskon_values"

run_prog "$paskon" "$paskoff" true false false
paskoff_values="$(jq '{
  shell_ask_kept: ([.permissions[] | select(.action == "shell" and .resource == "*" and .effect == "ask")] | length),
  edit_ask_kept: ([.permissions[] | select(.action == "edit" and .resource == "/config/*" and .effect == "ask")] | length)
}' "$paskoff")"
echo "sortie ask options off (persistance): $paskoff_values"

# Persistance : deny_secrets ecrit reste quand l option repasse a false.
run_prog "$empty" "$pdn_on" true false false
pdn_on_values="$(jq '{
  secrets_deny: ([.permissions[] | select(.action == "read" and .resource == "/config/secrets.yaml" and .effect == "deny")] | length)
}' "$pdn_on")"
echo "sortie deny_secrets on: $pdn_on_values"

run_prog "$pdn_on" "$pdn_off" false false false
pdn_off_values="$(jq '{
  secrets_deny_kept: ([.permissions[] | select(.action == "read" and .resource == "/config/secrets.yaml" and .effect == "deny")] | length)
}' "$pdn_off")"
echo "sortie deny_secrets off (persistance): $pdn_off_values"

# builtin_agents : build et general portent toujours une cle `disabled`
# explicite. read_only l ecrit a true, full a false (un `true` residuel d un
# demarrage precedent est donc efface). La fixture porte plan, explore, build et
# general, pour verifier que seuls les deux agents vises recoivent la cle.
printf '%s\n' '{"agents":{"plan":{"mode":"primary"},"explore":{"mode":"subagent"},"build":{"mode":"primary"},"general":{"mode":"subagent"}}}' > "$bro_in"
run_prog "$bro_in" "$bro_on" true false false true true
bro_on_values="$(jq '{
  build_disabled: (if ((.agents.build // {}) | has("disabled")) then .agents.build.disabled else "absent" end),
  general_disabled: (if ((.agents.general // {}) | has("disabled")) then .agents.general.disabled else "absent" end),
  plan_disabled: (if ((.agents.plan // {}) | has("disabled")) then 1 else 0 end),
  explore_disabled: (if ((.agents.explore // {}) | has("disabled")) then 1 else 0 end)
}' "$bro_on")"
echo "sortie builtin_agents=read_only: $bro_on_values"

run_prog "$bro_in" "$bro_off" true false false true false
bro_off_values="$(jq '{
  build_disabled: (if ((.agents.build // {}) | has("disabled")) then .agents.build.disabled else "absent" end),
  general_disabled: (if ((.agents.general // {}) | has("disabled")) then .agents.general.disabled else "absent" end),
  plan_disabled: (if ((.agents.plan // {}) | has("disabled")) then 1 else 0 end),
  explore_disabled: (if ((.agents.explore // {}) | has("disabled")) then 1 else 0 end)
}' "$bro_off")"
echo "sortie builtin_agents=full: $bro_off_values"

# Retour de read_only a full : la sortie de read_only (disabled: true) relue en
# full doit repasser les deux cles a false.
run_prog "$bro_on" "$bro_off" true false false true false
bro_res_values="$(jq '{
  build: (if ((.agents.build // {}) | has("disabled")) then .agents.build.disabled else "absent" end),
  general: (if ((.agents.general // {}) | has("disabled")) then .agents.general.disabled else "absent" end)
}' "$bro_off")"
echo "sortie retour read_only->full: $bro_res_values"

plan_call="$(jq -r '.plan_call' <<<"$values")"
plan_set="$(jq -r '.plan_set' <<<"$values")"
username="$(jq -r '.username' <<<"$values")"
plan_get="$(jq -r '.plan_get' <<<"$values")"
plan_security="$(jq -r '.plan_security' <<<"$values")"
plan_set_dashboard="$(jq -r '.plan_set_dashboard' <<<"$values")"
orchestrator_screenshot="$(jq -r '.orchestrator_screenshot' <<<"$values")"
orchestrator_set_dashboard="$(jq -r '.orchestrator_set_dashboard' <<<"$values")"
orchestrator_call_service="$(jq -r '.orchestrator_call_service' <<<"$values")"
other_agent_screenshot="$(jq -r '.other_agent_screenshot' <<<"$values")"
writer_emitted="$(jq -r '.writer_emitted' <<<"$values")"
writer_set_dashboard="$(jq -r '.writer_set_dashboard' <<<"$values")"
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
retired_present="$(jq -r '.retired_present' <<<"$retired_values")"
retired_user_policy="$(jq -r '.user_policy_present' <<<"$retired_values")"
retired_policy_deny="$(jq -r '.policy_deny' <<<"$retired_values")"
retired_missing="$(jq -r '.missing' <<<"$retired_values")"
bare_retired_present="$(jq -r '.bare_retired_present' <<<"$bare_values")"
bare_policy_deny="$(jq -r '.policy_deny' <<<"$bare_values")"
bare_missing="$(jq -r '.missing' <<<"$bare_values")"

user_ask_get="$(jq -r '.user_ask_get' <<<"$ask_values")"
user_ask_call="$(jq -r '.user_ask_call' <<<"$ask_values")"
ask_get_present="$(jq -r '.ask_get_present' <<<"$ask_values")"
ask_call_present="$(jq -r '.ask_call_present' <<<"$ask_values")"

star_ask_get="$(jq -r '.star_ask_get' <<<"$star_values")"
star_ask_call="$(jq -r '.star_ask_call' <<<"$star_values")"
star_ask_present="$(jq -r '.star_ask_present' <<<"$star_values")"

star_deny_get="$(jq -r '.star_deny_get' <<<"$stard_values")"
star_deny_present="$(jq -r '.star_deny_present' <<<"$stard_values")"

glob_ask_get="$(jq -r '.glob_ask_get' <<<"$globask_values")"
glob_ask_present="$(jq -r '.glob_ask_present' <<<"$globask_values")"

read_ask_get="$(jq -r '.read_ask_get' <<<"$readask_values")"
read_ask_present="$(jq -r '.read_ask_present' <<<"$readask_values")"

glob_deny_get="$(jq -r '.glob_deny_get' <<<"$glob_values")"
glob_deny_present="$(jq -r '.glob_deny_present' <<<"$glob_values")"

nonha_pair="$(jq -r '.nonha_pair' <<<"$nonha_values")"
nonha_present="$(jq -r '.nonha_present' <<<"$nonha_values")"

keep_secrets="$(jq -r '.keep_secrets' <<<"$keep_values")"
keep_foo="$(jq -r '.keep_foo' <<<"$keep_values")"

noact_present="$(jq -r '.noact_present' <<<"$noact_values")"

nores_present="$(jq -r '.nores_present' <<<"$nores_values")"

paskon_shell="$(jq -r '.shell_ask' <<<"$paskon_values")"
paskon_edit="$(jq -r '.edit_ask' <<<"$paskon_values")"
paskoff_shell="$(jq -r '.shell_ask_kept' <<<"$paskoff_values")"
paskoff_edit="$(jq -r '.edit_ask_kept' <<<"$paskoff_values")"
pdn_on_secrets="$(jq -r '.secrets_deny' <<<"$pdn_on_values")"
pdn_off_secrets="$(jq -r '.secrets_deny_kept' <<<"$pdn_off_values")"
bro_on_build="$(jq -r '.build_disabled' <<<"$bro_on_values")"
bro_on_general="$(jq -r '.general_disabled' <<<"$bro_on_values")"
bro_on_plan="$(jq -r '.plan_disabled' <<<"$bro_on_values")"
bro_on_explore="$(jq -r '.explore_disabled' <<<"$bro_on_values")"
bro_off_build="$(jq -r '.build_disabled' <<<"$bro_off_values")"
bro_off_general="$(jq -r '.general_disabled' <<<"$bro_off_values")"
bro_off_plan="$(jq -r '.plan_disabled' <<<"$bro_off_values")"
bro_off_explore="$(jq -r '.explore_disabled' <<<"$bro_off_values")"
bro_res_build="$(jq -r '.build' <<<"$bro_res_values")"
bro_res_general="$(jq -r '.general' <<<"$bro_res_values")"

# Option memory_writer=false : chemin « desactive » du programme (.agents sans
# memory-writer, aucune route subagent vers lui). Reutilise $out, libre depuis
# l extraction de $values, et $empty : aucun fichier temporaire supplementaire.
mw_off_rc=0
run_prog "$empty" "$out" true false false false || mw_off_rc=$?
mw_off_values="$(jq '{
  subagent_memory_writer: ([.agents.orchestrator.permissions[] | select(.action == "subagent" and .resource == "memory-writer")] | length),
  agent_memory_writer: (if (.agents | has("memory-writer")) then 1 else 0 end)
}' "$out")"
echo "sortie memory_writer=false: $mw_off_values"

mw_off_subagent="$(jq -r '.subagent_memory_writer' <<<"$mw_off_values")"
mw_off_agent="$(jq -r '.agent_memory_writer' <<<"$mw_off_values")"

# Option playwright=true : l'agent est emis et la route subagent existe.
pw_on_rc=0
run_prog "$empty" "$out" true false false true false true || pw_on_rc=$?
pw_on_values="$(jq '{
  subagent_playwright: ([.agents.orchestrator.permissions[] | select(.action == "subagent" and .resource == "playwright")] | length),
  agent_playwright: (if (.agents | has("playwright")) then 1 else 0 end),
  agent_playwright_mode: (.agents.playwright.mode // "")
}' "$out")"
echo "sortie playwright=true: $pw_on_values"
pw_on_subagent="$(jq -r '.subagent_playwright' <<<"$pw_on_values")"
pw_on_agent="$(jq -r '.agent_playwright' <<<"$pw_on_values")"
pw_on_mode="$(jq -r '.agent_playwright_mode' <<<"$pw_on_values")"

# Option playwright=false : branche « desactive » (.agents sans playwright,
# aucune route subagent vers lui).
pw_off_rc=0
run_prog "$empty" "$out" true false false true false false || pw_off_rc=$?
pw_off_values="$(jq '{
  subagent_playwright: ([.agents.orchestrator.permissions[] | select(.action == "subagent" and .resource == "playwright")] | length),
  agent_playwright: (if (.agents | has("playwright")) then 1 else 0 end)
}' "$out")"
echo "sortie playwright=false: $pw_off_values"
pw_off_subagent="$(jq -r '.subagent_playwright' <<<"$pw_off_values")"
pw_off_agent="$(jq -r '.agent_playwright' <<<"$pw_off_values")"

# Option image=true : l'agent est emis et la route subagent existe.
img_on_rc=0
run_prog "$empty" "$out" true false false true false true false false true || img_on_rc=$?
img_on_values="$(jq '{
  subagent_image: ([.agents.orchestrator.permissions[] | select(.action == "subagent" and .resource == "image" and .effect == "allow")] | length),
  agent_image: (if (.agents | has("image")) then 1 else 0 end),
  agent_image_mode: (.agents.image.mode // "")
}' "$out")"
echo "sortie image=true: $img_on_values"
img_on_subagent="$(jq -r '.subagent_image' <<<"$img_on_values")"
img_on_agent="$(jq -r '.agent_image' <<<"$img_on_values")"
img_on_mode="$(jq -r '.agent_image_mode' <<<"$img_on_values")"

# Option image=false : branche « desactive » (.agents sans image, aucune route
# subagent vers lui).
img_off_rc=0
run_prog "$empty" "$out" true false false true false true false false false || img_off_rc=$?
img_off_values="$(jq '{
  subagent_image: ([.agents.orchestrator.permissions[] | select(.action == "subagent" and .resource == "image")] | length),
  agent_image: (if (.agents | has("image")) then 1 else 0 end)
}' "$out")"
echo "sortie image=false: $img_off_values"
img_off_subagent="$(jq -r '.subagent_image' <<<"$img_off_values")"
img_off_agent="$(jq -r '.agent_image' <<<"$img_off_values")"

# Mode famille : chemins relatifs uniquement (le dossier courant est celui du
# compte), aucun allow racine /data/atelier/*, plan et explore desactives,
# atelier emis, denies historiques conserves.
run_prog "$empty" "$famout" true false false true true true true true
fam_values="$(jq '
def glob2re: gsub("[.]"; "\\.") | gsub("\\*"; ".*");
def m($p; $v): $v | test("^" + ($p | glob2re) + "$");
def resolve2($rules; $a; $r): [ $rules[] | select((.action | m(.; $a)) and (.resource | m(.; $r))) | .effect ] | last;
. as $c
| {
  atelier_read: resolve2(.permissions; "read"; "/data/atelier/lea/x"),
  username: .username,
  atelier_allow_count: ([.permissions[] | select((.action == "read" or .action == "edit") and .resource == "/data/atelier/*" and .effect == "allow")] | length),
  options_read: resolve2(.permissions; "read"; "/data/options.json"),
  agent_atelier_read: resolve2(.agents.atelier.permissions; "read"; "/data/atelier/lea/x"),
  agent_atelier_edit: resolve2(.agents.atelier.permissions; "edit"; "/data/atelier/lea/x"),
  agent_tom_read: resolve2(.agents.atelier.permissions; "read"; "/data/atelier/tom/x"),
  agent_tom_edit: resolve2(.agents.atelier.permissions; "edit"; "/data/atelier/tom/x"),
  agent_dotdot_read: resolve2(.agents.atelier.permissions; "read"; "../options.json"),
  agent_request_read: resolve2(.agents.atelier.permissions; "read"; ".atelier-request.json"),
  agent_request_glob: resolve2(.agents.atelier.permissions; "glob"; ".atelier-request.json"),
  agent_request_edit: resolve2(.agents.atelier.permissions; "edit"; ".atelier-request.json"),
  agent_options_read: resolve2(.agents.atelier.permissions; "read"; "/data/options.json"),
  agent_portal_read: resolve2(.agents.atelier.permissions; "read"; "/data/portal/accounts.json"),
  agent_home_read: resolve2(.agents.atelier.permissions; "read"; "/data/home/.bashrc"),
  agent_project_deny: resolve2(.agents.atelier.permissions; "read"; "/data/atelier/opencode.json"),
  agent_portal_glob: resolve2(.agents.atelier.permissions; "glob"; "/data/portal/*"),
  agent_edit_tmp: resolve2(.agents.atelier.permissions; "edit"; "/tmp/x"),
  agent_edit_usr_local: resolve2(.agents.atelier.permissions; "edit"; "/usr/local/bin/x"),
  agent_edit_var_tmp: resolve2(.agents.atelier.permissions; "edit"; "/var/tmp/x"),
  agent_edit_dev: resolve2(.agents.atelier.permissions; "edit"; "/dev/x"),
  agent_edit_dotdot: resolve2(.agents.atelier.permissions; "edit"; "../options.json"),
  agent_read_usr: resolve2(.agents.atelier.permissions; "read"; "/usr/x"),
  agent_glob_usr: resolve2(.agents.atelier.permissions; "glob"; "/usr/x"),
  agent_abs_deny_max_idx: ([.agents.atelier.permissions | to_entries[] | select((.value.action == "read" or .value.action == "glob" or .value.action == "edit") and .value.resource == "/*" and .value.effect == "deny") | .key] | max // -1),
  agent_ws_allow_count: ([.agents.atelier.permissions[] | select((.action == "read" or .action == "glob" or .action == "edit") and .resource == "/data/atelier/*" and .effect == "allow")] | length),
  agent_external_count: ([.agents.atelier.permissions[] | select(.action == "external_directory")] | length),
  agent_redeny_min_idx: ([.agents.atelier.permissions | to_entries[] | select(.value.resource == "/data/atelier/opencode.json*" and .value.effect == "deny") | .key] | min // -1),
  agent_env_jq_max_idx: ([.agents.atelier.permissions | to_entries[] | select(.value.action == "read" and .value.resource == "*.env" and .value.effect == "deny") | .key] | max // -1),
  agent_traversal_read: ([ "/data/atelier/../options.json", "./opencode.json", "x/../../options.json", "/data/atelier/./opencode.json", "./.opencode/skills/a", "/data/atelier/.opencode/x" ] | map(resolve2($c.agents.atelier.permissions; "read"; .))),
  agent_traversal_glob: ([ "/data/atelier/../options.json", "./opencode.json", "x/../../options.json", "/data/atelier/./opencode.json", "./.opencode/skills/a", "/data/atelier/.opencode/x" ] | map(resolve2($c.agents.atelier.permissions; "glob"; .))),
  agent_traversal_edit: ([ "/data/atelier/../options.json", "./opencode.json", "x/../../options.json", "/data/atelier/./opencode.json", "./.opencode/skills/a", "/data/atelier/.opencode/x" ] | map(resolve2($c.agents.atelier.permissions; "edit"; .))),
  agent_image_read: resolve2($c.agents.atelier.permissions; "read"; "image.png"),
  agent_image_glob: resolve2($c.agents.atelier.permissions; "glob"; "image.png"),
  agent_image_edit: resolve2($c.agents.atelier.permissions; "edit"; "image.png"),
  image_route: ([.agents.orchestrator.permissions[] | select(.action == "subagent" and .resource == "image")] | length),
  agent_image_present: (if (.agents | has("image")) then 1 else 0 end),
  plan_disabled: (.agents.plan.disabled // null),
  explore_disabled: (.agents.explore.disabled // null),
  atelier_present: (if (.agents | has("atelier")) then 1 else 0 end),
  data_deny_idx: ([.permissions | to_entries[] | select(.value.action == "read" and .value.resource == "/data/*" and .value.effect == "deny") | .key] | min // -1),
  share_deny: ([.permissions[] | select(.action == "read" and .resource == "/share/opencode/opencode.json" and .effect == "deny")] | length),
  opencode_json_deny: ([.permissions[] | select(.action == "read" and .resource == "opencode.json" and .effect == "deny")] | length)
}' "$famout")"
echo "sortie mode famille: $fam_values"

run_prog "$famout" "$famout2" true false false true true true true true
fam_idem_ok=1
if diff -u <(jq -S . "$famout") <(jq -S . "$famout2") >/dev/null; then
  echo "idempotence mode famille: ok"
else
  echo "erreur: sortie mode famille non idempotente" >&2
  fam_idem_ok=0
fi

fam_atelier_read="$(jq -r '.atelier_read' <<<"$fam_values")"
fam_username="$(jq -r '.username' <<<"$fam_values")"
fam_atelier_allow_count="$(jq -r '.atelier_allow_count' <<<"$fam_values")"
fam_options_read="$(jq -r '.options_read' <<<"$fam_values")"
fam_agent_atelier_read="$(jq -r '.agent_atelier_read' <<<"$fam_values")"
fam_agent_atelier_edit="$(jq -r '.agent_atelier_edit' <<<"$fam_values")"
fam_agent_tom_read="$(jq -r '.agent_tom_read' <<<"$fam_values")"
fam_agent_tom_edit="$(jq -r '.agent_tom_edit' <<<"$fam_values")"
fam_agent_dotdot_read="$(jq -r '.agent_dotdot_read' <<<"$fam_values")"
fam_agent_request_read="$(jq -r '.agent_request_read' <<<"$fam_values")"
fam_agent_request_glob="$(jq -r '.agent_request_glob' <<<"$fam_values")"
fam_agent_request_edit="$(jq -r '.agent_request_edit' <<<"$fam_values")"
fam_agent_options_read="$(jq -r '.agent_options_read' <<<"$fam_values")"
fam_agent_portal_read="$(jq -r '.agent_portal_read' <<<"$fam_values")"
fam_agent_home_read="$(jq -r '.agent_home_read' <<<"$fam_values")"
fam_agent_project_deny="$(jq -r '.agent_project_deny' <<<"$fam_values")"
fam_agent_portal_glob="$(jq -r '.agent_portal_glob' <<<"$fam_values")"
fam_agent_edit_tmp="$(jq -r '.agent_edit_tmp' <<<"$fam_values")"
fam_agent_edit_usr_local="$(jq -r '.agent_edit_usr_local' <<<"$fam_values")"
fam_agent_edit_var_tmp="$(jq -r '.agent_edit_var_tmp' <<<"$fam_values")"
fam_agent_edit_dev="$(jq -r '.agent_edit_dev' <<<"$fam_values")"
fam_agent_edit_dotdot="$(jq -r '.agent_edit_dotdot' <<<"$fam_values")"
fam_agent_read_usr="$(jq -r '.agent_read_usr' <<<"$fam_values")"
fam_agent_glob_usr="$(jq -r '.agent_glob_usr' <<<"$fam_values")"
fam_agent_abs_deny_idx="$(jq -r '.agent_abs_deny_max_idx' <<<"$fam_values")"
fam_agent_ws_allow_count="$(jq -r '.agent_ws_allow_count' <<<"$fam_values")"
fam_agent_external_count="$(jq -r '.agent_external_count' <<<"$fam_values")"
fam_agent_redeny_idx="$(jq -r '.agent_redeny_min_idx' <<<"$fam_values")"
fam_agent_env_jq_idx="$(jq -r '.agent_env_jq_max_idx' <<<"$fam_values")"
fam_agent_traversal_read="$(jq -r '.agent_traversal_read | if all(.[]; . == "deny") then "all-deny" else join(",") end' <<<"$fam_values")"
fam_agent_traversal_glob="$(jq -r '.agent_traversal_glob | if all(.[]; . == "deny") then "all-deny" else join(",") end' <<<"$fam_values")"
fam_agent_traversal_edit="$(jq -r '.agent_traversal_edit | if all(.[]; . == "deny") then "all-deny" else join(",") end' <<<"$fam_values")"
fam_agent_image_read="$(jq -r '.agent_image_read' <<<"$fam_values")"
fam_agent_image_glob="$(jq -r '.agent_image_glob' <<<"$fam_values")"
fam_agent_image_edit="$(jq -r '.agent_image_edit' <<<"$fam_values")"
fam_image_route="$(jq -r '.image_route' <<<"$fam_values")"
fam_agent_image_present="$(jq -r '.agent_image_present' <<<"$fam_values")"
fam_plan_disabled="$(jq -r '.plan_disabled' <<<"$fam_values")"
fam_explore_disabled="$(jq -r '.explore_disabled' <<<"$fam_values")"
fam_atelier_present="$(jq -r '.atelier_present' <<<"$fam_values")"
fam_data_deny_idx="$(jq -r '.data_deny_idx' <<<"$fam_values")"
fam_share_deny="$(jq -r '.share_deny' <<<"$fam_values")"
fam_opencode_json_deny="$(jq -r '.opencode_json_deny' <<<"$fam_values")"

fail=0
[ "$plan_call" = "deny" ] || { echo "erreur: plan_call=$plan_call (attendu deny)" >&2; fail=1; }
[ "$plan_set" = "deny" ] || { echo "erreur: plan_set=$plan_set (attendu deny)" >&2; fail=1; }
[ "$username" = "opencode" ] || { echo "erreur: username=$username (attendu opencode)" >&2; fail=1; }
[ "$plan_get" = "allow" ] || { echo "erreur: plan_get=$plan_get (attendu allow)" >&2; fail=1; }
[ "$plan_security" = "deny" ] || { echo "erreur: plan_security=$plan_security (attendu deny)" >&2; fail=1; }
[ "$plan_set_dashboard" = "deny" ] || { echo "erreur: plan_set_dashboard=$plan_set_dashboard (attendu deny)" >&2; fail=1; }
[ "$orchestrator_screenshot" = "allow" ] || { echo "erreur: orchestrator_screenshot=$orchestrator_screenshot (attendu allow)" >&2; fail=1; }
[ "$orchestrator_set_dashboard" = "deny" ] || { echo "erreur: orchestrator_set_dashboard=$orchestrator_set_dashboard (attendu deny)" >&2; fail=1; }
[ "$orchestrator_call_service" = "deny" ] || { echo "erreur: orchestrator_call_service=$orchestrator_call_service (attendu deny)" >&2; fail=1; }
[ "$other_agent_screenshot" = "0" ] || { echo "erreur: other_agent_screenshot=$other_agent_screenshot (attendu 0)" >&2; fail=1; }
[ "$writer_emitted" = "allow" ] || { echo "erreur: writer_emitted=$writer_emitted (attendu allow)" >&2; fail=1; }
[ "$writer_set_dashboard" = "allow" ] || { echo "erreur: writer_set_dashboard=$writer_set_dashboard (attendu allow)" >&2; fail=1; }
[ "$wildcard_deny" = "1" ] || { echo "erreur: wildcard_deny=$wildcard_deny (attendu 1)" >&2; fail=1; }
[ "$policy_deny" = "27" ] 2>/dev/null || { echo "erreur: policy_deny=$policy_deny (attendu 27)" >&2; fail=1; }
[ "$policy_call" = "0" ] || { echo "erreur: policy_call=$policy_call (attendu 0)" >&2; fail=1; }
[ -z "$missing" ] || { echo "erreur: policies manquantes: $missing" >&2; fail=1; }
[ "$idem_ok" = "1" ] || fail=1

[ "$nodeny_plan_call" = "deny" ] || { echo "erreur: deny_secrets=false plan_call=$nodeny_plan_call (attendu deny)" >&2; fail=1; }
[ "$nodeny_plan_get" = "allow" ] || { echo "erreur: deny_secrets=false plan_get=$nodeny_plan_get (attendu allow)" >&2; fail=1; }
[ "$nodeny_policy_deny" = "27" ] 2>/dev/null || { echo "erreur: deny_secrets=false policy_deny=$nodeny_policy_deny (attendu 27)" >&2; fail=1; }

[ "$user_get" = "deny" ] || { echo "erreur: user_get=$user_get (attendu deny)" >&2; fail=1; }
[ "$user_call" = "deny" ] || { echo "erreur: user_call=$user_call (attendu deny)" >&2; fail=1; }
[ "$user_writer_emitted" = "allow" ] || { echo "erreur: user_writer_emitted=$user_writer_emitted (attendu allow)" >&2; fail=1; }
[ "$user_deny_present" = "1" ] || { echo "erreur: deny utilisateur absent" >&2; fail=1; }
[ "$user_allow_present" = "1" ] || { echo "erreur: allow utilisateur absent" >&2; fail=1; }

[ "$bare_present" = "0" ] || { echo "erreur: ancien format non purge" >&2; fail=1; }
[ "$full_present" = "1" ] || { echo "erreur: forme :* absente apres purge" >&2; fail=1; }
[ "$old_policy_deny" = "27" ] 2>/dev/null || { echo "erreur: ancien format policy_deny=$old_policy_deny (attendu 27)" >&2; fail=1; }
[ "$retired_present" = "0" ] || { echo "erreur: policy retiree encore presente" >&2; fail=1; }
[ "$retired_user_policy" = "1" ] || { echo "erreur: policy utilisateur arbitraire perdue" >&2; fail=1; }
[ "$retired_policy_deny" = "27" ] 2>/dev/null || { echo "erreur: policy retiree policy_deny=$retired_policy_deny (attendu 27)" >&2; fail=1; }
[ -z "$retired_missing" ] || { echo "erreur: policies manquantes apres purge: $retired_missing" >&2; fail=1; }
[ "$bare_retired_present" = "0" ] || { echo "erreur: policy retiree nue encore presente" >&2; fail=1; }
[ "$bare_policy_deny" = "27" ] 2>/dev/null || { echo "erreur: policy retiree nue policy_deny=$bare_policy_deny (attendu 27)" >&2; fail=1; }
[ -z "$bare_missing" ] || { echo "erreur: policies manquantes apres purge nue: $bare_missing" >&2; fail=1; }

[ "$user_ask_get" = "ask" ] || { echo "erreur: user_ask_get=$user_ask_get (attendu ask)" >&2; fail=1; }
[ "$user_ask_call" = "deny" ] || { echo "erreur: user_ask_call=$user_ask_call (attendu deny)" >&2; fail=1; }
[ "$ask_get_present" = "1" ] || { echo "erreur: ask utilisateur get_state absent" >&2; fail=1; }
[ "$ask_call_present" = "1" ] || { echo "erreur: ask utilisateur call_service absent" >&2; fail=1; }

[ "$star_ask_get" = "allow" ] || { echo "erreur: star_ask_get=$star_ask_get (attendu allow)" >&2; fail=1; }
[ "$star_ask_call" = "deny" ] || { echo "erreur: star_ask_call=$star_ask_call (attendu deny)" >&2; fail=1; }
[ "$star_ask_present" = "1" ] || { echo "erreur: regle * ask absente" >&2; fail=1; }

[ "$star_deny_get" = "allow" ] || { echo "erreur: star_deny_get=$star_deny_get (attendu allow)" >&2; fail=1; }
[ "$star_deny_present" = "1" ] || { echo "erreur: regle * deny absente" >&2; fail=1; }

[ "$glob_ask_get" = "allow" ] || { echo "erreur: glob_ask_get=$glob_ask_get (attendu allow)" >&2; fail=1; }
[ "$glob_ask_present" = "1" ] || { echo "erreur: regle ha-mcp_ha_* ask absente" >&2; fail=1; }

[ "$read_ask_get" = "ask" ] || { echo "erreur: read_ask_get=$read_ask_get (attendu ask)" >&2; fail=1; }
[ "$read_ask_present" = "1" ] || { echo "erreur: regle ha-mcp_ha_get_* ask absente" >&2; fail=1; }

[ "$glob_deny_get" = "deny" ] || { echo "erreur: glob_deny_get=$glob_deny_get (attendu deny)" >&2; fail=1; }
[ "$glob_deny_present" = "1" ] || { echo "erreur: deny glob absent" >&2; fail=1; }

[ "$nonha_pair" = "allow" ] || { echo "erreur: nonha_pair=$nonha_pair (attendu allow, deny non deplace)" >&2; fail=1; }
[ "$nonha_present" = "2" ] || { echo "erreur: nonha_present=$nonha_present (attendu 2)" >&2; fail=1; }

[ "$keep_secrets" = "1" ] || { echo "erreur: deny secrets.yaml supprime hors deny_secrets" >&2; fail=1; }
[ "$keep_foo" = "1" ] || { echo "erreur: deny non-HA supprime hors deny_secrets" >&2; fail=1; }

[ "$noact_present" = "1" ] || { echo "erreur: regle sans action perdue" >&2; fail=1; }

[ "$nores_present" = "1" ] || { echo "erreur: policy sans resource perdue" >&2; fail=1; }

[ "$paskon_shell" = "1" ] || { echo "erreur: shell * ask absente avec ask_shell=true" >&2; fail=1; }
[ "$paskon_edit" = "1" ] || { echo "erreur: edit /config/* ask absente avec ask_config=true" >&2; fail=1; }
[ "$paskoff_shell" = "1" ] || { echo "erreur: shell * ask non conservee quand ask_shell=false" >&2; fail=1; }
[ "$paskoff_edit" = "1" ] || { echo "erreur: edit /config/* ask non conservee quand ask_config=false" >&2; fail=1; }

[ "$pdn_on_secrets" = "1" ] || { echo "erreur: deny secrets.yaml absente avec deny_secrets=true" >&2; fail=1; }
[ "$pdn_off_secrets" = "1" ] || { echo "erreur: deny secrets.yaml non conservee quand deny_secrets=false" >&2; fail=1; }

[ "$bro_on_build" = "true" ] || { echo "erreur: builtin_agents=read_only build_disabled=$bro_on_build (attendu true)" >&2; fail=1; }
[ "$bro_on_general" = "true" ] || { echo "erreur: builtin_agents=read_only general_disabled=$bro_on_general (attendu true)" >&2; fail=1; }
[ "$bro_on_plan" = "0" ] || { echo "erreur: builtin_agents=read_only plan recoit disabled" >&2; fail=1; }
[ "$bro_on_explore" = "0" ] || { echo "erreur: builtin_agents=read_only explore recoit disabled" >&2; fail=1; }
[ "$bro_off_build" = "false" ] || { echo "erreur: builtin_agents=full build_disabled=$bro_off_build (attendu false)" >&2; fail=1; }
[ "$bro_off_general" = "false" ] || { echo "erreur: builtin_agents=full general_disabled=$bro_off_general (attendu false)" >&2; fail=1; }
[ "$bro_off_plan" = "0" ] || { echo "erreur: builtin_agents=full plan recoit disabled" >&2; fail=1; }
[ "$bro_off_explore" = "0" ] || { echo "erreur: builtin_agents=full explore recoit disabled" >&2; fail=1; }
[ "$bro_res_build" = "false" ] || { echo "erreur: retour read_only->full build_disabled=$bro_res_build (attendu false, residu non efface)" >&2; fail=1; }
[ "$bro_res_general" = "false" ] || { echo "erreur: retour read_only->full general_disabled=$bro_res_general (attendu false, residu non efface)" >&2; fail=1; }

[ "$mw_off_rc" = "0" ] || { echo "erreur: memory_writer=false rc=$mw_off_rc (attendu 0)" >&2; fail=1; }
[ "$mw_off_subagent" = "0" ] || { echo "erreur: memory_writer=false subagent memory-writer emis ($mw_off_subagent)" >&2; fail=1; }
[ "$mw_off_agent" = "0" ] || { echo "erreur: memory_writer=false .agents contient memory-writer" >&2; fail=1; }

[ "$pw_on_rc" = "0" ] || { echo "erreur: playwright=true rc=$pw_on_rc (attendu 0)" >&2; fail=1; }
[ "$pw_on_subagent" = "1" ] || { echo "erreur: playwright=true subagent playwright absent ($pw_on_subagent)" >&2; fail=1; }
[ "$pw_on_agent" = "1" ] || { echo "erreur: playwright=true .agents ne contient pas playwright" >&2; fail=1; }
[ "$pw_on_mode" = "subagent" ] || { echo "erreur: playwright=true mode=$pw_on_mode (attendu subagent)" >&2; fail=1; }
[ "$pw_off_rc" = "0" ] || { echo "erreur: playwright=false rc=$pw_off_rc (attendu 0)" >&2; fail=1; }
[ "$pw_off_subagent" = "0" ] || { echo "erreur: playwright=false subagent playwright emis ($pw_off_subagent)" >&2; fail=1; }
[ "$pw_off_agent" = "0" ] || { echo "erreur: playwright=false .agents contient playwright" >&2; fail=1; }

[ "$img_on_rc" = "0" ] || { echo "erreur: image=true rc=$img_on_rc (attendu 0)" >&2; fail=1; }
[ "$img_on_subagent" = "1" ] || { echo "erreur: image=true subagent image absent ($img_on_subagent)" >&2; fail=1; }
[ "$img_on_agent" = "1" ] || { echo "erreur: image=true .agents ne contient pas image" >&2; fail=1; }
[ "$img_on_mode" = "subagent" ] || { echo "erreur: image=true mode=$img_on_mode (attendu subagent)" >&2; fail=1; }
[ "$img_off_rc" = "0" ] || { echo "erreur: image=false rc=$img_off_rc (attendu 0)" >&2; fail=1; }
[ "$img_off_subagent" = "0" ] || { echo "erreur: image=false subagent image emis ($img_off_subagent)" >&2; fail=1; }
[ "$img_off_agent" = "0" ] || { echo "erreur: image=false .agents contient image" >&2; fail=1; }

[ "$fam_atelier_read" = "deny" ] || { echo "erreur: mode famille read /data/atelier/lea/x=$fam_atelier_read (attendu deny)" >&2; fail=1; }
[ "$fam_username" = "opencode" ] || { echo "erreur: mode famille username=$fam_username (attendu opencode)" >&2; fail=1; }
[ "$fam_atelier_allow_count" = "0" ] || { echo "erreur: mode famille allow racine /data/atelier/* encore present ($fam_atelier_allow_count)" >&2; fail=1; }
[ "$fam_options_read" = "deny" ] || { echo "erreur: mode famille read /data/options.json=$fam_options_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_atelier_read" = "deny" ] || { echo "erreur: mode famille agent read /data/atelier/lea/x=$fam_agent_atelier_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_atelier_edit" = "deny" ] || { echo "erreur: mode famille agent edit /data/atelier/lea/x=$fam_agent_atelier_edit (attendu deny)" >&2; fail=1; }
[ "$fam_agent_tom_read" = "deny" ] || { echo "erreur: mode famille agent read /data/atelier/tom/x=$fam_agent_tom_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_tom_edit" = "deny" ] || { echo "erreur: mode famille agent edit /data/atelier/tom/x=$fam_agent_tom_edit (attendu deny)" >&2; fail=1; }
[ "$fam_agent_dotdot_read" = "deny" ] || { echo "erreur: mode famille agent read ../options.json=$fam_agent_dotdot_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_request_read" = "allow" ] || { echo "erreur: mode famille agent read .atelier-request.json=$fam_agent_request_read (attendu allow)" >&2; fail=1; }
[ "$fam_agent_request_glob" = "allow" ] || { echo "erreur: mode famille agent glob .atelier-request.json=$fam_agent_request_glob (attendu allow)" >&2; fail=1; }
[ "$fam_agent_request_edit" = "allow" ] || { echo "erreur: mode famille agent edit .atelier-request.json=$fam_agent_request_edit (attendu allow)" >&2; fail=1; }
[ "$fam_agent_options_read" = "deny" ] || { echo "erreur: mode famille agent read /data/options.json=$fam_agent_options_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_portal_read" = "deny" ] || { echo "erreur: mode famille agent read /data/portal/accounts.json=$fam_agent_portal_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_home_read" = "deny" ] || { echo "erreur: mode famille agent read /data/home/.bashrc=$fam_agent_home_read (attendu deny)" >&2; fail=1; }
[ "$fam_agent_project_deny" = "deny" ] || { echo "erreur: mode famille agent read /data/atelier/opencode.json=$fam_agent_project_deny (attendu deny)" >&2; fail=1; }
[ "$fam_agent_portal_glob" = "deny" ] || { echo "erreur: mode famille agent glob /data/portal/*=$fam_agent_portal_glob (attendu deny)" >&2; fail=1; }
[ "$fam_agent_edit_tmp" = "deny" ] || { echo "erreur: mode famille agent edit /tmp/x=$fam_agent_edit_tmp (attendu deny)" >&2; fail=1; }
[ "$fam_agent_edit_usr_local" = "deny" ] || { echo "erreur: mode famille agent edit /usr/local/bin/x=$fam_agent_edit_usr_local (attendu deny)" >&2; fail=1; }
[ "$fam_agent_edit_var_tmp" = "deny" ] || { echo "erreur: mode famille agent edit /var/tmp/x=$fam_agent_edit_var_tmp (attendu deny)" >&2; fail=1; }
[ "$fam_agent_edit_dev" = "deny" ] || { echo "erreur: mode famille agent edit /dev/x=$fam_agent_edit_dev (attendu deny)" >&2; fail=1; }
[ "$fam_agent_edit_dotdot" = "deny" ] || { echo "erreur: mode famille agent edit ../options.json=$fam_agent_edit_dotdot (attendu deny)" >&2; fail=1; }
[ "$fam_agent_read_usr" = "deny" ] || { echo "erreur: mode famille agent read /usr/x=$fam_agent_read_usr (attendu deny)" >&2; fail=1; }
[ "$fam_agent_glob_usr" = "deny" ] || { echo "erreur: mode famille agent glob /usr/x=$fam_agent_glob_usr (attendu deny)" >&2; fail=1; }
[ "$fam_agent_ws_allow_count" = "0" ] || { echo "erreur: mode famille agent allow /data/atelier/* encore present ($fam_agent_ws_allow_count)" >&2; fail=1; }
[ "$fam_agent_external_count" = "0" ] || { echo "erreur: mode famille agent external_directory encore present ($fam_agent_external_count)" >&2; fail=1; }
if [ "$fam_agent_abs_deny_idx" -lt 0 ]; then
  echo "erreur: mode famille agent deny /* absent" >&2
  fail=1
fi
if [ "$fam_agent_redeny_idx" -lt 0 ] || [ "$fam_agent_env_jq_idx" -lt 0 ]; then
  echo "erreur: mode famille agent re-denies absents (opencode.json=$fam_agent_redeny_idx, *.env max=$fam_agent_env_jq_idx)" >&2
  fail=1
fi
[ "$fam_agent_traversal_read" = "all-deny" ] || { echo "erreur: mode famille agent read traversee=$fam_agent_traversal_read (attendu all-deny)" >&2; fail=1; }
[ "$fam_agent_traversal_glob" = "all-deny" ] || { echo "erreur: mode famille agent glob traversee=$fam_agent_traversal_glob (attendu all-deny)" >&2; fail=1; }
[ "$fam_agent_traversal_edit" = "all-deny" ] || { echo "erreur: mode famille agent edit traversee=$fam_agent_traversal_edit (attendu all-deny)" >&2; fail=1; }
[ "$fam_agent_image_read" = "allow" ] || { echo "erreur: mode famille agent read image=$fam_agent_image_read (attendu allow)" >&2; fail=1; }
[ "$fam_agent_image_glob" = "allow" ] || { echo "erreur: mode famille agent glob image=$fam_agent_image_glob (attendu allow)" >&2; fail=1; }
[ "$fam_agent_image_edit" = "allow" ] || { echo "erreur: mode famille agent edit image=$fam_agent_image_edit (attendu allow)" >&2; fail=1; }
[ "$fam_image_route" = "0" ] || { echo "erreur: mode famille route subagent image presente ($fam_image_route)" >&2; fail=1; }
[ "$fam_agent_image_present" = "0" ] || { echo "erreur: mode famille .agents.image present" >&2; fail=1; }
[ "$fam_idem_ok" = "1" ] || fail=1
[ "$fam_plan_disabled" = "true" ] || { echo "erreur: mode famille plan.disabled=$fam_plan_disabled (attendu true)" >&2; fail=1; }
[ "$fam_explore_disabled" = "true" ] || { echo "erreur: mode famille explore.disabled=$fam_explore_disabled (attendu true)" >&2; fail=1; }
[ "$fam_atelier_present" = "1" ] || { echo "erreur: mode famille .agents.atelier absent" >&2; fail=1; }
if [ "$fam_data_deny_idx" -lt 0 ]; then
  echo "erreur: mode famille deny /data/* absent" >&2
  fail=1
fi
[ "$fam_share_deny" = "1" ] || { echo "erreur: mode famille deny /share/opencode/opencode.json absent ($fam_share_deny)" >&2; fail=1; }
[ "$fam_opencode_json_deny" = "1" ] || { echo "erreur: mode famille deny opencode.json absent ($fam_opencode_json_deny)" >&2; fail=1; }

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "HA write tools: emission OK"
