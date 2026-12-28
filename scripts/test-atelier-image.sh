#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/atelier-image.sh (modes famille
# et principal) :
# aucun acces reseau ni Node reel n'est utilise pour le wrapper. Une copie du
# wrapper est adaptee (racine /data/atelier, script, navigateurs, PATH de test)
# avec un faux `node` qui journalise son cwd, ses arguments et son
# environnement, et imprime un marqueur. Seul `node --check` reel de
# atelier-image.mjs, la parite de validation jq <-> Node et les controles
# unitaires (options, quota) utilisent Node quand il est present sur l'hote.
#
# Cas couverts :
#   (a) argument refuse, cwd hors de la racine, cwd a la racine, sous-dossier,
#       nom de compte invalide ;
#   (b) demande absente, lien symbolique, trop grosse, JSON invalide, type
#       inconnu, champ inconnu, prompt vide/trop long/controles, name invalide :
#       refuses sans appeler node, demande laissee en place ;
#   (c) cas valides (nom optionnel, prompt 500) : arguments fixes transmis
#       (script, JSON valide, type image), demande consommee, stdout relaye ;
#   (d) environnement herite vide (jetons compris), HOME=/data/home,
#       PLAYWRIGHT_BROWSERS_PATH pose, cwd canonique ;
#   (e) node, script ou navigateurs absents : echec explicite, node non appele ;
#       syntaxe de atelier-image.mjs verifiee avec node --check si dispo ;
#   (f) un message clair si jeton/account_id absents, jeton jamais dans
#       l'environnement ou argv (controle statique et journal du faux node),
#       bornes de quota unitaires, routage Workers AI puis Muse Image 2
#       (quality "best" -> Muse direct, repli quota/HTTP 429, aucun plafond
#       Muse en mode principal, 10/40 en famille).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

src="opencode_vscode/atelier-image.sh"
mjs="opencode_vscode/atelier-image.mjs"
[ -f "$src" ] || { echo "wrapper introuvable : $src" >&2; exit 1; }
[ -f "$mjs" ] || { echo "script image introuvable : $mjs" >&2; exit 1; }
mjs_abs="$PWD/$mjs"
mjs_url="file://$mjs_abs"

real_node=""
if command -v node >/dev/null 2>&1; then
  real_node="$(command -v node)"
  "$real_node" --check "$mjs" || { echo "atelier-image.mjs: syntaxe invalide (node --check)" >&2; exit 1; }
fi

# Controles statiques : le jeton vient de /data/options.json (Node), jamais du
# wrapper ni des arguments ; aucun affichage du jeton.
grep -Fq '/data/options.json' "$mjs" \
  || { echo "atelier-image.mjs: lecture de /data/options.json absente" >&2; exit 1; }
grep -Fq 'atelier_image_token' "$mjs" \
  || { echo "atelier-image.mjs: option atelier_image_token absente" >&2; exit 1; }
grep -Fq 'atelier_image_account_id' "$mjs" \
  || { echo "atelier-image.mjs: option atelier_image_account_id absente" >&2; exit 1; }
if grep -Fq 'atelier_image_token' "$src" || grep -Fq 'Bearer' "$src"; then
  echo "atelier-image.sh: le wrapper ne doit pas manipuler le jeton" >&2
  exit 1
fi
if grep -Fq 'console.log(' "$mjs"; then
  echo "atelier-image.mjs: console.log interdit (sortie maitrisee)" >&2
  exit 1
fi
grep -Fq 'const base = name;' "$mjs" \
  || { echo "atelier-image.mjs: nom de sortie <name>.png attendu (base = name)" >&2; exit 1; }
if grep -Fq "image-\${name}" "$mjs"; then
  echo "atelier-image.mjs: prefixe image- encore present dans le nom de sortie" >&2
  exit 1
fi
grep -Fq "MUSE_HOST = 'opencode.ai'" "$mjs" \
  || { echo "atelier-image.mjs: hote Muse fixe absent" >&2; exit 1; }
grep -Fq "MUSE_MODEL = 'muse-image-2.0'" "$mjs" \
  || { echo "atelier-image.mjs: modele Muse absent" >&2; exit 1; }
grep -Fq "MUSE_PATH = '/inference/openai/v1/images/generations'" "$mjs" \
  || { echo "atelier-image.mjs: chemin Muse absent" >&2; exit 1; }
grep -Fq "OPENCODE_BIN = '/data/bin/opencode'" "$mjs" \
  || { echo "atelier-image.mjs: chemin opencode absent" >&2; exit 1; }
grep -Fq 'MUSE_DAILY_ACCOUNT_LIMIT = 10' "$mjs" \
  || { echo "atelier-image.mjs: plafond Muse compte 10 absent" >&2; exit 1; }
grep -Fq 'MUSE_DAILY_GLOBAL_LIMIT = 40' "$mjs" \
  || { echo "atelier-image.mjs: plafond Muse global 40 absent" >&2; exit 1; }
if grep -Fq 'indisponible en mode application principale' "$mjs"; then
  echo "atelier-image.mjs: le mode principal refuse encore quality best" >&2; exit 1
fi
# Repli quota non-best : dans main(), entre le test route === 'muse' et
# generateMuse, l'appel readImageOptions() doit etre garde par la condition
# quality === 'best' (seul un best explicite s'en passe).
main_body="$(sed -n '/^async function main()/,/^const isDirectRun/p' "$mjs")"
main_route="$(printf '%s\n' "$main_body" | grep -nF "if (route === 'muse')" | head -n1 | cut -d: -f1)"
main_quality="$(printf '%s\n' "$main_body" | grep -nF "if (!(has(req, 'quality') && req.quality === 'best'))" | head -n1 | cut -d: -f1)"
main_options="$(printf '%s\n' "$main_body" | grep -nF 'await readImageOptions();' | head -n1 | cut -d: -f1)"
main_muse="$(printf '%s\n' "$main_body" | grep -nF 'await generateMuse(req, outDir, account, quota, today);' | head -n1 | cut -d: -f1)"
[ -n "$main_route" ] && [ -n "$main_quality" ] && [ -n "$main_options" ] && [ -n "$main_muse" ] \
  && [ "$main_route" -lt "$main_quality" ] && [ "$main_quality" -lt "$main_options" ] \
  && [ "$main_options" -lt "$main_muse" ] \
  || { echo "atelier-image.mjs: readImageOptions() doit etre garde par quality === 'best' entre route muse et generateMuse dans main()" >&2; exit 1; }
