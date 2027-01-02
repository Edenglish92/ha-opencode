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
#       inconnu, champ inconnu, bornes depassees, nom invalide, schemas
#       enrichis (pptx layouts/theme, chart, html structure, preview) :
#       refuses sans appeler node ;
#   (c) cas valides pptx (dont layouts/theme), chart (dont doughnut/stacked),
#       image (png et svg), html (contenu et structure), preview : arguments
#       fixes transmis, demande supprimee (deplacee puis nettoyee), chemins
#       imprimes, suffixes -2 en cas de collision et extensions selon le format ;
#   (d) environnement herite vide, HOME=/data/home, PLAYWRIGHT_BROWSERS_PATH
#       pose, cwd canonique du dossier de session ;
#   (e) node, script ou navigateurs absents : echec explicite, node non appele ;
#       syntaxe de atelier-create.mjs verifiee avec node --check si dispo ;
#   (f) parite accept/refus entre la validation jq du wrapper et le mode
#       --validate de atelier-create.mjs quand Node est present (sinon le test
#       le dit et continue sans echouer) ; viewBox SVG (nombres finis) ;
#   (g) essais reels optionnels si Node, Playwright, PptxGenJS et Chromium
#       sont presents : preview fullPage tres large refuse/sortie bornee,
#       table 20 lignes rendue ou refusee clairement, charts 1e12 et valeurs
#       sous-normales (5e-324) sans boucle ni coordonnees non finies (sinon
#       ignore) ;
#   (h) themes nommes (ADR-0101) : `--themes` imprime les douze palettes et le
#       test verifie leur contraste WCAG (text/background, primary/background
#       et l'encre derivee contrastText(primary), chacun >= 4,5:1), si Node ;
#       la police de chaque theme est verifiee (Inter, ou Liberation Serif pour
#       papier et sable, ADR-0108) ;
#   (i) polices auto-hebergees des documents (ADR-0108, lot 2) : THEME_FONTS
#       elargi, CSP font-src data:, @font-face data: dans la fiche HTML d'un
#       theme sans-serif (aucune pour un theme serif), fontFace du PPTX, si Node.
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

