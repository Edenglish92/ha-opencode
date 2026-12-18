#!/usr/bin/env bash
# Controle statique de la version par defaut d'OpenCode (ADR-0037). L'image
# porte le pin, le schema ne porte plus de version :
#   - les trois config.yaml declarent `opencode_version: ""` (vide = suivre le
#     pin de l'image) ;
#   - run.sh porte `OC_PIN="x.y.z"`, semver stable strict ;
#   - run.sh lit l'option avec `jq -r '.opencode_version // ""'` et applique
#     `${OC_VERSION_OPT:-$OC_PIN}` ;
#   - run.sh ne contient plus de repli litteral `// "<version>"`.
# Utilisable en local et depuis la CI : un OK par controle, premiere erreur
# annotee `::error::` quand `$CI` est defini (GitHub Actions), sinon `erreur:`;
# code 1 dans les deux cas.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

rw=opencode_vscode/config.yaml
ro=opencode_vscode_ro/config.yaml
fam=opencode_vscode_famille/config.yaml
run=opencode_vscode/run.sh

fail() {
  if [ -n "${CI:-}" ]; then
    echo "::error::$*"
  else
    echo "erreur: $*" >&2
  fi
  exit 1
}

for f in "$rw" "$ro" "$fam"; do
  grep -qx '  opencode_version: ""' "$f" \
    || fail "$f doit declarer exactement '  opencode_version: \"\"' (vide = suivre le pin de l'image)"
  echo "OK $f : opencode_version vide"
done

pin="$(sed -n 's/^OC_PIN="\([0-9][0-9.]*\)"$/\1/p' "$run" | head -n1)"
if ! [[ "$pin" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  fail "OC_PIN absent ou non semver stable dans $run (lu: '${pin:-<vide>}')"
fi
echo "OK $run : OC_PIN=${pin}"

grep -Fq "jq -r '.opencode_version // \"\"'" "$run" \
  || fail "$run ne lit pas l'option avec jq -r '.opencode_version // \"\"'"
echo "OK $run : option lue sans repli litteral"

# shellcheck disable=SC2016  # motif litteral, sans expansion
grep -Fq 'OC_VERSION="${OC_VERSION_OPT:-$OC_PIN}"' "$run" \
  || fail "$run n'applique pas l'expression \"\${OC_VERSION_OPT:-\$OC_PIN}\""
echo "OK $run : option vide remplacee par OC_PIN"

if grep -Eq '//[[:space:]]*"[0-9][^"]*"' "$run"; then
  fail "$run contient encore un repli litteral // \"<version>\""
fi
echo "OK $run : aucun repli litteral // \"<version>\""
