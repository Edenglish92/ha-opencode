#!/usr/bin/env bash
# Controle hors ligne des epingles des composants de l'image (ADR-0070, ADR-0072) :
#   - le tag ShellCheck du Dockerfile (vX.Y.Z) est identique aux trois
#     `version:` du job ShellCheck de .github/workflows/lint.yml ;
#   - opencode_vscode/package.json et package-lock.json existent, portent des
#     versions exactes sans ^ ni ~, et le lock reprend exactement les versions
#     de package.json (lus par jq, aucune installation npm ni reseau) ;
#   - l'override `image-size` de package.json est present, exact (x.y.z, sans
#     ^ ni ~), et TOUTES les entrees de `.packages` dont la cle vaut
#     `node_modules/image-size` ou se termine par `/node_modules/image-size`
#     (y compris sous scope) portent exactement cette version ; l'absence d'une
#     telle entree est une erreur explicite (retirer l'override, ADR-0072) ;
#   - le lock est en lockfileVersion 3, chaque entree de `.packages` (hors "")
#     porte `resolved` et `integrity` non vides, et chaque dependance declaree
#     (`.dependencies` / `.optionalDependencies`) resout vers une entree du lock
#     (`node_modules/<dep>`, ou en remontant les ancetres imbriques
#     `<parent>/node_modules/<dep>` jusqu'a la racine).
# Utilisable en local et depuis la CI : un OK par controle, premiere erreur
# annotee `::error::` quand $CI est defini (GitHub Actions), sinon `erreur:`;
# code 1 dans les deux cas.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

dockerfile=opencode_vscode/Dockerfile
lint=.github/workflows/lint.yml
pkg=opencode_vscode/package.json
lock=opencode_vscode/package-lock.json

fail() {
  if [ -n "${CI:-}" ]; then
    echo "::error::$*"
  else
    echo "erreur: $*" >&2
  fi
  exit 1
}

tag="$(sed -n 's/^ARG SHELLCHECK_VERSION=\(v[0-9][0-9.]*\)$/\1/p' "$dockerfile" | head -n1)"
if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  fail "SHELLCHECK_VERSION absent ou non semver vX.Y.Z dans $dockerfile (lu: '${tag:-<vide>}')"
fi

mapfile -t lint_versions < <(sed -n 's/^[[:space:]]*version:[[:space:]]*"\(.*\)"$/\1/p' "$lint")
if [ "${#lint_versions[@]}" -ne 3 ]; then
  fail "$lint doit porter exactement trois lignes version: pour ShellCheck (trouve ${#lint_versions[@]})"
fi
for v in "${lint_versions[@]}"; do
  if [ "$v" != "$tag" ]; then
    fail "$lint porte version: \"$v\" alors que $dockerfile epingle SHELLCHECK_VERSION=${tag}"
  fi
done
echo "OK $dockerfile / $lint : ShellCheck ${tag} identique aux trois jobs"

[ -f "$pkg" ] || fail "$pkg absent"
[ -f "$lock" ] || fail "$lock absent"
jq -e . "$pkg" >/dev/null 2>&1 || fail "$pkg n'est pas un JSON valide"
jq -e . "$lock" >/dev/null 2>&1 || fail "$lock n'est pas un JSON valide"

lockfile_version="$(jq -r '.lockfileVersion // empty' "$lock")"
if [ "$lockfile_version" != "3" ]; then
  fail "$lock : lockfileVersion 3 attendu (lu: '${lockfile_version:-<vide>}')"
fi
echo "OK $lock : lockfileVersion 3"

bad_entries="$(jq -r '.packages // {}
  | to_entries[]
  | select(.key != "")
  | select((.value.resolved | type) != "string" or .value.resolved == ""
           or (.value.integrity | type) != "string" or .value.integrity == "")
  | .key' "$lock")"
if [ -n "$bad_entries" ]; then
  fail "$lock : resolved/integrity non vide attendu pour : $(printf '%s' "$bad_entries" | tr '\n' ' ')"
fi
echo "OK $lock : resolved et integrity presents pour chaque entree"

