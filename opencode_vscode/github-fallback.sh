#!/bin/bash -p
# /etc/github-fallback.sh — repli des workflows planifies GitHub (ADR-0071).
#
# Usage strict :
#   github-fallback.sh monthly   # Monthly refresh (maintenance.yml)
#   github-fallback.sh weekly    # Vulnerability scan (vuln-scan.yml)
#
# Le script lit les runs du depot via /etc/github-api.sh read ... --apply et ne
# dispatche le workflow (via /etc/github-dispatch.sh) que si AUCUN run pertinent
# n'existe depuis la fenetre :
#   - monthly : depuis le 1er du mois courant 00:00 UTC (maintenance.yml) ;
#   - weekly  : depuis le jeudi 00:00 UTC le plus recent (vuln-scan.yml).
# Une lecture en erreur ou un JSON invalide sort 1 SANS dispatch ; un echec de
# dispatch sort 1. Un plafond de pagination atteint sans aucun match et sans
# couvrir la fenetre sort 1 SANS dispatch.
set -euo pipefail
umask 077
# Meme durcissement que les wrappers : chemin absolu des outils et
# environnement non herite (la regle `shell` d'un agent matche par sous-chaine).
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne ;
# LD_PRELOAD reste hors de portee d'un script (voir ADR-0024).
# On supprime TOUTES les variables exportees sauf celles que bash manipule
# (enumeration, pas liste noire), puis les fonctions exportees.
while IFS= read -r v; do
  case "$v" in PATH|PWD|SHLVL|OLDPWD|_) continue ;; esac
  unset -v "$v" 2>/dev/null || true
done < <(compgen -e)
while IFS= read -r f; do
  unset -f "$f" 2>/dev/null || true
done < <(compgen -A function)
IFS=$' \t\n'
# HOME fixe comme les autres wrappers, jamais lu depuis l'environnement ni
# depuis /etc/passwd.
HOME=/data/home
export HOME
# GIT_CONFIG_NOSYSTEM=1 coupe la config systeme ; le script ne pose pas
# GIT_CONFIG_GLOBAL (une valeur heritee est supprimee par l'assainissement).
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false
export SSH_ASKPASS_REQUIRE=never GIT_CONFIG_NOSYSTEM=1

GITHUB_API=/etc/github-api.sh
GITHUB_DISPATCH=/etc/github-dispatch.sh
REPO="Edenglish92/ha-opencode"
MAX_PAGES=10
PER_PAGE=100

usage() {
  printf 'usage: %s monthly|weekly\n' "${0##*/}" >&2
  exit 2
}

fail() {
  printf 'github-fallback: erreur: %s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 1 ] || usage
mode="$1"
case "$mode" in
  monthly)
    workflow="maintenance.yml"
    workflow_path=".github/workflows/maintenance.yml"
    ;;
  weekly)
    workflow="vuln-scan.yml"
    workflow_path=".github/workflows/vuln-scan.yml"
    ;;
  *) usage ;;
esac

[ -x "$GITHUB_API" ] || fail "wrapper introuvable ou non executable: $GITHUB_API"

now_s="$(date -u +%s)"
if [ "$mode" = "monthly" ]; then
  day="$(date -u -d "@$now_s" +%Y-%m-01)"
else
  dow="$(date -u -d "@$now_s" +%u)"  # 1 lundi .. 7 dimanche
  back=$(( (dow + 3) % 7 ))          # jeudi=4 -> 0 jour en arriere
  day="$(date -u -d "@$(( now_s - back * 86400 ))" +%Y-%m-%d)"
fi
since="${day}T00:00:00Z"

tmpdir="$(mktemp -d /tmp/github-fallback.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
matches="$tmpdir/matches.ndjson"
: > "$matches"

covered=0
page=1
while [ "$page" -le "$MAX_PAGES" ]; do
  path="actions/runs?per_page=$PER_PAGE"
  if [ "$page" -gt 1 ]; then
    path="$path&page=$page"
  fi
  if ! json="$("$GITHUB_API" read "$REPO" "$path" --apply)"; then
    fail "lecture des runs impossible (page $page) : aucun dispatch effectue"
  fi
  if ! printf '%s' "$json" | jq -e '.workflow_runs | type == "array"' >/dev/null 2>&1; then
    fail "reponse de lecture invalide (page $page) : aucun dispatch effectue"
  fi
  if ! printf '%s' "$json" | jq -c --arg path "$workflow_path" --arg since "$since" \
      '.workflow_runs[] | select(.path == $path) | select(.created_at >= $since)' >> "$matches"; then
    fail "filtrage des runs impossible (page $page) : aucun dispatch effectue"
  fi
  if [ "$(wc -l < "$matches" | tr -d '[:space:]')" -gt 0 ]; then
    covered=1
    break
  fi
  page_count="$(printf '%s' "$json" | jq '.workflow_runs | length')"
  if ! [[ "$page_count" =~ ^[0-9]+$ ]]; then
    fail "comptage des runs illisible (page $page) : aucun dispatch effectue"
  fi
  if [ "$page_count" -eq 0 ] || [ "$page_count" -lt "$PER_PAGE" ]; then
    covered=1
    break
  fi
  oldest="$(printf '%s' "$json" | jq -r '.workflow_runs
    | map(.created_at // empty)
    | map(select(length > 0))
    | min // empty')"
  if [ -n "$oldest" ] && [[ "$oldest" < "$since" ]]; then
    covered=1
    break
  fi
  page=$((page + 1))
done

if [ "$covered" -ne 1 ]; then
  fail "plafond de pagination atteint ($MAX_PAGES pages) sans couvrir $since : aucun dispatch effectue"
fi

count="$(wc -l < "$matches" | tr -d '[:space:]')"
if [ "$count" -gt 0 ]; then
  latest="$(head -n 1 "$matches")"
  summary="$(printf '%s' "$latest" | jq -r '[.event // "?", .status // "?", .conclusion // "-"] | @tsv')"
  IFS=$'\t' read -r event status conclusion <<<"$summary"
  printf 'github-fallback: au moins %s run(s) %s depuis %s ; dernier: event=%s status=%s conclusion=%s ; aucun dispatch\n' \
    "$count" "$workflow" "$since" "$event" "$status" "$conclusion"
  exit 0
fi

[ -x "$GITHUB_DISPATCH" ] || fail "wrapper dispatch introuvable ou non executable: $GITHUB_DISPATCH"
if ! "$GITHUB_DISPATCH" "$REPO" "$workflow" --ref main --apply; then
  fail "dispatch de $workflow impossible"
fi
printf 'github-fallback: aucun run %s depuis %s ; dispatch de %s sur main effectue\n' \
  "$workflow" "$since" "$workflow"
exit 0
