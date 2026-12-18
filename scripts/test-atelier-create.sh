#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/atelier-create.sh (profil famille,
# etape 2) : aucun Node, Playwright ou Chromium reel n'est utilise pour le
# wrapper. Une copie du wrapper est adaptee (racine /data/atelier, script,
# dossier des navigateurs, PATH de test) avec un faux `node` qui journalise son
# cwd, ses arguments et son environnement, et imprime un chemin. Seul
# `node --check` reel (et la parite de validation jq <-> .mjs) utilise Node
# quand il est present sur l'hote.
#
# Cas couverts :
#   (a) argument refuse (le wrapper n'en accepte aucun), cwd hors de la racine,
#       cwd a la racine, sous-dossier, nom de compte invalide ;
#   (b) demande absente, lien symbolique, trop grosse, JSON invalide, type
#       inconnu, champ inconnu, bornes depassees, nom invalide : refuses sans
#       appeler node ;
#   (c) cas valides pptx, chart, image (png et svg), html : arguments fixes
#       transmis, demande supprimee (deplacee puis nettoyee), chemins imprimes,
#       suffixes -2 en cas de collision et extensions selon le format ;
#   (d) environnement herite vide, HOME=/data/home, PLAYWRIGHT_BROWSERS_PATH
#       pose, cwd canonique du dossier de session ;
#   (e) node, script ou navigateurs absents : echec explicite, node non appele ;
#       syntaxe de atelier-create.mjs verifiee avec node --check si dispo ;
#   (f) parite accept/refus entre la validation jq du wrapper et le mode
#       --validate de atelier-create.mjs quand Node est present (sinon le test
#       le dit et continue sans echouer).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

src="opencode_vscode/atelier-create.sh"
mjs="opencode_vscode/atelier-create.mjs"
[ -f "$src" ] || { echo "wrapper introuvable : $src" >&2; exit 1; }
[ -f "$mjs" ] || { echo "script de creation introuvable : $mjs" >&2; exit 1; }
mjs_abs="$PWD/$mjs"

real_node=""
if command -v node >/dev/null 2>&1; then
  real_node="$(command -v node)"
  "$real_node" --check "$mjs" || { echo "atelier-create.mjs: syntaxe invalide (node --check)" >&2; exit 1; }
fi

tmpdir="$(mktemp -d /tmp/atelier-create-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
root="$tmpdir/atelier"
session="$root/Alice"
mkdir -p "$bindir" "$root" "$session" "$session/sub" "$root/bad.dir" \
  "$tmpdir/outside" "$tmpdir/browsers"
log="$tmpdir/node.log"
: > "$log"

# Le wrapper tourne avec un PATH reduit au seul dossier de test : aucune
# commande reelle de l'hote (node, jq de production...) n'est visible hors des
# liens explicites ci-dessous.
link_base() {
  local dir="$1" tool tool_path
  for tool in realpath tr mkdir cat jq stat mktemp mv rm chmod; do
    tool_path="$(command -v "$tool")" \
      || { echo "outil de base introuvable pour le test : $tool" >&2; exit 1; }
    ln -sf "$tool_path" "$dir/$tool"
  done
}
link_base "$bindir"

cat > "$bindir/node" <<'FAKE'
#!/bin/bash
{
  printf 'CWD=%s\n' "$(pwd)"
  printf 'HOME=%s\n' "${HOME-}"
  printf 'BROWSERS=%s\n' "${PLAYWRIGHT_BROWSERS_PATH-}"
  for v in NODE_OPTIONS NODE_PATH CHROMIUM_PATH; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  printf 'JSON_PRESENT=%s\n' "$( [ -f "${2-}" ] && printf yes || printf no )"
  for a in "$@"; do printf 'ARG=%s\n' "$a"; done
} > "__LOG__"
outdir="${4-}"
kind="${3-}"
name="${5-}"
printf '%s\n' "${outdir}/fake-${kind}-${name}.out"
FAKE
sed -i "s|__LOG__|$log|" "$bindir/node"
chmod +x "$bindir/node"

