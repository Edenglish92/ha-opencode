#!/usr/bin/env bash
# Test hermetique de scripts/agent-step-stats.sh : ni reseau, ni instance
# reelle, ni /data. Un faux `opencode` en tete de PATH rend des reponses figees,
# comme `opencode api get` les rendrait (meme mecanisme que
# test-review-gate-verdict.sh).
#
# Ce que le script compte. L'unite mesuree est le message `assistant` : la source
# stocke un message par etape (mesure du 2026-12-13 : deux evenements
# `step_finish` d'une session a deux appels d'outil portent `part.messageID` des
# deux messages `assistant` de /api/session/<id>/message). Le faux opencode rend
# donc des messages `assistant`, un par etape.
#
# Cas couverts :
#   (a) comptage sur trois sessions de tailles differentes (1, 2 et 9 etapes) ;
#   (b) mediane impaire (1, 2, 9 -> 2) et paire (3, 4 -> 3.5) ;
#   (c) plafond atteint exactement (40) et non atteint a plafond - 1 (39) ;
#   (d) agent du depot AVEC un champ `steps` et zero session (memory-writer, 6)
#       -> ligne presente, en tirets ; (d2) agent du depot SANS champ `steps` et
#       sans session (coder) -> absent du tableau, c'est la branche d'omission ;
#   (e) agent present dans les donnees sans fichier de plafond (plan) -> `-` ;
#   (f) --days transmis a la source : l'ecart `to - from` de la requete
#       `session/stats` vaut exactement N jours ;
#   (g) fenetre vide -> code 2 ; (h) jq absent -> code 1 ; (i) etape sans agent
#       -> echec explicite, jamais une attribution inventee ; argument invalide
#       -> code 1.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

script="scripts/agent-step-stats.sh"
[ -f "$script" ] || { echo "script introuvable : $script" >&2; exit 1; }

tmpdir="$(mktemp -d /tmp/agent-step-stats-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
mkdir -p "$bindir"

