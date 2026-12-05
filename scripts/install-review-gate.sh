#!/usr/bin/env bash
# Installe le review gate dans le depot courant : hook pre-commit versionne,
# branche sur scripts/review-gate.sh.
#
# Usage : bash scripts/install-review-gate.sh [--force]
#   --force  installe meme si .git/hooks contient des hooks actifs, qui seront
#            alors ignores par core.hooksPath=.githooks.
set -euo pipefail

force=false
for arg in "$@"; do
  case "$arg" in
    --force) force=true ;;
    *) echo "usage: $0 [--force]" >&2; exit 2 ;;
  esac
done

repo="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "hors d'un depot git" >&2
  exit 1
}
cd "$repo" || exit 1
# Verifier les fichiers avant de toucher a la configuration du depot : un echec
# ici ne laisse rien a moitie configure.
missing=0
for f in .githooks/pre-commit scripts/review-gate.sh; do
  if [ ! -f "$f" ]; then
    echo "erreur: $f introuvable" >&2
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  exit 1
fi
chmod +x .githooks/pre-commit scripts/review-gate.sh

# Des hooks actifs dans .git/hooks seraient ignores en silence par
# core.hooksPath : les lister et refuser, sauf --force explicite.
existing_hooks=""
if [ -d .git/hooks ]; then
  for hook in .git/hooks/*; do
    [ -e "$hook" ] || continue
    case "$hook" in
      *.sample) continue ;;
    esac
    existing_hooks="${existing_hooks}  ${hook}
"
  done
fi
if [ -n "$existing_hooks" ]; then
  if [ "$force" != "true" ]; then
    echo "erreur: .git/hooks contient des hooks actifs :" >&2
    printf '%s' "$existing_hooks" >&2
    echo "core.hooksPath=.githooks les desactiverait. Relancer avec --force pour les ignorer consciemment." >&2
    exit 1
  fi
  echo "attention: --force, ces hooks de .git/hooks seront ignores :" >&2
  printf '%s' "$existing_hooks" >&2
fi

# Remplacer core.hooksPath en connaissance de cause, et savoir revenir.
previous="$(git config --get core.hooksPath || true)"
if [ -n "$previous" ]; then
  echo "attention: core.hooksPath vaut deja '$previous', il sera remplace par .githooks" >&2
fi

restore_hooks_path() {
  if [ -n "$previous" ]; then
    git config core.hooksPath "$previous"
    echo "core.hooksPath restaure a '$previous'" >&2
  else
    git config --unset core.hooksPath 2>/dev/null || true
    echo "core.hooksPath retire (aucune valeur precedente)" >&2
  fi
  exit 1
}
trap restore_hooks_path ERR

git config core.hooksPath .githooks

for c in opencode jq timeout; do
  command -v "$c" >/dev/null 2>&1 || echo "attention: $c introuvable, le hook bloquera" >&2
done
if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
  echo "attention: ni sha256sum ni shasum, le hook bloquera" >&2
fi

trap - ERR
echo "review gate installe (core.hooksPath=.githooks)"