fake_script="$tmpdir/atelier-create.mjs"
printf '%s\n' '// faux script de creation' > "$fake_script"
wrapper="$tmpdir/atelier-create.sh"

make_wrapper() {
  local out="$1" script_path="$2" browsers_dir="$3" root_dir="$4" path_bin="${5:-$bindir}"
  sed \
    -e "s|^PATH=.*|PATH=$path_bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^BROWSERS_DIR=.*|BROWSERS_DIR=$browsers_dir|" \
    -e "s|^ATELIER_ROOT=.*|ATELIER_ROOT=$root_dir|" \
    "$src" > "$out"
  chmod +x "$out"
}
make_wrapper "$wrapper" "$fake_script" "$tmpdir/browsers" "$root"
session_real="$(realpath -e "$session")"

grep -Fqx "PATH=$bindir" "$wrapper" \
  || { echo "erreur: PATH de test non reduit au bindir" >&2; exit 1; }

fail=0
err() {
  echo "erreur: $*" >&2
  fail=1
}

run_in() {
  local dir="$1"
  shift
  rc=0
  ( cd "$dir" && "$wrapper" "$@" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}

write_req() {
  printf '%s' "$1" > "$session/.atelier-request.json"
}

log_field() {
  local key="$1"
  { grep "^$key=" "$log" 2>/dev/null | head -n1 | sed "s/^$key=//"; } || true
}

log_arg() {
  local n="$1"
  { grep '^ARG=' "$log" 2>/dev/null | sed -n "${n}p" | sed 's/^ARG=//'; } || true
}

refuse_in() {
  local dir="$1" label="$2"
  shift 2
  : > "$log"
  run_in "$dir" "$@"
  [ "$rc" -eq 1 ] || err "$label : code $rc (attendu 1)"
  [ ! -s "$log" ] || err "$label : node a ete appele"
  grep -q '^\[atelier-create\] erreur:' "$tmpdir/err" \
    || err "$label : message d'erreur absent : $(cat "$tmpdir/err")"
}

refuse_request() {
  local label="$1" json="$2"
  write_req "$json"
  refuse_in "$session" "$label"
}

refuse_big_request() {
  local label="$1"
  {
    printf '{"type":"html","content":"'
    head -c 2097153 /dev/zero | tr '\0' 'a'
    printf '"}'
  } > "$session/.atelier-request.json"
  refuse_in "$session" "$label"
}

refuse_html_content_bound() {
  local label="$1"
  {
    printf '{"type":"html","content":"'
    head -c 262145 /dev/zero | tr '\0' 'a'
    printf '"}'
  } > "$session/.atelier-request.json"
  refuse_in "$session" "$label"
}

valid_case() {
  local label="$1" type="$2" want_name="$3" json="$4" extra="$5"
  write_req "$json"
  if [ -n "$extra" ]; then
    : > "$session/$extra"
  fi
  : > "$log"
  run_in "$session"
  [ "$rc" -eq 0 ] || err "$label : code $rc : $(cat "$tmpdir/err")"
  [ -s "$log" ] || err "$label : node n'a pas ete appele"
  [ ! -e "$session/.atelier-request.json" ] || err "$label : demande non supprimee"
  if compgen -G "$session/.atelier-request.*.json" >/dev/null; then
    err "$label : fichier temporaire de demande restant"
  fi
  local count json_arg expected
  count="$(grep -c '^ARG=' "$log" || true)"
  [ "$count" -eq 5 ] || err "$label : $count arguments transmis (attendu 5)"
  [ "$(log_arg 1)" = "$fake_script" ] \
    || err "$label : script transmis inattendu : $(log_arg 1)"
  json_arg="$(log_arg 2)"
  case "$json_arg" in
    "$session_real"/.atelier-request.*.json) ;;
    *) err "$label : chemin JSON valide inattendu : $json_arg" ;;
  esac
  [ "$(log_arg 3)" = "$type" ] \
    || err "$label : type transmis inattendu : $(log_arg 3)"
  [ "$(log_arg 4)" = "$session_real" ] \
    || err "$label : dossier transmis inattendu : $(log_arg 4)"
  [ "$(log_arg 5)" = "$want_name" ] \
    || err "$label : nom transmis inattendu : $(log_arg 5)"
  [ "$(log_field JSON_PRESENT)" = "yes" ] \
    || err "$label : JSON valide absent pendant l'appel a node"
  [ "$(log_field CWD)" = "$session_real" ] \
    || err "$label : cwd inattendu : $(log_field CWD)"
  expected="$session_real/fake-$type-$want_name.out"
  [ "$(cat "$tmpdir/out")" = "$expected" ] \
    || err "$label : chemin imprime inattendu : $(cat "$tmpdir/out")"
}