# Faux opencode : `opencode api get <url>`, rien d'autre. Le jeu de donnees est
# lu dans $FAKE_DB : sessions avec `agent`, `steps` et `age_ms` (age relatif a
# l'instant de l'appel, donc toujours dans la fenetre).
cat > "$bindir/opencode" <<'FAKE'
#!/usr/bin/env bash
[ "${1:-}" = "api" ] && [ "${2:-}" = "get" ] || { echo "faux opencode: $*" >&2; exit 9; }
url="${3:?faux opencode: url manquante}"
printf '%s\n' "$url" >> "${FAKE_LOG:?FAKE_LOG requis}"
now="$(date +%s%3N)"
case "$url" in
  /api/experimental/session/stats*)
    jq -c '{data: {sessions: (.sessions | length), subagents: 0,
                   steps: ([.sessions[].steps] | add // 0)}}' "$FAKE_DB"
    ;;
  /api/session\?*|/api/session)
    jq -c --argjson now "$now" '{data: [.sessions[]
             | {id, parentID: null, projectID: "p", agent: null,
                time: {created: ($now - .age_ms), updated: ($now - .age_ms)},
                title: ("faux " + .id)}],
             cursor: {previous: null, next: null}}' "$FAKE_DB"
    ;;
  /api/session/*/message*)
    sid="$(printf '%s' "$url" | sed -n 's#^/api/session/\([^/]*\)/message.*#\1#p')"
    jq -c --arg sid "$sid" --argjson now "$now" '{data: [.sessions[]
             | select(.id == $sid) as $s
             | range(0; $s.steps) as $i
             | {id: ("msg_" + $sid + "_" + ($i | tostring)),
                type: "assistant", agent: $s.agent,
                time: {created: ($now - $s.age_ms)}}],
             cursor: {previous: null, next: null}}' "$FAKE_DB"
    ;;
  *)
    echo "faux opencode: route inconnue $url" >&2
    exit 9
    ;;
esac
FAKE
chmod +x "$bindir/opencode"
export PATH="$bindir:$PATH"
export FAKE_LOG="$tmpdir/calls"

fail=0
err() {
  echo "erreur: $*" >&2
  fail=1
}

# Lignes du tableau, sans l'en-tete ni la ligne de fenetre.
rows() {
  grep -v '^fenetre : ' "$1" | grep -v '^agent ' || true
}

run_stats() {
  rc=0
  "$@" > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}

# Comparaison des lignes du tableau : l'alignement est cosmétique, les colonnes
# sont comparées une à une avec un seul espace.
squeeze() {
  printf '%s' "$1" | tr -s ' '
}

db="$tmpdir/db.json"

# (a) comptage et (b) mediane : trois sessions docs-checker (1, 2 et 9 etapes
# -> mediane impaire 2, aucune au plafond 40) ; deux sessions reviewer (3 et 4
# -> mediane paire 3.5, aucune au plafond 24) ; une session `plan`, agent sans
# fichier de plafond (e).
cat > "$db" <<'JSON'
{"sessions": [
  {"id": "ses_dc1", "agent": "docs-checker", "steps": 1, "age_ms": 1000},
  {"id": "ses_dc2", "agent": "docs-checker", "steps": 2, "age_ms": 1000},
  {"id": "ses_dc3", "agent": "docs-checker", "steps": 9, "age_ms": 1000},
  {"id": "ses_rv1", "agent": "reviewer", "steps": 3, "age_ms": 1000},
  {"id": "ses_rv2", "agent": "reviewer", "steps": 4, "age_ms": 1000},
  {"id": "ses_pl1", "agent": "plan", "steps": 2, "age_ms": 1000}
]}
JSON
export FAKE_DB="$db"
: > "$FAKE_LOG"
export FAKE_LOG
run_stats bash "$script"
[ "$rc" -eq 0 ] || err "(a) code $rc (attendu 0) : $(cat "$tmpdir/err")"

line_dc="$(rows "$tmpdir/out" | grep '^docs-checker ' || true)"
line_rv="$(rows "$tmpdir/out" | grep '^reviewer ' || true)"
line_pl="$(rows "$tmpdir/out" | grep '^plan ' || true)"
[ "$(squeeze "$line_dc")" = "docs-checker 3 9 2 40 0" ] \
  || err "(a) ligne docs-checker inattendue : '$line_dc'"
[ "$(squeeze "$line_rv")" = "reviewer 2 4 3.5 24 0" ] \
  || err "(b) ligne reviewer inattendue (mediane paire 3.5) : '$line_rv'"
[ "$(squeeze "$line_pl")" = "plan 1 2 2 - -" ] \
  || err "(e) ligne plan inattendue (plafond absent) : '$line_pl'"

# (d) agent du depot AVEC un champ `steps` et zero session : il entre dans la
# table par ses plafonds, donc sa ligne est presente, en tirets. Ce cas ne prouve
# pas l'omission : memory-writer porte `"steps": 6`.
line_mw="$(rows "$tmpdir/out" | grep '^memory-writer ' || true)"
[ "$(squeeze "$line_mw")" = "memory-writer - - - - -" ] \
  || err "(d) ligne memory-writer inattendue (tirets attendus pour un agent avec steps) : '$line_mw'"

# (d2) agent du depot SANS champ `steps` et sans session : il n'entre pas dans la
# table des plafonds (seul un `steps` numerique y verse, l. 197) et l'union ne le
# voit pas dans les donnees -> il est absent. La garde ci-dessous verifie que le
# cas a encore un sens : coder doit rester sans champ `steps`.
[ -z "$(jq -r '.steps // empty' opencode_vscode/config/coder-agent.json)" ] \
  || err "(d2) coder-agent.json porte un champ steps : le cas d'omission doit changer d'agent"
line_coder="$(rows "$tmpdir/out" | grep '^coder ' || true)"
[ -z "$line_coder" ] \
  || err "(d2) coder ne devrait pas apparaitre (ni steps ni session) : '$line_coder'"

# (f) --days transmis a la source : la requete de preflight porte la fenetre.
# 3 jours = 259 200 000 ms.
: > "$FAKE_LOG"
run_stats bash "$script" --days 3
[ "$rc" -eq 0 ] || err "(f) code $rc (attendu 0) : $(cat "$tmpdir/err")"
stats_url="$(grep '^/api/experimental/session/stats' "$FAKE_LOG" || true)"
[ -n "$stats_url" ] || err "(f) aucune requete session/stats dans le journal"
from="$(printf '%s' "$stats_url" | sed -n 's/.*[?&]from=\([0-9]*\).*/\1/p')"
to="$(printf '%s' "$stats_url" | sed -n 's/.*[?&]to=\([0-9]*\).*/\1/p')"
if [ -z "$from" ] || [ -z "$to" ]; then
  err "(f) bornes from/to absentes de la requete : $stats_url"
