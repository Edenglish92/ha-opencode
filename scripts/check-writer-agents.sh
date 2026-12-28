#!/usr/bin/env bash
# Verifie les agents et la gate livres :
#   - git-writer : un seul shell allow /etc/git-writer.sh ; aucun read/glob/
#     external/edit/skill ; aucun git direct ;
#   - github-writer : un seul shell allow /etc/github-api.sh ; deny git
#     credential ; read limite a /share/opencode/* et /tmp/opencode/* (pas de
#     read *, pas de glob), denies /etc, /proc, /config, /data et secrets apres
#     les allows ; aucun edit, aucun skill ; aucune sous-commande merge ;
#   - memory-writer : un seul shell allow, la commande LITTERALE
#     `/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md`
#     (aucun wildcard : l'appariement porte sur la chaine entiere) ; aucun read/
#     glob/edit/external/skill ; wrapper a allowlist fixe, sans reseau, hooks et
#     config locale neutralises (ADR-0034) ;
#   - docs-checker : read et glob sur `*` (le workspace arrive en chemin
#     relatif, qu'aucun allow absolu ne couvre : mesure du 2026-12-06), portee
#     par des denies places APRES ces allows (config projet,
#     .opencode, /config, /data, /etc, /proc, /sys, secrets, .git, .env) ;
#     external_directory limite aux deux arbres, skill seul, aucun
#     shell/edit/MCP/web/sous-agent ;
#   - reviewer : lecture seule sur read/glob/external_directory/skill, et un
#     seul outil MCP en allow, ha-mcp_ha_get_skill_guide (ADR-0027) ;
#   - orchestrator : shell en liste blanche, avec le deny `api/config` place
#     apres l'allow `opencode api get*` (derniere regle gagnante) ;
#   - retrieval : lecture seule (read/glob/external_directory/skill sur `*`),
#     webfetch https://* et websearch en allow, aucun shell/edit/sous-agent ;
#   - coder : ecriture (edit en allow, `/config/*` en ask), shell en allow
#     global, git interdit : commit/push/add avec et sans `-C`, plus les
#     destructifs (clean, restore, checkout --, reset) et `git -c ... commit|push` ;
#   - aucun --push dans le wrapper ni dans la documentation ; le bloc
#     d'assainissement de l'environnement est present a l'identique dans les
#     deux wrappers.
# Modelisation de l'evaluation `shell`. Le runtime decoupe d'abord la ligne en
# segments (`;`, `&&`, `||`, `|`, retour a la ligne) et refuse la ligne entiere
# des qu'un segment n'est pas couvert (mesure du 2026-12-06, ADR-0030). Le
# script fait de meme : `shell_effect` decoupe, evalue chaque segment en
# « derniere regle gagnante » avec un motif ancre debut et fin (`*` = « zero or
# more characters », tout le reste litteral), puis combine — `deny` si un
# segment sort `deny` ou n'est couvert par rien, sinon `ask` si un segment sort
# `ask`, sinon `allow`. Les regles `read` restent en « last match wins » sur un
# motif de chemin.
# LIMITES DU MODELE : le decoupage est TEXTUEL et ne comprend pas les
# guillemets (un `;` entre quotes coupe le segment comme un autre) ; et une
# commande que le runtime ne sait pas analyser est evaluee d'un bloc, ce que ce
# script ne represente pas. L'ancienne mesure (ADR-0030) n'avait que l'ancre de
# debut ; la fin est ajoutee ici.
# Verifie aussi l'interpreteur et le PATH figes des deux wrappers, la
# neutralisation askpass, REVIEW_GATE_NO_REUSE et l'extraction du recu, le
# wrapper et le Dockerfile, les options et les fusions run.sh, et que le profil
# ro livre les deux agents desactives. Le bloc `coder` verifie la porte
# destructive du shell (clean/restore/checkout --/reset) et `git -c`.
# Les blocs `builtin_agents` et `hardening_ask_config_edit` verifient les deux
# options (defaut, schema) et les lignes de run.sh qui les appliquent
# (ADR-0035, ADR-0036).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

gw=opencode_vscode/config/git-writer-agent.json
gh=opencode_vscode/config/github-writer-agent.json
mw=opencode_vscode/config/memory-writer-agent.json
dc=opencode_vscode/config/docs-checker-agent.json
pw=opencode_vscode/config/playwright-agent.json
img=opencode_vscode/config/image-agent.json
rv=opencode_vscode/config/reviewer-agent.json
orch=opencode_vscode/config/orchestrator-agent.json
coder=opencode_vscode/config/coder-agent.json
atelier=opencode_vscode/config/atelier-agent.json
fail=0

err() {
  echo "erreur: $*" >&2
  fail=1
}

# Motif glob -> regex : echappe les metacaracteres, puis `*` devient `.*`, et
# le motif est ancre au DEBUT ET A LA FIN (`^`, `$`). Modelise la semantique
# documentee des regles `shell` : correspondance de la chaine entiere, `*` =
# « zero or more characters ». Une commande qui ajoute du texte apres une
# ressource litterale ne correspond donc plus, et tombe sur le deny global
# (ADR-0034 pour memory-writer, ADR-0030 pour la mesure d'origine).
glob_to_regex() {
  printf '^%s$' "$(printf '%s' "$1" | sed -e 's/[][\.^$*+?(){}|]/\\&/g' -e 's/\\\*/.*/g')"
}

# Derniere regle gagnante pour un SEGMENT de commande shell : les regles
# `shell` sont appliquees segment par segment par le runtime. Le motif est
# ancre debut et fin (`^`, `$`) : `*` est le seul joker, tout le reste est
# litteral, et un suffixe ajoute a une chaine litterale ne correspond plus.
# Une copie du wrapper ailleurs (ex. /tmp/x/etc/git-writer.sh) ne matche donc
# plus l'allow, comme un prefixe (`bash`, `cd`, `env`, `PATH=`) au sein d'un
# meme segment, qui tombe sur le deny global.
shell_segment_effect() {
  local file="$1" cmd="$2" res eff effect=deny re
  while IFS=$'\t' read -r res eff; do
    re="$(glob_to_regex "$res")"
    if [[ "$cmd" =~ $re ]]; then effect="$eff"; fi
  done < <(jq -r '.permissions[] | select(.action == "shell" or .action == "*") | [.resource, .effect] | @tsv' "$file")
  printf '%s' "$effect"
}

# Effet d'une LIGNE de commande : decoupage en segments sur `;`, `&&`, `||`,
# `|` et retours a la ligne, effet de chaque segment, puis combinaison. Le
# runtime refuse la ligne entiere des qu'un segment n'est pas couvert
# (ADR-0030, mesure du 2026-12-06), d'ou le `deny` prioritaire ; `ask` ne passe
# que si aucun segment ne refuse ; `allow` sinon.
# LIMITES (voir l'en-tete) : decoupage textuel, insensible aux guillemets ; une
# commande non analysable par le runtime est evaluee d'un bloc, ce qui n'est pas
# represente ici. Les segments sont elagues de leurs espaces de bord, comme le
# runtime les separe.
shell_effect() {
  local file="$1" cmd="$2" seg eff any_ask=0
  while IFS= read -r seg; do
    # Segment vide (`;;`, `|` en fin de ligne) : aucun effet propre.
    case "$seg" in *[![:space:]]*) ;; *) continue ;; esac
    eff="$(shell_segment_effect "$file" "$seg")"
    case "$eff" in
      deny) printf 'deny'; return 0 ;;
      ask) any_ask=1 ;;
    esac
  done < <(printf '%s\n' "$cmd" \
    | sed -e 's/&&/\n/g' -e 's/||/\n/g' -e 's/|/\n/g' -e 's/;/\n/g' \
          -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  if [ "$any_ask" -eq 1 ]; then printf 'ask'; else printf 'allow'; fi
}

# Derniere regle gagnante pour un chemin lu (actions `read` et `*`) : les
# ressources `read` sont des motifs glob de chemin, `*` couvrant aussi `/`.
read_effect() {
  local file="$1" path="$2" res eff effect=deny
  while IFS=$'\t' read -r res eff; do
    # shellcheck disable=SC2053  # $res est un motif glob volontaire
    if [[ "$path" == $res ]]; then effect="$eff"; fi
  done < <(jq -r '.permissions[] | select(.action == "read" or .action == "*") | [.resource, .effect] | @tsv' "$file")
  printf '%s' "$effect"
}

expect_effect() {
  local file="$1" cmd="$2" want="$3" label="$4" got
  got="$(shell_effect "$file" "$cmd")"
  [ "$got" = "$want" ] || err "$label: '$cmd' -> $got (attendu $want)"
}

expect_read_effect() {
  local file="$1" path="$2" want="$3" label="$4" got
  got="$(read_effect "$file" "$path")"
  [ "$got" = "$want" ] || err "$label: '$path' -> $got (attendu $want)"
}

for f in "$gw" "$gh" "$mw" "$dc" "$pw" "$img" "$rv" "$orch" "$coder" "$atelier"; do
  if [ ! -f "$f" ]; then
    err "$f absent"
  elif ! jq -e . "$f" >/dev/null 2>&1; then
    err "$f n'est pas un JSON valide"
  fi
done

