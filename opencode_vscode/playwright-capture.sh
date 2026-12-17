#!/bin/bash -p
# /etc/playwright-capture.sh — captures visuelles locales du deck cyber-2026-12.
#
# Interface :
#   playwright-capture.sh [--only <s01,s05>] [--no-mobile] [--reduced-motion] [-h|--help]
#
# Le script execute est fixe : /share/opencode/presentations/cyber-2026-12/capture/shoot.mjs.
# Le deck (../index-v3.html) et le dossier de sortie (../shots/) restent les
# valeurs par defaut du script, dans le workspace : --deck et --out sont
# refuses, comme tout autre argument. Les seules options acceptees sont
# --only <liste>, --no-mobile, --reduced-motion et -h/--help ; la liste de
# --only est validee (codes de slides ou ids, separateur virgule) et aucun
# metacaractere n'est admis.
#
# Navigateurs : PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright (image). Si le script,
# Node ou les navigateurs manquent, le wrapper echoue avec un message clair ;
# il n'installe rien. Decision : ADR-0046.
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : on fige
# l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne.
# Environnement non herite (NODE_OPTIONS, NODE_PATH, CHROMIUM_PATH, etc.) :
# suppression de toutes les variables exportees sauf celles que bash manipule,
# puis des fonctions exportees.
while IFS= read -r v; do
  case "$v" in PATH|PWD|SHLVL|OLDPWD|_) continue ;; esac
  unset -v "$v" 2>/dev/null || true
done < <(compgen -e)
while IFS= read -r f; do
  unset -f "$f" 2>/dev/null || true
done < <(compgen -A function)
IFS=$' \t\n'
HOME=/data/home
export HOME
PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
export PLAYWRIGHT_BROWSERS_PATH

WORKSPACE=/share/opencode
SCRIPT=/share/opencode/presentations/cyber-2026-12/capture/shoot.mjs

usage() {
  cat >&2 <<'EOF'
usage: playwright-capture.sh [--only <liste>] [--no-mobile] [--reduced-motion] [-h|--help]
EOF
}

die() {
  printf '[playwright-capture] erreur: %s\n' "$*" >&2
  exit 1
}

validate_only() {
  local value="$1"
  [ -n "$value" ] || die "--only : liste vide"
  [ "${#value}" -le 200 ] || die "--only : liste trop longue"
  [[ "$value" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*(,[A-Za-z0-9][A-Za-z0-9_-]*)*$ ]] \
    || die "--only : liste invalide (codes ou ids separes par des virgules, sans virgule vide)"
}

ARGS=()
ONLY_SEEN=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      ARGS+=("$1")
      shift
      ;;
    --no-mobile|--reduced-motion)
      ARGS+=("$1")
      shift
      ;;
    --only)
      [ "$ONLY_SEEN" -eq 0 ] || die "--only en double"
      [ "$#" -ge 2 ] || die "--only : valeur manquante"
      validate_only "$2"
      ARGS+=("--only" "$2")
      ONLY_SEEN=1
      shift 2
      ;;
    --only=*)
      [ "$ONLY_SEEN" -eq 0 ] || die "--only en double"
      validate_only "${1#--only=}"
      ARGS+=("--only" "${1#--only=}")
      ONLY_SEEN=1
      shift
      ;;
    --deck|--deck=*|--out|--out=*)
      die "option interdite: le deck et le dossier de sortie sont fixes par le wrapper"
      ;;
    *)
      die "argument refuse (voir --help)"
      ;;
  esac
done

[ -f "$SCRIPT" ] || die "script de capture introuvable: $SCRIPT"
[ -d /opt/ms-playwright ] || die "navigateurs Playwright absents (/opt/ms-playwright) : image sans Chromium ?"
command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"
cd "$WORKSPACE" || die "workspace introuvable: $WORKSPACE"
exec node "$SCRIPT" "${ARGS[@]}"