grep -Fq "['auth', 'export']" "$mjs" \
  || { echo "atelier-image.mjs: lecture opencode auth export absente" >&2; exit 1; }
# Muse : onPaid est appele des le statut 2xx, avant tout parsing du corps ;
# generateMuse compte et persiste le quota dans onPaid, avant decodePngBase64.
muse_call_body="$(sed -n '/^async function callMuse/,/^export function extractMuseImageBase64/p' "$mjs")"
cb_paid="$(printf '%s\n' "$muse_call_body" | grep -n 'await onPaid()' | head -n1 | cut -d: -f1)"
cb_parse="$(printf '%s\n' "$muse_call_body" | grep -n 'JSON.parse' | head -n1 | cut -d: -f1)"
[ -n "$cb_paid" ] && [ -n "$cb_parse" ] && [ "$cb_paid" -lt "$cb_parse" ] \
  || { echo "atelier-image.mjs: onPaid doit etre appele avant JSON.parse dans callMuse" >&2; exit 1; }
muse_body="$(sed -n '/^async function generateMuse/,/^async function resolveOutDir/p' "$mjs")"
muse_call="$(printf '%s\n' "$muse_body" | grep -n 'await callMuse' | head -n1 | cut -d: -f1)"
muse_inc="$(printf '%s\n' "$muse_body" | grep -n 'incrementMuseQuota' | head -n1 | cut -d: -f1)"
muse_write="$(printf '%s\n' "$muse_body" | grep -n 'await writeQuota' | head -n1 | cut -d: -f1)"
muse_decode="$(printf '%s\n' "$muse_body" | grep -n 'decodePngBase64' | head -n1 | cut -d: -f1)"
muse_inc_count="$(printf '%s\n' "$muse_body" | grep -c 'incrementMuseQuota' || true)"
[ -n "$muse_call" ] && [ -n "$muse_inc" ] && [ -n "$muse_write" ] && [ -n "$muse_decode" ] \
  && [ "$muse_inc_count" -eq 1 ] \
  && [ "$muse_call" -lt "$muse_inc" ] && [ "$muse_inc" -lt "$muse_write" ] \
  && [ "$muse_write" -lt "$muse_decode" ] \
  || { echo "atelier-image.mjs: quota Muse doit etre compte et persiste dans onPaid avant decodePngBase64" >&2; exit 1; }
workers_body="$(sed -n '/^async function generateWorkers/,/^async function generateMuse/p' "$mjs")"
workers_write="$(printf '%s\n' "$workers_body" | grep -n 'writePngExclusive' | head -n1 | cut -d: -f1)"
workers_inc="$(printf '%s\n' "$workers_body" | grep -n 'incrementQuota' | head -n1 | cut -d: -f1)"
[ -n "$workers_write" ] && [ -n "$workers_inc" ] && [ "$workers_write" -lt "$workers_inc" ] \
  || { echo "atelier-image.mjs: comportement generateWorkers modifie (writePngExclusive puis increment)" >&2; exit 1; }

tmpdir="$(mktemp -d /tmp/atelier-image-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
root="$tmpdir/atelier"
session="$root/Alice"
main_root="$tmpdir/workspace"
main_images="$main_root/images"
browsers="$tmpdir/browsers"
mkdir -p "$bindir" "$root" "$session" "$session/sub" "$root/bad.dir" "$tmpdir/outside" "$browsers" "$main_root"
main_root="$(realpath -e "$main_root")"
main_images="$main_root/images"
log="$tmpdir/node.log"
: > "$log"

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
  for v in NODE_OPTIONS NODE_PATH HTTPS_PROXY HTTP_PROXY ATELIER_IMAGE_TOKEN CLOUDFLARE_API_TOKEN; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  printf 'JSON_PRESENT=%s\n' "$( [ -f "${2-}" ] && printf yes || printf no )"
  for a in "$@"; do printf 'ARG=%s\n' "$a"; done
} > "__LOG__"
type_arg="${3-}"
printf 'fake-image-%s\n' "$type_arg"
FAKE
sed -i "s|__LOG__|$log|" "$bindir/node"
chmod +x "$bindir/node"

fake_script="$tmpdir/atelier-image.mjs"
printf '%s\n' '// faux script image' > "$fake_script"
wrapper="$tmpdir/atelier-image.sh"

make_wrapper() {
  local out="$1" script_path="$2" root_dir="$3" browsers_dir="$4" path_bin="${5:-$bindir}" main_root_dir="${6:-$main_root}"
  sed \
    -e "s|^PATH=.*|PATH=$path_bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^BROWSERS_DIR=.*|BROWSERS_DIR=$browsers_dir|" \
    -e "s|^ATELIER_ROOT=.*|ATELIER_ROOT=$root_dir|" \
    -e "s|^MAIN_ROOT=.*|MAIN_ROOT=$main_root_dir|" \
    "$src" > "$out"
  chmod +x "$out"
}
make_wrapper "$wrapper" "$fake_script" "$root" "$browsers"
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
  printf '%s' "$1" > "$session/.atelier-image-request.json"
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
  grep -q '^\[atelier-image\] erreur:' "$tmpdir/err" \
    || err "$label : message d'erreur absent : $(cat "$tmpdir/err")"
}