if [ "$fail" -eq 0 ]; then
  # --- git-writer : wrapper unique, aucune lecture -------------------------
  jq -e '.mode == "subagent"' "$gw" >/dev/null || err "git-writer: mode subagent attendu"
  # Budgets d'etapes releves par ADR-0039, valeurs refaites par ADR-0040 sur la
  # mesure du 2026-12-13 (674 sessions, 7 jours, scripts/agent-step-stats.sh) :
  # chaque assertion porte sur la valeur lue dans le JSON, pas sur une constante
  # recopiee, donc remettre un ancien budget fait echouer ce script. Un plafond
  # est un garde-fou de vivacite, pas un levier de cout : atteint, il coute un
  # verdict faux (docs-checker a rendu un DOC_CHECK sur un diff de trois fichiers
  # sans avoir fini, le 2026-12-13, a 24). Un maximum observe egal au plafond de
  # l'epoque est censure : le besoin reel lui est superieur, d'ou des valeurs
  # posees au-dessus du maximum mesure.
  jq -e '.steps == 16' "$gw" >/dev/null || err "git-writer: steps 16 attendu"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$gw" >/dev/null \
    || err "git-writer: deny global absent en tete"
  jq -e '[.permissions[] | select(.effect == "allow")] | length == 1' "$gw" >/dev/null \
    || err "git-writer: un seul allow attendu"
  jq -e --arg p '/etc/git-writer.sh *' 'any(.permissions[]; .action == "shell" and .effect == "allow" and .resource == $p)' "$gw" >/dev/null \
    || err "git-writer: allow /etc/git-writer.sh absent"
  jq -e '[.permissions[] | select(.action == "read" or .action == "glob" or .action == "edit" or .action == "external_directory" or .action == "skill")] | length == 0' "$gw" >/dev/null \
    || err "git-writer: une permission read/glob/edit/external/skill est presente"
  expect_effect "$gw" 'git push origin feat' deny "git-writer git direct"
  expect_effect "$gw" 'git credential fill' deny "git-writer credential"
  expect_effect "$gw" '/etc/git-writer.sh --branch feat/x --message m --file README.md --dry-run' allow "git-writer wrapper"
  # Mesure du 2026-12-06 (ADR-0030) : le motif est ancre au debut de la
  # commande. Le risque « une copie ailleurs matche aussi » disparait : un
  # /tmp/x/etc/git-writer.sh ne matche plus l'allow. Le risque residuel est
  # l'inverse : le `*` qui suit le chemin accepte TOUS les arguments, donc la
  # validation qui compte reste celle du wrapper (branche, fichiers, index,
  # gate), pas le chemin d'invocation.
  expect_effect "$gw" 'bash /etc/git-writer.sh --branch x --message m --file README.md --dry-run' deny "git-writer prefixe bash"
  expect_effect "$gw" '/etc/git-writer.sh --branch x --message m --file README.md --dry-run' allow "git-writer sans prefixe"
  # Meme mesure (ADR-0030) : `cd … &&` place le wrapper dans un SECOND segment.
  # Le deny ne vient plus de l'ancre (le segment du wrapper y correspond) mais
  # de la segmentation : `cd /tmp` seul n'est couvert par aucune allow, donc la
  # ligne composee est refusee. Le resultat attendu ne change pas ; la raison,
  # si — c'est le modele qui se rapproche du runtime.
  expect_effect "$gw" 'cd /tmp && /etc/git-writer.sh --branch x --message m --file README.md --dry-run' deny "git-writer prefixe cd"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$gw" 'PATH=/tmp/x:$PATH /etc/git-writer.sh --branch x --message m --file README.md --dry-run' deny "git-writer prefixe PATH="
  # Segmentation (ADR-0030) : `; git push` ajoute un second segment. L'allow du
  # wrapper ne le couvre pas et `git push` tombe sur le deny global, donc la
  # ligne entiere est refusee — le comportement mesure du runtime.
  expect_effect "$gw" '/etc/git-writer.sh --branch x --message m --file README.md --dry-run; git push' deny "git-writer suffixe ; git push"
  # Risque residuel assume (ADR-0030) : `$(id)` n'est pas un separateur, il
  # reste dans le segment du wrapper, et le `*` qui suit le chemin couvre la
  # substitution. `shell` ne voit pas l'expansion ; ce que le wrapper valide,
  # ce sont ses arguments. memory-writer evite le cas par une ressource
  # litterale (le meme `$(id)` y sort `deny`, plus bas).
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$gw" '/etc/git-writer.sh --branch x --message m --file README.md --dry-run $(id)' allow "git-writer: substitution de commande dans le segment permis (risque residuel assume, ADR-0030 ; memory-writer l'evite par une ressource litterale)"

  # --- github-writer : wrapper API + denies credential/read ----------------
  jq -e '.mode == "subagent"' "$gh" >/dev/null || err "github-writer: mode subagent attendu"
  jq -e '.steps == 30' "$gh" >/dev/null || err "github-writer: steps 30 attendu"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$gh" >/dev/null \
    || err "github-writer: deny global absent en tete"
  count="$(jq '[.permissions[] | select(.action == "shell" and .effect == "allow")] | length' "$gh")"
  [ "$count" = "1" ] || err "github-writer: $count shell allow (un seul attendu)"
  jq -e --arg p '/etc/github-api.sh *' '[.permissions[] | select(.action == "shell" and .effect == "allow" and .resource == $p)] | length == 1' "$gh" >/dev/null \
    || err "github-writer: le shell allow ne cible pas exactement /etc/github-api.sh"
  # Le dispatch vit dans /etc/github-dispatch.sh, hors de la surface de l'agent
  # dont le seul shell allow reste /etc/github-api.sh (ADR-0071). Le mot est
  # absent du prompt comme de la configuration de l'agent.
  if grep -Eqi 'dispatch' "$gh"; then
    err "github-writer: le mot 'dispatch' figure dans l'agent (prompt ou config ; le wrapper dedie est hors de sa surface)"
  fi
  if grep -Eqi '\bdispatch\b' opencode_vscode/github-api.sh; then
    err "github-api.sh: 'dispatch' encore present (doit vivre dans /etc/github-dispatch.sh)"
  fi
  jq -e '[.permissions[] | select(.action == "edit")] | length == 0' "$gh" >/dev/null \
    || err "github-writer: une regle edit est presente"
  # L'agent transporte une requete : il n'a besoin d'aucun skill.
  jq -e '[.permissions[] | select(.action == "skill")] | length == 0' "$gh" >/dev/null \
    || err "github-writer: une regle skill est presente"
  jq -e '[.permissions[] | select(.action == "skill")] | length == 0' "$gw" >/dev/null \
    || err "git-writer: une regle skill est presente"
  # Portee reelle du read : le workspace et le corps sous /tmp/opencode, rien de
  # plus. Pas de `read *`, pas de `glob` (l'agent recoit le chemin du corps).
  jq -e '[.permissions[] | select(.action == "read" and .effect == "allow")] | length == 2' "$gh" >/dev/null \
    || err "github-writer: le read n'est pas limite aux deux allowlists"
  jq -e 'any(.permissions[]; .action == "read" and .effect == "allow" and .resource == "/share/opencode/*")' "$gh" >/dev/null \
    || err "github-writer: allow read /share/opencode/* absent"
  jq -e 'any(.permissions[]; .action == "read" and .effect == "allow" and .resource == "/tmp/opencode/*")' "$gh" >/dev/null \
    || err "github-writer: allow read /tmp/opencode/* absent"
  jq -e '[.permissions[] | select(.action == "read" and .effect == "allow" and .resource == "*")] | length == 0' "$gh" >/dev/null \
    || err "github-writer: allow read * encore present"
  jq -e '[.permissions[] | select(.action == "glob")] | length == 0' "$gh" >/dev/null \
    || err "github-writer: une regle glob est presente"
  jq -e '[.permissions[] | select(.action == "external_directory" and .effect == "allow" and .resource == "/tmp/opencode/*")] | length == 1' "$gh" >/dev/null \
    || err "github-writer: external_directory n'est pas limite a /tmp/opencode/*"
  jq -e 'any(.permissions[]; .action == "shell" and .effect == "deny" and .resource == "*git credential*")' "$gh" >/dev/null \
    || err "github-writer: deny shell 'git credential' absent"
  jq -e 'any(.permissions[]; .action == "read" and .effect == "deny" and .resource == "*/.git-credentials")' "$gh" >/dev/null \
    || err "github-writer: deny read '*/.git-credentials' absent"
  # `*secrets.yaml` ne couvre un chemin absolu que si `*` traverse les `/` ; le
  # deny `*/secrets.yaml` est la ceinture pour les deux lectures reelles.
  jq -e 'any(.permissions[]; .action == "read" and .effect == "deny" and .resource == "*/secrets.yaml")' "$gh" >/dev/null \
    || err "github-writer: deny read '*/secrets.yaml' absent"
  jq -e 'any(.permissions[]; .action == "read" and .effect == "deny" and .resource == "/data/home/.git-credentials")' "$gh" >/dev/null \
    || err "github-writer: deny read '/data/home/.git-credentials' absent"
  # Semantique « last match wins » : les denies `read` doivent suivre le dernier
  # allow `read`, sinon le allow l'emporte et la portee annoncee est fausse.
  read_allow_idx="$(jq -r '[.permissions | to_entries[] | select(.value.action == "read" and .value.effect == "allow") | .key] | max // -1' "$gh")"
  [ "$read_allow_idx" != "-1" ] || err "github-writer: allow read absent"
  out_of_order="$(jq -r --argjson a "$read_allow_idx" \
    '[.permissions | to_entries[] | select(.value.action == "read" and .value.effect == "deny" and .key <= $a) | .value.resource] | join(", ")' "$gh")"
  [ -z "$out_of_order" ] \
    || err "github-writer: deny read avant le dernier allow read (sans effet) : $out_of_order"
  expect_effect "$gh" 'git credential fill' deny "github-writer credential"
  expect_effect "$gh" 'git push origin feat' deny "github-writer git direct"
  expect_effect "$gh" '/etc/github-api.sh read Edenglish92/ha-opencode pulls' allow "github-writer wrapper"
  # Meme mesure (ADR-0030) cote github-writer : le prefixe `bash` sort de
  # l'ancre et tombe sur le deny global ; la meme commande sans prefixe passe.
  expect_effect "$gh" 'bash /etc/github-api.sh read Edenglish92/ha-opencode README.md --dry-run' deny "github-writer prefixe bash"
  expect_effect "$gh" '/etc/github-api.sh read Edenglish92/ha-opencode README.md --dry-run' allow "github-writer sans prefixe"
  expect_read_effect "$gh" '/data/home/.git-credentials' deny "github-writer read credentials"
  expect_read_effect "$gh" '/share/opencode/body.md' allow "github-writer read corps"
  expect_read_effect "$gh" '/tmp/opencode/body.md' allow "github-writer read corps tmp"
  expect_read_effect "$gh" '/share/opencode/x' allow "github-writer read workspace"
  expect_read_effect "$gh" '/tmp/opencode/x' allow "github-writer read tmp"
  expect_read_effect "$gh" '/config/secrets.yaml' deny "github-writer read secrets"
  expect_read_effect "$gh" '/share/opencode/secrets.yaml' deny "github-writer read secrets workspace"
  expect_read_effect "$gh" '/tmp/opencode/secrets.yaml' deny "github-writer read secrets tmp"
  expect_read_effect "$gh" '/data/x' deny "github-writer read data"
  expect_read_effect "$gh" '/etc/passwd' deny "github-writer read etc"
  expect_read_effect "$gh" '/proc/self/environ' deny "github-writer read proc"
  # Le wrapper est la seule commande autorisee, et la regle `shell` est ancree
  # sur le chemin : un prefixe (`cd`, `env`, `bash`) ou une redirection sort de
  # l'ancre et tombe sur le deny global. Le prompt doit le dire.
  grep -Fq 'première position' "$gh" \
    || err "github-writer: phrase d'invocation ancree absente du prompt"
  # La phrase entiere porte la regle : sans les trois fragments, le prompt peut
  # garder « premiere position » et perdre l'interdiction de prefixe.
  grep -Fq 'Appelle le wrapper **seul**' "$gh" \
    || err "github-writer: 'Appelle le wrapper **seul**' absent du prompt"
  grep -Fq 'Aucun préfixe' "$gh" \
    || err "github-writer: 'Aucun préfixe' absent du prompt"
  grep -Fq 'aucune redirection' "$gh" \
    || err "github-writer: 'aucune redirection' absente du prompt"

  # --- memory-writer : wrapper commit-only, allowlist fixe ----------------
  # Meme surface que git-writer : un seul shell allow, aucune lecture, aucun
  # edit. Le wrapper ne prend aucun chemin de fichier (allowlist interne).
  jq -e '.mode == "subagent"' "$mw" >/dev/null || err "memory-writer: mode subagent attendu"
  jq -e '.steps == 6' "$mw" >/dev/null || err "memory-writer: steps 6 attendu"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$mw" >/dev/null \
    || err "memory-writer: deny global absent en tete"
  mw_allows="$(jq '[.permissions[] | select(.effect == "allow")] | length' "$mw")"
  [ "$mw_allows" = "1" ] || err "memory-writer: $mw_allows allow (un seul attendu)"
  mw_shell="$(jq '[.permissions[] | select(.action == "shell" and .effect == "allow")] | length' "$mw")"
  [ "$mw_shell" = "1" ] || err "memory-writer: $mw_shell shell allow (un seul attendu)"
  # Ressource LITTERALE, sans wildcard : l'appariement porte sur la chaine
  # entiere et `shell` n'offre aucune syntaxe d'ancrage, donc un `*` final
  # accepterait n'importe quel suffixe (`; git push`, `$(id)`). Le chemin de
  # message est donc fixe et la permission couvre la commande exacte
  # (ADR-0034).
  mw_cmd='/etc/memory-writer.sh --message-file /tmp/opencode/memory-commit-msg.md'
  jq -e --arg p "$mw_cmd" '[.permissions[] | select(.action == "shell" and .effect == "allow" and .resource == $p)] | length == 1' "$mw" >/dev/null \
    || err "memory-writer: le shell allow n'est pas la commande litterale exacte"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow" and (.resource | contains("*")))] | length == 0' "$mw" >/dev/null \
    || err "memory-writer: le shell allow contient encore un wildcard"
  jq -e '[.permissions[] | select(.action == "read" or .action == "glob" or .action == "edit" or .action == "external_directory" or .action == "skill")] | length == 0' "$mw" >/dev/null \
    || err "memory-writer: une permission read/glob/edit/external/skill est presente"
  # La commande litterale exacte passe. `; git push` ajoute un segment non
  # couvert, donc la ligne est refusee par la segmentation ; `$(id)` reste dans
  # le segment mais rend la chaine non correspondante au motif litteral (aucun
  # wildcard), d'ou le deny par l'ancre de fin (ADR-0034).
  expect_effect "$mw" "$mw_cmd" allow "memory-writer commande litterale"
  expect_effect "$mw" "$mw_cmd; git push -u origin master" deny "memory-writer suffixe ; git push"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$mw" "$mw_cmd \$(id)" deny "memory-writer suffixe \$(id)"
  expect_effect "$mw" 'git push origin feat' deny "memory-writer git direct"
  expect_effect "$mw" 'git credential fill' deny "memory-writer credential"
  # Meme mesure qu'ADR-0030 : un prefixe colle au wrapper (`bash`, `PATH=`) sort
  # de l'ancre et tombe sur le deny global ; `cd /tmp &&` est refuse parce que
  # `cd /tmp` forme un segment non couvert. Le prompt le dit, et le wrapper
  # refuse en plus de lui-meme.
  expect_effect "$mw" "bash $mw_cmd" deny "memory-writer prefixe bash"
  expect_effect "$mw" "cd /tmp && $mw_cmd" deny "memory-writer prefixe cd"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$mw" "PATH=/tmp/x:\$PATH $mw_cmd" deny "memory-writer prefixe PATH="
  # Le prompt porte l'interface exacte du wrapper : invocation seule, chemin de
  # message FIXE (fichier prepare par l'appelant, non cree ni lu par l'agent),
  # absence de --dry-run, aucun prefixe ni enchainement, commit sans push.
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'Appelle le wrapper **seul**, sans `cd` ni `workdir` : il se place lui-même dans le dépôt.' "$mw" \
    || err "memory-writer: phrase d'invocation seule absente du prompt"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'Le fichier de message a un chemin fixe, `/tmp/opencode/memory-commit-msg.md`' "$mw" \
    || err "memory-writer: phrase du chemin de message fixe absente du prompt"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'Tu n'\''as pas `--dry-run`' "$mw" \
    || err "memory-writer: phrase « pas de --dry-run » absente du prompt"
  grep -Fq 'Aucun préfixe, aucune redirection, aucun enchaînement de commandes.' "$mw" \
    || err "memory-writer: phrase aucun prefixe/redirection/enchainement absente du prompt"
  grep -Fq 'Le wrapper commite et ne pousse jamais ; rends le SHA et la liste des fichiers.' "$mw" \
    || err "memory-writer: phrase commit sans push absente du prompt"
  # Wrapper : interpreteur et PATH figes, environnement assaini, config git
  # globale et hooks neutralises (voir ADR-0034).
  grep -Fqx '#!/bin/bash -p' opencode_vscode/memory-writer.sh \
    || err "memory-writer.sh: shebang '#!/bin/bash -p' absent"
  grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' opencode_vscode/memory-writer.sh \
    || err "memory-writer.sh: PATH epingle absent"
  grep -Fq 'done < <(compgen -e)' opencode_vscode/memory-writer.sh \
    || err "memory-writer.sh: assainissement par compgen -e absent"
  grep -Fqx 'HOME=/data/home' opencode_vscode/memory-writer.sh \
    || err "memory-writer.sh: HOME=/data/home absent"
  grep -Fqx 'export GIT_CONFIG_GLOBAL=/dev/null' opencode_vscode/memory-writer.sh \
    || err "memory-writer.sh: GIT_CONFIG_GLOBAL=/dev/null absent"
  for opt in 'core.hooksPath=/dev/null' 'core.fsmonitor=false' 'core.pager=cat' \
             'core.attributesFile=/dev/null' '--no-optional-locks'; do
    grep -Fq -- "$opt" opencode_vscode/memory-writer.sh \
      || err "memory-writer.sh: option GIT_SAFE '$opt' absente"
  done
  # Gate documentaire (ADR-0038) : l'ancre GATE= est stable (les tests y
  # substituent une fausse gate). Les six reglages sont exiges dans les deux
  # blocs d'appel, extraits separement : une assertion sur le fichier entier ne
  # distinguerait pas le dry-run de l'appel reel, et un reglage retire de l'un
  # resterait couvert par l'autre.
  grep -Fqx 'GATE=/etc/review-gate.sh' opencode_vscode/memory-writer.sh \
    || err "memory-writer.sh: ancre 'GATE=/etc/review-gate.sh' absente"
  gate_dry_block="$(awk '/print_cmd env "REVIEW_GATE_NO_REUSE=1"/{on=1} on{print} on && /precommit master$/{exit}' opencode_vscode/memory-writer.sh)"
  gate_real_block="$(awk '/gate_out="\$\(env "REVIEW_GATE_NO_REUSE=1"/{on=1} on{print} on && /2>&1\)"/{exit}' opencode_vscode/memory-writer.sh)"
  if [ -z "$gate_dry_block" ] || [ -z "$gate_real_block" ]; then
    err "memory-writer.sh: bloc d'appel de la gate introuvable (dry-run ou reel)"
  else
    for setting in \
      'REVIEW_GATE_AGENT=docs-checker' \
      'REVIEW_GATE_VERDICT=DOC_CHECK' \
      'REVIEW_GATE_PROMPT=/etc/review-gate-docs-prompt.txt' \
      'REVIEW_GATE_RISKS=none' \
      'REVIEW_GATE_RECEIPT_DIR=.git/doccheck' \
      'REVIEW_GATE_NO_STAGE=1'; do
      grep -Fq -- "$setting" <<<"$gate_dry_block" \
        || err "memory-writer.sh: dry-run sans $setting"
      grep -Fq -- "$setting" <<<"$gate_real_block" \
        || err "memory-writer.sh: appel reel sans $setting"
    done
  fi
  grep -Fq 'COPY review-gate-docs-prompt.txt /etc/review-gate-docs-prompt.txt' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY review-gate-docs-prompt.txt absent"
  [ -f opencode_vscode/review-gate-docs-prompt.txt ] \
    || err "opencode_vscode/review-gate-docs-prompt.txt absent"
  # Le corps du prompt docs ne porte pas la ligne de verdict : la gate l'ajoute
  # avec le marqueur parametre (ADR-0038). Le marqueur peut toutefois y etre
  # nomme en prose (definition d'un constat bloquant) ; c'est la consigne
  # « Termine par ... » qui doit rester absente.
  # shellcheck disable=SC2016  # motif litteral avec accents graves
  if grep -Fq 'Termine par `DOC_CHECK' opencode_vscode/review-gate-docs-prompt.txt; then
    err "review-gate-docs-prompt.txt: consigne de verdict presente (la gate l'ajoute)"
  fi
  # Un diff joint illisible doit etre un constat bloquant : sans cette phrase, la
  # queue mecanique de la gate (BLOCK ssi un constat est bloquant) rendrait PASS.
  grep -Fq "c'est un constat bloquant" opencode_vscode/review-gate-docs-prompt.txt \
    || err "review-gate-docs-prompt.txt: diff illisible non classe bloquant"
  # Perimetre de la gate (ADR-0039) : une affirmation d'etat ou d'historique ne
  # se prouve pas par un fichier et n'est donc pas jugee ; un chemin refuse par
  # permission est signale, jamais bloquant. Seules les affirmations de
  # comportement restent bloquantes sans preuve.
  grep -Fq "affirmation d'état ou d'historique" opencode_vscode/review-gate-docs-prompt.txt \
    || err "review-gate-docs-prompt.txt: perimetre etat/historique absent"
  grep -Fq "ne la juge pas, ni dans un sens ni dans l'autre" opencode_vscode/review-gate-docs-prompt.txt \
    || err "review-gate-docs-prompt.txt: consigne de non-jugement de l'etat absente"
  grep -Fq "Un chemin refusé par permission se signale comme tel et n'est pas un constat bloquant" opencode_vscode/review-gate-docs-prompt.txt \
    || err "review-gate-docs-prompt.txt: chemin refuse par permission non declare non bloquant"
  grep -Fq "Seules les affirmations de comportement restent bloquantes sans preuve" opencode_vscode/review-gate-docs-prompt.txt \
    || err "review-gate-docs-prompt.txt: restriction du blocage aux affirmations de comportement absente"
  # Integration : image, option, fusion run.sh et profils.
  grep -Fq 'COPY memory-writer.sh /etc/memory-writer.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY memory-writer.sh absent"
  grep -Eq '^RUN chmod \+x .*/etc/memory-writer\.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: /etc/memory-writer.sh absent du chmod"
  grep -Fq 'MEMORY_WRITER_AGENT=' opencode_vscode/run.sh \
    || err "run.sh: variable MEMORY_WRITER_AGENT absente"
  grep -Fq -- '--slurpfile memory_writerfile /etc/memory-writer-agent.json' opencode_vscode/run.sh \
    || err "run.sh: slurpfile memory-writer absent"
  grep -Fq '.agents["memory-writer"]' opencode_vscode/run.sh \
    || err "run.sh: fusion memory-writer absente"
  grep -Eq '^[[:space:]]*memory_writer_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: memory_writer_agent_enabled n'est pas true"
  grep -Eq '^[[:space:]]*memory_writer_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_ro/config.yaml \
    || err "config.yaml ro: memory_writer_agent_enabled n'est pas false"
  grep -Eq '^[[:space:]]*memory_writer_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_famille/config.yaml \
    || err "config.yaml famille: memory_writer_agent_enabled n'est pas false"

  # --- builtin_agents : option et fusion run.sh ---------------------------
  # Meme valeur par defaut dans les deux profils : la configuration livree est
  # inchangee ; `read_only` ecrit disabled: true, `full` disabled: false, pour
  # qu un retour a full efface le true precedent (ADR-0036).
  for f in opencode_vscode/config.yaml opencode_vscode_ro/config.yaml; do
    grep -Eq '^[[:space:]]*builtin_agents:[[:space:]]*full[[:space:]]*$' "$f" \
      || err "$f: builtin_agents n'est pas full par defaut"
    grep -Eq '^[[:space:]]*builtin_agents:[[:space:]]*list\(full\|read_only\)[[:space:]]*$' "$f" \
      || err "$f: schema builtin_agents list(full|read_only) absent"
  done
  # L'accord avant ecriture sous /config est le defaut du profil rw (ADR-0035) ;
  # le profil ro garde false (le montage refuse l'ecriture).
  grep -Eq '^[[:space:]]*hardening_ask_config_edit:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: hardening_ask_config_edit n'est pas true"
  grep -Eq '^[[:space:]]*hardening_ask_config_edit:[[:space:]]*false[[:space:]]*$' opencode_vscode_ro/config.yaml \
    || err "config.yaml ro: hardening_ask_config_edit n'est pas false"
  grep -Fq 'BUILTIN_AGENTS=' opencode_vscode/run.sh \
    || err "run.sh: lecture de l'option builtin_agents absente"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq -- '--argjson builtin_read_only "$BUILTIN_READ_ONLY"' opencode_vscode/run.sh \
    || err "run.sh: argjson builtin_read_only absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '.agents.build = ((.agents.build // {}) + {disabled: $builtin_read_only})' opencode_vscode/run.sh \
    || err "run.sh: ecriture de build absente"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '.agents.general = ((.agents.general // {}) + {disabled: $builtin_read_only})' opencode_vscode/run.sh \
    || err "run.sh: ecriture de general absente"

  # --- orchestrator : deny plus specifique apres l'allow ------------------
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$orch" >/dev/null \
    || err "orchestrator: deny global absent en tete"
  # Route vers memory-writer : entree exacte, au meme format que git-writer et
  # github-writer. L'emission reelle est filtree par gate_subagents dans run.sh
  # (assertion statique plus bas, ligne de fusion memory-writer) : cette regle
  # n'expose la route que si l'agent est actif.
  jq -e 'any(.permissions[]; .action == "subagent" and .resource == "memory-writer" and .effect == "allow")' "$orch" >/dev/null \
    || err "orchestrator: allow subagent memory-writer absent"
  jq -e 'any(.permissions[]; .action == "shell" and .effect == "deny" and .resource == "*opencode api get*/api/config*")' "$orch" >/dev/null \
    || err "orchestrator: deny shell '*opencode api get*/api/config*' absent"
  # La derniere regle gagnante doit refuser `/api/config` et laisser passer le
  # reste de `opencode api get` : le deny ne mord que s'il suit l'allow.
  expect_effect "$orch" 'opencode api get /api/config' deny "orchestrator api config"
  expect_effect "$orch" 'opencode api get /api/agent' allow "orchestrator api agent"

  # --- docs-checker : read/glob partout sauf les chemins refuses ----------
  # LIMITE DU MODELE, mesuree le 2026-12-06 : le repertoire de travail d'un
  # docs-checker est /share/opencode, donc les fichiers du workspace lui
  # arrivent en chemin RELATIF. Aucun allow absolu ne couvre cette forme, et un
  # allow etroit ne peut pas exprimer « le workspace ». La portee est donc
  # portee par `read *`/`glob *` en allow, puis par des denies places APRES.
  # Ce script compare des chaines (bash `==` sur un motif glob) : il prouve
  # l'ordre et la presence des denies, PAS l'evaluation relative du runtime. Un
  # deny mal ordonne est attrape ; un deny qui ne mordrait pas a l'execution ne
  # l'est pas ici.
  jq -e '.mode == "subagent"' "$dc" >/dev/null || err "docs-checker: mode subagent attendu"
  jq -e '.steps == 40' "$dc" >/dev/null || err "docs-checker: steps 40 attendu"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$dc" >/dev/null \
    || err "docs-checker: deny global absent en tete"
  # Aucun shell, edit, sous-agent, MCP ni web : read/glob/skill/
  # external_directory seulement.
  jq -e '[.permissions[] | select(.action == "shell" or .action == "edit" or .action == "subagent" or (.action | startswith("ha-mcp_")) or (.action | startswith("web")))] | length == 0' "$dc" >/dev/null \
    || err "docs-checker: shell/edit/MCP/web/sous-agent present"
  # read et glob : un seul allow, sur `*`.
  for act in read glob; do
    jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow")] | length == 1' "$dc" >/dev/null \
      || err "docs-checker: allow $act doit etre unique"
    jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow" and .resource == "*")] | length == 1' "$dc" >/dev/null \
      || err "docs-checker: allow $act * absent"
  done
  jq -e '[.permissions[] | select(.action == "skill" and .effect == "allow" and .resource == "*")] | length == 1' "$dc" >/dev/null \
    || err "docs-checker: allow skill * absent"
  # external_directory : deux arbres x deux formes (nue et `/*`), quatre allow.
  # La forme nue ouvre la racine elle-meme, `/*` ne couvre que les enfants.
  jq -e '[.permissions[] | select(.action == "external_directory" and .effect == "allow")] | length == 4' "$dc" >/dev/null \
    || err "docs-checker: external_directory n'a pas quatre allow (deux arbres, deux formes)"
  for tree in '/share/opencode' '/share/opencode/*' '/share/ha-opencode' '/share/ha-opencode/*'; do
    jq -e --arg r "$tree" 'any(.permissions[]; .action == "external_directory" and .effect == "allow" and .resource == $r)' "$dc" >/dev/null \
      || err "docs-checker: allow external_directory $tree absent"
  done
  # Denies critiques, pour read ET pour glob : un `*` en allow les ecraserait
  # s'ils passaient avant, d'ou le controle d'ordre juste apres.
  for act in read glob; do
    for deny in '/share/opencode/opencode.json' '/share/opencode/opencode.jsonc' \
                '/share/opencode/.opencode' '/share/opencode/.opencode/*' \
                'opencode.json' 'opencode.jsonc' '.opencode' '.opencode/*' \
                '/config/*' '/data/*' '/etc/*' '/proc/*' '/sys/*' \
                '*secrets.yaml' '*/secrets.yaml' '*/.storage' '*/.storage/*' \
                '*/.git' '*/.git/*' '*/.git-credentials' '/data/home/.git-credentials' \
                '*.env' '*.env.*'; do
      jq -e --arg a "$act" --arg r "$deny" \
        'any(.permissions[]; .action == $a and .effect == "deny" and .resource == $r)' "$dc" >/dev/null \
        || err "docs-checker: deny $act $deny absent"
    done
    # « last match wins » : tous les denies de l'action doivent suivre son
    # unique allow, sinon le `*` l'emporte et la portee annoncee est fausse.
    allow_idx="$(jq -r --arg a "$act" \
      '[.permissions | to_entries[] | select(.value.action == $a and .value.effect == "allow") | .key] | max // -1' "$dc")"
    [ "$allow_idx" != "-1" ] || err "docs-checker: allow $act absent"
    out_of_order="$(jq -r --arg a "$act" --argjson i "$allow_idx" \
      '[.permissions | to_entries[] | select(.value.action == $a and .value.effect == "deny" and .key < $i) | .value.resource] | join(", ")' "$dc")"
    [ -z "$out_of_order" ] \
      || err "docs-checker: deny $act avant l'allow $act (sans effet) : $out_of_order"
  done
  expect_read_effect "$dc" '/share/opencode/PLAN-ADDON.md' allow "docs-checker read workspace"
  expect_read_effect "$dc" '/share/ha-opencode/DOCS.md' allow "docs-checker read depot"
  expect_read_effect "$dc" '/share/opencode/opencode.json' deny "docs-checker read config projet"
  expect_read_effect "$dc" '/etc/passwd' deny "docs-checker read etc"
  expect_read_effect "$dc" '/data/options.json' deny "docs-checker read data"
  expect_read_effect "$dc" '/share/opencode/.opencode/skills/x/SKILL.md' deny "docs-checker read .opencode"
  expect_read_effect "$dc" '/share/opencode/secrets.yaml' deny "docs-checker read secret workspace"
  expect_read_effect "$dc" '/share/ha-opencode/.storage/x' deny "docs-checker read storage"
  expect_read_effect "$dc" '/data/home/.git-credentials' deny "docs-checker read credentials data"
  # `.git` n'est pas de la documentation : le deny de fin de liste doit gagner.
  expect_read_effect "$dc" '/share/ha-opencode/.git/config' deny "docs-checker read .git"
  expect_read_effect "$dc" '/share/ha-opencode/DOCS.md' allow "docs-checker read doc hors .git"
  # Formes RELATIVES du repertoire de travail `/share/opencode` (le cas que la
  # revue a trouve) : `*/.git/*` exige un `/` devant `.git`, donc `.git/config`
  # ne rencontrait que le allow `*`. Les denies `.git` et `.git/*` nus le
  # couvrent.
  expect_read_effect "$dc" '.git/config' deny "docs-checker read .git relatif"
  # `*/.git-credentials` exerce hors de `/data/*` : la forme nue ne couvre pas
  # ce chemin, c'est le motif `*/` qui le porte.
  expect_read_effect "$dc" '/share/ha-opencode/.git-credentials' deny "docs-checker read credentials depot"
  # Forme `./` : ni `opencode.json` nu ni le chemin absolu ne couvrent
  # `./opencode.json`.
  expect_read_effect "$dc" './opencode.json' deny "docs-checker read config projet ./"
  grep -Fq 'DOC_CHECK: PASS' "$dc" || err "docs-checker: sortie DOC_CHECK: PASS absente"
  grep -Fq 'DOC_CHECK: BLOCK' "$dc" || err "docs-checker: sortie DOC_CHECK: BLOCK absente"
  grep -Fq 'AUCUNE PREUVE' "$dc" || err "docs-checker: regle AUCUNE PREUVE absente"
  grep -Fq 'fichier:ligne' "$dc" || err "docs-checker: regle fichier:ligne absente"

  # --- playwright : captures locales, un seul shell allow ancre -------------
  # Aucun edit, aucun MCP HA, aucun skill ni sous-agent : read/glob bornes et
  # un seul shell allow sur le wrapper /etc/playwright-capture.sh (ADR-0046).
  jq -e '.mode == "subagent"' "$pw" >/dev/null || err "playwright: mode subagent attendu"
  jq -e '.steps == 10' "$pw" >/dev/null || err "playwright: steps 10 attendu"
  jq -e '.model == "opencode-go/deepseek-v4.1-flash#low"' "$pw" >/dev/null \
    || err "playwright: model opencode-go/deepseek-v4.1-flash#low absent"
  jq -e '((has("variant") or has("request")) | not)' "$pw" >/dev/null \
    || err "playwright: champ de modele concurrent (variant/request) present"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$pw" >/dev/null \
    || err "playwright: deny global absent en tete"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow")] | length == 1' "$pw" >/dev/null \
    || err "playwright: un seul shell allow attendu"
  jq -e 'any(.permissions[]; .action == "shell" and .effect == "allow" and .resource == "/etc/playwright-capture.sh*")' "$pw" >/dev/null \
    || err "playwright: allow shell /etc/playwright-capture.sh* absent"
  jq -e '[.permissions[] | select(.action == "edit" or .action == "subagent" or .action == "skill" or .action == "question" or (.action | startswith("ha-mcp_")) or (.action | startswith("web")))] | length == 0' "$pw" >/dev/null \
    || err "playwright: edit/sous-agent/skill/MCP/web present"
  for act in read glob; do
    jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow" and .resource == "*")] | length == 1' "$pw" >/dev/null \
      || err "playwright: allow $act * absent ou multiple"
    for deny in '/share/opencode/opencode.json' '/share/opencode/opencode.jsonc' \
                '/share/opencode/.opencode' '/share/opencode/.opencode/*' \
                'opencode.json' 'opencode.jsonc' '.opencode' '.opencode/*' \
                './opencode.json' './opencode.jsonc' './.opencode' './.opencode/*' \
                '/config/*' '/data/*' '/etc/*' '/proc/*' '/sys/*' \
                '*secrets.yaml' '*/secrets.yaml' \
                '*/.storage' '*/.storage/*' '.storage' '.storage/*' \
                '*/.git' '*/.git/*' '.git' '.git/*' \
                '*/.git-credentials' '.git-credentials' '/data/home/.git-credentials' \
                '*.env' '*.env.*' '.env' '.env.*'; do
      jq -e --arg a "$act" --arg r "$deny" \
        'any(.permissions[]; .action == $a and .effect == "deny" and .resource == $r)' "$pw" >/dev/null \
        || err "playwright: deny $act $deny absent"
    done
    allow_idx="$(jq -r --arg a "$act" \
      '[.permissions | to_entries[] | select(.value.action == $a and .value.effect == "allow") | .key] | max // -1' "$pw")"
    out_of_order="$(jq -r --arg a "$act" --argjson i "$allow_idx" \
      '[.permissions | to_entries[] | select(.value.action == $a and .value.effect == "deny" and .key < $i) | .value.resource] | join(", ")' "$pw")"
    [ -z "$out_of_order" ] \
      || err "playwright: deny $act avant l'allow $act (sans effet) : $out_of_order"
  done
  for tree in '/share/opencode' '/share/opencode/*'; do
    jq -e --arg r "$tree" 'any(.permissions[]; .action == "external_directory" and .effect == "allow" and .resource == $r)' "$pw" >/dev/null \
      || err "playwright: allow external_directory $tree absent"
  done
  expect_read_effect "$pw" '/share/opencode/presentations/cyber-2026-12/capture/CAPTURE.md' allow "playwright read workspace"
  expect_read_effect "$pw" '/config/configuration.yaml' deny "playwright read config"
  expect_read_effect "$pw" '/etc/passwd' deny "playwright read etc"
  expect_read_effect "$pw" '/share/opencode/secrets.yaml' deny "playwright read secrets"
  expect_read_effect "$pw" '/share/opencode/.git/config' deny "playwright read .git absolu"
  expect_read_effect "$pw" '.git/config' deny "playwright read .git relatif"
  expect_read_effect "$pw" '.git-credentials' deny "playwright read .git-credentials relatif"
  expect_read_effect "$pw" 'opencode.json' deny "playwright read config projet relatif"
  expect_read_effect "$pw" './opencode.json' deny "playwright read config projet ./"
  expect_read_effect "$pw" '.opencode/skills/x/SKILL.md' deny "playwright read .opencode relatif"
  expect_read_effect "$pw" '/share/opencode/opencode.json' deny "playwright read config projet absolu"
  expect_effect "$pw" '/etc/playwright-capture.sh' allow "playwright wrapper sans argument"
  expect_effect "$pw" '/etc/playwright-capture.sh --only s01,s05 --no-mobile' allow "playwright wrapper"
  expect_effect "$pw" 'bash /etc/playwright-capture.sh --only s01' deny "playwright prefixe bash"
  expect_effect "$pw" '/etc/playwright-capture.sh --only s01; git push' deny "playwright suffixe ; git push"
  expect_effect "$pw" 'node /share/opencode/presentations/cyber-2026-12/capture/shoot.mjs' deny "playwright node direct"
  expect_effect "$pw" '/share/opencode/presentations/cyber-2026-12/capture/shoot.mjs' deny "playwright script direct"
  expect_effect "$pw" 'git status' deny "playwright git"
  # Wrapper et image (ADR-0046).
  [ -f opencode_vscode/playwright-capture.sh ] || err "opencode_vscode/playwright-capture.sh absent"
  grep -Fqx '#!/bin/bash -p' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: shebang '#!/bin/bash -p' absent"
  grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: PATH epingle absent"
  grep -Fq 'SCRIPT=/share/opencode/presentations/cyber-2026-12/capture/shoot.mjs' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: script fixe absent"
  grep -Fq 'PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: PLAYWRIGHT_BROWSERS_PATH absent"
  grep -Fq -- '--deck|--deck=*|--out|--out=*' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: refus de --deck/--out absent"
  grep -Fq 'A-Za-z0-9_-]*(,[A-Za-z0-9][A-Za-z0-9_-]*)*$' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: validation stricte de --only absente"
  # Sous-commandes page/pdf/office (ADR-0047) : script generique, confinement
  # realpath + .git, sortie fixes captures/, binaires verifies.
  grep -Fq 'GENERIC_SCRIPT=/etc/playwright-capture.mjs' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: GENERIC_SCRIPT=/etc/playwright-capture.mjs absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'realpath -e -- "$raw"' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: confinement realpath -e absent"
  grep -Fq '*/.git|*/.git/*) die "chemin interdit (.git)' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: refus .git absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'OUT_DIR="$WORKSPACE/captures"' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: sortie fixe captures/ absente"
  grep -Fq 'pdftoppm introuvable' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: message pdftoppm absent"
  grep -Fq 'soffice introuvable' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: message soffice absent"
  grep -Fq 'prepare_out_dir()' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: validation du dossier de sortie absente"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'if [ -L "$OUT_DIR" ]; then' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: refus du captures/ symlink absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq -- '--root "$WS_REAL"' opencode_vscode/playwright-capture.sh \
    || err "playwright-capture.sh: racine --root transmise au script absente"
  [ -f opencode_vscode/playwright-capture.mjs ] || err "opencode_vscode/playwright-capture.mjs absent"
  grep -Fq 'route.abort()' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: blocage des requetes non locales absent"
  grep -Fq "context.route('**/*'" opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: routeur sur le contexte absent"
  grep -Fq 'context.routeWebSocket' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: coupure des WebSockets absente"
  grep -Fq 'fileURLToPath' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: confinement file: par chemin absent"
  grep -Fq '^(data|blob):' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: liste data/blob absente"
  grep -Fq 'resolveRoot(args.root)' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: racine --root non utilisee"
  grep -Fq "createHash('sha256')" opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: discriminant de nom de sortie absent"
  grep -Fq "'--no-sandbox'" opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: option --no-sandbox absente"
  grep -Fq "spawnSync('pdfinfo'" opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: appel pdfinfo absent"
  grep -Fq "spawnSync(" opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: spawnSync absent"
  grep -Fq "'soffice'" opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: appel soffice absent"
  grep -Fq 'mkdtemp' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: repertoire temporaire absent"
  grep -Fq 'rmSync(tmpDir' opencode_vscode/playwright-capture.mjs \
    || err "playwright-capture.mjs: nettoyage du temporaire absent"
  grep -Fq 'COPY playwright-capture.mjs /etc/playwright-capture.mjs' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY playwright-capture.mjs absent"
  grep -Fq 'node --check /etc/playwright-capture.mjs' opencode_vscode/Dockerfile \
    || err "Dockerfile: node --check playwright-capture.mjs absent"
  for pkg in poppler-utils libreoffice-impress fonts-dejavu-core; do
    grep -Fq "$pkg" opencode_vscode/Dockerfile \
      || err "Dockerfile: paquet $pkg absent"
  done
  jq -e '.system | contains("office") and contains("page")' "$pw" >/dev/null \
    || err "playwright: prompt sans les sous-commandes page/office"
  jq -e '.system | contains("deck, HTML/SVG/image, PDF, PPTX/ODP")' "$orch" >/dev/null \
    || err "orchestrator: ligne de routage captures elargies absente"
  [ -f docs/adr/0047-playwright-broader-scope.md ] || err "docs/adr/0047-playwright-broader-scope.md absent"
  grep -Fq '[0047](0047-playwright-broader-scope.md)' docs/adr/README.md \
    || err "docs/adr/README.md: ligne 0047 absente"
  [ -f scripts/test-playwright-capture.sh ] || err "scripts/test-playwright-capture.sh absent"
  grep -Eq '^ARG NODE_VERSION=[0-9]+\.[0-9]+\.[0-9]+$' opencode_vscode/Dockerfile \
    || err "Dockerfile: NODE_VERSION epingle x.y.z absent"
  grep -Fq 'COPY package.json package-lock.json /opt/playwright/' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY package.json/package-lock.json absent"
  grep -Fq 'npm ci --prefix /opt/playwright' opencode_vscode/Dockerfile \
    || err "Dockerfile: npm ci absent"
  # Blocs apt (ADR-0074) : DEBIAN_FRONTEND=noninteractive en tete des deux RUN
  # apt, jamais en ENV global, et apt-get -y upgrade dans le premier.
  if [ "$(grep -cF 'RUN export DEBIAN_FRONTEND=noninteractive' opencode_vscode/Dockerfile)" -ne 2 ]; then
    err "Dockerfile: export DEBIAN_FRONTEND=noninteractive attendu sur les deux blocs RUN apt (ADR-0074)"
  fi
  if grep -Eq '^[[:space:]]*ENV[[:space:]].*DEBIAN_FRONTEND' opencode_vscode/Dockerfile; then
    err "Dockerfile: DEBIAN_FRONTEND ne doit pas etre un ENV global"
  fi
  grep -Fq 'apt-get -y upgrade' opencode_vscode/Dockerfile \
    || err "Dockerfile: apt-get upgrade du build absent (ADR-0074)"
  # Bloc npm (ADR-0074) : awk reconstruit chaque instruction RUN (continuations
  # jointes) ; le RUN qui porte npm ci doit supprimer npm/npx, reinitialiser le
  # cache hash (hash -r) puis controler l'absence de npm et npx, dans cet ordre.
  npm_run="$(awk '
    function emit() { if (cur != "") { print cur; cur="" } }
    /^RUN[[:space:]]/ {
      emit()
      cur = $0
      if (cur !~ /\\[[:space:]]*$/) emit()
      next
    }
    cur != "" {
      sub(/\\[[:space:]]*$/, "", cur)
      cur = cur " " $0
      if ($0 !~ /\\[[:space:]]*$/) emit()
      next
    }
    { emit() }
    END { emit() }
  ' opencode_vscode/Dockerfile | grep -F 'npm ci --prefix /opt/playwright' | head -n 1 || true)"
  if [ -z "$npm_run" ]; then
    err "Dockerfile: aucun bloc RUN ne porte npm ci --prefix /opt/playwright"
  else
    case "$npm_run" in
      *'rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx'*) ;;
      *) err "Dockerfile: retrait de npm/npx absent du RUN qui porte npm ci (ADR-0074)" ;;
    esac
    case "$npm_run" in
      *'hash -r'*) ;;
      *) err "Dockerfile: hash -r absent du RUN qui porte npm ci (ADR-0074)" ;;
    esac
    case "$npm_run" in
      *'command -v npm'*) ;;
      *) err "Dockerfile: controle command -v npm absent du RUN qui porte npm ci (ADR-0074)" ;;
    esac
    case "$npm_run" in
      *'command -v npx'*) ;;
      *) err "Dockerfile: controle command -v npx absent du RUN qui porte npm ci (ADR-0074)" ;;
    esac
    if ! printf '%s\n' "$npm_run" | awk '
      {
        ci = index($0, "npm ci --prefix /opt/playwright")
        rm = index($0, "rm -rf /usr/local/lib/node_modules/npm")
        h = index($0, "hash -r")
        vnpm = index($0, "command -v npm")
        exit !(ci > 0 && rm > ci && h > rm && h < vnpm)
      }'; then
      err "Dockerfile: retrait de npm, puis hash -r avant command -v npm, doivent suivre npm ci dans le meme RUN (ADR-0074)"
    fi
  fi
  [ -f opencode_vscode/package-lock.json ] || err "opencode_vscode/package-lock.json absent"
  jq -e '.dependencies.playwright | test("^[0-9]+\\.[0-9]+\\.[0-9]+$")' opencode_vscode/package.json >/dev/null \
    || err "package.json: playwright epingle x.y.z absent"
  jq -e '.dependencies.pptxgenjs | test("^[0-9]+\\.[0-9]+\\.[0-9]+$")' opencode_vscode/package.json >/dev/null \
    || err "package.json: pptxgenjs epingle x.y.z absent"
  grep -Fq 'ln -s /opt/playwright/node_modules /node_modules' opencode_vscode/Dockerfile \
    || err "Dockerfile: lien /node_modules absent"
  grep -Fq 'PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright' opencode_vscode/Dockerfile \
    || err "Dockerfile: PLAYWRIGHT_BROWSERS_PATH absent"
  grep -Fq 'COPY config/playwright-agent.json /etc/playwright-agent.json' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY playwright-agent.json absent"
  grep -Fq 'COPY playwright-capture.sh /etc/playwright-capture.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY playwright-capture.sh absent"
  jq -e 'any(.permissions[]; .action == "subagent" and .resource == "playwright" and .effect == "allow")' "$orch" >/dev/null \
    || err "orchestrator: allow subagent playwright absent"
  grep -Fq 'PLAYWRIGHT_AGENT=' opencode_vscode/run.sh \
    || err "run.sh: variable PLAYWRIGHT_AGENT absente"
  grep -Fq -- '--slurpfile playwrightfile /etc/playwright-agent.json' opencode_vscode/run.sh \
    || err "run.sh: slurpfile playwright absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq -- '--argjson playwright "$PLAYWRIGHT_AGENT"' opencode_vscode/run.sh \
    || err "run.sh: argjson playwright absent"
  grep -Fq '.agents.playwright' opencode_vscode/run.sh \
    || err "run.sh: fusion playwright absente"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'or (.resource == "playwright" and $playwright)' opencode_vscode/run.sh \
    || err "run.sh: gate_subagents playwright absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '.agents.playwright |= with_ask_shell(.)' opencode_vscode/run.sh \
    || err "run.sh: conversion with_ask_shell playwright absente"
  for f in opencode_vscode/config.yaml opencode_vscode_ro/config.yaml; do
    grep -Eq '^[[:space:]]*playwright_agent_enabled:[[:space:]]*true[[:space:]]*$' "$f" \
      || err "$f: playwright_agent_enabled n'est pas true"
    grep -Eq '^[[:space:]]*playwright_agent_enabled:[[:space:]]*bool[[:space:]]*$' "$f" \
      || err "$f: schema playwright_agent_enabled bool absent"
  done

  # --- image : generation Workers AI, un seul shell allow litteral --------
  # Sous-agent dedie (ADR-0081) : lecture/glob/edition limites au dossier
  # images/ du workspace, un seul shell allow litteral /etc/atelier-image.sh,
  # aucun MCP/skill/sous-agent/web/external_directory.
  jq -e '.mode == "subagent"' "$img" >/dev/null || err "image: mode subagent attendu"
  jq -e '.steps == 10' "$img" >/dev/null || err "image: steps 10 attendu"
  jq -e '.model == "opencode-go/deepseek-v4.1-flash#low"' "$img" >/dev/null \
    || err "image: model opencode-go/deepseek-v4.1-flash#low absent"
  jq -e '((has("variant") or has("request")) | not)' "$img" >/dev/null \
    || err "image: champ de modele concurrent (variant/request) present"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$img" >/dev/null \
    || err "image: deny global absent en tete"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow")] | length == 1' "$img" >/dev/null \
    || err "image: un seul shell allow attendu"
  jq -e 'any(.permissions[]; .action == "shell" and .effect == "allow" and .resource == "/etc/atelier-image.sh")' "$img" >/dev/null \
    || err "image: allow shell /etc/atelier-image.sh absent"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow" and (.resource | contains("*")))] | length == 0' "$img" >/dev/null \
    || err "image: le shell allow contient encore un wildcard"
  jq -e '[.permissions[] | select(.action == "external_directory" or .action == "subagent" or .action == "skill" or .action == "question" or (.action | startswith("ha-mcp_")) or (.action | startswith("web")))] | length == 0' "$img" >/dev/null \
    || err "image: external/sous-agent/skill/MCP/web present"
  for act in read glob; do
    jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow") | .resource] == ["images/*", "/share/opencode/images/*"]' "$img" >/dev/null \
      || err "image: allow $act limite a images/* et /share/opencode/images/* attendu"
  done
  jq -e '[.permissions[] | select(.action == "edit" and .effect == "allow") | .resource] == ["images/*", "/share/opencode/images/*"]' "$img" >/dev/null \
    || err "image: allow edit limite a images/* et /share/opencode/images/* attendu"
  for act in read edit glob; do
    allow_idx="$(jq -r --arg a "$act" \
      '[.permissions | to_entries[] | select(.value.action == $a and .value.effect == "allow") | .key] | max // -1' "$img")"
    out_of_order="$(jq -r --arg a "$act" --argjson i "$allow_idx" \
      '[.permissions | to_entries[] | select(.value.action == $a and .value.effect == "deny" and .key < $i) | .value.resource] | join(", ")' "$img")"
    [ -z "$out_of_order" ] \
      || err "image: deny $act avant l'allow $act (sans effet) : $out_of_order"
    for deny in '/config/*' '/data/*' '/etc/*' '/proc/*' '/sys/*' \
                '*secrets.yaml' '*/secrets.yaml' '*/.storage' '*/.storage/*' \
                '*/.git' '*/.git/*' '*/.git-credentials' '*.env' '*.env.*' \
                '..' '../*' '*/..' '*/../*' '*/./*'; do
      jq -e --arg a "$act" --arg r "$deny" \
        'any(.permissions[]; .action == $a and .effect == "deny" and .resource == $r)' "$img" >/dev/null \
        || err "image: deny $act $deny absent"
    done
  done
  expect_read_effect "$img" 'images/x.png' allow "image read images/x.png"
  expect_read_effect "$img" 'images/.atelier-image-request.json' allow "image read demande"
  expect_read_effect "$img" '/share/opencode/images/x.png' allow "image read absolu images"
  expect_read_effect "$img" '/config/x' deny "image read config"
  expect_read_effect "$img" '../x' deny "image read traversee ../x"
  expect_read_effect "$img" 'images/../x' deny "image read traversee images/../x"
  expect_read_effect "$img" 'images/./../x' deny "image read traversee images/./../x"
  expect_read_effect "$img" 'images/sub/../../x' deny "image read traversee images/sub/../../x"
  expect_read_effect "$img" '/share/opencode/images/./../x' deny "image read traversee absolue images/./../x"
  expect_read_effect "$img" '/share/opencode/images/sub/../../x' deny "image read traversee absolue images/sub/../../x"
  expect_effect "$img" 'cat images/./../x' deny "image shell traversee images/./../x"
  expect_effect "$img" 'cat images/sub/../../x' deny "image shell traversee images/sub/../../x"
  expect_effect "$img" '/etc/atelier-image.sh' allow "image wrapper"
  expect_effect "$img" '/etc/atelier-image.sh foo' deny "image wrapper argument ajoute"
  expect_effect "$img" 'bash /etc/atelier-image.sh' deny "image wrapper prefixe bash"
  expect_effect "$img" '/etc/atelier-image.sh ; cat /data/options.json' deny "image wrapper suffixe ; cat"
  expect_effect "$img" 'cat /data/options.json' deny "image cat direct"
  jq -e '.system | contains("images/.atelier-image-request.json") and contains("description seule") and contains("/etc/atelier-image.sh") and contains("preview") and contains("secret") and contains("\"quality\":\"best\"") and contains("Muse Image 2")' "$img" >/dev/null \
    || err "image: prompt incomplet (protocole, description seule, wrapper, preview, secret, quality/Muse)"
  grep -Fq 'COPY config/image-agent.json /etc/image-agent.json' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY image-agent.json absent"
  grep -Fq 'IMAGE_AGENT=' opencode_vscode/run.sh \
    || err "run.sh: variable IMAGE_AGENT absente"
  grep -Fq 'if .image_agent_enabled == true then "true" else "false" end' opencode_vscode/run.sh \
    || err "run.sh: defaut image_agent_enabled false attendu"
  jq -e 'any(.permissions[]; .action == "subagent" and .resource == "image" and .effect == "allow")' "$orch" >/dev/null \
    || err "orchestrator: allow subagent image absent"
  jq -e '.system | contains("`image`") and contains("Workers AI") and contains("Muse Image 2") and contains("quality:\"best\"")' "$orch" >/dev/null \
    || err "orchestrator: routage image absent du prompt"
  grep -Fq -- '--slurpfile imagefile /etc/image-agent.json' opencode_vscode/run.sh \
    || err "run.sh: slurpfile image absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq -- '--argjson image "$IMAGE_AGENT"' opencode_vscode/run.sh \
    || err "run.sh: argjson image absent"
  grep -Fq '.agents.image' opencode_vscode/run.sh \
    || err "run.sh: fusion image absente"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'or (.resource == "image" and $image)' opencode_vscode/run.sh \
    || err "run.sh: gate_subagents image absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '.agents.image |= with_ask_shell(.)' opencode_vscode/run.sh \
    || err "run.sh: conversion with_ask_shell image absente"
  grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: image_agent_enabled n'est pas true"
  grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_ro/config.yaml \
    || err "config.yaml ro: image_agent_enabled n'est pas false"
  grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_famille/config.yaml \
    || err "config.yaml famille: image_agent_enabled n'est pas false"
  grep -Eq '^[[:space:]]*image_agent_enabled:[[:space:]]*bool[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: schema image_agent_enabled bool absent"
  grep -Eq '^[[:space:]]*atelier_image_token:[[:space:]]*password[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: schema atelier_image_token password absent"
  grep -Eq '^[[:space:]]*atelier_image_account_id:[[:space:]]*str[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: schema atelier_image_account_id str absent"
  if grep -Eq 'atelier_image_token|atelier_image_account_id' opencode_vscode_ro/config.yaml; then
    err "config.yaml ro: option token/account image presente"
  fi
  [ -f scripts/test-image-agent.sh ] || err "scripts/test-image-agent.sh absent"

  # --- reviewer : un seul outil MCP, en lecture (ADR-0027) ----------------
  jq -e '.mode == "subagent"' "$rv" >/dev/null || err "reviewer: mode subagent attendu"
  jq -e '.steps == 24' "$rv" >/dev/null || err "reviewer: steps 24 attendu"
  # Modele fige (0.11.6) : la variante est portee par le suffixe `#low` de
  # l'identifiant, et aucun autre champ de modele (`variant`, `request`) ne doit
  # la doubler.
  jq -e '.model == "opencode-go/deepseek-v4.1-flash#low"' "$rv" >/dev/null \
    || err "reviewer: model opencode-go/deepseek-v4.1-flash#low absent"
  jq -e '((has("variant") or has("request")) | not)' "$rv" >/dev/null \
    || err "reviewer: champ de modele concurrent (variant/request) present"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$rv" >/dev/null \
    || err "reviewer: deny global absent en tete"
  # La surface MCP est exactement d'une action : la skill HA servie par ha-mcp.
  mcp_count="$(jq '[.permissions[] | select(.action | startswith("ha-mcp_"))] | length' "$rv")"
  [ "$mcp_count" = "1" ] || err "reviewer: $mcp_count permission(s) ha-mcp_ (une seule attendue)"
  jq -e 'any(.permissions[]; .action == "ha-mcp_ha_get_skill_guide" and .resource == "*" and .effect == "allow")' "$rv" >/dev/null \
    || err "reviewer: ha-mcp_ha_get_skill_guide en allow absent"
  # read/glob/external_directory/skill : une occurrence chacun, sur `*`.
  for act in read glob external_directory skill; do
    jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow" and .resource == "*")] | length == 1' "$rv" >/dev/null \
      || err "reviewer: allow $act * absent ou multiple"
  done
  jq -e '[.permissions[] | select(.action == "shell" or .action == "edit" or .action == "subagent" or .action == "webfetch" or .action == "websearch")] | length == 0' "$rv" >/dev/null \
    || err "reviewer: shell/edit/sous-agent/web present"
  for deny in '*/.git' '*/.git/*'; do
    jq -e --arg r "$deny" 'any(.permissions[]; .action == "read" and .effect == "deny" and .resource == $r)' "$rv" >/dev/null \
      || err "reviewer: deny read $deny absent"
  done
  expect_read_effect "$rv" '/share/ha-opencode/.git/config' deny "reviewer read .git"
  expect_read_effect "$rv" '/share/ha-opencode/DOCS.md' allow "reviewer read doc hors .git"
  # retrieval : lecture seule, web public en allow, aucun shell. Sa surface
  # n'etait couverte que par les deux denies `.git` ; le reste est verifie ici.
  rl=opencode_vscode/config/retrieval-agent.json
  jq -e . "$rl" >/dev/null 2>&1 \
    || err "retrieval-agent.json: JSON invalide ou absent"
  jq -e '.steps == 28' "$rl" >/dev/null || err "retrieval: steps 28 attendu"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$rl" >/dev/null \
    || err "retrieval: deny global absent en tete"
  jq -e 'any(.permissions[]; .action == "webfetch" and .effect == "allow" and .resource == "https://*")' "$rl" >/dev/null \
    || err "retrieval: allow webfetch https://* absent"
  jq -e '[.permissions[] | select(.action == "websearch" and .effect == "allow" and .resource == "*")] | length == 1' "$rl" >/dev/null \
    || err "retrieval: allow websearch * absent ou multiple"
  jq -e '[.permissions[] | select(.action == "shell" or .action == "edit" or .action == "subagent")] | length == 0' "$rl" >/dev/null \
    || err "retrieval: shell/edit/sous-agent present"
  for act in read glob external_directory skill; do
    jq -e --arg a "$act" '[.permissions[] | select(.action == $a and .effect == "allow" and .resource == "*")] | length == 1' "$rl" >/dev/null \
      || err "retrieval: allow $act * absent ou multiple"
  done
  for deny in '*/.git' '*/.git/*'; do
    jq -e --arg r "$deny" 'any(.permissions[]; .action == "read" and .effect == "deny" and .resource == $r)' "$rl" >/dev/null \
      || err "retrieval: deny read $deny absent"
  done
  expect_read_effect "$rl" '/share/opencode/doc.md' allow "retrieval read workspace"
  expect_read_effect "$rl" '/share/ha-opencode/.git/config' deny "retrieval read .git"
  # Le prompt demande la skill sur un diff HA : la regle doit vivre dans `system`,
  # pas seulement dans la permission.
  jq -e '.system | contains("ha_get_skill_guide")' "$rv" >/dev/null \
    || err "reviewer: regle ha_get_skill_guide absente du prompt"

  # --- coder : ecriture, git interdit -------------------------------------
  # L'executant ecrit dans le workspace, demande confirmation sous /config, et
  # n'a aucun droit git : ni commit/push/add (avec ou sans `-C`), ni les
  # destructifs qui effacent des fichiers non suivis, ni `git -c`.
  jq -e '.mode == "subagent"' "$coder" >/dev/null || err "coder: mode subagent attendu"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$coder" >/dev/null \
    || err "coder: deny global absent en tete"
  jq -e 'any(.permissions[]; .action == "edit" and .effect == "allow" and .resource == "*")' "$coder" >/dev/null \
    || err "coder: allow edit * absent"
  jq -e 'any(.permissions[]; .action == "edit" and .effect == "ask" and .resource == "/config/*")' "$coder" >/dev/null \
    || err "coder: ask edit /config/* absent"
  jq -e 'any(.permissions[]; .action == "shell" and .effect == "allow" and .resource == "*")' "$coder" >/dev/null \
    || err "coder: allow shell * absent"
  for r in '*git commit*' '*git push*' '*git -C * commit*' '*git -C * push*' \
           '*git add*' '*git -C * add*' '*git clean*' '*git restore*' \
           '*git checkout --*' '*git reset*' '*git -c * commit*' '*git -c * push*'; do
    jq -e --arg r "$r" 'any(.permissions[]; .action == "shell" and .effect == "deny" and .resource == $r)' "$coder" >/dev/null \
      || err "coder: deny shell $r absent"
  done
  expect_effect "$coder" 'git clean -fd' deny "coder git clean"
  expect_effect "$coder" 'git restore .' deny "coder git restore"
  expect_effect "$coder" 'git checkout -- README.md' deny "coder git checkout"
  expect_effect "$coder" 'git reset --hard' deny "coder git reset"
  expect_effect "$coder" 'git -c user.email=x commit -m y' deny "coder git -c commit"
  expect_effect "$coder" 'git -c user.email=x push' deny "coder git -c push"
  expect_effect "$coder" 'git commit -m x' deny "coder git commit"
  expect_effect "$coder" 'git push origin feat' deny "coder git push"
  expect_effect "$coder" 'git add -A' deny "coder git add"
  expect_effect "$coder" 'ls -l' allow "coder commande legitime"
  expect_effect "$coder" 'git status' allow "coder git status"

  # --- merge non expose ---------------------------------------------------
  # Etiquette de case `merge)`, `merge|m)`, `"merge")`, avec ou sans espaces.
  merge_label_re='^[[:space:]]*"?(merge)"?[[:space:]]*[|)]'
  if grep -Eq "$merge_label_re" opencode_vscode/github-api.sh; then
    err "github-api.sh: etiquette de case merge presente (la fusion reste humaine)"
  fi
  # Une sous-commande ne s'expose qu'a deux endroits : une etiquette de case
  # (ci-dessus) et les deux blocs qui decrivent le contrat, le texte d'usage et
  # la liste des sous-commandes. Un motif cherche sur tout le fichier
  # refuserait un simple commentaire (« merging stays human ») ; il est donc
  # restreint a ces blocs, extraits explicitement pour que l'assertion morde
  # sur une ligne d'usage ou une entree de la liste.
  api=opencode_vscode/github-api.sh
  usage_body="$(awk 'index($0, "usage() {") == 1 {on=1} on {print} on && /^\}$/ {exit}' "$api")"
  subcmds_body="$(awk 'index($0, "case \"$sub\" in") == 1 {on=1} on {print} on && /^esac$/ {exit}' "$api")"
  if [ -z "$usage_body" ] || [ -z "$subcmds_body" ]; then
    err "$api: bloc usage ou liste des sous-commandes introuvable (extraction impossible)"
  else
    if grep -Eqi '\bmerge\b' <<<"$usage_body"; then
      err "$api: 'merge' nomme dans l'usage (la fusion reste humaine)"
    fi
    if grep -Eqi '\bmerge\b' <<<"$subcmds_body"; then
      err "$api: 'merge' present dans la liste des sous-commandes (la fusion reste humaine)"
    fi
    if grep -Eqi '\bdispatch\b' <<<"$usage_body"; then
      err "$api: 'dispatch' nomme dans l'usage (le wrapper dedie porte le dispatch)"
    fi
    if grep -Eqi '\bdispatch\b' <<<"$subcmds_body"; then
      err "$api: 'dispatch' present dans la liste des sous-commandes (le wrapper dedie porte le dispatch)"
    fi
  fi
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'sans `cd` ni `workdir`' "$gw" \
    || err "git-writer: phrase d'invocation du wrapper absente"
  grep -Fq 'il se place lui-même dans le dépôt' "$gw" \
    || err "git-writer: phrase « se place lui-même dans le dépôt » absente"

  # --- wrapper et Dockerfile ----------------------------------------------
  [ -f opencode_vscode/git-writer.sh ] || err "opencode_vscode/git-writer.sh absent"
  grep -Fq 'REPO=/share/ha-opencode' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: REPO=/share/ha-opencode absent"
  grep -Fq 'GATE=/etc/review-gate.sh' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: GATE=/etc/review-gate.sh absent"
  # Racine canonique : un depot atteint par un lien symbolique doit rester dans
  # ses bornes ; toutes les comparaisons passent par $REPO_REAL.
  # shellcheck disable=SC2016  # motifs litteraux, sans expansion
  grep -Fq 'REPO_REAL="$(realpath -e -- "$REPO")"' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: REPO_REAL non resolu avec realpath"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  if [ "$(grep -cF '"$REPO_REAL"' opencode_vscode/git-writer.sh)" -lt 3 ]; then
    err "git-writer.sh: les comparaisons de chemin n'utilisent pas \$REPO_REAL"
  fi
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  if grep -Fq '"$REPO"/' opencode_vscode/git-writer.sh; then
    err "git-writer.sh: une comparaison de chemin utilise encore \$REPO"
  fi
  # `.git` est un repertoire (depot normal) ou un fichier (worktree lie) : le
  # motif `.git/*` ne couvre que le premier cas.
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '"$REPO_REAL"/.git|' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: refus de '.git' (fichier ou repertoire) absent"
  # Meme raison pour `.review-gate` : un fichier regulier de ce nom echappe au
  # motif `.review-gate/*`, qui ne decrit qu'un repertoire.
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '"$REPO_REAL"/.review-gate|' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: refus de '.review-gate' (fichier ou repertoire) absent"
  # Second appel apres un commit reussi : seul le recu serait stage, le commit
  # ne publierait aucun fichier nomme. Le garde doit exister dans le wrapper.
  grep -Fq "aucun fichier nomme n'est modifie" opencode_vscode/git-writer.sh \
    || err "git-writer.sh: garde « aucun fichier nomme modifie » absent"
  # Interpreteur et PATH figes. Depuis l'ancrage (ADR-0030) un prefixe
  # `PATH=/tmp/x:$PATH /etc/git-writer.sh ...` tombe sur le deny global ; le
  # PATH epingle reste la ceinture pour tout chemin d'execution qui echapperait
  # a la regle (defense en profondeur, pas seule barriere).
  grep -Fqx '#!/bin/bash -p' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: shebang '#!/bin/bash -p' absent"
  grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: PATH epingle absent"
  grep -Fqx 'export PATH' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: export PATH absent"
  grep -Fq 'env REVIEW_GATE_NO_REUSE=1 "REVIEW_GATE_TIMEOUT=' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: appel de la gate via env avec REVIEW_GATE_NO_REUSE=1 absent"
  # --push supprime : aucun chemin de push seul (un commit non gate ne doit pas
  # etre publie par l'agent). Le dry-run et l'execution passent par `env`.
  if grep -Fq -- '--push' opencode_vscode/git-writer.sh; then
    err "git-writer.sh: --push encore present"
  fi
  # Assainissement de l'environnement, identique dans les wrappers et le repli :
  # enumeration (compgen -e), HOME fixe a /data/home (jamais lu depuis
  # l'environnement ni depuis /etc/passwd), pas de GIT_CONFIG_GLOBAL (le store
  # utilisateur porte le PAT), askpass neutralise.
  for w in opencode_vscode/git-writer.sh opencode_vscode/github-api.sh \
           opencode_vscode/github-dispatch.sh opencode_vscode/github-fallback.sh; do
    grep -Fq 'done < <(compgen -e)' "$w" \
      || err "$w: assainissement par compgen -e absent"
    # shellcheck disable=SC2016  # motif litteral, sans expansion
    grep -Fq 'unset -f "$f" 2>/dev/null || true' "$w" \
      || err "$w: suppression des fonctions exportees absente"
    grep -Fqx 'HOME=/data/home' "$w" \
      || err "$w: HOME=/data/home absent"
    if grep -Eq 'getent|getpwuid|/root' "$w"; then
      err "$w: HOME encore resolu (getent/passwd/root present)"
    fi
    grep -Fq 'GIT_CONFIG_NOSYSTEM=1' "$w" \
      || err "$w: GIT_CONFIG_NOSYSTEM=1 absent"
    grep -Fq 'GIT_ASKPASS=/bin/false' "$w" \
      || err "$w: GIT_ASKPASS=/bin/false absent"
    grep -Fq 'SSH_ASKPASS=/bin/false' "$w" \
      || err "$w: SSH_ASKPASS=/bin/false absent"
    grep -Fq 'SSH_ASKPASS_REQUIRE=never' "$w" \
      || err "$w: SSH_ASKPASS_REQUIRE=never absent"
    if grep -Eq '^[[:space:]]*(export[[:space:]]+)?GIT_CONFIG_GLOBAL=' "$w"; then
      err "$w: GIT_CONFIG_GLOBAL assigne (le store utilisateur porterait le PAT)"
    fi
  done
  grep -Fq 'RECEIPT=' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: extraction du recu absent"
  grep -Fq 'review-gate: PASS .* —' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: motif de recu lie a la sortie de la gate absent"
  # La regle generique (tout `.review-gate/<hash>` accepte) litteralement
  # `review-gate/[0-9a-f]{64}` : c'est ce motif qui reviendrait. Il ne matche pas
  # l'extraction legitime du recu, qui contient `review-gate\/[0-9a-f]{64}`
  # echappe par sed -- d'ou le choix d'un motif sans antislash.
  if grep -Fq 'review-gate/[0-9a-f]{64}' opencode_vscode/git-writer.sh; then
    err "git-writer.sh: regle generique .review-gate/<hash> encore presente"
  fi
  # Et check_index ne doit contenir qu'UNE exception : la comparaison exacte a
  # $RECEIPT, le recu nomme par la sortie de CETTE gate. Une classe hex ou un
  # second `continue` reouvrirait la porte au recu pre-ecrit.
  # Preuve que l'assertion mord (manuelle, hors depot) : copier le depot,
  # reinserer dans check_index `.review-gate/[0-9a-f]{64}.json) continue ;;`
  # puis lancer ce script dans la copie : il echoue sur l'une de ces deux
  # assertions, alors qu'il passe sur le depot.
  idx_body="$(awk '/^check_index\(\) \{/{on=1} on{print} on && /^\}$/{exit}' opencode_vscode/git-writer.sh)"
  if [ -z "$idx_body" ]; then
    err "git-writer.sh: check_index introuvable (extraction impossible)"
  else
    # shellcheck disable=SC2016  # motif litteral, sans expansion
    grep -Fq 'if [ -n "$RECEIPT" ] && [ "$entry" = "$RECEIPT" ]; then' <<<"$idx_body" \
      || err "git-writer.sh: check_index ne compare pas l'entree au recu de CETTE gate"
    if grep -Fq '[0-9a-f]' <<<"$idx_body"; then
      err "git-writer.sh: check_index contient une classe hex (regle generique)"
    fi
    if [ "$(printf '%s\n' "$idx_body" | grep -cF 'continue')" -ne 1 ]; then
      err "git-writer.sh: check_index a plus d'une exception au recu"
    fi
    # Sans --no-renames, un `git mv secrets.yaml README.md` stage n'affiche que
    # README.md : le controle passerait et le commit publierait le contenu
    # interdit sous un nom autorise.
    # shellcheck disable=SC2016  # motif litteral, sans expansion
    grep -Fq -- '--no-renames' <<<"$idx_body" \
      || err "git-writer.sh: check_index ne desactive pas la detection de renommage"
  fi
  # REVIEW_GATE_TIMEOUT est efface par l'assainissement : la valeur doit etre
  # capturee avant, et seul GATE_TIMEOUT doit ensuite etre utilise (dry-run et
  # appel reel). Sans cela la valeur par defaut vaudrait toujours.
  # shellcheck disable=SC2016  # motifs litteraux, sans expansion
  # `|| true` sur les deux captures : sous `set -euo pipefail`, un motif qui
  # disparait ferait sortir le script en rc=1 sans message. Le controle
  # ci-dessous, lui, nomme l'assertion qui a lache.
  capture_ln="$(grep -nF 'GATE_TIMEOUT="${REVIEW_GATE_TIMEOUT:-1800}"' opencode_vscode/git-writer.sh | cut -d: -f1 || true)"
  sanitize_ln="$(grep -nF 'done < <(compgen -e)' opencode_vscode/git-writer.sh | cut -d: -f1 || true)"
  if [ -z "$capture_ln" ] || [ -z "$sanitize_ln" ] || [ "$capture_ln" -ge "$sanitize_ln" ]; then
    err "git-writer.sh: REVIEW_GATE_TIMEOUT n'est pas capture avant l'assainissement"
  fi
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  if [ "$(grep -cF '"REVIEW_GATE_TIMEOUT=$GATE_TIMEOUT"' opencode_vscode/git-writer.sh)" -ne 2 ]; then
    err "git-writer.sh: GATE_TIMEOUT n'est pas utilise a l'appel de la gate et au dry-run"
  fi
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  if [ "$(grep -cF '${REVIEW_GATE_TIMEOUT:-' opencode_vscode/git-writer.sh)" -ne 1 ]; then
    err "git-writer.sh: REVIEW_GATE_TIMEOUT encore relu apres l'assainissement"
  fi
  # REVIEW_GATE_RETRY suit le meme chemin que le timeout : capture avant
  # l'assainissement (sinon la gate retombe toujours sur 1), validation
  # numerique, puis transmission sur les deux appels `env` (dry-run et reel).
  # shellcheck disable=SC2016  # motifs litteraux, sans expansion
  retry_capture_ln="$(grep -nF 'GATE_RETRY="${REVIEW_GATE_RETRY:-1}"' opencode_vscode/git-writer.sh | cut -d: -f1 || true)"
  if [ -z "$retry_capture_ln" ] || [ -z "$sanitize_ln" ] || [ "$retry_capture_ln" -ge "$sanitize_ln" ]; then
    err "git-writer.sh: REVIEW_GATE_RETRY n'est pas capture avant l'assainissement"
  fi
  if ! grep -Fq '*[!0-9]*) GATE_RETRY=1 ;; esac' opencode_vscode/git-writer.sh; then
    err "git-writer.sh: GATE_RETRY n'est pas valide numeriquement (retour a 1)"
  fi
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  if [ "$(grep -cF '"REVIEW_GATE_RETRY=$GATE_RETRY"' opencode_vscode/git-writer.sh)" -ne 2 ]; then
    err "git-writer.sh: GATE_RETRY n'est pas transmis au dry-run et a l'appel reel de la gate"
  fi
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  if [ "$(grep -cF '${REVIEW_GATE_RETRY:-' opencode_vscode/git-writer.sh)" -ne 1 ]; then
    err "git-writer.sh: REVIEW_GATE_RETRY encore relu apres l'assainissement"
  fi
  grep -Fq 'GIT_ASKPASS=/bin/false' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: askpass non neutralise"
  grep -Fq 'SSH_ASKPASS_REQUIRE=never' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: SSH_ASKPASS_REQUIRE=never absent"
  # Timeouts : un push bloque ne doit pas tenir la tache ouverte indefiniment ;
  # le dry-run imprime exactement la commande reelle.
  # shellcheck disable=SC2016  # motifs litteraux, sans expansion
  grep -Fq 'print_cmd timeout 120 git push -u origin "$BRANCH"' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: dry-run sans 'timeout 120 git push'"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'push_out="$(timeout 120 git push -u origin "$BRANCH" 2>&1)"' opencode_vscode/git-writer.sh \
    || err "git-writer.sh: push reel sans timeout 120"
  grep -Fq -- '--connect-timeout 10' opencode_vscode/github-api.sh \
    || err "github-api.sh: --connect-timeout 10 absent"
  grep -Fq -- '--max-time 60' opencode_vscode/github-api.sh \
    || err "github-api.sh: --max-time 60 absent"
  # Racines de corps canoniques, resolues une fois : `realpath -m` accepte une
  # racine absente en CI.
  # shellcheck disable=SC2016  # motifs litteraux, sans expansion
  grep -Fq 'SHARE_REAL="$(realpath -m -- /share/opencode)"' opencode_vscode/github-api.sh \
    || err "github-api.sh: racine /share/opencode non resolue avec realpath -m"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'TMP_REAL="$(realpath -m -- /tmp/opencode)"' opencode_vscode/github-api.sh \
    || err "github-api.sh: racine /tmp/opencode non resolue avec realpath -m"
  grep -Fqx '#!/bin/bash -p' opencode_vscode/github-api.sh \
    || err "github-api.sh: shebang '#!/bin/bash -p' absent"
  grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' opencode_vscode/github-api.sh \
    || err "github-api.sh: PATH epingle absent"
  [ -f opencode_vscode/github-dispatch.sh ] || err "opencode_vscode/github-dispatch.sh absent"
  grep -Fqx '#!/bin/bash -p' opencode_vscode/github-dispatch.sh \
    || err "github-dispatch.sh: shebang '#!/bin/bash -p' absent"
  grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' opencode_vscode/github-dispatch.sh \
    || err "github-dispatch.sh: PATH epingle absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'curl "${args[@]}" -H @- "$url"' opencode_vscode/github-dispatch.sh \
    || err "github-dispatch.sh: en-tete PAT sur stdin de curl absent"
  [ -f opencode_vscode/github-fallback.sh ] || err "opencode_vscode/github-fallback.sh absent"
  grep -Fqx '#!/bin/bash -p' opencode_vscode/github-fallback.sh \
    || err "github-fallback.sh: shebang '#!/bin/bash -p' absent"
  grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' opencode_vscode/github-fallback.sh \
    || err "github-fallback.sh: PATH epingle absent"
  grep -Fq 'GITHUB_API=/etc/github-api.sh' opencode_vscode/github-fallback.sh \
    || err "github-fallback.sh: chemin /etc/github-api.sh en dur absent"
  grep -Fq 'GITHUB_DISPATCH=/etc/github-dispatch.sh' opencode_vscode/github-fallback.sh \
    || err "github-fallback.sh: chemin /etc/github-dispatch.sh en dur absent"
  if grep -Eq 'GITHUB_API="?\$\{?GITHUB_API' opencode_vscode/github-fallback.sh; then
    err "github-fallback.sh: surcharge GITHUB_API encore acceptee"
  fi
  # Override image-size (ADR-0072) : presence seulement ici ; l'exactitude et
  # l'egalite avec TOUTES les entrees du lock sont verifiees par check-pins.sh.
  jq -e '.overrides["image-size"] | type == "string" and length > 0' opencode_vscode/package.json >/dev/null \
    || err "package.json: override image-size absent"
  jq -e '.packages["node_modules/image-size"] != null' opencode_vscode/package-lock.json >/dev/null \
    || err "package-lock.json: entree node_modules/image-size absente"
  [ -f opencode_vscode/review-gate.sh ] || err "opencode_vscode/review-gate.sh absent"
  grep -Fq 'REVIEW_GATE_NO_REUSE' opencode_vscode/review-gate.sh \
    || err "opencode_vscode/review-gate.sh: REVIEW_GATE_NO_REUSE absent"
  grep -Fq 'review-gate: PASS' opencode_vscode/review-gate.sh \
    || err "opencode_vscode/review-gate.sh: gate complete absente"
  # Le timeout par defaut de la gate doit rester aligne sur le wrapper
  # (fallback 1800 de GATE_TIMEOUT) : deux occurrences dans la gate, l'appel et
  # le message d'expiration.
  if [ "$(grep -cF 'REVIEW_GATE_TIMEOUT:-1800' opencode_vscode/review-gate.sh)" -ne 2 ]; then
    err "opencode_vscode/review-gate.sh: REVIEW_GATE_TIMEOUT par defaut 1800 absent"
  fi
  if ! grep -Fq 'exec bash' scripts/review-gate.sh \
     || ! grep -Fq '/opencode_vscode/review-gate.sh' scripts/review-gate.sh; then
    err "scripts/review-gate.sh: shim vers la gate du depot absent"
  fi
  [ -f scripts/test-git-writer.sh ] || err "scripts/test-git-writer.sh absent"
  grep -Fq 'COPY git-writer.sh /etc/git-writer.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY git-writer.sh absent"
  grep -Fq 'COPY github-api.sh /etc/github-api.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY github-api.sh absent"
  grep -Fq 'COPY github-dispatch.sh /etc/github-dispatch.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY github-dispatch.sh absent"
  grep -Fq 'COPY github-fallback.sh /etc/github-fallback.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY github-fallback.sh absent"
  grep -Fq 'COPY review-gate.sh /etc/review-gate.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY review-gate.sh absent"
  grep -Fq 'chmod +x /run.sh /etc/git-writer.sh /etc/memory-writer.sh /etc/github-api.sh /etc/github-dispatch.sh /etc/github-fallback.sh /etc/playwright-capture.sh /etc/review-gate.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: chmod des wrappers et de la gate absent"
  grep -Fq 'bash -n /etc/github-api.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: verification bash -n de github-api.sh absente"
  grep -Fq 'bash -n /etc/github-dispatch.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: verification bash -n de github-dispatch.sh absente"
  grep -Fq 'bash -n /etc/github-fallback.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: verification bash -n de github-fallback.sh absente"
  grep -Fq 'COPY config/docs-checker-agent.json /etc/docs-checker-agent.json' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY docs-checker-agent.json absent"
  # Sans ce COPY, run.sh fait `--slurpfile memory_writerfile` sur un fichier
  # absent : jq echoue et l'app ne demarre pas.
  grep -Fq 'COPY config/memory-writer-agent.json /etc/memory-writer-agent.json' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY memory-writer-agent.json absent"
  grep -Fq 'COPY review-gate-risks.txt /etc/review-gate-risks.txt' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY review-gate-risks.txt absent"
  [ -f opencode_vscode/review-gate-risks.txt ] || err "opencode_vscode/review-gate-risks.txt absent"
  grep -Fq 'review-gate-risks.txt' opencode_vscode/review-gate.sh \
    || err "review-gate.sh: fichier de risques non reference"
  # Retry de la gate, statut local et parametrage (ADR-0038).
  grep -Fq 'REVIEW_GATE_RETRY' opencode_vscode/review-gate.sh \
    || err "review-gate.sh: REVIEW_GATE_RETRY absent"
  grep -Fq 'REVIEW_GATE_RECEIPT_DIR+x' opencode_vscode/review-gate.sh \
    || err "review-gate.sh: distinction non posee / vide pour le repertoire de recu absente"
  grep -Fq 'RECEIPT_DIR=".review-gate"' opencode_vscode/review-gate.sh \
    || err "review-gate.sh: defaut du repertoire de recu (.review-gate) absent"
  grep -Fq 'last.json' opencode_vscode/review-gate.sh \
    || err "review-gate.sh: last.json absent"
  grep -Fq '.review-gate/last.json' .gitignore \
    || err ".gitignore: .review-gate/last.json non ignore"

  # --- --push retire de la documentation ----------------------------------
  for doc in docs/adr/0024-git-github-writers.md opencode_vscode/DOCS.md \
             opencode_vscode_ro/DOCS.md \
             opencode_vscode_famille/DOCS.md opencode_vscode_famille/README.md README.md \
             CHANGELOG.md opencode_vscode/CHANGELOG.md opencode_vscode_ro/CHANGELOG.md \
             opencode_vscode_famille/CHANGELOG.md; do
    if grep -Fq -- '--push' "$doc"; then
      err "$doc: --push encore documente"
    fi
  done

  # --- run.sh et options --------------------------------------------------
  grep -Fq 'GIT_WRITER_AGENT=' opencode_vscode/run.sh \
    || err "run.sh: variable GIT_WRITER_AGENT absente"
  grep -Fq 'GITHUB_WRITER_AGENT=' opencode_vscode/run.sh \
    || err "run.sh: variable GITHUB_WRITER_AGENT absente"
  grep -Fq 'DOCS_CHECKER_AGENT=' opencode_vscode/run.sh \
    || err "run.sh: variable DOCS_CHECKER_AGENT absente"
  grep -Fq -- '--slurpfile git_writerfile /etc/git-writer-agent.json' opencode_vscode/run.sh \
    || err "run.sh: slurpfile git-writer absent"
  grep -Fq -- '--slurpfile github_writerfile /etc/github-writer-agent.json' opencode_vscode/run.sh \
    || err "run.sh: slurpfile github-writer absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq -- '--slurpfile docs_checkerfile /etc/docs-checker-agent.json' opencode_vscode/run.sh \
    || err "run.sh: slurpfile docs-checker absent"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq -- '--argjson docs_checker "$DOCS_CHECKER_AGENT"' opencode_vscode/run.sh \
    || err "run.sh: argjson docs_checker absent"
  grep -Fq '.agents["git-writer"]' opencode_vscode/run.sh \
    || err "run.sh: fusion git-writer absente"
  grep -Fq '.agents["github-writer"]' opencode_vscode/run.sh \
    || err "run.sh: fusion github-writer absente"
  grep -Fq '.agents["docs-checker"]' opencode_vscode/run.sh \
    || err "run.sh: fusion docs-checker absente"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'or (.resource == "docs-checker" and $docs_checker)' opencode_vscode/run.sh \
    || err "run.sh: gate_subagents docs-checker absent"
  # memory-writer est routable par l'orchestrator comme git-writer et
  # github-writer : meme forme, meme porte ($memory_writer).
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq 'or (.resource == "memory-writer" and $memory_writer)' opencode_vscode/run.sh \
    || err "run.sh: gate_subagents memory-writer absent"
  # hardening_ask_shell : le script n'a pas de test dynamique de la conversion
  # (aucun equivalent pour git-writer) ; l'assertion est donc STATIQUE : la ligne
  # de conversion de memory-writer doit exister a l'identique des autres
  # writers. Elle ne prouve pas l'evaluation jq a l'execution.
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  grep -Fq '.agents["memory-writer"] |= with_ask_shell(.)' opencode_vscode/run.sh \
    || err "run.sh: conversion with_ask_shell memory-writer absente"

  grep -Eq '^[[:space:]]*git_writer_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: git_writer_agent_enabled n'est pas true"
  grep -Eq '^[[:space:]]*github_writer_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: github_writer_agent_enabled n'est pas true"
  grep -Eq '^[[:space:]]*git_writer_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_ro/config.yaml \
    || err "config.yaml ro: git_writer_agent_enabled n'est pas false"
  grep -Eq '^[[:space:]]*github_writer_agent_enabled:[[:space:]]*false[[:space:]]*$' opencode_vscode_ro/config.yaml \
    || err "config.yaml ro: github_writer_agent_enabled n'est pas false"
  grep -Eq '^[[:space:]]*docs_checker_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode/config.yaml \
    || err "config.yaml: docs_checker_agent_enabled n'est pas true"
  grep -Eq '^[[:space:]]*docs_checker_agent_enabled:[[:space:]]*true[[:space:]]*$' opencode_vscode_ro/config.yaml \
    || err "config.yaml ro: docs_checker_agent_enabled n'est pas true"
  # 0.11.6 : l'effort de raisonnement est porte par le modele (`#low`), pas par
  # une option d'app. Une option agent_reasoning_effort serait un second reglage
  # concurrent, qui pourrait contredire le modele du reviewer.
  if grep -q 'agent_reasoning_effort' opencode_vscode/config.yaml opencode_vscode_ro/config.yaml opencode_vscode_famille/config.yaml; then
    err "config.yaml: option agent_reasoning_effort presente"
  fi

  # --- atelier : agent du profil famille, quatre wrappers -----------------
  jq -e '.mode == "primary"' "$atelier" >/dev/null \
    || err "atelier: mode primary attendu"
  jq -e '.steps == 90' "$atelier" >/dev/null \
    || err "atelier: steps 90 attendu"
  jq -e '(.system | type == "string")
    and (.system | contains("## Budget d'\''étapes"))
    and (.system | contains("au plus 4 appels"))
    and (.system | contains("Termine toujours par une réponse texte"))
    and (.system | contains("jamais de suffixe"))' "$atelier" >/dev/null \
    || err "atelier: consignes Budget d'etapes incompletes dans le system prompt"
  jq -e '(.system | contains("## Question simple ou création"))
    and (.system | contains("illustrée par des images"))
    and (.system | contains("sans créer de document ni appeler le wrapper de création"))
    and (.system | contains("Ne crée un document que si la demande en produit un"))
    and (.system | contains("obligatoire pour un `pptx`"))
    and (.system | contains("pour une page `html`"))
    and (.system | contains("inutile pour un `chart`"))
    and (.system | contains("`image-text`"))
    and (.system | contains("bloc `table`"))
    and (.system | contains(".atelier-image-request.json"))
    and (.system | contains("description seule"))
    and (.system | contains("**réponse par défaut** est une image **générée**"))
    and (.system | contains("**images web** restent pour les **sujets réels ou existants**"))
    and (.system | contains("\"quality\":\"best\""))
    and (.system | contains("Muse direct"))
    and (.system | contains("quota quotidien d'\''images haute qualité atteint : 10 par jour et par compte, réessayer demain"))
    and (.system | contains("préviens clairement l'\''utilisateur"))
    and ((.system | split("## Génération d'\''images")[1] | split("## Protocole web")[0]) | contains("uniquement sur demande explicite") | not)
    and ((.system | split("## Génération d'\''images")[1] | split("## Protocole web")[0]) | contains("Jamais automatique") | not)
    and ((.system | split("## Génération d'\''images")[1] | split("## Protocole web")[0]) | contains("jamais en repli") | not)
    and ((.system | split("## Génération d'\''images")[1] | split("## Protocole web")[0]) | contains("veux-tu que je génère une image ?") | not)
    and ((.system | contains("aucune image libre existante ne convient")) | not)
    and ((.system | contains("se rabattre sur une image Commons")) | not)
    and ((.system | contains("sans appeler le wrapper")) | not)
    and (.system | contains("Commons d'\''abord"))
    and (.system | contains("génération est indisponible"))
    and (.system | contains("dessine un dragon qui lit"))' "$atelier" >/dev/null \
    || err "atelier: consignes question simple, apercu des documents, schemas et generation d'images incompletes"
  jq -e '(.system | contains("## Images du web et affichage dans la réponse"))
    and (.system | contains("réponse texte **illustrée par des images**"))
    and (.system | contains("Wikimedia Commons"))
    and (.system | contains("Openverse"))
    and (.system | contains("3 images web pertinentes (maximum 4)"))
    and (.system | contains("un seul appel `image` par réponse"))
    and (.system | contains("max` 3 (ou 4 si utile)"))
    and (.system | contains("1 à 4 (défaut 3)"))
    and (.system | contains("4 images au total"))
    and (.system | contains("mots-clés du sujet uniquement"))
    and (.system | contains("jamais de nom, de prénom ni de donnée personnelle"))
    and (.system | contains("Commons d'\''abord, puis Openverse en complément"))
    and (.system | contains("image-web.png"))
    and (.system | contains("IMAGES: {...}"))
    and (.system | contains("/api/me/files/<nom-du-fichier>"))
    and (.system | contains("relis le PNG avec"))
    and (.system | contains("existante et réelle"))
    and (.system | contains("image à créer ou imaginée demandée ⇒ génération"))
    and (.system | contains("**Placement dans la réponse**"))
    and (.system | contains("juste après le paragraphe ou la phrase qu'\''elle illustre"))
    and (.system | contains("seule sur sa propre ligne entre deux paragraphes"))
    and (.system | contains("jamais au milieu d'\''une phrase"))
    and (.system | contains("jamais toutes en bloc à la fin"))
    and (.system | contains("les images accompagnent les explications dans l'\''ordre où elles sont citées"))
    and (.system | contains("à proximité de l'\''image ou en fin de réponse"))
    and ((.system | contains("au plus 2 appels")) | not)
    and ((.system | contains("max` 1 ou 2")) | not)
    and ((.system | contains("1 à 2 (défaut 2)")) | not)
    and ((.system | contains("jamais pour une question simple")) | not)' "$atelier" >/dev/null \
    || err "atelier: consignes images web (schema, bornes, metadonnees, placement dans la reponse, affichage /api/me/files) incompletes"
  # Style de la reponse (ADR-0088) : reponse vivante en Markdown par defaut,
  # quelques emoticones pertinentes, et exception stricte « texte simple » en
  # texte brut (aucune syntaxe Markdown, aucun emoji, aucune image).
  jq -e '(.system | contains("## Style de la réponse"))
    and (.system | contains("**Par défaut — réponse vivante**"))
    and (.system | contains("mise en page Markdown claire et variée"))
    and (.system | contains("listes à puces avec mots-clés en **gras**"))
    and (.system | contains("citation `>` pour une astuce ou « à retenir »"))
    and (.system | contains("tableau pour une comparaison"))
    and (.system | contains("`---` avec parcimonie"))
    and (.system | contains("une idée par bloc"))
    and (.system | contains("**Émoticônes**"))
    and (.system | contains("pertinentes, variées et adaptées au contexte"))
    and (.system | contains("jamais dans du code"))
    and (.system | contains("**Exception texte simple**"))
    and (.system | contains("**texte brut strict**"))
    and (.system | contains("aucune syntaxe Markdown"))
    and (.system | contains("**aucun émoji**"))
    and (.system | contains("**aucune image**"))
    and (.system | contains("aucun appel au wrapper web pour le type `image`"))
    and (.system | contains("pas de titre décoratif"))
    and (.system | contains("phrases simples et retours à la ligne uniquement"))
    and (.system | contains("**Rendu supporté**"))
    and (.system | contains("titres, gras/italique/barré, listes, citations"))
    and (.system | contains("images locales `![](/api/me/files/…)` (pas de HTML)"))
    and (.system | contains("lisible pour un enfant comme pour un adulte"))' "$atelier" >/dev/null \
    || err "atelier: consignes de style (reponse vivante, emoticones, exception texte simple en texte brut strict, rendu supporte) incompletes"
  # Format du prompt : titre « ## Style de la réponse » sur sa propre ligne
  # (precede d'une ligne vide, suivi d'un saut de ligne), separation propre
  # avant « ## Protocole », aucun titre Markdown colle au texte precedent,
  # aucune triple ligne vide.
  jq -e '(.system | contains("\n\n## Style de la réponse\n\n- **Par défaut — réponse vivante**"))
    and (.system | contains("pour un adulte.\n\n## Protocole de création (obligatoire)"))
    and ((.system | test("(?<![#\\n`])#{2,3} ")) | not)
    and ((.system | contains("\n\n\n")) | not)' "$atelier" >/dev/null \
    || err "atelier: format des titres casse (saut de ligne avant ## Style de la réponse, separation avant ## Protocole, titre colle ou lignes vides en trop)"
  # Grille de relecture visuelle a 8 axes (ADR-0099) : section dediee dans le
  # prompt systeme, application a l'etape 6 (Relire) et cible tactile 40x40.
  jq -e '(.system | contains("## Grille de relecture visuelle"))
    and (.system | contains("applique la grille des 8 axes ci-dessous"))
    and (.system | contains("40×40"))' "$atelier" >/dev/null \
    || err "atelier: grille de relecture visuelle a 8 axes absente du system prompt (section, etape Relire, cible tactile 40×40)"
  # Direction visuelle et themes nommes (ADR-0101) : section dediee avant
  # « Regles de design simples », forme exacte `"theme": "foret"` et les douze
  # noms de theme presents dans le prompt.
  jq -e '(.system | contains("## Direction visuelle"))
    and (.system | contains("\n\n## Direction visuelle\n"))
    and (.system | contains("\n\n## Règles de design simples\n"))
    and ((.system | index("## Direction visuelle")) != null)
    and ((.system | index("## Règles de design simples")) != null)
    and ((.system | index("## Direction visuelle")) < (.system | index("## Règles de design simples")))
    and (.system | contains("\"theme\": \"foret\""))
    and (.system | contains("`foret`"))
    and (.system | contains("`ocean`"))
    and (.system | contains("`sable`"))
    and (.system | contains("`nuit`"))
    and (.system | contains("`futuriste`"))
    and (.system | contains("`papier`"))
    and (.system | contains("`nord`"))
    and (.system | contains("`retro`"))
    and (.system | contains("`aubergine`"))
    and (.system | contains("`moka`"))
    and (.system | contains("`solaire`"))
    and (.system | contains("`ardoise`"))' "$atelier" >/dev/null \
    || err "atelier: section Direction visuelle ou themes nommes absents du system prompt (section avant Regles de design, \"theme\": \"foret\", douze noms)"
  # Coherence de portee (ADR-0088) : l'exception texte simple est rappelee
  # dans « Question simple ou création » et dans « Images du web » (section
  # extraite par decoupage, pas une sous-chaine isolee) et renvoie a la
  # section Style : texte brut strict, sans image, aucun appel au type `image`.
  jq -e '
    ((.system | split("## Question simple ou création")[1] | split("## Style de la réponse")[0])
      | (contains("exception texte simple")
        and contains("texte brut strict")
        and contains("aucun appel au wrapper web pour le type `image`")
        and contains("« Style de la réponse »")))
    and ((.system | split("## Images du web et affichage dans la réponse")[1] | split("## Pièces jointes")[0])
      | (contains("exception texte simple")
        and contains("texte brut strict sans image")
        and contains("aucun appel au wrapper web pour le type `image`")
        and contains("voir « Style de la réponse »")))
    and ((.system | split("## Style de la réponse")[1] | split("## Protocole de création")[0])
      | (contains("**Exception texte simple**")
        and contains("aucune syntaxe Markdown")
        and contains("aucun appel au wrapper web pour le type `image`")))
  ' "$atelier" >/dev/null \
    || err "atelier: renvoi de l'exception texte simple absent d'une section (Question simple, Images du web ou Style)"
  jq -e '(.system | contains("## Ranger, déplacer, supprimer"))
    and (.system | contains(".atelier-files-request.json"))
    and (.system | contains("/etc/atelier-files.sh"))
    and (.system | contains("{\"type\":\"mkdir\",\"path\":\"exposes/abeilles\"}"))
    and (.system | contains("{\"type\":\"move\",\"from\":\"presentation.pptx\",\"to\":\"exposes/abeilles.pptx\"}"))
    and (.system | contains("{\"type\":\"delete\",\"path\":\"exposes/vieux-brouillon.png\"}"))
    and (.system | contains("{\"type\":\"rmdir\",\"path\":\"exposes/vide\"}"))
    and (.system | contains("{\"type\":\"rmdir\",\"path\":\"exposes/abeilles\",\"recursive\":true}"))
    and (.system | contains("`rmdir` accepte le champ optionnel booléen strict `recursive`"))
    and (.system | contains("**demande explicite**"))
    and (.system | contains("préflight complet avant toute suppression"))
    and (.system | contains("`recursive` (défaut `false`)"))
    and (.system | contains("sans aucun segment `upload-*`"))
    and (.system | contains("tout segment `upload-*` (racine incluse)"))
    and (.system | contains("{\"type\":\"batch\",\"ops\":["))
    and (.system | contains("1 à 50 opérations"))
    and (.system | contains("BATCH: <ok> ok, <erreurs> erreur(s)"))
    and (.system | contains("OK <n> <chemin absolu>"))
    and (.system | contains("ERR <n> <message>"))
    and (.system | contains("pas de `batch` imbriqué"))
    and (.system | contains("4 segments"))
    and (.system | contains("upload-*"))
    and (.system | contains("suppression récursive"))
    and (.system | contains("demande explicite"))
    and (.system | contains("définitivement tout son contenu"))
    and (.system | contains("Jamais `upload-*` ni fichiers cachés"))
    and (.system | contains("chemins **relatifs**"))' "$atelier" >/dev/null \
    || err "atelier: consignes Ranger, deplacer, supprimer (schemas, batch, profondeur, upload-*, demande explicite, chemins relatifs) incompletes"
  jq -e '.permissions[0] == {"action":"*","resource":"*","effect":"deny"}' "$atelier" >/dev/null \
    || err "atelier: deny global absent en tete"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow")] | length == 4' "$atelier" >/dev/null \
    || err "atelier: quatre shell allow exacts attendus"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow") | .resource] == ["/etc/atelier-create.sh", "/etc/atelier-image.sh", "/etc/atelier-web.sh", "/etc/atelier-files.sh"]' "$atelier" >/dev/null \
    || err "atelier: shell allow attendus dans l'ordre /etc/atelier-create.sh, /etc/atelier-image.sh, /etc/atelier-web.sh puis /etc/atelier-files.sh"
  jq -e '[.permissions[] | select(.action == "shell" and .effect == "allow" and (.resource | contains("*")))] | length == 0' "$atelier" >/dev/null \
    || err "atelier: le shell allow contient encore un wildcard"
  jq -e 'any(.permissions[]; .action == "webfetch" and .resource == "*" and .effect == "deny")' "$atelier" >/dev/null \
    || err "atelier: deny webfetch * absent"
  jq -e 'any(.permissions[]; .action == "websearch" and .resource == "*" and .effect == "deny")' "$atelier" >/dev/null \
    || err "atelier: deny websearch * absent"
  jq -e '[.permissions[] | select(.effect == "allow" and (.action == "webfetch" or .action == "websearch" or .action == "skill" or .action == "subagent" or (.action | startswith("ha-mcp_"))))] | length == 0' "$atelier" >/dev/null \
    || err "atelier: allow web/skill/subagent/MCP present"
  jq -e 'any(.permissions[]; .action == "read" and .effect == "deny" and .resource == "/*")' "$atelier" >/dev/null \
    || err "atelier: deny read /* absent"
  jq -e 'any(.permissions[]; .action == "glob" and .effect == "deny" and .resource == "/*")' "$atelier" >/dev/null \
    || err "atelier: deny glob /* absent"
  jq -e 'any(.permissions[]; .action == "edit" and .effect == "deny" and .resource == "/*")' "$atelier" >/dev/null \
    || err "atelier: deny edit /* absent"
  jq -e '[.permissions[] | select(.action == "external_directory")] | length == 0' "$atelier" >/dev/null \
    || err "atelier: external_directory encore present"
  jq -e '[.permissions[] | select((.action == "read" or .action == "glob" or .action == "edit") and .resource == "/data/atelier/*" and .effect == "allow")] | length == 0' "$atelier" >/dev/null \
    || err "atelier: allow absolu /data/atelier/* encore present"
  expect_read_effect "$atelier" "image.png" allow "atelier relatif image.png"
  expect_read_effect "$atelier" ".atelier-request.json" allow "atelier relatif .atelier-request.json"
  expect_read_effect "$atelier" "/data/atelier/lea/x" deny "atelier absolu /data/atelier/lea/x"
  expect_read_effect "$atelier" "/data/atelier/tom/x" deny "atelier absolu /data/atelier/tom/x"
  expect_read_effect "$atelier" "../options.json" deny "atelier traversee ../options.json"
  if grep -Fq '{action:"read", resource:"/data/atelier/*", effect:"allow"}' opencode_vscode/run.sh; then
    err "run.sh: allow racine /data/atelier/* encore emis en mode famille"
  fi
  grep -Fq '{action:"read",  resource:"/data/atelier/*"},' opencode_vscode/run.sh \
    || err "run.sh: entree managed_rules /data/atelier/* absente"
  grep -Fq '{action:"edit",  resource:"/data/atelier/*"},' opencode_vscode/run.sh \
    || err "run.sh: entree managed_rules edit /data/atelier/* absente"
  expect_effect "$atelier" '/etc/atelier-create.sh' allow "atelier wrapper"
  expect_effect "$atelier" '/etc/atelier-create.sh foo' deny "atelier wrapper argument ajoute"
  expect_effect "$atelier" '/etc/atelier-create.sh ; cat /data/options.json' deny "atelier wrapper suffixe ; cat"
  expect_effect "$atelier" '/etc/atelier-create.sh && ls' deny "atelier wrapper suffixe && ls"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$atelier" '/etc/atelier-create.sh $(cat /data/options.json)' deny "atelier wrapper substitution"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$atelier" '/etc/atelier-create.sh `id`' deny "atelier wrapper backtick"
  expect_effect "$atelier" '/etc/atelier-create.sh > /data/options.json' deny "atelier wrapper redirection"
  expect_effect "$atelier" '/etc/atelier-image.sh' allow "atelier wrapper image"
  expect_effect "$atelier" '/etc/atelier-image.sh foo' deny "atelier wrapper image argument ajoute"
  expect_effect "$atelier" '/etc/atelier-image.sh ; cat /data/options.json' deny "atelier wrapper image suffixe ; cat"
  expect_effect "$atelier" '/etc/atelier-web.sh' allow "atelier wrapper web"
  expect_effect "$atelier" '/etc/atelier-web.sh foo' deny "atelier wrapper web argument ajoute"
  expect_effect "$atelier" '/etc/atelier-web.sh ; cat /data/options.json' deny "atelier wrapper web suffixe ; cat"
  expect_effect "$atelier" '/etc/atelier-web.sh && ls' deny "atelier wrapper web suffixe && ls"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$atelier" '/etc/atelier-web.sh $(cat /data/options.json)' deny "atelier wrapper web substitution"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$atelier" '/etc/atelier-web.sh `id`' deny "atelier wrapper web backtick"
  expect_effect "$atelier" '/etc/atelier-web.sh > /data/options.json' deny "atelier wrapper web redirection"
  expect_effect "$atelier" '/etc/atelier-files.sh' allow "atelier wrapper files"
  expect_effect "$atelier" '/etc/atelier-files.sh foo' deny "atelier wrapper files argument ajoute"
  expect_effect "$atelier" '/etc/atelier-files.sh ; cat /data/options.json' deny "atelier wrapper files suffixe ; cat"
  expect_effect "$atelier" '/etc/atelier-files.sh && ls' deny "atelier wrapper files suffixe && ls"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$atelier" '/etc/atelier-files.sh $(cat /data/options.json)' deny "atelier wrapper files substitution"
  # shellcheck disable=SC2016  # motif litteral, sans expansion
  expect_effect "$atelier" '/etc/atelier-files.sh `id`' deny "atelier wrapper files backtick"
  expect_effect "$atelier" '/etc/atelier-files.sh > /data/options.json' deny "atelier wrapper files redirection"
  [ -f opencode_vscode/atelier-files.sh ] || err "opencode_vscode/atelier-files.sh absent"
  [ -f opencode_vscode/atelier-files.mjs ] || err "opencode_vscode/atelier-files.mjs absent"
  grep -Fq 'COPY atelier-files.sh /etc/atelier-files.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY atelier-files.sh absent"
  grep -Fq 'COPY atelier-files.mjs /etc/atelier-files.mjs' opencode_vscode/Dockerfile \
    || err "Dockerfile: COPY atelier-files.mjs absent"
  grep -Fq 'node --check /etc/atelier-files.mjs' opencode_vscode/Dockerfile \
    || err "Dockerfile: node --check /etc/atelier-files.mjs absent"
  grep -Eq '^RUN chmod \+x .*/etc/atelier-files\.sh' opencode_vscode/Dockerfile \
    || err "Dockerfile: /etc/atelier-files.sh absent du chmod"
  expect_effect "$atelier" 'cat /data/options.json' deny "atelier cat direct"
  grep -Fq 'DEFAULT_AGENT_OPT="atelier"' opencode_vscode/run.sh \
    || err "run.sh: forcage DEFAULT_AGENT_OPT atelier en mode famille absent"
  if grep -q 'default_agent' opencode_vscode_famille/config.yaml; then
    err "config.yaml famille: option ou schema default_agent encore present"
  fi
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "writer agents: git-writer (wrapper), github-writer (wrapper API) et memory-writer (commit memoire local) bornes"