# (b-bis) schemas enrichis refuses.
refuse_request "pptx layout inconnu" '{"type":"pptx","title":"T","slides":[{"layout":"grid","title":"S"}]}'
refuse_request "pptx notes trop longues" "$(jq -nc '{type:"pptx",title:"T",slides:[{title:"S",notes:("n"*501)}]}')"
refuse_request "pptx bullet level 3" '{"type":"pptx","title":"T","slides":[{"bullets":[{"text":"x","level":3}]}]}'
refuse_request "pptx bullet champ inconnu" '{"type":"pptx","title":"T","slides":[{"bullets":[{"text":"x","extra":1}]}]}'
refuse_request "pptx two-columns 1 colonne" '{"type":"pptx","title":"T","slides":[{"layout":"two-columns","columns":[{"bullets":["x"]}]}]}'
refuse_request "pptx colonne sans bullets" '{"type":"pptx","title":"T","slides":[{"layout":"two-columns","columns":[{"title":"A"},{"bullets":["x"]}]}]}'
refuse_request "pptx image svg et file" '{"type":"pptx","title":"T","slides":[{"layout":"image","svg":"<svg></svg>","file":"a.png"}]}'
refuse_request "pptx image chemin" '{"type":"pptx","title":"T","slides":[{"layout":"image","file":"../evil.png"}]}'
refuse_request "pptx image extension" '{"type":"pptx","title":"T","slides":[{"layout":"image","file":"a.gif"}]}'
refuse_request "pptx quote sans texte" '{"type":"pptx","title":"T","slides":[{"layout":"quote","author":"Moi"}]}'
refuse_request "pptx table 1 colonne" '{"type":"pptx","title":"T","slides":[{"layout":"table","headers":["A"],"rows":[["x"]]}]}'
refuse_request "pptx table 7 colonnes" '{"type":"pptx","title":"T","slides":[{"layout":"table","headers":["A","B","C","D","E","F","G"],"rows":[["1","2","3","4","5","6","7"]]}]}'
refuse_request "pptx table ligne differente" '{"type":"pptx","title":"T","slides":[{"layout":"table","headers":["A","B"],"rows":[["x"]]}]}'
refuse_request "pptx table 0 ligne" '{"type":"pptx","title":"T","slides":[{"layout":"table","headers":["A","B"],"rows":[]}]}'
refuse_request "pptx image-text sans image" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","bullets":["x"]}]}'
refuse_request "pptx image-text svg et file" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","file":"a.png"}]}'
refuse_request "pptx image-text chemin" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","file":"../evil.png"}]}'
refuse_request "pptx image-text extension" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","file":"a.gif"}]}'
refuse_request "pptx image-text 13 puces" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","bullets":["1","2","3","4","5","6","7","8","9","10","11","12","13"]}]}'
refuse_request "pptx image-text bullet level 3" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","bullets":[{"text":"x","level":3}]}]}'
refuse_request "pptx image-text champ inconnu" '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","columns":[]}]}'
refuse_request "pptx theme couleur" '{"type":"pptx","title":"T","theme":{"primary":"blue"},"slides":[{"bullets":["x"]}]}'
refuse_request "pptx theme police" '{"type":"pptx","title":"T","theme":{"font":"Comic Sans"},"slides":[{"bullets":["x"]}]}'
refuse_request "pptx theme champ inconnu" '{"type":"pptx","title":"T","theme":{"extra":"x"},"slides":[{"bullets":["x"]}]}'
refuse_request "pptx theme nom inconnu" '{"type":"pptx","title":"T","theme":"fluo","slides":[{"bullets":["x"]}]}'
refuse_request "pptx theme nombre" '{"type":"pptx","title":"T","theme":42,"slides":[{"bullets":["x"]}]}'
refuse_request "pptx theme liste" '{"type":"pptx","title":"T","theme":["foret"],"slides":[{"bullets":["x"]}]}'
refuse_request "html structure theme nom inconnu" '{"type":"html","title":"T","theme":"fluo","blocks":[{"heading":"h"}]}'
refuse_request "html structure theme nombre" '{"type":"html","title":"T","theme":42,"blocks":[{"heading":"h"}]}'
refuse_request "pptx slide champ hors layout" '{"type":"pptx","title":"T","slides":[{"layout":"quote","text":"x","bullets":["y"]}]}'
refuse_request "pptx layout title sans titre" '{"type":"pptx","title":"T","slides":[{"layout":"title"}]}'
refuse_request "pptx chart layout sans chart" '{"type":"pptx","title":"T","slides":[{"layout":"chart"}]}'
refuse_request "chart doughnut 2 series" '{"type":"chart","chart":"doughnut","labels":["A"],"datasets":[{"values":[1]},{"values":[2]}]}'
refuse_request "chart palette 9 couleurs" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"palette":["#000000","#111111","#222222","#333333","#444444","#555555","#666666","#777777","#888888"]}'
refuse_request "chart palette couleur" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"palette":["red"]}'
refuse_request "chart scale 3" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"scale":3}'
refuse_request "chart width 639" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"width":639}'
refuse_request "chart height 1537" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"height":1537}'
refuse_request "chart legend non bool" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"legend":"oui"}'
refuse_request "chart unit trop longue" '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"unit":"abcdefghijklmnopqrstu"}'
refuse_request "html blocks vides" '{"type":"html","title":"T","blocks":[]}'
refuse_request "html block 21" "$(jq -nc '{type:"html",title:"T",blocks:[range(21)|{heading:"h"}]}')"
refuse_request "html block champ inconnu" '{"type":"html","title":"T","blocks":[{"extra":"x"}]}'
refuse_request "html paragraphe 401" "$(jq -nc '{type:"html",title:"T",blocks:[{paragraphs:[("x"*401)]}]}')"
refuse_request "html bullets 13" "$(jq -nc '{type:"html",title:"T",blocks:[{bullets:[range(13)|"x"]}]}')"
refuse_request "html content et titre" '{"type":"html","content":"x","title":"T"}'
refuse_request "html structure sans titre" '{"type":"html","blocks":[{"heading":"h"}]}'
refuse_request "html table non objet" '{"type":"html","title":"T","blocks":[{"table":"x"}]}'
refuse_request "html table champ inconnu" '{"type":"html","title":"T","blocks":[{"table":{"headers":["A","B"],"rows":[["1","2"]],"extra":1}}]}'
refuse_request "html table 1 colonne" '{"type":"html","title":"T","blocks":[{"table":{"headers":["A"],"rows":[["1"]]}}]}'
refuse_request "html table 7 colonnes" '{"type":"html","title":"T","blocks":[{"table":{"headers":["A","B","C","D","E","F","G"],"rows":[["1","2","3","4","5","6","7"]]}}]}'
refuse_request "html table 0 ligne" '{"type":"html","title":"T","blocks":[{"table":{"headers":["A","B"],"rows":[]}}]}'
refuse_request "html table 21 lignes" "$(jq -nc '{type:"html",title:"T",blocks:[{table:{headers:["A","B"],rows:[range(21)|["x","y"]]}}]}')"
refuse_request "html table ligne differente" '{"type":"html","title":"T","blocks":[{"table":{"headers":["A","B"],"rows":[["1"]]}}]}'
refuse_request "html table cellule 121" "$(jq -nc '{type:"html",title:"T",blocks:[{table:{headers:["A","B"],rows:[[("x"*121),"y"]]}}]}')"
refuse_request "preview source extension" '{"type":"preview","source":"doc.pdf"}'
refuse_request "preview source chemin" '{"type":"preview","source":"../evil.html"}'
refuse_request "preview source sans point" '{"type":"preview","source":"html"}'
refuse_request "preview source champ inconnu" '{"type":"preview","source":"page.html","extra":1}'
refuse_request "preview pages doubles" '{"type":"preview","source":"doc.pptx","pages":[1,1]}'
refuse_request "preview page 0" '{"type":"preview","source":"doc.pptx","pages":[0]}'
refuse_request "preview 21 pages" "$(jq -nc '{type:"preview",source:"doc.pptx",pages:[range(21)|(.+1)]}')"
refuse_request "preview dpi 71" '{"type":"preview","source":"doc.pptx","dpi":71}'
refuse_request "preview dpi 201" '{"type":"preview","source":"doc.pptx","dpi":201}'
refuse_request "preview width 319" '{"type":"preview","source":"page.html","width":319}'
refuse_request "preview width 2049" '{"type":"preview","source":"page.html","width":2049}'
refuse_request "preview fullPage non bool" '{"type":"preview","source":"page.html","fullPage":"oui"}'
refuse_request "preview scale 3" '{"type":"preview","source":"page.html","scale":3}'
refuse_request "svg viewBox infini" '{"type":"image","svg":"<svg viewBox=\"0 0 1e999 10\"></svg>"}'
refuse_request "svg viewBox NaN" '{"type":"image","svg":"<svg viewBox=\"0 0 NaN 10\"></svg>"}'
refuse_request "svg viewBox 3 nombres" '{"type":"image","svg":"<svg viewBox=\"0 0 10\"></svg>"}'
refuse_request "svg viewBox largeur nulle" '{"type":"image","svg":"<svg viewBox=\"0 0 0 10\"></svg>"}'
refuse_request "pptx slide svg viewBox infini" '{"type":"pptx","title":"T","slides":[{"layout":"image","svg":"<svg viewBox=\"0 0 Infinity 10\"></svg>"}]}'
refuse_request "html block svg viewBox NaN" '{"type":"html","title":"T","blocks":[{"image":{"svg":"<svg viewBox=\"0 0 NaN 10\"></svg>"}}]}'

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

valid_case "image svg viewBox valide" image viewbox \
  '{"type":"image","name":"viewbox","svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 50\"><rect width=\"100\" height=\"50\"/></svg>"}' \
  ""

table20_json="$(jq -nc '{type:"pptx",name:"table20",title:"T",slides:[{layout:"table",headers:["A","B"],rows:[range(20)|[("x"*120),("y"*120)]]}]}')"
valid_case "pptx table 20 lignes x 120" pptx table20 "$table20_json" ""