refuse_request() {
  local label="$1" json="$2"
  write_req "$json"
  refuse_in "$session" "$label"
}

write_main_req() {
  printf '%s' "$1" > "$main_images/.atelier-image-request.json"
}

valid_case() {
  local label="$1" json="$2"
  write_req "$json"
  : > "$log"
  run_in "$session"
  [ "$rc" -eq 0 ] || err "$label : code $rc : $(cat "$tmpdir/err")"
  [ -s "$log" ] || err "$label : node n'a pas ete appele"
  [ ! -e "$session/.atelier-image-request.json" ] || err "$label : demande non supprimee"
  if compgen -G "$session/.atelier-image-request.*.json" >/dev/null; then
    err "$label : fichier temporaire de demande restant"
  fi
  local count json_arg
  count="$(grep -c '^ARG=' "$log" || true)"
  [ "$count" -eq 3 ] || err "$label : $count arguments transmis (attendu 3)"
  [ "$(log_arg 1)" = "$fake_script" ] \
    || err "$label : script transmis inattendu : $(log_arg 1)"
  json_arg="$(log_arg 2)"
  case "$json_arg" in
    "$session_real"/.atelier-image-request.*.json) ;;
    *) err "$label : chemin JSON valide inattendu : $json_arg" ;;
  esac
  [ "$(log_arg 3)" = "image" ] || err "$label : type transmis inattendu : $(log_arg 3)"
  [ "$(log_field JSON_PRESENT)" = "yes" ] \
    || err "$label : JSON valide absent pendant l'appel a node"
  [ "$(log_field CWD)" = "$session_real" ] \
    || err "$label : cwd inattendu : $(log_field CWD)"
  [ "$(log_field HOME)" = "/data/home" ] \
    || err "$label : HOME inattendu : $(log_field HOME)"
  [ "$(log_field BROWSERS)" = "/opt/ms-playwright" ] \
    || err "$label : PLAYWRIGHT_BROWSERS_PATH inattendu : $(log_field BROWSERS)"
  [ "$(cat "$tmpdir/out")" = "fake-image-image" ] \
    || err "$label : stdout inattendu : $(cat "$tmpdir/out")"
}

# (a) argument refuse et cwd confine.
refuse_in "$session" "argument refuse" foo
refuse_in "$session" "option refusee" --help
refuse_in "$tmpdir/outside" "cwd hors racine"
refuse_in "$root" "cwd a la racine"
refuse_in "$session/sub" "cwd sous-dossier"
refuse_in "$root/bad.dir" "cwd nom de compte invalide"

# (b) demandes refusees sans appeler node (et laissees en place).
rm -f "$session/.atelier-image-request.json"
refuse_in "$session" "demande absente"

printf '%s' '{"type":"image","prompt":"chat"}' > "$tmpdir/valid-target.json"
ln -s "$tmpdir/valid-target.json" "$session/.atelier-image-request.json"
refuse_in "$session" "demande lien symbolique"
[ -L "$session/.atelier-image-request.json" ] || err "lien symbolique supprime pendant le refus"
rm -f "$session/.atelier-image-request.json"

{
  printf '{"type":"image","prompt":"'
  head -c 65537 /dev/zero | tr '\0' 'a'
  printf '"}'
} > "$session/.atelier-image-request.json"
refuse_in "$session" "demande trop grosse"
[ -f "$session/.atelier-image-request.json" ] || err "demande trop grosse consommee"
rm -f "$session/.atelier-image-request.json"

refuse_request "JSON invalide" '{oops'
refuse_request "type inconnu" '{"type":"pdf","prompt":"chat"}'
refuse_request "type absent" '{"prompt":"chat"}'
refuse_request "champ inconnu" '{"type":"image","prompt":"chat","extra":1}'
refuse_request "prompt absent" '{"type":"image"}'
refuse_request "prompt non texte" '{"type":"image","prompt":42}'
refuse_request "prompt vide" '{"type":"image","prompt":""}'
jq -nc '{type:"image",prompt:("x"*501)}' > "$session/.atelier-image-request.json"
refuse_in "$session" "prompt 501 caracteres"
printf '%s' '{"type":"image","prompt":"a\u0007b"}' > "$session/.atelier-image-request.json"
refuse_in "$session" "prompt caractere de controle (BEL)"
printf '%s' '{"type":"image","prompt":"a\nb"}' > "$session/.atelier-image-request.json"
refuse_in "$session" "prompt retour a la ligne"
refuse_request "name non texte" '{"type":"image","prompt":"chat","name":42}'
refuse_request "name vide" '{"type":"image","prompt":"chat","name":""}'
refuse_request "name debut tiret" '{"type":"image","prompt":"chat","name":"-bad"}'
refuse_request "quality invalide" '{"type":"image","prompt":"chat","quality":"high"}'
refuse_request "quality non texte" '{"type":"image","prompt":"chat","quality":42}'
refuse_request "quality vide" '{"type":"image","prompt":"chat","quality":""}'
jq -nc --arg n "$(printf 'a%.0s' {1..41})" '{type:"image",prompt:"chat",name:$n}' \
  > "$session/.atelier-image-request.json"
refuse_in "$session" "name trop long"
rm -f "$session/.atelier-image-request.json"

# (c) cas valides.
valid_case "image valide" '{"type":"image","prompt":"un chat sur un mur"}'
valid_case "image avec nom" '{"type":"image","prompt":"une maison au bord de la mer","name":"maison"}'
valid_case "prompt 500 caracteres" "$(jq -nc '{type:"image",prompt:("x"*500)}')"
valid_case "image quality best" '{"type":"image","prompt":"un chat sur un mur","name":"chat","quality":"best"}'