# (a) argument refuse et cwd confine.
refuse_in "$session" "argument refuse" foo
refuse_in "$session" "option refusee" --help
refuse_in "$tmpdir/outside" "cwd hors racine"
refuse_in "$root" "cwd a la racine"
refuse_in "$session/sub" "cwd sous-dossier"
refuse_in "$root/bad.dir" "cwd nom de compte invalide"

# (b) demandes refusees sans appeler node.
rm -f "$session/.atelier-request.json"
refuse_in "$session" "demande absente"

printf '%s' '{"type":"html","content":"x"}' > "$tmpdir/valid-target.json"
ln -s "$tmpdir/valid-target.json" "$session/.atelier-request.json"
refuse_in "$session" "demande lien symbolique"
[ -L "$session/.atelier-request.json" ] || err "lien symbolique supprime pendant le refus"
rm -f "$session/.atelier-request.json"

refuse_big_request "demande trop grosse"
refuse_html_content_bound "html contenu trop grand"
refuse_request "JSON invalide" '{oops'
refuse_request "type inconnu" '{"type":"pdf"}'
refuse_request "champ inconnu (html)" '{"type":"html","content":"x","extra":1}'
refuse_request "champ inconnu (pptx)" '{"type":"pptx","title":"T","slides":[{"bullets":[]}],"extra":1}'
refuse_request "champ inconnu (dataset)" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1],"extra":1}]}'
refuse_request "pptx slides vides" '{"type":"pptx","title":"T","slides":[]}'
jq -nc '{type:"pptx",title:"T",slides:[range(21)|{bullets:[]}]}' > "$session/.atelier-request.json"
refuse_in "$session" "pptx 21 diapositives"
jq -nc '{type:"pptx",title:"T",slides:[{bullets:[range(13)|"x"]}]}' > "$session/.atelier-request.json"
refuse_in "$session" "pptx 13 puces"
jq -nc '{type:"pptx",title:("x"*301),slides:[{bullets:[]}]}' > "$session/.atelier-request.json"
refuse_in "$session" "pptx texte trop long"
refuse_request "chart labels vides" '{"type":"chart","chart":"bar","labels":[],"datasets":[{"values":[]}]}'
jq -nc '{type:"chart",chart:"bar",labels:[range(51)|("l"+(.|tostring))],datasets:[{values:[range(51)|0]}]}' > "$session/.atelier-request.json"
refuse_in "$session" "chart 51 labels"
jq -nc '{type:"chart",chart:"bar",labels:["A"],datasets:[range(4)|{values:[1]}]}' > "$session/.atelier-request.json"
refuse_in "$session" "chart 4 series"
refuse_request "chart pie 2 series" '{"type":"chart","chart":"pie","labels":["A"],"datasets":[{"values":[1]},{"values":[2]}]}'
refuse_request "chart valeurs longueur" '{"type":"chart","chart":"bar","labels":["A","B"],"datasets":[{"values":[1]}]}'
refuse_request "chart nombre non fini" '{"type":"chart","chart":"line","labels":["A"],"datasets":[{"values":[1e999]}]}'
refuse_request "chart nombre trop grand" '{"type":"chart","chart":"line","labels":["A"],"datasets":[{"values":[1e300]}]}'
refuse_request "image format invalide" '{"type":"image","format":"gif","svg":"<svg></svg>"}'
refuse_request "image largeur trop petite" '{"type":"image","svg":"<svg></svg>","width":199}'
refuse_request "image largeur trop grande" '{"type":"image","svg":"<svg></svg>","width":2049}'
refuse_request "image hauteur non entiere" '{"type":"image","svg":"<svg></svg>","height":800.5}'
jq -nc '{type:"image",svg:("x"*131073)}' > "$session/.atelier-request.json"
refuse_in "$session" "image svg trop grand"
refuse_request "html contenu non texte" '{"type":"html","content":42}'
refuse_request "name chemin" '{"type":"html","name":"../evil","content":"x"}'
refuse_request "name debut tiret" '{"type":"html","name":"-bad","content":"x"}'
jq -nc --arg n "$(printf 'a%.0s' {1..41})" '{type:"html",name:$n,content:"x"}' > "$session/.atelier-request.json"
refuse_in "$session" "name trop long"
refuse_request "name non texte" '{"type":"html","name":42,"content":"x"}'