valid_case "pptx enrichi (layouts, theme)" pptx expose \
  '{"type":"pptx","name":"expose","title":"Les abeilles","theme":{"primary":"#14532d","accent":"#f59e0b","font":"Liberation Serif"},"slides":[{"layout":"title","title":"Titre"},{"layout":"section","title":"Partie"},{"title":"Puces","bullets":["a",{"text":"b","level":2}],"notes":"n"},{"layout":"two-columns","columns":[{"title":"A","bullets":["x"]},{"bullets":["y"]}]},{"layout":"image","svg":"<svg></svg>","caption":"c"},{"layout":"image","file":"photo.png"},{"layout":"quote","text":"Citation","author":"Moi"},{"layout":"table","headers":["A","B"],"rows":[["1","2"]]},{"title":"Graphe","layout":"chart","chart":{"chart":"doughnut","labels":["A","B"],"datasets":[{"values":[1,2]}]}}]}' \
  ""

valid_case "pptx theme nomme foret" pptx foret \
  '{"type":"pptx","name":"foret","title":"Les abeilles","subtitle":"Expose","theme":"foret","slides":[{"layout":"title","title":"Titre"},{"title":"Puces","bullets":["a",{"text":"b","level":1}]}]}' \
  ""

valid_case "pptx theme nomme nuit" pptx nuit \
  '{"type":"pptx","name":"nuit","title":"Les etoiles","theme":"nuit","slides":[{"layout":"title","title":"Titre"},{"title":"Soir","bullets":["a"]}]}' \
  ""

valid_case "html structure theme nomme foret" html foret \
  '{"type":"html","name":"foret","title":"Les abeilles","subtitle":"Fiche","theme":"foret","blocks":[{"heading":"H","paragraphs":["p1"],"bullets":["a"],"callout":"c"}]}' \
  ""

valid_case "html structure theme nomme nuit" html nuit \
  '{"type":"html","name":"nuit","title":"Les etoiles","theme":"nuit","blocks":[{"heading":"H","paragraphs":["p"]}]}' \
  ""

valid_case "html structure theme objet (non-regression)" html objet \
  '{"type":"html","name":"objet","title":"T","theme":{"primary":"#14532d","accent":"#f59e0b","background":"#fffdf7","text":"#1f2937","font":"Liberation Serif"},"blocks":[{"heading":"H"}]}' \
  ""

valid_case "pptx image-text svg" pptx duo \
  '{"type":"pptx","name":"duo","title":"Image et texte","slides":[{"layout":"image-text","title":"Deux cotes","svg":"<svg viewBox=\"0 0 100 50\"></svg>","caption":"Legende","bullets":["a",{"text":"b","level":1},{"text":"c","level":2}]}]}' \
  ""

valid_case "pptx image-text fichier" pptx duo-fichier \
  '{"type":"pptx","name":"duo-fichier","title":"Image et texte","slides":[{"layout":"image-text","file":"photo.png","bullets":[]}]}' \
  ""

valid_case "html bloc table" html tableau \
  '{"type":"html","name":"tableau","title":"T","blocks":[{"heading":"H"},{"table":{"headers":["A","B"],"rows":[["1","2"],["3","4"]]}}]}' \
  ""

valid_case "chart doughnut options" chart donut \
  '{"type":"chart","name":"donut","chart":"doughnut","title":"Parts","xLabel":"x","yLabel":"y","unit":"%","legend":true,"palette":["#14532d","#f59e0b"],"width":1024,"height":640,"scale":1,"labels":["A","B"],"datasets":[{"label":"Roles","values":[1,3]}]}' \
  ""

valid_case "chart stacked-bar" chart empile \
  '{"type":"chart","name":"empile","chart":"stacked-bar","unit":"kg","labels":["Lun","Mar"],"datasets":[{"label":"Miel","values":[2,5]},{"label":"Cire","values":[1,1.5]}]}' \
  ""

valid_case "chart area" chart aire \
  '{"type":"chart","name":"aire","chart":"area","labels":["A","B","C"],"datasets":[{"values":[1,3,2]}]}' \
  ""

valid_case "html structure" html fiche \
  '{"type":"html","name":"fiche","title":"Les abeilles","subtitle":"Fiche","theme":{"primary":"#14532d","accent":"#f59e0b","background":"#fffdf7","text":"#1f2937","font":"Liberation Sans"},"blocks":[{"heading":"H","paragraphs":["p1","p2"],"bullets":["a","b"],"callout":"attention"},{"image":{"file":"photo.png","caption":"c"}},{"image":{"svg":"<svg></svg>"}}]}' \
  ""

: > "$session/apercu-1.png"
valid_case "preview defaut (collision -2)" preview apercu-2 \
  '{"type":"preview","source":"page.html","width":640,"fullPage":true,"scale":1}' \
  ""
rm -f "$session/apercu-1.png"