# (c2) mode principal : cwd exactement MAIN_ROOT, dossier images/ cree 755,
# demande dans images/, sortie dans images/, refus des liens symboliques et
# des autres cwd.
[ ! -e "$main_images" ] || err "mode principal : images present avant le test"
: > "$log"
rc=0
run_in "$main_root"
[ "$rc" -eq 1 ] || err "mode principal : demande absente code $rc (attendu 1)"
[ ! -s "$log" ] || err "mode principal : node appele sans demande"
grep -q '^\[atelier-image\] erreur:' "$tmpdir/err" \
  || err "mode principal : message demande absente absent : $(cat "$tmpdir/err")"
[ -d "$main_images" ] || err "mode principal : dossier images non cree"
[ ! -L "$main_images" ] || err "mode principal : dossier images est un lien"
[ "$(stat -c %a "$main_images")" = "755" ] \
  || err "mode principal : mode images $(stat -c %a "$main_images") (attendu 755)"
main_images_real="$(realpath -e "$main_images")"

write_main_req '{"type":"image","prompt":"un chat sur un mur"}'
: > "$log"
run_in "$main_root"
[ "$rc" -eq 0 ] || err "mode principal valide : code $rc : $(cat "$tmpdir/err")"
[ -s "$log" ] || err "mode principal valide : node non appele"
[ ! -e "$main_images/.atelier-image-request.json" ] \
  || err "mode principal valide : demande non supprimee"
if compgen -G "$main_images/.atelier-image-request.*.json" >/dev/null; then
  err "mode principal valide : temporaire de demande restant"
fi
count="$(grep -c '^ARG=' "$log" || true)"
[ "$count" -eq 3 ] || err "mode principal valide : $count arguments (attendu 3)"
[ "$(log_arg 1)" = "$fake_script" ] \
  || err "mode principal valide : script transmis inattendu : $(log_arg 1)"
case "$(log_arg 2)" in
  "$main_images_real"/.atelier-image-request.*.json) ;;
  *) err "mode principal valide : chemin JSON inattendu : $(log_arg 2)" ;;
esac
[ "$(log_arg 3)" = "image" ] || err "mode principal valide : type transmis inattendu"
[ "$(log_field JSON_PRESENT)" = "yes" ] \
  || err "mode principal valide : JSON valide absent"
[ "$(log_field CWD)" = "$main_images_real" ] \
  || err "mode principal valide : cwd inattendu : $(log_field CWD)"
[ "$(log_field HOME)" = "/data/home" ] \
  || err "mode principal valide : HOME inattendu"
[ "$(log_field BROWSERS)" = "/opt/ms-playwright" ] \
  || err "mode principal valide : PLAYWRIGHT_BROWSERS_PATH inattendu"

write_main_req '{"type":"image","prompt":""}'
refuse_in "$main_root" "mode principal prompt vide"
[ -f "$main_images/.atelier-image-request.json" ] \
  || err "mode principal refuse : demande supprimee"
rm -f "$main_images/.atelier-image-request.json"

printf '%s' '{"type":"image","prompt":"chat"}' > "$tmpdir/main-valid-target.json"
ln -s "$tmpdir/main-valid-target.json" "$main_images/.atelier-image-request.json"
refuse_in "$main_root" "mode principal demande lien symbolique"
[ -L "$main_images/.atelier-image-request.json" ] \
  || err "mode principal : lien demande supprime pendant le refus"
rm -f "$main_images/.atelier-image-request.json"

refuse_in "$main_images" "mode principal cwd sous-dossier images"