# (c) cas valides des quatre types, collisions et extensions.
: > "$session/presentation.pptx"
valid_case "pptx par defaut (suffixe -2)" pptx presentation-2 \
  '{"type":"pptx","title":"Les abeilles","subtitle":"Expose","slides":[{"title":"Miel","bullets":["Abeille","Fleur"],"notes":"Note"}]}' \
  ""

valid_case "chart bar nomme" chart mon-graphe \
  '{"type":"chart","name":"mon-graphe","chart":"bar","title":"Températures","labels":["Lun","Mar"],"datasets":[{"label":"Midi","values":[12,14]},{"label":"Soir","values":[8,9]}]}' \
  ""

valid_case "chart pie" chart camembert \
  '{"type":"chart","name":"camembert","chart":"pie","labels":["A","B"],"datasets":[{"values":[1,3]}]}' \
  ""

valid_case "chart line" chart courbe \
  '{"type":"chart","name":"courbe","chart":"line","labels":["A","B","C"],"datasets":[{"values":[1,3,2]}]}' \
  ""

: > "$session/photo.png"
valid_case "image png (suffixe -2)" image photo-2 \
  '{"type":"image","name":"photo","svg":"<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"10\" height=\"10\"/></svg>","width":800,"height":600}' \
  ""

: > "$session/image.svg"
valid_case "image svg par defaut (suffixe -2)" image image-2 \
  '{"type":"image","format":"svg","svg":"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"}' \
  ""

valid_case "html par defaut" html page \
  '{"type":"html","content":"<h1>Bonjour</h1>"}' \
  ""

# (d) environnement herite vide, HOME fige et navigateurs poses.
write_req '{"type":"html","name":"env","content":"<p>ok</p>"}'
: > "$log"
rc=0
( cd "$session" && env HOME=/tmp/fakehome NODE_OPTIONS=--require=/tmp/x.js \
    NODE_PATH=/tmp/modules CHROMIUM_PATH=/tmp/chromium \
    "$wrapper" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 0 ] || err "environnement : code $rc : $(cat "$tmpdir/err")"
[ "$(log_field HOME)" = "/data/home" ] \
  || err "environnement : HOME inattendu : $(log_field HOME)"
[ "$(log_field BROWSERS)" = "/opt/ms-playwright" ] \
  || err "environnement : PLAYWRIGHT_BROWSERS_PATH inattendu : $(log_field BROWSERS)"