valid_case "preview pptx nomme" preview apercu-pptx \
  '{"type":"preview","name":"apercu-pptx","source":"expose.pptx","pages":[1,3],"dpi":120}' \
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
  parity_case "pptx enrichi valide" accept \
    '{"type":"pptx","name":"p","title":"T","theme":{"primary":"#14532d","accent":"#f59e0b","background":"#ffffff","text":"#111827","font":"DejaVu Sans"},"slides":[{"layout":"title","title":"T"},{"layout":"section","title":"S"},{"layout":"bullets","title":"B","bullets":["a",{"text":"b","level":1}],"notes":"n"},{"layout":"two-columns","columns":[{"title":"C1","bullets":["a"]},{"bullets":["b"]}]},{"layout":"image","svg":"<svg></svg>","caption":"c"},{"layout":"image","file":"a.png"},{"layout":"quote","text":"q","author":"a"},{"layout":"table","headers":["A","B"],"rows":[["1","2"]]},{"layout":"chart","chart":{"chart":"pie","labels":["A","B"],"datasets":[{"values":[1,2]}]}}]}'
  parity_case "chart doughnut valide" accept \
    '{"type":"chart","chart":"doughnut","unit":"%","legend":false,"palette":["#000000"],"width":640,"height":480,"scale":1,"labels":["A","B"],"datasets":[{"values":[1,2]}]}'
  parity_case "chart stacked-bar valide" accept \
    '{"type":"chart","chart":"stacked-bar","xLabel":"x","yLabel":"y","labels":["A"],"datasets":[{"values":[1]},{"values":[2]}]}'
  parity_case "chart area valide" accept \
    '{"type":"chart","chart":"area","labels":["A"],"datasets":[{"values":[1]}]}'
  parity_case "html structure valide" accept \
    '{"type":"html","title":"T","subtitle":"S","theme":{"font":"Liberation Serif"},"blocks":[{"heading":"H","paragraphs":["p"],"bullets":["b"],"callout":"c"},{"image":{"svg":"<svg></svg>","caption":"c"}},{"image":{"file":"a.jpg"}}]}'
  parity_case "preview html valide" accept \
    '{"type":"preview","source":"page.html","width":320,"fullPage":false,"scale":2}'
  parity_case "preview pptx valide" accept \
    '{"type":"preview","name":"apercu","source":"doc.pptx","pages":[1,3],"dpi":200}'
  parity_case "image viewBox valide" accept \
    '{"type":"image","svg":"<svg viewBox=\"0 0 100 50\"></svg>"}'
  parity_case "pptx table 20x120 valide" accept \
    "$(jq -nc '{type:"pptx",title:"T",slides:[{layout:"table",headers:["A","B"],rows:[range(20)|[("x"*120),("y"*120)]]}]}')"
  parity_case "pptx image-text valide" accept \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","title":"S","svg":"<svg></svg>","caption":"c","bullets":["a",{"text":"b","level":2}]}]}'
  parity_case "pptx image-text fichier valide" accept \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","file":"a.png","bullets":[]}]}'
  parity_case "html bloc table valide" accept \
    '{"type":"html","title":"T","blocks":[{"heading":"H"},{"table":{"headers":["A","B"],"rows":[["1","2"]]}}]}'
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
  parity_case "pptx layout inconnu" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"grid","title":"S"}]}'
  parity_case "pptx notes 501" refuse \
    "$(jq -nc '{type:"pptx",title:"T",slides:[{title:"S",notes:("n"*501)}]}')"
  parity_case "pptx bullet level 3" refuse \
    '{"type":"pptx","title":"T","slides":[{"bullets":[{"text":"x","level":3}]}]}'
  parity_case "pptx colonnes 1" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"two-columns","columns":[{"bullets":["x"]}]}]}'
  parity_case "pptx image svg et file" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image","svg":"<svg></svg>","file":"a.png"}]}'
  parity_case "pptx image chemin" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image","file":"../evil.png"}]}'
  parity_case "pptx table ligne differente" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"table","headers":["A","B"],"rows":[["x"]]}]}'
  parity_case "pptx image-text svg et file" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","file":"a.png"}]}'
  parity_case "pptx image-text sans image" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","bullets":["x"]}]}'
  parity_case "pptx image-text extension" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","file":"a.gif"}]}'
  parity_case "pptx image-text 13 puces" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","bullets":["1","2","3","4","5","6","7","8","9","10","11","12","13"]}]}'
  parity_case "pptx image-text bullet level 3" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","bullets":[{"text":"x","level":3}]}]}'
  parity_case "pptx image-text champ inconnu" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image-text","svg":"<svg></svg>","columns":[]}]}'
  parity_case "pptx quote sans texte" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"quote","author":"Moi"}]}'
  parity_case "pptx theme couleur" refuse \
    '{"type":"pptx","title":"T","theme":{"primary":"blue"},"slides":[{"bullets":["x"]}]}'
  parity_case "pptx theme police" refuse \
    '{"type":"pptx","title":"T","theme":{"font":"Comic Sans"},"slides":[{"bullets":["x"]}]}'
  parity_case "pptx theme nomme valide" accept \
    '{"type":"pptx","title":"T","theme":"foret","slides":[{"bullets":["x"]}]}'
  parity_case "pptx police Inter (ADR-0108)" accept \
    '{"type":"pptx","title":"T","theme":{"font":"Inter"},"slides":[{"bullets":["x"]}]}'
  parity_case "pptx police JetBrains Mono (ADR-0108)" accept \
    '{"type":"pptx","title":"T","theme":{"font":"JetBrains Mono"},"slides":[{"bullets":["x"]}]}'
  parity_case "html theme nomme valide" accept \
    '{"type":"html","title":"T","theme":"ardoise","blocks":[{"heading":"H"}]}'
  parity_case "pptx theme nom inconnu" refuse \
    '{"type":"pptx","title":"T","theme":"fluo","slides":[{"bullets":["x"]}]}'
  parity_case "html theme nom inconnu" refuse \
    '{"type":"html","title":"T","theme":"fluo","blocks":[{"heading":"H"}]}'
  parity_case "pptx theme nombre" refuse \
    '{"type":"pptx","title":"T","theme":42,"slides":[{"bullets":["x"]}]}'
  parity_case "pptx theme vide" refuse \
    '{"type":"pptx","title":"T","theme":"","slides":[{"bullets":["x"]}]}'
  parity_case "pptx theme objet valide" accept \
    '{"type":"pptx","title":"T","theme":{"primary":"#14532d","accent":"#f59e0b"},"slides":[{"bullets":["x"]}]}'
  parity_case "pptx notes non texte" refuse \
    '{"type":"pptx","title":"T","slides":[{"notes":42,"bullets":[]}]}'
  parity_case "chart doughnut 2 series" refuse \
    '{"type":"chart","chart":"doughnut","labels":["A"],"datasets":[{"values":[1]},{"values":[2]}]}'
  parity_case "chart palette 9" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"palette":["#000000","#111111","#222222","#333333","#444444","#555555","#666666","#777777","#888888"]}'
  parity_case "chart palette couleur" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"palette":["red"]}'
  parity_case "chart scale 3" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"scale":3}'
  parity_case "chart width 639" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"width":639}'
  parity_case "chart height 1537" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"height":1537}'
  parity_case "chart legend non bool" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"legend":"oui"}'
  parity_case "chart unit 21" refuse \
    '{"type":"chart","chart":"bar","labels":["A"],"datasets":[{"values":[1]}],"unit":"abcdefghijklmnopqrstu"}'
  parity_case "html blocks vides" refuse '{"type":"html","title":"T","blocks":[]}'
  parity_case "html block 21" refuse \
    "$(jq -nc '{type:"html",title:"T",blocks:[range(21)|{heading:"h"}]}')"
  parity_case "html paragraphe 401" refuse \
    "$(jq -nc '{type:"html",title:"T",blocks:[{paragraphs:[("x"*401)]}]}')"
  parity_case "html bullets 13" refuse \
    "$(jq -nc '{type:"html",title:"T",blocks:[{bullets:[range(13)|"x"]}]}')"
  parity_case "html content et titre" refuse '{"type":"html","content":"x","title":"T"}'
  parity_case "html table non objet" refuse \
    '{"type":"html","title":"T","blocks":[{"table":"x"}]}'
  parity_case "html table champ inconnu" refuse \
    '{"type":"html","title":"T","blocks":[{"table":{"headers":["A","B"],"rows":[["1","2"]],"extra":1}}]}'
  parity_case "html table 1 colonne" refuse \
    '{"type":"html","title":"T","blocks":[{"table":{"headers":["A"],"rows":[["1"]]}}]}'
  parity_case "html table 21 lignes" refuse \
    "$(jq -nc '{type:"html",title:"T",blocks:[{table:{headers:["A","B"],rows:[range(21)|["x","y"]]}}]}')"
  parity_case "html table ligne differente" refuse \
    '{"type":"html","title":"T","blocks":[{"table":{"headers":["A","B"],"rows":[["1"]]}}]}'
  parity_case "html table cellule 121" refuse \
    "$(jq -nc '{type:"html",title:"T",blocks:[{table:{headers:["A","B"],rows:[[("x"*121),"y"]]}}]}')"
  parity_case "preview extension pdf" refuse '{"type":"preview","source":"doc.pdf"}'
  parity_case "preview source chemin" refuse '{"type":"preview","source":"../evil.html"}'
  parity_case "preview source sans point" refuse '{"type":"preview","source":"html"}'
  parity_case "preview pages doubles" refuse '{"type":"preview","source":"doc.pptx","pages":[1,1]}'
  parity_case "preview page 0" refuse '{"type":"preview","source":"doc.pptx","pages":[0]}'
  parity_case "preview dpi 71" refuse '{"type":"preview","source":"doc.pptx","dpi":71}'
  parity_case "preview dpi 201" refuse '{"type":"preview","source":"doc.pptx","dpi":201}'
  parity_case "preview width 319" refuse '{"type":"preview","source":"page.html","width":319}'
  parity_case "preview width 2049" refuse '{"type":"preview","source":"page.html","width":2049}'
  parity_case "preview fullPage non bool" refuse \
    '{"type":"preview","source":"page.html","fullPage":"oui"}'
  parity_case "preview scale 3" refuse '{"type":"preview","source":"page.html","scale":3}'
  parity_case "svg viewBox infini" refuse \
    '{"type":"image","svg":"<svg viewBox=\"0 0 1e999 10\"></svg>"}'
  parity_case "svg viewBox NaN" refuse \
    '{"type":"image","svg":"<svg viewBox=\"0 0 NaN 10\"></svg>"}'
  parity_case "svg viewBox 3 nombres" refuse \
    '{"type":"image","svg":"<svg viewBox=\"0 0 10\"></svg>"}'
  parity_case "svg viewBox largeur nulle" refuse \
    '{"type":"image","svg":"<svg viewBox=\"0 0 0 10\"></svg>"}'
  parity_case "pptx slide svg viewBox infini" refuse \
    '{"type":"pptx","title":"T","slides":[{"layout":"image","svg":"<svg viewBox=\"0 0 Infinity 10\"></svg>"}]}'
  parity_case "html block svg viewBox NaN" refuse \
    '{"type":"html","title":"T","blocks":[{"image":{"svg":"<svg viewBox=\"0 0 NaN 10\"></svg>"}}]}'