main_link_root="$tmpdir/workspace-link"
linked_images="$tmpdir/linked-images"
mkdir -p "$main_link_root" "$linked_images"
ln -s "$linked_images" "$main_link_root/images"
wrapper_mainlink="$tmpdir/atelier-image-mainlink.sh"
make_wrapper "$wrapper_mainlink" "$fake_script" "$root" "$browsers" "$bindir" "$main_link_root"
: > "$log"
rc=0
( cd "$main_link_root" && "$wrapper_mainlink" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "mode principal images lien : code $rc (attendu 1)"
[ ! -s "$log" ] || err "mode principal images lien : node appele"
grep -q 'images interdit (lien symbolique)' "$tmpdir/err" \
  || err "mode principal images lien : message absent : $(cat "$tmpdir/err")"
[ -L "$main_link_root/images" ] || err "mode principal images lien : lien supprime"

# (d) environnement herite vide (jetons compris) et HOME fige.
write_req '{"type":"image","prompt":"un arbre"}'
: > "$log"
rc=0
( cd "$session" && env HOME=/tmp/fakehome NODE_OPTIONS=--require=/tmp/x.js \
    NODE_PATH=/tmp/modules HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 \
    ATELIER_IMAGE_TOKEN=secret-env-marker CLOUDFLARE_API_TOKEN=secret-env-marker-2 \
    "$wrapper" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 0 ] || err "environnement : code $rc : $(cat "$tmpdir/err")"
[ "$(log_field HOME)" = "/data/home" ] \
  || err "environnement : HOME inattendu : $(log_field HOME)"
for v in NODE_OPTIONS NODE_PATH HTTPS_PROXY HTTP_PROXY ATELIER_IMAGE_TOKEN CLOUDFLARE_API_TOKEN; do
  [ "$(log_field "ENV_$v")" = "" ] \
    || err "environnement : $v transmis a node : $(log_field "ENV_$v")"
done
if grep -Fq 'secret-env-marker' "$log"; then
  err "environnement : un jeton figure dans les arguments ou l'environnement de node"
fi
[ "$(log_field CWD)" = "$session_real" ] \
  || err "environnement : cwd inattendu : $(log_field CWD)"

# (e) node, script ou navigateurs absents : echec explicite, node non appele.
nonode_bin="$tmpdir/bin-nonode"
mkdir -p "$nonode_bin"
link_base "$nonode_bin"
wrapper_nonode="$tmpdir/atelier-image-nonode.sh"
make_wrapper "$wrapper_nonode" "$fake_script" "$root" "$browsers" "$nonode_bin"
write_req '{"type":"image","prompt":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nonode" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "node absent : code $rc (attendu 1)"
grep -q 'node introuvable' "$tmpdir/err" \
  || err "node absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "node absent : node a ete appele"
rm -f "$session/.atelier-image-request.json"

wrapper_noscript="$tmpdir/atelier-image-noscript.sh"
make_wrapper "$wrapper_noscript" "$tmpdir/absent.mjs" "$root" "$browsers"
write_req '{"type":"image","prompt":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_noscript" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "script absent : code $rc (attendu 1)"
grep -q 'script de generation introuvable' "$tmpdir/err" \
  || err "script absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "script absent : node a ete appele"
rm -f "$session/.atelier-image-request.json"

wrapper_nobrowser="$tmpdir/atelier-image-nobrowser.sh"
make_wrapper "$wrapper_nobrowser" "$fake_script" "$root" "$tmpdir/absent-browsers"
write_req '{"type":"image","prompt":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nobrowser" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "navigateurs absents : code $rc (attendu 1)"
grep -q 'navigateurs Playwright absents' "$tmpdir/err" \
  || err "navigateurs absents : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "navigateurs absents : node a ete appele"
rm -f "$session/.atelier-image-request.json"

# (f) parite jq <-> --validate, options et quota unitaires.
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
    if [ "$want_rc" -eq 1 ] && ! grep -q '^\[atelier-image\] erreur:' "$tmpdir/parity.err"; then
      err "parite $label : message node absent : $(cat "$tmpdir/parity.err")"
    fi
    rm -f "$session/.atelier-image-request.json"
  }
  parity_case "image valide" accept '{"type":"image","prompt":"une pomme"}'
  parity_case "image nom valide" accept '{"type":"image","prompt":"une pomme","name":"pomme"}'
  parity_case "prompt 500" accept "$(jq -nc '{type:"image",prompt:("x"*500)}')"
  parity_case "prompt vide" refuse '{"type":"image","prompt":""}'
  parity_case "prompt 501" refuse "$(jq -nc '{type:"image",prompt:("x"*501)}')"
  parity_case "prompt controle" refuse '{"type":"image","prompt":"a\u0007b"}'
  parity_case "type inconnu" refuse '{"type":"pdf","prompt":"x"}'
  parity_case "champ inconnu" refuse '{"type":"image","prompt":"x","extra":1}'
  parity_case "name invalide" refuse '{"type":"image","prompt":"x","name":"-bad"}'
  parity_case "quality best valide" accept '{"type":"image","prompt":"une pomme","quality":"best"}'
  parity_case "quality valeur invalide" refuse '{"type":"image","prompt":"x","quality":"high"}'
  parity_case "quality non texte" refuse '{"type":"image","prompt":"x","quality":true}'
  parity_case "quality vide" refuse '{"type":"image","prompt":"x","quality":""}'

  parity_main_case() {
    local label="$1" expect="$2" json="$3"
    local want=1 jq_rc node_rc parity_main="$main_images/parity-main.json"
    if [ "$expect" = "accept" ]; then
      want=0
    fi
    write_main_req "$json"
    : > "$log"
    run_in "$main_root"
    jq_rc="$rc"
    printf '%s' "$json" > "$parity_main"
    node_rc=0
    "$real_node" "$mjs_abs" --validate "$parity_main" \
      > "$tmpdir/parity.out" 2> "$tmpdir/parity.err" || node_rc=$?
    [ "$jq_rc" -eq "$want" ] \
      || err "parite principale $label : wrapper rc=$jq_rc (attendu $want) : $(cat "$tmpdir/err")"
    [ "$node_rc" -eq "$want" ] \
      || err "parite principale $label : node rc=$node_rc (attendu $want) : $(cat "$tmpdir/parity.err")"
    rm -f "$parity_main" "$main_images/.atelier-image-request.json"
  }
  parity_main_case "image valide" accept '{"type":"image","prompt":"une pomme","name":"pomme"}'
  parity_main_case "prompt vide" refuse '{"type":"image","prompt":""}'
  parity_main_case "quality best schema" accept '{"type":"image","prompt":"une pomme","quality":"best"}'
  parity_main_case "quality invalide" refuse '{"type":"image","prompt":"une pomme","quality":"high"}'

  cat > "$tmpdir/unit.mjs" <<UNIT