for v in NODE_OPTIONS NODE_PATH CHROMIUM_PATH; do
  [ "$(log_field "ENV_$v")" = "" ] \
    || err "environnement : $v transmis a node : $(log_field "ENV_$v")"
done
[ "$(log_field CWD)" = "$session_real" ] \
  || err "environnement : cwd inattendu : $(log_field CWD)"

# (e) node, script ou navigateurs absents : echec explicite, node non appele.
nonode_bin="$tmpdir/bin-nonode"
mkdir -p "$nonode_bin"
link_base "$nonode_bin"
wrapper_nonode="$tmpdir/atelier-create-nonode.sh"
make_wrapper "$wrapper_nonode" "$fake_script" "$tmpdir/browsers" "$root" "$nonode_bin"
write_req '{"type":"html","content":"x"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nonode" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "node absent : code $rc (attendu 1)"
grep -q 'node introuvable' "$tmpdir/err" \
  || err "node absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "node absent : node a ete appele"
rm -f "$session/.atelier-request.json"

wrapper_noscript="$tmpdir/atelier-create-noscript.sh"
make_wrapper "$wrapper_noscript" "$tmpdir/absent.mjs" "$tmpdir/browsers" "$root"
write_req '{"type":"html","content":"x"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_noscript" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "script absent : code $rc (attendu 1)"
grep -q 'script de creation introuvable' "$tmpdir/err" \
  || err "script absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "script absent : node a ete appele"
rm -f "$session/.atelier-request.json"

wrapper_nobrowser="$tmpdir/atelier-create-nobrowser.sh"
make_wrapper "$wrapper_nobrowser" "$fake_script" "$tmpdir/absent-browsers" "$root"
write_req '{"type":"html","content":"x"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nobrowser" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "navigateurs absents : code $rc (attendu 1)"
grep -q 'navigateurs Playwright absents' "$tmpdir/err" \
  || err "navigateurs absents : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "navigateurs absents : node a ete appele"
rm -f "$session/.atelier-request.json"

