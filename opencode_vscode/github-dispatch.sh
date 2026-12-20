#!/bin/bash -p
# /etc/github-dispatch.sh — dispatch restreint des workflows planifies GitHub
# (ADR-0071).
#
# Interface :
#   github-dispatch.sh <owner/repo> <workflow> --ref main [--dry-run|--apply]
#
# Garde-fous :
#   - depot unique : Edenglish92/ha-opencode ;
#   - workflows maintenance.yml et vuln-scan.yml seulement (slash, %, .. et
#     tout autre nom refuses) ;
#   - ref `main` seulement, aucun --input ni donnee acceptee ;
#   - corps constant {"ref":"main"} dans un fichier temporaire ;
#   - le PAT vient de `git credential fill` et part vers curl sur stdin (`-H @-`) :
#     il n'est jamais dans argv, un fichier, un log ou la sortie ;
#   - --dry-run par defaut ; --apply explicite ; HTTP 204 corps vide = succes.
set -euo pipefail
umask 077
# Meme durcissement que /etc/github-api.sh : chemin absolu des outils et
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
# HOME fixe comme les autres wrappers : le PAT vit dans le credential store de
# /data/home, jamais lu depuis l'environnement ni depuis /etc/passwd.
HOME=/data/home
export HOME
# GIT_CONFIG_NOSYSTEM=1 coupe la config systeme ; le wrapper ne pose pas
# GIT_CONFIG_GLOBAL (une valeur heritee est supprimee par l'assainissement).
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false
export SSH_ASKPASS_REQUIRE=never GIT_CONFIG_NOSYSTEM=1

ALLOWED_REPO="Edenglish92/ha-opencode"
API="https://api.github.com/repos"

usage() {
  cat >&2 <<'EOF'
usage:
  github-dispatch.sh <owner/repo> <workflow> --ref main [--dry-run|--apply]
EOF
}

die() {
  printf '[github-dispatch] erreur: %s\n' "$*" >&2
  exit 1
}

lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

check_repo() {
  local repo="$1"
  [ "$(lower "$repo")" = "$(lower "$ALLOWED_REPO")" ] \
    || die "depot hors allowlist: $repo (seul $ALLOWED_REPO est autorise)"
}

check_workflow() {
  local w="$1"
  case "$w" in
    ""|*/*|*%*|*..*) die "workflow refuse: '$w'" ;;
    maintenance.yml|vuln-scan.yml) ;;
    *) die "workflow hors allowlist: '$w' (maintenance.yml ou vuln-scan.yml seulement)" ;;
  esac
}

# Lit le PAT dans le credential store. Aucun prompt : un store vide est une
# erreur claire, pas une attente. L'en-tete part sur stdin de curl.
# GIT_ASKPASS/SSH_ASKPASS sont neutralises : GIT_TERMINAL_PROMPT=0 seul ne
# bloque pas un askpass configure.
apply_request() {
  local method="$1" url="$2" data="${3:-}" cred token
  cred="$(printf 'protocol=https\nhost=github.com\n\n' \
    | GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false SSH_ASKPASS_REQUIRE=never \
      git credential fill 2>/dev/null || true)"
  token="$(printf '%s\n' "$cred" | sed -n 's/^password=//p' | head -n1)"
  if [ -z "$token" ]; then
    die "aucun jeton GitHub dans le credential store (git credential fill vide) ; configure 'git credential approve' pour github.com, rien n'a ete envoye"
  fi
  local -a args=(--fail-with-body -sS --connect-timeout 10 --max-time 60 -X "$method")
  if [ -n "$data" ]; then
    args+=(--data-binary "@$data")
  fi
  printf 'Authorization: Bearer %s\nAccept: application/vnd.github+json\nContent-Type: application/json\n' "$token" \
    | curl "${args[@]}" -H @- "$url"
}

[ "$#" -ge 2 ] || { usage; exit 2; }
repo="$1" workflow="$2"
ref="" seen_dry=0 seen_apply=0
shift 2
while [ "$#" -gt 0 ]; do
  case "$1" in
    --ref) [ "$#" -ge 2 ] || die "--ref attend une reference"; ref="$2"; shift 2 ;;
    --dry-run) seen_dry=1; shift ;;
    --apply) seen_apply=1; shift ;;
    *) die "argument inconnu: $1" ;;
  esac
done
[ "$seen_dry" = 1 ] && [ "$seen_apply" = 1 ] && die "choisir --dry-run ou --apply, pas les deux"
[ -n "$ref" ] || die "--ref est obligatoire (main uniquement)"
check_repo "$repo"
check_workflow "$workflow"
[ "$ref" = "main" ] || die "ref autorisee: main uniquement (recu: '$ref')"
url="$API/$ALLOWED_REPO/actions/workflows/$workflow/dispatches"
payload='{"ref":"main"}'

if [ "$seen_apply" = 1 ]; then
  tmp="$(mktemp /tmp/github-dispatch-body.XXXXXX)"
  trap 'rm -f "$tmp"' EXIT
  printf '%s' "$payload" > "$tmp"
  if ! out="$(apply_request POST "$url" "$tmp")"; then
    rm -f "$tmp"
    trap - EXIT
    if [ -n "$out" ]; then
      printf '[github-dispatch] erreur: reponse HTTP: %s\n' "$out" >&2
    else
      printf '[github-dispatch] erreur: requete dispatch en echec\n' >&2
    fi
    exit 1
  fi
  rm -f "$tmp"
  trap - EXIT
  if [ -n "$out" ]; then
    printf '[github-dispatch] erreur: reponse inattendue (corps non vide): %s\n' "$out" >&2
    exit 1
  fi
  printf 'github-dispatch: %s sur %s accepte (HTTP 204)\n' "$workflow" "$ref"
else
  printf '[dry-run] POST %s\n%s\n' "$url" "$payload"
fi