elif [ $((to - from)) -ne 259200000 ]; then
  err "(f) fenetre transmise = $((to - from)) ms (attendu 259200000)"
fi

# (c) plafond : docs-checker avec une session a 40 etapes (plafond 40, atteint)
# et une a 39 (plafond - 1, non atteint) -> une seule session au plafond.
cat > "$db" <<'JSON'
{"sessions": [
  {"id": "ses_cap", "agent": "docs-checker", "steps": 40, "age_ms": 1000},
  {"id": "ses_unc", "agent": "docs-checker", "steps": 39, "age_ms": 1000}
]}
JSON
run_stats bash "$script"
[ "$rc" -eq 0 ] || err "(c) code $rc (attendu 0) : $(cat "$tmpdir/err")"
line_dc="$(rows "$tmpdir/out" | grep '^docs-checker ' || true)"
[ "$(squeeze "$line_dc")" = "docs-checker 2 40 39.5 40 1" ] \
  || err "(c) detection du plafond inattendue : '$line_dc'"

# (g) fenetre vide -> code 2, message explicite.
cat > "$db" <<'JSON'
{"sessions": []}
JSON
run_stats bash "$script"
[ "$rc" -eq 2 ] || err "(g) code $rc (attendu 2) pour une fenetre vide"
grep -q 'aucune session dans la fenetre' "$tmpdir/err" \
  || err "(g) message « aucune session » absent : $(cat "$tmpdir/err")"

# (h) jq absent -> code 1. Le PATH ne contient que le faux opencode : le script
# doit s'arreter sur `command -v jq`, avant tout usage d'un autre outil.
nojq="$tmpdir/nojq"
mkdir -p "$nojq"
ln -sf "$bindir/opencode" "$nojq/opencode"
set +e
env PATH="$nojq" "$(command -v bash)" "$script" > "$tmpdir/out" 2> "$tmpdir/err"
rc=$?
set -e
[ "$rc" -eq 1 ] || err "(h) code $rc (attendu 1) sans jq"
grep -q 'jq introuvable' "$tmpdir/err" \
  || err "(h) message « jq introuvable » absent : $(cat "$tmpdir/err")"

# (i) attribution absente : des etapes sans champ `agent` -> echec explicite,
# aucune ligne inventee.
cat > "$db" <<'JSON'
{"sessions": [
  {"id": "ses_ano", "agent": null, "steps": 3, "age_ms": 1000}
]}
JSON
run_stats bash "$script"
[ "$rc" -eq 1 ] || err "(i) code $rc (attendu 1) sans attribution d'agent"
grep -q "n'ont pas de champ 'agent'" "$tmpdir/err" \
  || err "(i) message d'attribution absente absent : $(cat "$tmpdir/err")"

# Argument invalide : refus explicite, code 1 (jamais un tableau vide trompeur).
run_stats bash "$script" --days zero
[ "$rc" -eq 1 ] || err "argument --days invalide : code $rc (attendu 1)"

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "agent-step-stats: comptage, medianes, plafond, tirets, fenetre, attribution et dependances verifies"