# (f) parite de validation jq <-> atelier-create.mjs (--validate), si Node.
if [ -n "$real_node" ]; then
  parity_case() {
    local label="$1" expect="$2" json="$3"
    local jq_rc node_rc want_rc=1 parity_file="$tmpdir/parity.json"
    if [ "$expect" = "accept" ]; then
      want_rc=0
    fi
    printf '%s' "$json" > "$parity_file"
    write_req "$json"
    : > "$log"
    run_in "$session"
    jq_rc="$rc"
    node_rc=0
    "$real_node" "$mjs_abs" --validate "$parity_file" \
      > "$tmpdir/parity.out" 2> "$tmpdir/parity.err" || node_rc=$?
    [ "$jq_rc" -eq "$want_rc" ] \
      || err "parite $label : jq rc=$jq_rc (attendu $want_rc) : $(cat "$tmpdir/err")"
    [ "$node_rc" -eq "$want_rc" ] \
      || err "parite $label : node rc=$node_rc (attendu $want_rc) : $(cat "$tmpdir/parity.err")"
    if [ "$want_rc" -eq 1 ] && ! grep -q '^\[atelier-create\] erreur:' "$tmpdir/parity.err"; then
      err "parite $label : message node absent : $(cat "$tmpdir/parity.err")"
    fi
    rm -f "$session/.atelier-request.json"
  }

  parity_case "pptx valide" accept \
    '{"type":"pptx","name":"parite","title":"T","slides":[{"title":"S","bullets":["a","b"],"notes":"n"}]}'
  parity_case "chart bar valide" accept \
    '{"type":"chart","chart":"bar","labels":["A","B"],"datasets":[{"label":"x","values":[-1,2.5]}]}'
  parity_case "chart line valide" accept \
    '{"type":"chart","chart":"line","labels":["A"],"datasets":[{"values":[0]}]}'
  parity_case "chart pie valide" accept \
    '{"type":"chart","chart":"pie","labels":["A","B"],"datasets":[{"values":[1,2]}]}'
  parity_case "image png valide" accept \
    '{"type":"image","name":"p","format":"png","width":800,"height":600,"svg":"<svg></svg>"}'
  parity_case "image svg valide" accept \
    '{"type":"image","format":"svg","svg":"<svg></svg>"}'
  parity_case "html valide" accept \
    '{"type":"html","name":"h","content":"<h1>ok</h1>"}'
  parity_case "JSON invalide" refuse '{oops'
  parity_case "type inconnu" refuse '{"type":"pdf"}'
  parity_case "champ inconnu html" refuse '{"type":"html","content":"x","extra":1}'
  parity_case "champ inconnu dataset" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1],"extra":1}]}'
  parity_case "pptx slides vides" refuse '{"type":"pptx","title":"T","slides":[]}'
  parity_case "pptx 21 slides" refuse \
    "$(jq -nc '{type:"pptx",title:"T",slides:[range(21)|{bullets:[]}]}')"
  parity_case "pptx 13 puces" refuse \
    "$(jq -nc '{type:"pptx",title:"T",slides:[{bullets:[range(13)|"x"]}]}')"
  parity_case "pptx texte 301" refuse \
    "$(jq -nc '{type:"pptx",title:("x"*301),slides:[{bullets:[]}]}')"
  parity_case "chart labels vides" refuse \
    '{"type":"chart","chart":"bar","labels":[],"datasets":[{"values":[]}]}'
  parity_case "chart 51 labels" refuse \
    "$(jq -nc '{type:"chart",chart:"bar",labels:[range(51)|"l"],datasets:[{values:[range(51)|0]}]}')"
  parity_case "chart 4 series" refuse \
    "$(jq -nc '{type:"chart",chart:"bar",labels:["A"],datasets:[range(4)|{values:[1]}]}')"
  parity_case "chart pie 2 series" refuse \
    '{"type":"chart","chart":"pie","labels":["A"],"datasets":[{"values":[1]},{"values":[2]}]}'
  parity_case "chart valeurs longueur" refuse \
    '{"type":"chart","chart":"bar","labels":["A","B"],"datasets":[{"values":[1]}]}'
  parity_case "chart nombre 1e300" refuse \
    '{"type":"chart","chart":"line","labels":["A"],"datasets":[{"values":[1e300]}]}'
  parity_case "chart nombre 1e999" refuse \
    '{"type":"chart","chart":"line","labels":["A"],"datasets":[{"values":[1e999]}]}'
  parity_case "image format gif" refuse '{"type":"image","format":"gif","svg":"<svg></svg>"}'
  parity_case "image largeur 199" refuse '{"type":"image","svg":"<svg></svg>","width":199}'
  parity_case "image largeur 2049" refuse '{"type":"image","svg":"<svg></svg>","width":2049}'
  parity_case "image hauteur non entiere" refuse \
    '{"type":"image","svg":"<svg></svg>","height":800.5}'
  parity_case "image svg trop grand" refuse \
    "$(jq -nc '{type:"image",svg:("x"*131073)}')"
  parity_case "html contenu non texte" refuse '{"type":"html","content":42}'
  parity_case "name chemin" refuse '{"type":"html","name":"../evil","content":"x"}'
  parity_case "name debut tiret" refuse '{"type":"html","name":"-bad","content":"x"}'
  parity_case "name trop long" refuse \
    "$(jq -nc --arg n "$(printf 'a%.0s' {1..41})" '{type:"html",name:$n,content:"x"}')"
  parity_case "name non texte" refuse '{"type":"html","name":42,"content":"x"}'
else
  echo "node absent : node --check et parite jq/mjs non verifies (test continue)"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "atelier-create: arguments, cwd confine, schema jq, quatre types, suffixes, environnement et parite verifies"