else
  echo "node absent : node --check et parite jq/mjs non verifies (test continue)"
fi

# (h) themes nommes : liste des douze noms et contrastes WCAG (--themes), si
#     Node. La table THEMES est lue sur stdout du mode `--themes` ; chaque
#     theme doit tenir text/background >= 4,5:1 et primary/background >=
#     4,5:1, et l'encre derivee contrastText(primary) >= 4,5:1 sur primary.
if [ -n "$real_node" ]; then
  themes_json="$tmpdir/themes.json"
  if "$real_node" "$mjs_abs" --themes > "$themes_json" 2> "$tmpdir/themes.err"; then
    cat > "$tmpdir/themes-check.mjs" <<'JS'
import fs from 'node:fs';

const table = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const expected = ['foret', 'ocean', 'sable', 'nuit', 'futuriste', 'papier',
  'nord', 'retro', 'aubergine', 'moka', 'solaire', 'ardoise'];
const names = Object.keys(table);
if (JSON.stringify([...names].sort()) !== JSON.stringify([...expected].sort())) {
  console.error(`themes : liste inattendue: ${names.join(', ')}`);
  process.exit(1);
}
const rgb = (hex) => {
  if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) throw new Error(`couleur invalide: ${hex}`);
  return [0, 2, 4].map((i) => Number.parseInt(hex.slice(1 + i, 3 + i), 16));
};
const lin = (c) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const lum = (hex) => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (a, b) => {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
// Regle de l'encre derivee du primaire (contrastText dans atelier-create.mjs).
const contrastText = (hex) => {
  const [r, g, b] = rgb(hex);
  const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return l > 0.6 ? '#111827' : '#FFFFFF';
};
const bad = [];
for (const name of expected) {
  const theme = table[name];
  if (!theme || typeof theme !== 'object') {
    console.error(`theme ${name} : entree absente ou invalide`);
    bad.push(name);
    continue;
  }
  if (Object.keys(theme).sort().join(',') !== 'accent,background,font,primary,text') {
    console.error(`theme ${name} : champs inattendus: ${Object.keys(theme).join(', ')}`);
    bad.push(name);
    continue;
  }
  const wantFont = name === 'sable' || name === 'papier' ? 'Liberation Serif' : 'Inter';
  if (theme.font !== wantFont) {
    console.error(`theme ${name} : police ${theme.font} (attendu ${wantFont}, ADR-0108)`);
    bad.push(name);
  }
  const checks = [
    ['text/background', contrast(theme.text, theme.background)],
    ['primary/background', contrast(theme.primary, theme.background)],
    [`contrastText(primary) ${contrastText(theme.primary)} sur primary`,
      contrast(contrastText(theme.primary), theme.primary)],
  ];
  for (const [label, ratio] of checks) {
    if (!(ratio >= 4.5)) {
      console.error(`theme ${name} : contraste insuffisant ${label} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
      bad.push(name);
    }
  }
}
if (bad.length > 0) {
  console.error(`themes en echec : ${[...new Set(bad)].join(', ')}`);
  process.exit(1);
}
console.log(`themes : ${expected.length} palettes, contrastes AA verifies`);
JS
    if ! "$real_node" "$tmpdir/themes-check.mjs" "$themes_json"; then
      err "themes : contraste insuffisant ou table invalide (voir ci-dessus)"
    fi
  else
    err "themes : --themes a echoue : $(cat "$tmpdir/themes.err")"
  fi
else
  echo "node absent : contrastes des themes nommes non verifies (test continue)"
fi

# (i) polices auto-hebergees des documents (ADR-0108, lot 2).
if ! grep -Fq "const THEME_FONTS = ['Inter', 'JetBrains Mono', 'DejaVu Sans', 'Liberation Sans', 'Liberation Serif'];" "$mjs"; then
  err "ADR-0108 : THEME_FONTS n'autorise pas Inter et JetBrains Mono"
fi
grep -Fq "font-src data:" "$mjs" || err "ADR-0108 : CSP des documents sans font-src data:"
if grep -Fq "font-src 'none'" "$mjs"; then
  err "ADR-0108 : font-src 'none' subsiste dans une CSP"
fi
if ! grep -Fq '["Inter","JetBrains Mono","DejaVu Sans","Liberation Sans","Liberation Serif"]' "$src"; then
  err "ADR-0108 : la liste jq (check_theme) n'autorise pas Inter et JetBrains Mono"
fi
if [ -n "$real_node" ]; then
  gen="$tmpdir/gen"
  mkdir -p "$gen"
  # Theme sans-serif : la fiche porte Inter en base64 (@font-face data:).
  printf '%s' '{"type":"html","name":"fiche-foret","title":"T","theme":"foret","blocks":[{"heading":"H","paragraphs":["p"]}]}' \
    > "$gen/req-foret.json"
  if "$real_node" "$mjs_abs" "$gen/req-foret.json" html "$gen" fiche-foret > "$tmpdir/gen.out" 2> "$tmpdir/gen.err"; then
    :
  else
    err "fiche HTML foret : generation en echec : $(cat "$tmpdir/gen.err")"
  fi
  foret_html="$gen/fiche-foret.html"
  [ -s "$foret_html" ] || err "fiche HTML foret : fichier absent"
  grep -Fq "font-src data:" "$foret_html" || err "fiche HTML foret : CSP sans font-src data:"
  if grep -Fq "font-src 'none'" "$foret_html"; then
    err "fiche HTML foret : la CSP porte encore font-src 'none'"
  fi
  [ "$(grep -c '@font-face' "$foret_html" || true)" -eq 1 ] \
    || err "fiche HTML foret : @font-face attendu une fois"
  grep -Fq 'url(data:font/woff2;base64,' "$foret_html" || err "fiche HTML foret : police non inlinee en base64"
  grep -Fq "font-family: 'Inter', 'DejaVu Sans', Arial, sans-serif" "$foret_html" \
    || err "fiche HTML foret : pile de polices sans Inter"
  foret_size="$(wc -c < "$foret_html")"
  [ "$foret_size" -gt 400000 ] || err "fiche HTML foret : police inlinee absente (taille $foret_size)"
  # Theme serif : aucune police inlined, Liberation Serif conserve.
  printf '%s' '{"type":"html","name":"fiche-papier","title":"T","theme":"papier","blocks":[{"heading":"H","paragraphs":["p"]}]}' \
    > "$gen/req-papier.json"
  if "$real_node" "$mjs_abs" "$gen/req-papier.json" html "$gen" fiche-papier > "$tmpdir/gen.out" 2> "$tmpdir/gen.err"; then
    :
  else
    err "fiche HTML papier : generation en echec : $(cat "$tmpdir/gen.err")"
  fi
  papier_html="$gen/fiche-papier.html"
  [ -s "$papier_html" ] || err "fiche HTML papier : fichier absent"
  if grep -Fq '@font-face' "$papier_html"; then
    err "fiche HTML papier : @font-face inattendu sur un theme serif"
  fi
  grep -Fq "font-family: 'Liberation Serif', 'DejaVu Serif', Georgia, serif" "$papier_html" \
    || err "fiche HTML papier : pile serif perdue (Liberation Serif, DejaVu Serif, Georgia, serif)"
  papier_size="$(wc -c < "$papier_html")"
  [ "$papier_size" -lt 20000 ] || err "fiche HTML papier : taille inattendue ($papier_size)"
  # Garantie reelle de la police (ADR-0108, relecture 0.37.0) : seule Inter est
  # embarquee. Une fiche demandee en JetBrains Mono, DejaVu Sans ou Liberation
  # Sans (THEME_FONTS les admet) ne porte AUCUN @font-face et nomme la famille
  # en tete de sa pile ; une fiche en Inter (objet) en porte un.
  grep -Fq "if (font !== 'Inter') return '';" "$mjs" \
    || err "inlineFontFace : garde 'Inter seulement' absente"
  for pair in "JetBrains Mono:mono:JBM" "DejaVu Sans:dejavu:DejaVu" "Liberation Sans:liberation:LibSans"; do
    font_name="${pair%%:*}"; rest="${pair#*:}"; tag="${rest##*:}"
    printf '{"type":"html","name":"fiche-%s","title":"T","theme":{"font":"%s"},"blocks":[{"heading":"H","paragraphs":["p"]}]}' \
      "$tag" "$font_name" > "$gen/req-$tag.json"
    if "$real_node" "$mjs_abs" "$gen/req-$tag.json" html "$gen" "fiche-$tag" > "$tmpdir/gen.out" 2> "$tmpdir/gen.err"; then
      :
    else
      err "fiche HTML $font_name : generation en echec : $(cat "$tmpdir/gen.err")"
    fi
    other_html="$gen/fiche-$tag.html"
    [ -s "$other_html" ] || err "fiche HTML $font_name : fichier absent"
    if grep -Fq '@font-face' "$other_html"; then
      err "fiche HTML $font_name : @font-face inattendu (seule Inter est embarquee)"
    fi
    grep -Fq "font-family: '$font_name', 'DejaVu Sans', Arial, sans-serif" "$other_html" \
      || err "fiche HTML $font_name : famille absente de la pile CSS"
  done
  printf '%s' '{"type":"html","name":"fiche-inter","title":"T","theme":{"font":"Inter"},"blocks":[{"heading":"H","paragraphs":["p"]}]}' \
    > "$gen/req-inter.json"
  if "$real_node" "$mjs_abs" "$gen/req-inter.json" html "$gen" fiche-inter > "$tmpdir/gen.out" 2> "$tmpdir/gen.err"; then
    :
  else
    err "fiche HTML Inter (objet) : generation en echec : $(cat "$tmpdir/gen.err")"
  fi
  [ "$(grep -c '@font-face' "$gen/fiche-inter.html" || true)" -eq 1 ] \
    || err "fiche HTML Inter (objet) : @font-face attendu une fois"
  # PPTX : fontFace du theme porte Inter, verifie dans le XML de la diapositive.
  if "$real_node" --input-type=module -e "import('pptxgenjs')" >/dev/null 2>&1; then
    printf '%s' '{"type":"pptx","name":"expose-foret","title":"T","theme":"foret","slides":[{"layout":"title","title":"Titre"}]}' \
      > "$gen/req-pptx.json"
    if "$real_node" "$mjs_abs" "$gen/req-pptx.json" pptx "$gen" expose-foret > "$tmpdir/gen.out" 2> "$tmpdir/gen.err"; then
      :
    else
      err "PPTX foret : generation en echec : $(cat "$tmpdir/gen.err")"
    fi
    cat > "$tmpdir/pptx-font.mjs" <<'JS'
import fs from 'node:fs';
import zlib from 'node:zlib';
const buf = fs.readFileSync(process.argv[2]);
let eocd = -1;
for (let i = buf.length - 22; i >= 0; i--) {
  if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
let off = buf.readUInt32LE(eocd + 16);
const n = buf.readUInt16LE(eocd + 10);
let found = null;
for (let k = 0; k < n; k++) {
  const m = buf.readUInt16LE(off + 10);
  const cs = buf.readUInt32LE(off + 20);
  const nl = buf.readUInt16LE(off + 28);
  const el = buf.readUInt16LE(off + 30);
  const cl = buf.readUInt16LE(off + 32);
  const lo = buf.readUInt32LE(off + 42);
  const name = buf.subarray(off + 46, off + 46 + nl).toString('utf8');
  if (name === 'ppt/slides/slide1.xml') found = { m, cs, lo };
  off += 46 + nl + el + cl;
}
if (!found) { console.error('slide1.xml absent'); process.exit(1); }
const ln = buf.readUInt16LE(found.lo + 26);
const le = buf.readUInt16LE(found.lo + 28);
const data = buf.subarray(found.lo + 30 + ln + le, found.lo + 30 + ln + le + found.cs);
const xml = (found.m === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
const faces = [...new Set([...xml.matchAll(/typeface="([^"]+)"/g)].map((m) => m[1]))];
console.log(faces.join(','));
JS
    faces="$("$real_node" "$tmpdir/pptx-font.mjs" "$gen/expose-foret.pptx")"
    [ "$faces" = "Inter" ] || err "PPTX foret : fontFace $faces (attendu Inter)"
  else
    echo "pptxgenjs absent : fontFace du PPTX non verifie (test continue)"
  fi
fi

# (g) essais reels optionnels (Chromium/Playwright + PptxGenJS requis) :
#     borne de taille preview fullPage et table 20 lignes rendue.
runtime_ok=0
if [ -n "$real_node" ] && [ -d /data/home ] && [ -d /opt/ms-playwright ]; then
  if PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright "$real_node" --input-type=module \
      -e "import('playwright'); import('pptxgenjs');" >/dev/null 2>&1; then
    runtime_ok=1
  fi
fi
if [ "$runtime_ok" -eq 1 ]; then
  rroot="$tmpdir/runtime/atelier"
  rsession="$rroot/Alice"
  mkdir -p "$rsession"
  node_bin="$(dirname "$real_node")"
  rwrapper="$tmpdir/atelier-create-runtime.sh"
  sed \
    -e "s|^PATH=.*|PATH=$node_bin:/usr/local/bin:/usr/bin:/bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$mjs_abs|" \
    -e "s|^ATELIER_ROOT=.*|ATELIER_ROOT=$rroot|" \
    "$src" > "$rwrapper"
  chmod +x "$rwrapper"
  cat > "$rsession/large.html" <<'HTML'
<!doctype html><html><head><meta charset="utf-8"><title>Large</title></head><body style="margin:0"><div style="width:6000px;height:120px;background:#e11d48">large</div></body></html>
HTML
  printf '%s' '{"type":"preview","name":"large","source":"large.html","width":640,"fullPage":true}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 1 ] || err "preview fullPage large : code $rrc (attendu 1)"
  grep -q 'page trop grande' "$tmpdir/rt.err" \
    || err "preview fullPage large : message absent : $(cat "$tmpdir/rt.err")"
  if compgen -G "$rsession/large-*.png" >/dev/null; then
    err "preview fullPage large : PNG produit malgre le refus"
  fi
  cat > "$rsession/small.html" <<'HTML'
<!doctype html><html><head><meta charset="utf-8"><title>Petite</title></head><body style="margin:0"><div style="width:400px;height:900px;background:#2563eb">ok</div></body></html>
HTML
  printf '%s' '{"type":"preview","name":"small","source":"small.html","width":640,"fullPage":true}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 0 ] || err "preview fullPage valide : code $rrc : $(cat "$tmpdir/rt.err")"
  grep -q '^REPORT: ' "$tmpdir/rt.out" || err "preview fullPage valide : REPORT absent"
  [ -s "$rsession/small-1.png" ] || err "preview fullPage valide : PNG absent"
  dims="$("$real_node" -e 'const b=require("fs").readFileSync(process.argv[1]);console.log(b.readUInt32BE(16)+"x"+b.readUInt32BE(20))' "$rsession/small-1.png")"
  [ "$dims" = "640x900" ] || err "preview fullPage valide : dimensions $dims (attendu 640x900)"
  jq -nc '{type:"pptx",name:"table20",title:"Tableau dense",slides:[{layout:"table",headers:["Colonne A","Colonne B"],rows:[range(20)|[("x"*120),("y"*120)]]}]}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 0 ] || err "table 20 lignes : code $rrc : $(cat "$tmpdir/rt.err")"
  [ -s "$rsession/table20.pptx" ] || err "table 20 lignes : pptx absent"
  jq -nc '{type:"pptx",name:"tabledense",title:"Tableau trop dense",slides:[{layout:"table",headers:["A","B","C","D","E","F"],rows:[range(20)|[("x"*120),("x"*120),("x"*120),("x"*120),("x"*120),("x"*120)]]}]}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 1 ] || err "table trop dense : code $rrc (attendu 1)"
  grep -q 'contenu trop volumineux' "$tmpdir/rt.err" \
    || err "table trop dense : message absent : $(cat "$tmpdir/rt.err")"
  if compgen -G "$rsession/tabledense*.pptx" >/dev/null; then
    err "table trop dense : pptx produit malgre le refus"
  fi
  printf '%s' '{"type":"pptx","name":"duo","title":"Image et texte","slides":[{"layout":"image-text","title":"Duo","svg":"<svg viewBox=\"0 0 100 50\"><rect width=\"100\" height=\"50\" fill=\"#2563eb\"/></svg>","caption":"Legende","bullets":["Un",{"text":"Deux","level":1},{"text":"Trois","level":2}]}]}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 0 ] || err "pptx image-text : code $rrc : $(cat "$tmpdir/rt.err")"
  [ -s "$rsession/duo.pptx" ] || err "pptx image-text : pptx absent"
  printf '%s' '{"type":"html","name":"tableau","title":"Tableau","blocks":[{"heading":"H"},{"table":{"headers":["A","B"],"rows":[["1","<x>"],["3","4"]]}}]}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 0 ] || err "html bloc table : code $rrc : $(cat "$tmpdir/rt.err")"
  [ -s "$rsession/tableau.html" ] || err "html bloc table : html absent"
  grep -Fq '<table>' "$rsession/tableau.html" || err "html bloc table : balise table absente"
  grep -Fq '&lt;x&gt;' "$rsession/tableau.html" || err "html bloc table : cellule non echappee"
  printf '%s' '{"type":"chart","name":"grand","chart":"line","width":640,"height":480,"scale":1,"labels":["A","B"],"datasets":[{"values":[999999999999.99,1000000000000]}]}' \
    > "$rsession/.atelier-request.json"
  rrc=0
  ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
  [ "$rrc" -eq 0 ] || err "chart 1e12 : code $rrc : $(cat "$tmpdir/rt.err")"
  [ -s "$rsession/grand.png" ] || err "chart 1e12 : PNG absent"
  dims="$("$real_node" -e 'const b=require("fs").readFileSync(process.argv[1]);console.log(b.readUInt32BE(16)+"x"+b.readUInt32BE(20))' "$rsession/grand.png")"
  [ "$dims" = "640x480" ] || err "chart 1e12 : dimensions $dims (attendu 640x480)"
  svg_ok="$("$real_node" --input-type=module -e "const m = await import('file://$mjs_abs'); const s = m.buildChartSvg({chart:'line',width:640,height:480,labels:['A','B'],datasets:[{values:[999999999999.99,1000000000000]}]}); console.log(/NaN|Infinity/.test(s) ? 'non-fini' : 'fini');" 2>&1)"
  [ "$svg_ok" = "fini" ] || err "chart 1e12 : coordonnees non finies ($svg_ok)"
  timeout_bin="$(command -v timeout || true)"
  for sub_req in \
    '{"type":"chart","name":"sub1","chart":"line","width":640,"height":480,"scale":1,"labels":["A"],"datasets":[{"values":[5e-324]}]}' \
    '{"type":"chart","name":"sub2","chart":"line","width":640,"height":480,"scale":1,"labels":["A","B"],"datasets":[{"values":[0,5e-324]}]}'; do
    printf '%s' "$sub_req" > "$rsession/.atelier-request.json"
    rrc=0
    if [ -n "$timeout_bin" ]; then
      ( cd "$rsession" && "$timeout_bin" 30 "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
    else
      ( cd "$rsession" && "$rwrapper" ) > "$tmpdir/rt.out" 2> "$tmpdir/rt.err" || rrc=$?
    fi
    [ "$rrc" -ne 124 ] || err "chart sous-normal : boucle/superposition (timeout)"
    [ "$rrc" -eq 0 ] || err "chart sous-normal : code $rrc : $(cat "$tmpdir/rt.err")"
  done
  [ -s "$rsession/sub1.png" ] || err "chart sous-normal : sub1.png absent"
  [ -s "$rsession/sub2.png" ] || err "chart sous-normal : sub2.png absent"
  svg_ok="$("$real_node" --input-type=module -e "const m = await import('file://$mjs_abs'); let bad = 0; for (const [l, v] of [[['A'], [5e-324]], [['A','B'], [0, 5e-324]]]) { const s = m.buildChartSvg({chart:'line',width:640,height:480,labels:l,datasets:[{values:v}]}); if (/NaN|Infinity/.test(s)) bad += 1; } console.log(bad === 0 ? 'fini' : 'non-fini');" 2>&1)"
  [ "$svg_ok" = "fini" ] || err "chart sous-normal : coordonnees non finies ($svg_ok)"
  echo "essais reels optionnels : preview fullPage borne/refuse, table 20 lignes rendue/refusee, chart 1e12 et sous-normaux finis"
else
  echo "essais reels optionnels ignores (playwright/pptxgenjs navigateurs absents)"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "atelier-create: arguments, cwd confine, schema jq, types enrichis (pptx layouts, chart, html structure, preview), suffixes, environnement et parite verifies"