const m = await import('$mjs_url');
const fsMod = await import('node:fs/promises');
if (m.DAILY_ACCOUNT_LIMIT !== 8) throw new Error('limite compte');
if (m.DAILY_GLOBAL_LIMIT !== 30) throw new Error('limite globale famille');
if (m.MAIN_DAILY_ACCOUNT_LIMIT !== 20) throw new Error('limite compte principale');
if (m.MAIN_DAILY_GLOBAL_LIMIT !== 20) throw new Error('limite globale principale');
if (m.MAIN_IMAGES_DIR !== '/share/opencode/images') throw new Error('dossier images principal');
if (m.globalLimitForOutDir('/share/opencode/images') !== 20) throw new Error('mode principal 20');
if (m.globalLimitForOutDir('/data/atelier/lea') !== 30) throw new Error('mode famille 30');
if (m.accountLimitForOutDir('/share/opencode/images') !== 20) throw new Error('compte principal 20');
if (m.accountLimitForOutDir('/data/atelier/lea') !== 8) throw new Error('compte famille 8');
let rejected = false;
try {
  m.extractImageConfig({});
} catch (err) {
  rejected = /non configurée/.test(err.message) && !String(err.message).includes('secret');
}
if (!rejected) throw new Error('config vide non refusee');
let badAccount = false;
try {
  m.extractImageConfig({ atelier_image_token: 'tok', atelier_image_account_id: 'not-hex' });
} catch (err) {
  badAccount = /invalide/.test(err.message);
}
if (!badAccount) throw new Error('account_id invalide accepte');
const cfg = m.extractImageConfig({
  atelier_image_token: 'tok',
  atelier_image_account_id: '0123456789abcdef0123456789abcdef',
});
if (cfg.token !== 'tok' || cfg.accountId !== '0123456789abcdef0123456789abcdef') {
  throw new Error('config valide');
}
const date = '2026-12-21';
m.assertQuotaAvailable(null, 'lea', date);
let quota = m.incrementQuota(null, 'lea', date);
quota = m.incrementQuota(quota, 'tom', date);
if (quota.global !== 2 || quota.accounts.lea !== 1 || quota.accounts.tom !== 1) {
  throw new Error('increment');
}
let accountFull = false;
try {
  m.assertQuotaAvailable({ date, global: 9, accounts: { lea: 8 } }, 'lea', date);
} catch (err) {
  accountFull = /compte/.test(err.message);
}
if (!accountFull) throw new Error('quota compte non refuse');
let globalFull = false;
try {
  m.assertQuotaAvailable({ date, global: 30, accounts: { tom: 1 } }, 'lea', date);
} catch (err) {
  globalFull = /global/.test(err.message);
}
if (!globalFull) throw new Error('quota global non refuse');
let mainGlobalFull = false;
try {
  m.assertQuotaAvailable({ date, global: 20, accounts: { images: 1 } }, 'images', date, m.MAIN_DAILY_GLOBAL_LIMIT, m.MAIN_DAILY_ACCOUNT_LIMIT);
} catch (err) {
  mainGlobalFull = /global/.test(err.message) && err.message.includes('20');
}
if (!mainGlobalFull) throw new Error('quota global principal 20 non refuse');
m.assertQuotaAvailable({ date, global: 19, accounts: { images: 19 } }, 'images', date, m.MAIN_DAILY_GLOBAL_LIMIT, m.MAIN_DAILY_ACCOUNT_LIMIT);
let mainAccountFull = false;
try {
  m.assertQuotaAvailable({ date, global: 5, accounts: { images: 20 } }, 'images', date, m.MAIN_DAILY_GLOBAL_LIMIT, m.MAIN_DAILY_ACCOUNT_LIMIT);
} catch (err) {
  mainAccountFull = /compte/.test(err.message) && err.message.includes('20');
}
if (!mainAccountFull) throw new Error('quota compte principal 20 non refuse');
m.assertQuotaAvailable({ date: '2026-12-20', global: 30, accounts: { lea: 8 } }, 'lea', date);
const quotaDir = '$tmpdir/quota-test/portal';
const quotaFile = quotaDir + '/image-quota.json';
await m.writeQuota({ date, global: 1, accounts: { images: 1 } }, quotaFile);
const dirSt = await fsMod.stat(quotaDir);
if ((dirSt.mode & 0o777) !== 0o700) throw new Error('mode dossier quota: ' + (dirSt.mode & 0o777).toString(8));
const fileSt = await fsMod.stat(quotaFile);
if ((fileSt.mode & 0o777) !== 0o600) throw new Error('mode fichier quota: ' + (fileSt.mode & 0o777).toString(8));
const quotaRead = JSON.parse(await fsMod.readFile(quotaFile, 'utf8'));
if (quotaRead.global !== 1 || quotaRead.accounts.images !== 1) throw new Error('contenu quota');
// --- Muse : constantes, schema quality, quotas 10/40, routage, cle, PNG ---
if (m.MUSE_DAILY_ACCOUNT_LIMIT !== 10) throw new Error('limite Muse compte');
if (m.MUSE_DAILY_GLOBAL_LIMIT !== 40) throw new Error('limite Muse globale');
if (m.MUSE_HOST !== 'opencode.ai') throw new Error('hote Muse');
if (m.MUSE_PATH !== '/inference/openai/v1/images/generations') throw new Error('chemin Muse');
if (m.MUSE_MODEL !== 'muse-image-2.0') throw new Error('modele Muse');
if (m.OPENCODE_BIN !== '/data/bin/opencode') throw new Error('binaire opencode');
m.validateImageRequest({ type: 'image', prompt: 'chat', quality: 'best' });
let badQ = 0;
for (const q of ['high', 42, true, null, '']) {
  try {
    m.validateImageRequest({ type: 'image', prompt: 'chat', quality: q });
  } catch (err) {
    if (/quality/.test(err.message)) badQ += 1;
  }
}
if (badQ !== 5) throw new Error('quality invalide acceptee');
m.assertMuseQuotaAvailable(null, 'lea', date);
let mq = m.incrementMuseQuota(null, 'lea', date);
mq = m.incrementMuseQuota(mq, 'lea', date);
if (mq.museGlobal !== 2 || mq.museAccounts.lea !== 2) throw new Error('increment Muse');
m.assertMuseQuotaAvailable({ date, museGlobal: 39, museAccounts: { lea: 9 } }, 'lea', date);
let museAccountFull = false;
try {
  m.assertMuseQuotaAvailable({ date, museGlobal: 1, museAccounts: { lea: 10 } }, 'lea', date);
} catch (err) {
  museAccountFull = /haute qualité/.test(err.message) && err.message.includes('10');
}
if (!museAccountFull) throw new Error('quota Muse compte 10 non refuse');
let museGlobalFull = false;
try {
  m.assertMuseQuotaAvailable({ date, museGlobal: 40, museAccounts: { lea: 1 } }, 'lea', date);
} catch (err) {
  museGlobalFull = /haute qualité/.test(err.message) && err.message.includes('40');
}
if (!museGlobalFull) throw new Error('quota Muse global 40 non refuse');
const legacy = { date, global: 2, accounts: { lea: 1 } };
const legacyNorm = m.normalizeQuota(legacy, date);
if (legacyNorm.museGlobal !== 0 || Object.keys(legacyNorm.museAccounts).length !== 0) throw new Error('normalize legacy Muse');
const legacyMuse = m.incrementMuseQuota(legacy, 'lea', date);
if (legacyMuse.global !== 2 || legacyMuse.accounts.lea !== 1 || legacyMuse.museGlobal !== 1 || legacyMuse.museAccounts.lea !== 1) throw new Error('retrocompat increment Muse');
const workersAfterMuse = m.incrementQuota(legacyMuse, 'lea', date);
if (workersAfterMuse.global !== 3 || workersAfterMuse.accounts.lea !== 2 || workersAfterMuse.museGlobal !== 1 || workersAfterMuse.museAccounts.lea !== 1) throw new Error('Muse ecrase par increment Workers');
const reset = m.normalizeQuota({ date: '2026-12-20', museGlobal: 40, museAccounts: { lea: 10 } }, date);
if (reset.museGlobal !== 0 || reset.museAccounts.lea !== undefined) throw new Error('reset Muse a la date');
const legacyFile = quotaDir + '/legacy-quota.json';
await m.writeQuota(legacy, legacyFile);
const legacyStat = await fsMod.stat(legacyFile);
if ((legacyStat.mode & 0o777) !== 0o600) throw new Error('mode fichier quota legacy');
const legacyRead = await m.readQuota(legacyFile);
if (m.normalizeQuota(legacyRead, date).museGlobal !== 0) throw new Error('lecture quota legacy sans Muse');
const famDir = '/tmp/famille-test/lea';
const mainDir = m.MAIN_IMAGES_DIR;
const day = '2026-12-21';
if (m.planRoute({ request: { type: 'image', prompt: 'x', quality: 'best' }, outDir: famDir, account: 'lea', quota: null, date: day }) !== 'muse') throw new Error('best famille doit aller a Muse');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: famDir, account: 'lea', quota: { date: day, global: 30, accounts: { lea: 0 } }, date: day }) !== 'muse') throw new Error('quota global Workers atteint doit aller a Muse');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: famDir, account: 'lea', quota: { date: day, global: 1, accounts: { lea: 8 } }, date: day }) !== 'muse') throw new Error('quota compte Workers atteint doit aller a Muse');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: famDir, account: 'lea', quota: { date: day, global: 1, accounts: { lea: 0 } }, date: day }) !== 'workers') throw new Error('quota libre doit rester Workers');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: mainDir, account: 'images', quota: null, date: day }) !== 'workers') throw new Error('mode principal quota libre doit rester Workers');
if (m.planRoute({ request: { type: 'image', prompt: 'x', quality: 'best' }, outDir: mainDir, account: 'images', quota: null, date: day }) !== 'muse') throw new Error('mode principal quality best doit aller a Muse');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: mainDir, account: 'images', quota: { date: day, global: 20, accounts: { images: 0 } }, date: day }) !== 'muse') throw new Error('mode principal quota global Workers 20 atteint doit aller a Muse');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: mainDir, account: 'images', quota: { date: day, global: 1, accounts: { images: 20 } }, date: day }) !== 'muse') throw new Error('mode principal quota compte Workers 20 atteint doit aller a Muse');
if (m.planRoute({ request: { type: 'image', prompt: 'x' }, outDir: mainDir, account: 'images', quota: { date: day, global: 19, accounts: { images: 19 } }, date: day }) !== 'workers') throw new Error('mode principal sous le quota doit rester Workers');
// Muse : aucun plafond en mode principal, 10/40 en famille.
if (m.museGlobalLimitForOutDir(mainDir) !== Infinity || m.museAccountLimitForOutDir(mainDir) !== Infinity) throw new Error('mode principal doit avoir des plafonds Muse infinis');
if (m.museGlobalLimitForOutDir(famDir) !== 40 || m.museAccountLimitForOutDir(famDir) !== 10) throw new Error('plafonds Muse famille 40/10');
m.assertMuseQuotaAvailable({ date: day, museGlobal: 1000, museAccounts: { images: 1000 } }, 'images', day, m.museGlobalLimitForOutDir(mainDir), m.museAccountLimitForOutDir(mainDir));
const overCapMain = m.incrementMuseQuota({ date: day, museGlobal: 1000, museAccounts: { images: 1000 } }, 'images', day);
if (overCapMain.museGlobal !== 1001 || overCapMain.museAccounts.images !== 1001) throw new Error('compteurs Muse informationnels en mode principal');
let mainMuseStillCapped = false;
try {
  m.assertMuseQuotaAvailable({ date: day, museGlobal: 40, museAccounts: { lea: 1 } }, 'lea', day, m.museGlobalLimitForOutDir(famDir), m.museAccountLimitForOutDir(famDir));
} catch (err) {
  mainMuseStillCapped = /haute qualité/.test(err.message) && err.message.includes('40');
}
if (!mainMuseStillCapped) throw new Error('plafond Muse famille 40 perdu');
const q429 = new m.AtelierImageError('quota fournisseur atteint (HTTP 429)');
q429.providerStatus = 429;
if (!m.shouldFallbackToMuse(q429)) throw new Error('HTTP 429 doit declencher Muse');
const q400 = new m.AtelierImageError('reponse fournisseur HTTP 400');
if (m.shouldFallbackToMuse(q400)) throw new Error('HTTP 400 ne doit pas declencher Muse');
if (m.shouldFallbackToMuse(new Error('reseau'))) throw new Error('erreur reseau ne doit pas declencher Muse');
const fakeKey = 'sk-test-fake_key.123';
const museReq = m.buildMuseRequest(fakeKey, 'un chat sur un mur');
if (museReq.hostname !== 'opencode.ai' || museReq.port !== 443 || museReq.path !== '/inference/openai/v1/images/generations' || museReq.method !== 'POST') throw new Error('requete Muse URL');
if (museReq.headers.Authorization !== 'Bearer ' + fakeKey) throw new Error('en-tete Authorization Muse');
if (museReq.headers['Content-Type'] !== 'application/json') throw new Error('content-type Muse');
const museBody = JSON.parse(museReq.body.toString('utf8'));
if (museBody.model !== 'muse-image-2.0' || museBody.prompt !== 'un chat sur un mur' || museBody.size !== '1024x1024' || museBody.output_format !== 'png') throw new Error('corps Muse');
function makePng(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
const pngBuf = makePng(1024, 1024);
const decodedPng = m.decodePngBase64(pngBuf.toString('base64'));
if (!decodedPng.equals(pngBuf)) throw new Error('decodage PNG Muse');
let badSig = false;
try {
  const b = makePng(1024, 1024);
  b[1] = 0;
  m.decodePngBase64(b.toString('base64'));
} catch (err) {
  badSig = /PNG/.test(err.message);
}
if (!badSig) throw new Error('signature PNG invalide acceptee');
let tooBig = false;
try {
  m.decodePngBase64(makePng(4097, 1024).toString('base64'));
} catch (err) {
  tooBig = /trop grande/.test(err.message);
}
if (!tooBig) throw new Error('PNG > 4096 accepte');
if (m.extractMuseImageBase64({ data: [{ b64_json: pngBuf.toString('base64') }] }) !== pngBuf.toString('base64')) throw new Error('extraction b64 Muse');
let noImg = false;
try {
  m.extractMuseImageBase64({ data: [] });
} catch (err) {
  noImg = /sans image/.test(err.message);
}
if (!noImg) throw new Error('reponse Muse sans image acceptee');
const secretMarker = 'sk-test-secret-marker_42';
const authJson = JSON.stringify([
  { active: false, integrationID: 'opencode', value: { type: 'key', key: 'sk-old' } },
  { active: true, integrationID: 'opencode-go', value: { type: 'key', key: secretMarker } },
]);
if (m.extractActiveOpencodeKey(authJson) !== secretMarker) throw new Error('cle active opencode-go');
if (m.extractActiveOpencodeKey(JSON.stringify([{ active: true, integrationID: 'opencode', value: { type: 'key', key: secretMarker } }])) !== secretMarker) throw new Error('cle active opencode');
if (m.extractActiveOpencodeKey(JSON.stringify([{ active: true, integrationID: 'other', value: { type: 'key', key: secretMarker } }])) !== null) throw new Error('integration autre acceptee');
if (m.extractActiveOpencodeKey(JSON.stringify([{ active: true, integrationID: 'opencode', value: { type: 'oauth', key: secretMarker } }])) !== null) throw new Error('type non key accepte');
if (m.extractActiveOpencodeKey('not-json') !== null) throw new Error('JSON invalide accepte');
if (m.extractActiveOpencodeKey('[]') !== null) throw new Error('aucune cle doit renvoyer null');
let badKey = false;
try {
  m.extractActiveOpencodeKey(JSON.stringify([{ active: true, integrationID: 'opencode', value: { type: 'key', key: 'bad key!' } }]));
} catch (err) {
  badKey = /invalide/.test(err.message) && !err.message.includes('bad key');
}
if (!badKey) throw new Error('cle invalide non refusee');
let spawnSeen = null;
const fakeSpawn = (bin, args, opts) => {
  spawnSeen = { bin, args, opts };
  return { status: 0, stdout: authJson };
};
if (m.readOpencodeKey(fakeSpawn) !== secretMarker) throw new Error('lecture cle via spawn');
if (spawnSeen.bin !== '/data/bin/opencode') throw new Error('binaire opencode');
if (JSON.stringify(spawnSeen.args) !== JSON.stringify(['auth', 'export'])) throw new Error('arguments auth export');
const envKeys = Object.keys(spawnSeen.opts.env).sort().join(',');
if (envKeys !== 'HOME,PATH') throw new Error('env spawn minimal: ' + envKeys);
if (!(spawnSeen.opts.timeout > 0 && spawnSeen.opts.timeout <= 30000)) throw new Error('timeout spawn non borne');
if (!(spawnSeen.opts.maxBuffer > 0 && spawnSeen.opts.maxBuffer <= 4 * 1024 * 1024)) throw new Error('maxBuffer spawn non borne');
if (JSON.stringify(spawnSeen).includes(secretMarker)) throw new Error('secret dans argv/env');
if (m.readOpencodeKey(() => ({ error: new Error('ENOENT') })) !== null) throw new Error('opencode absent doit renvoyer null');
if (m.readOpencodeKey(() => ({ status: 1, stdout: authJson })) !== null) throw new Error('echec auth export doit renvoyer null');
let noKey = false;
try {
  m.requireMuseKey(() => ({ error: new Error('ENOENT') }));
} catch (err) {
  noKey = /clé API OpenCode introuvable/.test(err.message) && !err.message.includes(secretMarker);
}
if (!noKey) throw new Error('cle absente doit echouer ferme');
if (m.requireMuseKey(fakeSpawn) !== secretMarker) throw new Error('requireMuseKey cle');
console.log('unite-ok');
UNIT
  unit_out="$("$real_node" "$tmpdir/unit.mjs" 2>&1)" \
    || err "unite options/quota : $unit_out"
  [ "$unit_out" = "unite-ok" ] || err "unite options/quota inattendu : $unit_out"
else
  echo "node absent : node --check, parite et controles unitaires non verifies (test continue)"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "atelier-image: arguments, cwd confine (famille et images principal), schema jq, demande, environnement, options/quota, dossier /data/portal et node/script/navigateurs absents verifies"
