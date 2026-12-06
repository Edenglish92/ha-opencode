#!/bin/bash -p
# /etc/github-api.sh — acces authentifie a l'API GitHub pour l'agent github-writer.
#
# Interface :
#   github-api.sh read    <owner/repo> <path> [--dry-run|--apply]
#   github-api.sh comment <owner/repo> <number> --body-file <file> [--dry-run|--apply]
#   github-api.sh pr      <owner/repo> --head <branch> --base <branch> \
#                         --title <text> --body-file <file> [--dry-run|--apply]
#
# Garde-fous :
#   - depot unique : Edenglish92/ha-opencode ;
#   - chemins de lecture limites a une allowlist ; `..` refuse ;
#   - corps sous /share/opencode ou /tmp/opencode, jamais /config, /data ni un secret ;
#   - branche head validee, base `main` uniquement ;
#   - le PAT vient de `git credential fill` et part vers curl sur stdin (`-H @-`) :
#     il n'est jamais dans argv, un fichier, un log ou la sortie ;
#   - --dry-run par defaut ; --apply explicite.
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : la regle `shell` de
# l'agent matche par sous-chaine, donc `PATH=/tmp/x:$PATH /etc/github-api.sh ...`
# ferait resoudre bash/git/curl vers un faux binaire (PAT ecrit sur stdin dans un
# fichier lisible). On fige l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne ;
# LD_PRELOAD reste hors de portee d'un script (voir ADR-0024).
# Environnement non herite : la regle `shell` de l'agent matche par sous-chaine,
# donc `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper
# GIT_CONFIG_VALUE_0='!...' /etc/github-api.sh ...` est accepte et ferait jouer
# ce helper par `git credential fill`. On supprime TOUTES les variables
# exportees sauf celles que bash manipule (enumeration, pas liste noire), puis
# les fonctions exportees.
while IFS= read -r v; do
  case "$v" in PATH|PWD|SHLVL|OLDPWD|_) continue ;; esac
  unset -v "$v" 2>/dev/null || true
done < <(compgen -e)
while IFS= read -r f; do
  unset -f "$f" 2>/dev/null || true
done < <(compgen -A function)
IFS=$' \t\n'
# HOME n'est jamais lu depuis l'environnement (ni /etc/passwd) : l'app fixe
# HOME=/data/home dans run.sh ; c'est la que vivent .gitconfig, .git-credentials
# et .config/opencode dont dependent le PAT et la gate.
HOME=/data/home
export HOME
# Variables voulues, posees apres l'assainissement. GIT_CONFIG_NOSYSTEM=1 coupe
# la config systeme. Le wrapper ne pose pas GIT_CONFIG_GLOBAL ; si elle est
# heritee, elle est supprimee ; git utilise alors $HOME/.gitconfig et
# ~/.git-credentials.
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false
export SSH_ASKPASS_REQUIRE=never GIT_CONFIG_NOSYSTEM=1

ALLOWED_REPO="Edenglish92/ha-opencode"
API="https://api.github.com/repos"
# Racines de corps resolues une fois : `realpath -m` accepte une racine absente
# (CI sans /share/opencode). La comparaison porte sur la racine canonique, sinon
# un corps atteint par un lien symbolique serait refuse comme hors racine.
SHARE_REAL="$(realpath -m -- /share/opencode)"
TMP_REAL="$(realpath -m -- /tmp/opencode)"

usage() {
  cat >&2 <<'EOF'
usage:
  github-api.sh read    <owner/repo> <path> [--dry-run|--apply]
  github-api.sh comment <owner/repo> <number> --body-file <file> [--dry-run|--apply]
  github-api.sh pr      <owner/repo> --head <branch> --base <branch> --title <text> --body-file <file> [--dry-run|--apply]
EOF
}

