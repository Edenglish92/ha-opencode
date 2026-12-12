#!/usr/bin/env bash
# Test du CONTRAT de version de run.sh (ADR-0037), sans executer run.sh : le
# script complet telecharge des binaires, ce test ne rejoue que ses trois
# idiomes, extraits du fichier et refuses s'ils divergent.
# LIMITE : ce test couvre l'idiome (option vide -> OC_PIN, valeur explicite ->
# valeur), pas le comportement en service ; la verification de la version
# installee reste manuelle apres installation (marqueur /data/bin/opencode.version).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

run=opencode_vscode/run.sh
fail=0

err() {
  echo "erreur: $*" >&2
  fail=1
}

# Les trois idiomes, sous leur forme canonique. Une divergence (repli litteral
# reintroduit, expression changee) est une erreur : c'est le contrat que
# check-version-pin.sh et lint.yml tiennent.
want_read="OC_VERSION_OPT=\"\$(jq -r '.opencode_version // \"\"' \"\$OPTIONS\")\""
want_assign="OC_VERSION=\"\${OC_VERSION_OPT:-\$OC_PIN}\""

pin_line="$(grep -E '^OC_PIN="[0-9]+\.[0-9]+\.[0-9]+"$' "$run" | head -n1 || true)"
read_line="$(grep -Fx -- "$want_read" "$run" | head -n1 || true)"
assign_line="$(grep -Fx -- "$want_assign" "$run" | head -n1 || true)"

[ -n "$pin_line" ] || err "$run : OC_PIN=\"x.y.z\" absent ou non semver stable"
[ -n "$read_line" ] \
  || err "$run : lecture de l'option divergente (attendu $want_read)"
[ -n "$assign_line" ] \
  || err "$run : application de l'option divergente (attendu $want_assign)"

if [ "$fail" -ne 0 ]; then
  exit 1
fi

# shellcheck disable=SC2086  # eval d'une ligne deja verifiee ligne entiere
eval "$pin_line"

options_dir="$(mktemp -d)"
trap 'rm -rf "$options_dir"' EXIT
OPTIONS="$options_dir/options.json"

check_case() {
  local label="$1" json="$2" expected="$3" got
  printf '%s' "$json" > "$OPTIONS"
  unset OC_VERSION_OPT OC_VERSION
  eval "$read_line"
  eval "$assign_line"
  got="$OC_VERSION"
  if [ "$got" = "$expected" ]; then
    echo "OK $label : OC_VERSION=${got}"
  else
    err "$label : OC_VERSION='${got}' (attendu '${expected}')"
  fi
}

# Le pin est lu dans run.sh, jamais recopie ici.
check_case "cle absente" '{}' "$OC_PIN"
check_case "cle vide" '{"opencode_version":""}' "$OC_PIN"
check_case "cle explicite 2.5.0" '{"opencode_version":"2.5.0"}' '2.5.0'
# Quatrieme cas : tant que OC_PIN vaut 2.5.0, le cas prescrit ci-dessus ne peut
# pas prouver que la valeur explicite l'emporte (une expression figee sur le pin
# le passerait). Une valeur impossible a confondre avec le pin ferme le trou.
check_case "cle explicite hors du pin" '{"opencode_version":"9.9.9"}' '9.9.9'

exit "$fail"