unresolved="$(jq -r '
  def dep_resolves($pkgs; $path; $dep):
    ($pkgs["node_modules/" + $dep] != null)
    or ($path != ""
      and (
        ($pkgs[$path + "/node_modules/" + $dep] != null)
        or (($path | test("/node_modules/(@[^/]+/)?[^/]+$"))
            and dep_resolves($pkgs; ($path | sub("/node_modules/(@[^/]+/)?[^/]+$"; "")); $dep))
      ));
  .packages as $pkgs
  | $pkgs
  | to_entries[]
  | .key as $path
  | ((.value.dependencies // {}) + (.value.optionalDependencies // {}))
  | keys[]
  | . as $dep
  | select((dep_resolves($pkgs; $path; $dep)) | not)
  | "\(if $path == "" then "<root>" else $path end) -> \($dep)"
' "$lock")"
if [ -n "$unresolved" ]; then
  fail "$lock : dependance declaree sans entree dans le lock : $(printf '%s' "$unresolved" | tr '\n' ' ')"
fi
echo "OK $lock : fermeture des dependances declarees"

for name in playwright pptxgenjs; do
  spec="$(jq -r --arg n "$name" '.dependencies[$n] // empty' "$pkg")"
  if ! [[ "$spec" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    fail "$pkg : version exacte x.y.z attendue pour $name (lu: '${spec:-<vide>}')"
  fi
done

bad="$(jq -r '.dependencies // {} | to_entries[]
  | select(.value | test("^[0-9]+\\.[0-9]+\\.[0-9]+$") | not)
  | "\(.key)=\(.value)"' "$pkg")"
if [ -n "$bad" ]; then
  fail "$pkg : versions non exactes (sans ^ ni ~ attendues) : $bad"
fi
echo "OK $pkg : versions exactes (playwright, pptxgenjs)"

# Override image-size (ADR-0072) : version exacte, presente dans le lock.
override="$(jq -r '.overrides["image-size"] // empty' "$pkg")"
if [ -z "$override" ]; then
  fail "$pkg : overrides[\"image-size\"] absent"
fi
if ! [[ "$override" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  fail "$pkg : overrides[\"image-size\"] doit etre une version exacte x.y.z (lu: '$override')"
fi
override_keys="$(jq -r --arg name "image-size" '
  .packages // {}
  | keys[]
  | . as $k
  | select($k == ("node_modules/" + $name)
      or ($k | endswith("/node_modules/" + $name)))' "$lock")"
if [ -z "$override_keys" ]; then
  fail "$lock : aucune entree node_modules/image-size alors que $pkg porte overrides[\"image-size\"] ; retirer l'override et mettre ADR-0072 a jour"
fi
bad_override="$(jq -r --arg name "image-size" --arg want "$override" '
  .packages // {}
  | to_entries[]
  | select(.key == ("node_modules/" + $name)
      or (.key | endswith("/node_modules/" + $name)))
  | select((.value.version // "") != $want)
  | "\(.key)=\(.value.version // "<vide>")"' "$lock")"
if [ -n "$bad_override" ]; then
  fail "$lock : entrees node_modules/image-size doivent valoir '$override' : $bad_override (overrides[\"image-size\"] de $pkg)"
fi
echo "OK $pkg / $lock : overrides[image-size] ${override} identique a toutes les entrees node_modules/image-size"

while IFS= read -r name; do
  spec="$(jq -r --arg n "$name" '.dependencies[$n]' "$pkg")"
  lock_spec="$(jq -r --arg n "$name" '.packages[""].dependencies[$n] // empty' "$lock")"
  lock_version="$(jq -r --arg n "$name" '.packages["node_modules/" + $n].version // empty' "$lock")"
  if [ "$lock_spec" != "$spec" ]; then
    fail "$lock : packages[\"\"].dependencies[\"$name\"] vaut '${lock_spec:-<vide>}', attendu '$spec'"
  fi
  if [ "$lock_version" != "$spec" ]; then
    fail "$lock : node_modules/$name vaut '${lock_version:-<vide>}', attendu '$spec'"
  fi
  echo "OK $lock : $name ${spec} conforme a $pkg"
done < <(jq -r '.dependencies // {} | keys[]' "$pkg")