die() {
  printf '[github-api] erreur: %s\n' "$*" >&2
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

check_read_path() {
  local p="$1"
  case "$p" in
    ""|/*) die "chemin refuse: '$p'" ;;
    *%*) die "chemin refuse (encodage): '$p'" ;;
    *..*) die "chemin refuse (..): '$p'" ;;
  esac
  case "$p" in
    pulls|pulls/*|issues|issues/*|commits/*|branches|branches/*|actions/runs*|contents/*)
      ;;
    *) die "chemin hors allowlist: $p" ;;
  esac
}

BODY_REAL=""
check_body_file() {
  local f="$1" real
  [ -f "$f" ] || die "corps introuvable: $f"
  real="$(realpath -e -- "$f" 2>/dev/null)" || die "corps illisible: $f"
  case "$real" in
    */secrets.yaml|secrets.yaml|*/.git-credentials|.git-credentials|*/.storage|.storage|*/.storage/*|.storage/*)
      die "corps refuse (secret): $real" ;;
    /config|/config/*|/data|/data/*) die "corps hors $SHARE_REAL ou $TMP_REAL: $real" ;;
    "$SHARE_REAL"/*|"$TMP_REAL"/*) ;;
    *) die "corps hors $SHARE_REAL ou $TMP_REAL: $real" ;;
  esac
  BODY_REAL="$real"
}

check_branch() {
  local b="$1" label="$2"
  case "$b" in
    ""|*..*) die "branche $label invalide: '$b'" ;;
  esac
  case "$b" in
    -*|[!A-Za-z0-9._/-]*) die "branche $label invalide: '$b'" ;;
  esac
  [[ "$b" =~ ^[A-Za-z0-9._/-]+$ ]] || die "branche $label invalide: '$b'"
}

check_number() {
  local n="$1"
  [[ "$n" =~ ^[0-9]+$ ]] || die "numero invalide: '$n'"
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

cmd_read() {
  [ "$#" -ge 2 ] || { usage; exit 2; }
  local repo="$1" path="$2" seen_dry=0 seen_apply=0
  shift 2
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run) seen_dry=1; shift ;;
      --apply) seen_apply=1; shift ;;
      *) die "argument inconnu: $1" ;;
    esac
  done
  [ "$seen_dry" = 1 ] && [ "$seen_apply" = 1 ] && die "choisir --dry-run ou --apply, pas les deux"
  check_repo "$repo"
  check_read_path "$path"
  local url="$API/$ALLOWED_REPO/$path"
  if [ "$seen_apply" = 1 ]; then
    apply_request GET "$url"
  else
    printf '[dry-run] GET %s\n' "$url"
  fi
}

cmd_comment() {
  [ "$#" -ge 2 ] || { usage; exit 2; }
  local repo="$1" number="$2" body="" seen_dry=0 seen_apply=0
  shift 2
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --body-file) [ "$#" -ge 2 ] || die "--body-file attend un chemin"; body="$2"; shift 2 ;;
      --dry-run) seen_dry=1; shift ;;
      --apply) seen_apply=1; shift ;;
      *) die "argument inconnu: $1" ;;
    esac
  done
  [ "$seen_dry" = 1 ] && [ "$seen_apply" = 1 ] && die "choisir --dry-run ou --apply, pas les deux"
  [ -n "$body" ] || die "--body-file est obligatoire"
  check_repo "$repo"
  check_number "$number"
  check_body_file "$body"
  local url="$API/$ALLOWED_REPO/issues/$number/comments" payload tmp
  payload="$(jq -n --rawfile b "$BODY_REAL" '{body:$b}')"
  if [ "$seen_apply" = 1 ]; then
    tmp="$(mktemp "${TMPDIR:-/tmp}/github-api-body.XXXXXX")"
    trap 'rm -f "$tmp"' EXIT
    printf '%s' "$payload" > "$tmp"
    apply_request POST "$url" "$tmp"
    rm -f "$tmp"
    trap - EXIT
  else
    printf '[dry-run] POST %s\n%s\n' "$url" "$payload"
  fi
}

cmd_pr() {
  [ "$#" -ge 1 ] || { usage; exit 2; }
  local repo="$1" head="" base="" title="" body="" seen_dry=0 seen_apply=0
  shift
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --head) [ "$#" -ge 2 ] || die "--head attend une branche"; head="$2"; shift 2 ;;
      --base) [ "$#" -ge 2 ] || die "--base attend une branche"; base="$2"; shift 2 ;;
      --title) [ "$#" -ge 2 ] || die "--title attend un texte"; title="$2"; shift 2 ;;
      --body-file) [ "$#" -ge 2 ] || die "--body-file attend un chemin"; body="$2"; shift 2 ;;
      --dry-run) seen_dry=1; shift ;;
      --apply) seen_apply=1; shift ;;
      *) die "argument inconnu: $1" ;;
    esac
  done
  [ "$seen_dry" = 1 ] && [ "$seen_apply" = 1 ] && die "choisir --dry-run ou --apply, pas les deux"
  [ -n "$head" ] || die "--head est obligatoire"
  [ -n "$title" ] || die "--title est obligatoire"
  [ -n "$body" ] || die "--body-file est obligatoire"
  check_repo "$repo"
  check_branch "$head" "head"
  [ "$base" = "main" ] || die "base autorisee: main uniquement (recu: '${base:-}')"
  check_body_file "$body"
  local url="$API/$ALLOWED_REPO/pulls" payload tmp
  payload="$(jq -n --rawfile b "$BODY_REAL" --arg t "$title" --arg h "$head" --arg base "$base" \
    '{title:$t, head:$h, base:$base, body:$b}')"
  if [ "$seen_apply" = 1 ]; then
    tmp="$(mktemp "${TMPDIR:-/tmp}/github-api-body.XXXXXX")"
    trap 'rm -f "$tmp"' EXIT
    printf '%s' "$payload" > "$tmp"
    apply_request POST "$url" "$tmp"
    rm -f "$tmp"
    trap - EXIT
  else
    printf '[dry-run] POST %s\n%s\n' "$url" "$payload"
  fi
}

[ "$#" -ge 1 ] || { usage; exit 2; }
sub="$1"
shift
case "$sub" in
  read) cmd_read "$@" ;;
  comment) cmd_comment "$@" ;;
  pr) cmd_pr "$@" ;;
  -h|--help|help) usage ;;
  *) usage; exit 2 ;;
esac
