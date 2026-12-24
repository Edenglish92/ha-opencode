#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/atelier-web.sh (profil famille,
# etape 3) : aucun acces reseau ni Node reel n'est utilise pour le wrapper.
# Une copie du wrapper est adaptee (racine /data/atelier, script, PATH de
# test) avec un faux `node` qui journalise son cwd, ses arguments et son
# environnement, et imprime un marqueur. Seuls `node --check` et la parite
# `--validate` de atelier-web.mjs utilisent Node quand il est present sur l'hote.
#
# Cas couverts :
#   (a) argument refuse (le wrapper n'en accepte aucun), cwd hors de la racine,
#       cwd a la racine, sous-dossier, nom de compte invalide ;
#   (b) demande absente, lien symbolique, trop grosse, JSON invalide, type
#       inconnu, champ inconnu, query vide/trop longue/controles, URL refusee
#       (http, IP litterale IPv4/IPv6/decimale, identifiants, port non 443,
#       trop longue, caracteres interdits, hote invalide) : refuses sans
#       appeler node, demande laissee en place ;
#   (c) cas valides search et fetch (dont port 443 explicite, query 200) :
#       arguments fixes transmis, demande supprimee (deplacee puis nettoyee),
#       stdout relaye ;
#   (d) environnement herite vide, HOME=/data/home, cwd canonique ;
#   (e) node ou script absent : echec explicite, node non appele ; syntaxe de
#       atelier-web.mjs verifiee avec node --check si dispo.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

src="opencode_vscode/atelier-web.sh"
mjs="opencode_vscode/atelier-web.mjs"
[ -f "$src" ] || { echo "wrapper introuvable : $src" >&2; exit 1; }
[ -f "$mjs" ] || { echo "script web introuvable : $mjs" >&2; exit 1; }
mjs_url="file://$PWD/$mjs"

real_node=""
if command -v node >/dev/null 2>&1; then
  real_node="$(command -v node)"
  "$real_node" --check "$mjs" || { echo "atelier-web.mjs: syntaxe invalide (node --check)" >&2; exit 1; }
fi

tmpdir="$(mktemp -d /tmp/atelier-web-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
root="$tmpdir/atelier"
session="$root/Alice"
browsers="$tmpdir/browsers"
mkdir -p "$bindir" "$root" "$session" "$session/sub" "$root/bad.dir" "$tmpdir/outside" "$browsers"
log="$tmpdir/node.log"
: > "$log"

# Le wrapper tourne avec un PATH reduit au seul dossier de test : aucune
# commande reelle de l'hote n'est visible hors des liens explicites ci-dessous.
link_base() {
  local dir="$1" tool tool_path
  for tool in realpath tr mkdir cat jq stat mktemp mv rm chmod timeout; do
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
  for v in NODE_OPTIONS NODE_PATH HTTPS_PROXY HTTP_PROXY; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  printf 'JSON_PRESENT=%s\n' "$( [ -f "${2-}" ] && printf yes || printf no )"
  printf 'BROWSERS=%s\n' "${PLAYWRIGHT_BROWSERS_PATH-}"
  for a in "$@"; do printf 'ARG=%s\n' "$a"; done
} > "__LOG__"
type_arg="${3-}"
printf 'fake-web-%s\n' "$type_arg"
FAKE
sed -i "s|__LOG__|$log|" "$bindir/node"
chmod +x "$bindir/node"

fake_script="$tmpdir/atelier-web.mjs"
printf '%s\n' '// faux script web' > "$fake_script"
wrapper="$tmpdir/atelier-web.sh"

make_wrapper() {
  local out="$1" script_path="$2" root_dir="$3" path_bin="${4:-$bindir}" browsers_dir="${5:-$browsers}"
  sed \
    -e "s|^PATH=.*|PATH=$path_bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^ATELIER_ROOT=.*|ATELIER_ROOT=$root_dir|" \
    -e "s|PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright|PLAYWRIGHT_BROWSERS_PATH=$browsers_dir|g" \
    "$src" > "$out"
  chmod +x "$out"
}
make_wrapper "$wrapper" "$fake_script" "$root"
session_real="$(realpath -e "$session")"

grep -Fqx "PATH=$bindir" "$wrapper" \
  || { echo "erreur: PATH de test non reduit au bindir" >&2; exit 1; }

fail=0
err() {
  echo "erreur: $*" >&2
  fail=1
}

# Bornes elargies (ADR-0077) verifiees sur le script Node reel.
for needle in \
  'const MAX_BODY_BYTES = 1024 * 1024;' \
  'const MAX_RAW_BYTES = 2 * MAX_BODY_BYTES;' \
  'const MAX_FETCH_OUTPUT_CHARS = 20000;' \
  'const MAX_SEARCH_OUTPUT_CHARS = 12000;' \
  'const MAX_RESULTS = 12;' \
  'const MAX_REDIRECTS = 5;' \
  'const DEADLINE_MS = 15000;' \
  "'application/xhtml+xml'" \
  '[reponse tronquee a 1 Mio]' \
  'const IMAGE_DEADLINE_MS = 30000;' \
  'const MAX_IMAGE_COUNT = 4;' \
  'const DEFAULT_IMAGE_COUNT = 3;' \
  'const MAX_IMAGE_CANDIDATES = 12;' \
  'const MAX_OPENVERSE_CANDIDATES = 12;' \
  'const MAX_IMAGE_BODY_BYTES = 2 * 1024 * 1024;' \
  'const MAX_IMAGE_SIDE = 2048;' \
  'const SHUTDOWN_CLOSE_MS = 5000;' \
  "const IMAGE_ROUTE_URL = 'https://atelier-web.invalid/image';" \
  'await closeQuietly(' \
  'route.fulfill({' \
  'contentType: mime,' \
  'body: imageBuffer,' \
  "const COMMONS_HOST = 'commons.wikimedia.org';" \
  "const UPLOAD_HOST = 'upload.wikimedia.org';" \
  "const OPENVERSE_HOST = 'api.openverse.org';" \
  "const OPENVERSE_API_URL = 'https://api.openverse.org/v1/images/';" \
  "const OPENVERSE_IMAGE_ACCEPT = 'image/jpeg, image/png, image/webp';" \
  'const OPENVERSE_ID_RE =' \
  'export function openverseThumbnailGuard(' \
  'enforceUrlGuard(url, options);' \
  'urlGuard,' \
  "const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];" \
  "'mature', 'false'" \
  'supplementFromOpenverse(' \
  'export function openverseNeeded(' \
  "[atelier-web] Openverse ignore: " \
  "'image-web'" \
  'IMAGES: '; do
  grep -Fq -- "$needle" "$mjs" || err "bornes web ADR-0077 : '$needle' absent de $mjs"
done
if grep -Fq "data:\${mime};base64" "$mjs" || grep -Fq "imageBuffer.toString('base64')" "$mjs"; then
  err "image web : data URL base64 encore presente (doit passer par context.route/fulfill)"
fi
if [ "$(grep -Fc 'enforceUrlGuard(url, options);' "$mjs")" -ne 2 ]; then
  err "garde d'URL : enforceUrlGuard doit couvrir l'URL initiale et chaque redirection (2 appels attendus)"
fi
for old in \
  'const MAX_RESULTS = 8;' \
  'const MAX_REDIRECTS = 3;' \
  'const DEADLINE_MS = 12000;' \
  'const MAX_FETCH_OUTPUT_CHARS = 12000;' \
  'const MAX_SEARCH_OUTPUT_CHARS = 8000;' \
  'const MAX_BODY_BYTES = 512 * 1024;' \
  'const MAX_IMAGE_COUNT = 2;' \
  '512 Kio'; do
  if grep -Fq -- "$old" "$mjs"; then
    err "bornes web ADR-0077 : ancienne valeur '$old' encore presente"
  fi
done

run_in() {
  local dir="$1"
  shift
  rc=0
  ( cd "$dir" && "$wrapper" "$@" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}

write_req() {
  printf '%s' "$1" > "$session/.atelier-web-request.json"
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
  grep -q '^\[atelier-web\] erreur:' "$tmpdir/err" \
    || err "$label : message d'erreur absent : $(cat "$tmpdir/err")"
}

refuse_request() {
  local label="$1" json="$2"
  write_req "$json"
  refuse_in "$session" "$label"
}

valid_case() {
  local label="$1" want_type="$2" json="$3"
  write_req "$json"
  : > "$log"
  run_in "$session"
  [ "$rc" -eq 0 ] || err "$label : code $rc : $(cat "$tmpdir/err")"
  [ -s "$log" ] || err "$label : node n'a pas ete appele"
  [ ! -e "$session/.atelier-web-request.json" ] || err "$label : demande non supprimee"
  if compgen -G "$session/.atelier-web-request.*.json" >/dev/null; then
    err "$label : fichier temporaire de demande restant"
  fi
  local count json_arg
  count="$(grep -c '^ARG=' "$log" || true)"
  [ "$count" -eq 3 ] || err "$label : $count arguments transmis (attendu 3)"
  [ "$(log_arg 1)" = "$fake_script" ] \
    || err "$label : script transmis inattendu : $(log_arg 1)"
  json_arg="$(log_arg 2)"
  case "$json_arg" in
    "$session_real"/.atelier-web-request.*.json) ;;
    *) err "$label : chemin JSON valide inattendu : $json_arg" ;;
  esac
  [ "$(log_arg 3)" = "$want_type" ] \
    || err "$label : type transmis inattendu : $(log_arg 3)"
  [ "$(log_field JSON_PRESENT)" = "yes" ] \
    || err "$label : JSON valide absent pendant l'appel a node"
  [ "$(log_field CWD)" = "$session_real" ] \
    || err "$label : cwd inattendu : $(log_field CWD)"
  [ "$(cat "$tmpdir/out")" = "fake-web-$want_type" ] \
    || err "$label : stdout inattendu : $(cat "$tmpdir/out")"
  if [ "$want_type" = "image" ]; then
    [ "$(log_field BROWSERS)" = "$browsers" ] \
      || err "$label : PLAYWRIGHT_BROWSERS_PATH inattendu : $(log_field BROWSERS)"
  fi
}

# (a) argument refuse et cwd confine.
refuse_in "$session" "argument refuse" foo
refuse_in "$session" "option refusee" --help
refuse_in "$tmpdir/outside" "cwd hors racine"
refuse_in "$root" "cwd a la racine"
refuse_in "$session/sub" "cwd sous-dossier"
refuse_in "$root/bad.dir" "cwd nom de compte invalide"

# (b) demandes refusees sans appeler node (et laissees en place).
rm -f "$session/.atelier-web-request.json"
refuse_in "$session" "demande absente"

printf '%s' '{"type":"fetch","url":"https://example.com/"}' > "$tmpdir/valid-target.json"
ln -s "$tmpdir/valid-target.json" "$session/.atelier-web-request.json"
refuse_in "$session" "demande lien symbolique"
[ -L "$session/.atelier-web-request.json" ] || err "lien symbolique supprime pendant le refus"
rm -f "$session/.atelier-web-request.json"

{
  printf '{"type":"search","query":"'
  head -c 65537 /dev/zero | tr '\0' 'a'
  printf '"}'
} > "$session/.atelier-web-request.json"
refuse_in "$session" "demande trop grosse"
[ -f "$session/.atelier-web-request.json" ] || err "demande trop grosse consommee"
rm -f "$session/.atelier-web-request.json"

refuse_request "JSON invalide" '{oops'
refuse_request "type inconnu" '{"type":"pdf"}'
refuse_request "type absent" '{}'
refuse_request "champ inconnu (search)" '{"type":"search","query":"chat","extra":1}'
refuse_request "champ inconnu (fetch)" '{"type":"fetch","url":"https://example.com/","extra":1}'
refuse_request "search query absente" '{"type":"search"}'
refuse_request "search query non texte" '{"type":"search","query":42}'
refuse_request "search query vide" '{"type":"search","query":""}'
jq -nc '{type:"search",query:("x"*201)}' > "$session/.atelier-web-request.json"
refuse_in "$session" "search query 201 caracteres"
printf '%s' '{"type":"search","query":"a\u0007b"}' > "$session/.atelier-web-request.json"
refuse_in "$session" "search query caractere de controle (BEL)"
printf '%s' '{"type":"search","query":"a\nb"}' > "$session/.atelier-web-request.json"
refuse_in "$session" "search query retour a la ligne"
refuse_request "fetch url absente" '{"type":"fetch"}'
refuse_request "fetch url non texte" '{"type":"fetch","url":42}'
refuse_request "fetch http refuse" '{"type":"fetch","url":"http://example.com/"}'
refuse_request "fetch ftp refuse" '{"type":"fetch","url":"ftp://example.com/"}'
refuse_request "fetch IP IPv4 refusee" '{"type":"fetch","url":"https://127.0.0.1/"}'
refuse_request "fetch IP IPv4 publique litterale refusee" '{"type":"fetch","url":"https://93.184.216.34/"}'
refuse_request "fetch IP IPv6 refusee" '{"type":"fetch","url":"https://[::1]/"}'
refuse_request "fetch IP decimale refusee" '{"type":"fetch","url":"https://2130706433/"}'
refuse_request "fetch identifiants refuses" '{"type":"fetch","url":"https://user:pass@example.com/"}'
refuse_request "fetch port 8443 refuse" '{"type":"fetch","url":"https://example.com:8443/"}'
refuse_request "fetch port 80 refuse" '{"type":"fetch","url":"https://example.com:80/"}'
refuse_request "fetch hote vide" '{"type":"fetch","url":"https:///"}'
refuse_request "fetch hote invalide" '{"type":"fetch","url":"https://ex..com/"}'
refuse_request "fetch espace dans url" '{"type":"fetch","url":"https://example.com/a b"}'
printf '%s' '{"type":"fetch","url":"https://example.com/a\u0001b"}' > "$session/.atelier-web-request.json"
refuse_in "$session" "fetch controle dans url"
refuse_request "image query absente" '{"type":"image"}'
refuse_request "image query non texte" '{"type":"image","query":42}'
refuse_request "image query vide" '{"type":"image","query":""}'
jq -nc '{type:"image",query:("x"*201)}' > "$session/.atelier-web-request.json"
refuse_in "$session" "image query 201 caracteres"
printf '%s' '{"type":"image","query":"a\u0007b"}' > "$session/.atelier-web-request.json"
refuse_in "$session" "image query caractere de controle (BEL)"
printf '%s' '{"type":"image","query":"a\nb"}' > "$session/.atelier-web-request.json"
refuse_in "$session" "image query retour a la ligne"
refuse_request "image champ url refuse" '{"type":"image","query":"chat","url":"https://upload.wikimedia.org/x.png"}'
refuse_request "image champ inconnu" '{"type":"image","query":"chat","extra":1}'
refuse_request "image max zero" '{"type":"image","query":"chat","max":0}'
refuse_request "image max 5" '{"type":"image","query":"chat","max":5}'
refuse_request "image max non entier" '{"type":"image","query":"chat","max":1.5}'
refuse_request "image max texte" '{"type":"image","query":"chat","max":"2"}'
jq -nc --arg u "https://example.com/$(printf 'a%.0s' {1..2050})" '{type:"fetch",url:$u}' \
  > "$session/.atelier-web-request.json"
refuse_in "$session" "fetch url trop longue"
rm -f "$session/.atelier-web-request.json"

# (c) cas valides search et fetch.
valid_case "search valide" search '{"type":"search","query":"abeilles miel"}'
valid_case "search query 200" search \
  "$(jq -nc '{type:"search",query:("x"*200)}')"
valid_case "fetch valide" fetch '{"type":"fetch","url":"https://example.com/"}'
valid_case "fetch port 443 explicite" fetch \
  '{"type":"fetch","url":"https://example.com:443/page?q=1"}'
valid_case "image valide (max par defaut 3)" image \
  '{"type":"image","query":"chat sur la neige"}'
valid_case "image avec max 1" image \
  '{"type":"image","query":"chat","max":1}'
valid_case "image avec max 3" image \
  '{"type":"image","query":"chat","max":3}'
valid_case "image avec max 4" image \
  '{"type":"image","query":"chat","max":4}'
valid_case "image query 200 max 2" image \
  "$(jq -nc '{type:"image",query:("x"*200),max:2}')"

# (d) environnement herite vide et HOME fige.
write_req '{"type":"fetch","url":"https://example.com/"}'
: > "$log"
rc=0
( cd "$session" && env HOME=/tmp/fakehome NODE_OPTIONS=--require=/tmp/x.js \
    NODE_PATH=/tmp/modules HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 \
    "$wrapper" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 0 ] || err "environnement : code $rc : $(cat "$tmpdir/err")"
[ "$(log_field HOME)" = "/data/home" ] \
  || err "environnement : HOME inattendu : $(log_field HOME)"
for v in NODE_OPTIONS NODE_PATH HTTPS_PROXY HTTP_PROXY; do
  [ "$(log_field "ENV_$v")" = "" ] \
    || err "environnement : $v transmis a node : $(log_field "ENV_$v")"
done
[ "$(log_field CWD)" = "$session_real" ] \
  || err "environnement : cwd inattendu : $(log_field CWD)"

# (e2) navigateurs absents : image echoue explicitement, node non appele.
wrapper_nobrowsers="$tmpdir/atelier-web-nobrowsers.sh"
make_wrapper "$wrapper_nobrowsers" "$fake_script" "$root" "$bindir" "$tmpdir/no-browsers"
write_req '{"type":"image","query":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nobrowsers" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "navigateurs absents : code $rc (attendu 1)"
grep -q 'navigateurs Playwright absents' "$tmpdir/err" \
  || err "navigateurs absents : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "navigateurs absents : node a ete appele"
rm -f "$session/.atelier-web-request.json"

# (e2b) timeout absent : image echoue explicitement, node non appele.
notimeout_bin="$tmpdir/bin-notimeout"
mkdir -p "$notimeout_bin"
link_base "$notimeout_bin"
cp "$bindir/node" "$notimeout_bin/node"
chmod +x "$notimeout_bin/node"
rm -f "$notimeout_bin/timeout"
wrapper_notimeout="$tmpdir/atelier-web-notimeout.sh"
make_wrapper "$wrapper_notimeout" "$fake_script" "$root" "$notimeout_bin"
write_req '{"type":"image","query":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_notimeout" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "timeout absent : code $rc (attendu 1)"
grep -q 'timeout introuvable' "$tmpdir/err" \
  || err "timeout absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "timeout absent : node a ete appele"
rm -f "$session/.atelier-web-request.json"

# (e2c) codes 124 et 137 de timeout : message clair, code non nul, pas de fuite.
timeout_bin="$tmpdir/bin-timeout"
mkdir -p "$timeout_bin"
link_base "$timeout_bin"
cp "$bindir/node" "$timeout_bin/node"
chmod +x "$timeout_bin/node"
rm -f "$timeout_bin/timeout"
wrapper_timeout="$tmpdir/atelier-web-timeout.sh"
make_wrapper "$wrapper_timeout" "$fake_script" "$root" "$timeout_bin"
for code in 124 137; do
  printf '#!/bin/bash\nexit %s\n' "$code" > "$timeout_bin/timeout"
  chmod +x "$timeout_bin/timeout"
  write_req '{"type":"image","query":"chat"}'
  : > "$log"
  rc=0
  ( cd "$session" && "$wrapper_timeout" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
  [ "$rc" -eq 1 ] || err "timeout $code : code $rc (attendu 1)"
  grep -q "delai externe depasse, code $code" "$tmpdir/err" \
    || err "timeout $code : message absent : $(cat "$tmpdir/err")"
  [ ! -s "$tmpdir/out" ] || err "timeout $code : stdout non vide"
  [ ! -s "$log" ] || err "timeout $code : node a ete appele"
  [ ! -e "$session/.atelier-web-request.json" ] \
    || err "timeout $code : demande non consommee"
  if compgen -G "$session/.atelier-web-request.*.json" >/dev/null; then
    err "timeout $code : temporaire de demande restant"
  fi
done

# (e) node ou script absents : echec explicite, node non appele.
nonode_bin="$tmpdir/bin-nonode"
mkdir -p "$nonode_bin"
link_base "$nonode_bin"
wrapper_nonode="$tmpdir/atelier-web-nonode.sh"
make_wrapper "$wrapper_nonode" "$fake_script" "$root" "$nonode_bin"
write_req '{"type":"search","query":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nonode" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "node absent : code $rc (attendu 1)"
grep -q 'node introuvable' "$tmpdir/err" \
  || err "node absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "node absent : node a ete appele"
rm -f "$session/.atelier-web-request.json"

wrapper_noscript="$tmpdir/atelier-web-noscript.sh"
make_wrapper "$wrapper_noscript" "$tmpdir/absent.mjs" "$root"
write_req '{"type":"search","query":"chat"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_noscript" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "script absent : code $rc (attendu 1)"
grep -q 'script web introuvable' "$tmpdir/err" \
  || err "script absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "script absent : node a ete appele"
rm -f "$session/.atelier-web-request.json"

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
    "$real_node" "$mjs" --validate "$parity_file" \
      > "$tmpdir/parity.out" 2> "$tmpdir/parity.err" || node_rc=$?
    [ "$jq_rc" -eq "$want_rc" ] \
      || err "parite $label : jq rc=$jq_rc (attendu $want_rc) : $(cat "$tmpdir/err")"
    [ "$node_rc" -eq "$want_rc" ] \
      || err "parite $label : node rc=$node_rc (attendu $want_rc) : $(cat "$tmpdir/parity.err")"
    if [ "$want_rc" -eq 1 ] && ! grep -q '^\[atelier-web\] erreur:' "$tmpdir/parity.err"; then
      err "parite $label : message node absent : $(cat "$tmpdir/parity.err")"
    fi
    rm -f "$session/.atelier-web-request.json"
  }
  parity_case "image valide (defaut 3)" accept '{"type":"image","query":"une pomme"}'
  parity_case "image max 1" accept '{"type":"image","query":"une pomme","max":1}'
  parity_case "image max 2" accept '{"type":"image","query":"une pomme","max":2}'
  parity_case "image max 3" accept '{"type":"image","query":"une pomme","max":3}'
  parity_case "image max 4" accept '{"type":"image","query":"une pomme","max":4}'
  parity_case "image query 200" accept "$(jq -nc '{type:"image",query:("x"*200)}')"
  parity_case "image query vide" refuse '{"type":"image","query":""}'
  parity_case "image query 201" refuse "$(jq -nc '{type:"image",query:("x"*201)}')"
  parity_case "image query controle" refuse '{"type":"image","query":"a\u0007b"}'
  parity_case "image max zero" refuse '{"type":"image","query":"x","max":0}'
  parity_case "image max 5" refuse '{"type":"image","query":"x","max":5}'
  parity_case "image max 1.5" refuse '{"type":"image","query":"x","max":1.5}'
  parity_case "image max texte" refuse '{"type":"image","query":"x","max":"2"}'
  parity_case "image champ url" refuse '{"type":"image","query":"x","url":"https://upload.wikimedia.org/x.png"}'
  parity_case "image champ inconnu" refuse '{"type":"image","query":"x","extra":1}'
  cat > "$tmpdir/unit-write.mjs" <<UNIT
import fs from 'node:fs/promises';
import path from 'node:path';
const m = await import('${mjs_url}');
const dir = process.argv[2];
const first = await m.writePngExclusive(dir, 'image-web', Buffer.from('premier'));
if (path.basename(first) !== 'image-web.png') throw new Error('premier nom: ' + first);
const second = await m.writePngExclusive(dir, 'image-web', Buffer.from('deuxieme'));
if (path.basename(second) !== 'image-web-2.png') throw new Error('second nom: ' + second);
await fs.writeFile(path.join(dir, 'image-web-3.png'), 'sentinelle', { flag: 'wx', mode: 0o644 });
const third = await m.writePngExclusive(dir, 'image-web', Buffer.from('troisieme'));
if (path.basename(third) !== 'image-web-4.png') throw new Error('collision non sautee: ' + third);
const sentinel = await fs.readFile(path.join(dir, 'image-web-3.png'), 'utf8');
if (sentinel !== 'sentinelle') throw new Error('fichier existant ecrase');
const [a, b] = await Promise.all([
  m.writePngExclusive(dir, 'image-web', Buffer.from('parallele-a')),
  m.writePngExclusive(dir, 'image-web', Buffer.from('parallele-b')),
]);
if (path.basename(a) === path.basename(b)) throw new Error('noms paralleles identiques: ' + a);
if (!m.decodedDimensionsValid(1536, 2048)) throw new Error('paire permutee EXIF refusee');
if (!m.decodedDimensionsValid(2048, 1536)) throw new Error('2048x1536 refusee');
if (m.decodedDimensionsValid(2049, 100)) throw new Error('dimension > 2048 acceptee');
if (m.decodedDimensionsValid(0, 100)) throw new Error('dimension nulle acceptee');
const vp8x = Buffer.alloc(30);
vp8x.write('RIFF', 0, 'ascii'); vp8x.write('WEBP', 8, 'ascii'); vp8x.write('VP8X', 12, 'ascii');
const vw = 1023; const vh = 767;
vp8x[24] = vw & 0xff; vp8x[25] = (vw >> 8) & 0xff; vp8x[26] = (vw >> 16) & 0xff;
vp8x[27] = vh & 0xff; vp8x[28] = (vh >> 8) & 0xff; vp8x[29] = (vh >> 16) & 0xff;
const webpDims = m.imageDimensions(vp8x, 'image/webp');
if (!webpDims || webpDims.width !== 1024 || webpDims.height !== 768) throw new Error('dimensions WebP VP8X');
const vp8l = Buffer.alloc(30);
vp8l.write('RIFF', 0, 'ascii'); vp8l.write('WEBP', 8, 'ascii'); vp8l.write('VP8L', 12, 'ascii');
vp8l[20] = 0x2f; vp8l.writeUInt32LE(((640 - 1) | ((480 - 1) << 14)) >>> 0, 21);
const webpLossless = m.imageDimensions(vp8l, 'image/webp');
if (!webpLossless || webpLossless.width !== 640 || webpLossless.height !== 480) throw new Error('dimensions WebP VP8L');
let unhandled = null;
const onUnhandled = (reason) => { unhandled = reason; };
process.on('unhandledRejection', onUnhandled);
let expiredFunction = false;
try {
  await m.withDeadline(() => Promise.reject(new Error('ne doit pas partir')), Date.now() - 1, 'delai expire');
} catch (err) {
  expiredFunction = /delai expire/.test(err.message);
}
if (!expiredFunction) throw new Error('withDeadline expire (fonction) non rejete');
const latePromise = Promise.reject(new Error('promesse deja rejetee'));
let expiredPromise = false;
try {
  await m.withDeadline(latePromise, Date.now() - 1, 'delai expire');
} catch (err) {
  expiredPromise = /delai expire/.test(err.message);
}
if (!expiredPromise) throw new Error('withDeadline expire (promesse) non rejete');
await new Promise((resolve) => setTimeout(resolve, 20));
process.removeListener('unhandledRejection', onUnhandled);
if (unhandled) throw new Error('unhandledRejection: ' + String(unhandled));
let writeExpired = false;
try {
  await m.writePngExclusive(dir, 'image-web-expire', Buffer.from('x'), Date.now() - 1);
} catch (err) {
  writeExpired = /delai/.test(err.message);
}
if (!writeExpired) throw new Error('writePngExclusive expire non rejete');
const afterExpire = await fs.readdir(dir);
if (afterExpire.some((name) => name.startsWith('image-web-expire') || name.startsWith('.image-web-expire'))) {
  throw new Error('fichier partiel apres expiration: ' + afterExpire.join(','));
}
let closeCalled = false;
await m.closeQuietly(() => { closeCalled = true; return Promise.reject(new Error('fermeture')); }, 50, 'close');
if (!closeCalled) throw new Error('closeQuietly n a pas tente la fermeture');
let hangingCalled = false;
const closeStart = Date.now();
await m.closeQuietly(() => { hangingCalled = true; return new Promise(() => {}); }, 40, 'close');
if (!hangingCalled) throw new Error('closeQuietly n a pas tente la fermeture bloquee');
if (Date.now() - closeStart > 1000) throw new Error('closeQuietly a depasse son budget');

// Openverse : bornes, mapping des metadonnees, complement conditionnel,
// degradation sur erreur (aucune image Commons perdue).
if (m.openverseNeeded(0, 3) !== true || m.openverseNeeded(2, 3) !== true
  || m.openverseNeeded(3, 3) !== false || m.openverseNeeded(4, 4) !== false) {
  throw new Error('openverseNeeded inattendu');
}
if (m.formatOpenverseLicense('by-sa', '2.0') !== 'CC BY-SA 2.0') throw new Error('licence by-sa');
if (m.formatOpenverseLicense('by', '4.0') !== 'CC BY 4.0') throw new Error('licence by');
if (m.formatOpenverseLicense('cc0', '1.0') !== 'CC0') throw new Error('licence cc0');
if (m.formatOpenverseLicense('pdm', '1.0') !== 'PDM') throw new Error('licence pdm');
if (m.formatOpenverseLicense('', '') !== 'licence inconnue') throw new Error('licence vide');
const longLicense = m.formatOpenverseLicense('by-sa-' + 'x'.repeat(120), '4.0');
if (longLicense.length > 50 || !longLicense.includes('...')) {
  throw new Error('licence non bornee: ' + longLicense);
}
if (m.formatOpenverseLicense('by\u0000-sa', '2.0') !== 'CC BY-SA 2.0') {
  throw new Error('licence: controles non nettoyes');
}
const ovId = 'f561777d-24ea-483f-9cf8-f17aa1fd6aa3';
const ovThumb = 'https://api.openverse.org/v1/images/' + ovId + '/thumb/';
const ovBase = {
  id: ovId,
  title: 'Montagne',
  thumbnail: ovThumb,
  url: 'https://live.staticflickr.com/1/x.jpg',
  foreign_landing_url: 'https://www.flickr.com/photos/x/1',
  creator: 'Alice',
  license: 'by',
  license_version: '4.0',
  mature: false,
};
const ov = m.openverseCandidate(ovBase);
if (!ov || ov.url !== ovThumb) {
  throw new Error('candidat Openverse: miniature attendue sur api.openverse.org: ' + JSON.stringify(ov));
}
if (ov.source !== 'https://www.flickr.com/photos/x/1' || ov.author !== 'Alice'
  || ov.license !== 'CC BY 4.0') {
  throw new Error('candidat Openverse: metadonnees: ' + JSON.stringify(ov));
}
if (m.openverseCandidate({ ...ovBase, thumbnail: 'https://live.staticflickr.com/1/thumb.jpg' })) {
  throw new Error('candidat Openverse: miniature tierce acceptee');
}
if (m.openverseCandidate({ ...ovBase, thumbnail: 'http://api.openverse.org/x.jpg' })) {
  throw new Error('candidat Openverse: miniature http acceptee');
}
if (m.openverseCandidate({
  ...ovBase,
  thumbnail: 'https://api.openverse.org/v1/images/' + ovId + '/other/',
})) {
  throw new Error('candidat Openverse: autre chemin sur le meme hote accepte');
}
if (m.openverseCandidate({
  ...ovBase,
  thumbnail: 'https://api.openverse.org/v1/images/11111111-2222-3333-4444-555555555555/thumb/',
})) {
  throw new Error('candidat Openverse: miniature d un autre id acceptee');
}
if (m.openverseCandidate({ ...ovBase, id: 'abc', thumbnail: 'https://api.openverse.org/v1/images/abc/thumb/' })) {
  throw new Error('candidat Openverse: id non UUID accepte');
}
if (m.openverseCandidate({ ...ovBase, id: '', thumbnail: 'https://api.openverse.org/v1/images//thumb/' })) {
  throw new Error('candidat Openverse: id vide accepte');
}
if (m.openverseCandidate({ ...ovBase, id: 'a'.repeat(200) })) {
  throw new Error('candidat Openverse: id surdimensionne accepte');
}
if (m.openverseCandidate({ ...ovBase, mature: true })) {
  throw new Error('candidat Openverse: contenu mature accepte');
}
const guard = m.openverseThumbnailGuard(ovId);
if (guard(new URL(ovThumb)) !== true) throw new Error('garde miniature: URL exacte refusee');
if (guard(new URL('https://api.openverse.org/v1/images/' + ovId + '/other/')) !== false) {
  throw new Error('garde miniature: autre chemin accepte');
}
if (guard(new URL('https://api.openverse.org/v1/images/11111111-2222-3333-4444-555555555555/thumb/')) !== false) {
  throw new Error('garde miniature: autre id accepte');
}
if (guard(new URL(ovThumb + '?x=1')) !== false || guard(new URL(ovThumb + '#frag')) !== false) {
  throw new Error('garde miniature: requete ou fragment accepte');
}
if (guard(new URL('https://example.com/v1/images/' + ovId + '/thumb/')) !== false) {
  throw new Error('garde miniature: autre hote accepte');
}
const ovFallback = m.openverseCandidate({
  id: ovId,
  thumbnail: ovThumb,
  detail_url: 'https://api.openverse.org/v1/images/' + ovId + '/',
  license: 'cc0',
  mature: false,
  creator: '',
});
if (!ovFallback || ovFallback.source !== 'https://api.openverse.org/v1/images/' + ovId + '/'
  || ovFallback.author !== 'auteur inconnu' || ovFallback.license !== 'CC0') {
  throw new Error('candidat Openverse: repli detail_url/auteur: ' + JSON.stringify(ovFallback));
}
{
  const results = [{ file: 'a' }, { file: 'b' }, { file: 'c' }];
  const failures = [];
  let called = 0;
  await m.supplementFromOpenverse(results, failures, 'chat', 3, Date.now() + 5000, dir, {
    candidates: async () => { called += 1; return []; },
    process: async () => { throw new Error('ne doit pas etre appele'); },
    warn: () => { throw new Error('ne doit pas avertir'); },
  });
  if (called !== 0 || results.length !== 3) {
    throw new Error('complement Openverse appele alors que Commons a deja max images');
  }
}
{
  const results = [{ file: 'a' }];
  const failures = [];
  const seen = [];
  await m.supplementFromOpenverse(results, failures, 'chat', 3, Date.now() + 5000, dir, {
    candidates: async () => [{ source: 's1' }, { source: 's2' }, { source: 's3' }],
    process: async (c) => {
      seen.push(c.source);
      return { file: 'f-' + c.source, source: c.source, author: 'a', license: 'CC0' };
    },
    warn: () => { throw new Error('ne doit pas avertir'); },
  });
  if (results.length !== 3 || seen.length !== 2) {
    throw new Error('complement Openverse: ' + results.length + ' images / ' + seen.length + ' traitees');
  }
}
{
  const results = [{ file: 'commons.png' }];
  const failures = [];
  const warnings = [];
  await m.supplementFromOpenverse(results, failures, 'chat', 3, Date.now() + 5000, dir, {
    candidates: async () => { throw new Error('reponse HTTP 429'); },
    process: async () => { throw new Error('ne doit pas etre appele'); },
    warn: (msg) => warnings.push(msg),
  });
  if (results.length !== 1 || results[0].file !== 'commons.png') {
    throw new Error('degradation Openverse: image Commons perdue');
  }
  if (warnings.length !== 1 || !/429/.test(warnings[0])) {
    throw new Error('degradation Openverse: message stderr absent: ' + warnings.join('|'));
  }
}
{
  const results = [];
  const failures = [];
  const warnings = [];
  await m.supplementFromOpenverse(results, failures, 'chat', 3, Date.now() + 5000, dir, {
    candidates: async () => [{ source: 's1' }],
    process: async () => { throw new Error('image web invalide'); },
    warn: (msg) => warnings.push(msg),
  });
  if (results.length !== 0 || failures.length !== 1 || warnings.length !== 1
    || !/aucune image Openverse utilisable/.test(warnings[0])) {
    throw new Error('degradation Openverse (candidat): ' + warnings.join('|'));
  }
}

const names = await fs.readdir(dir);
if (names.some((name) => name.startsWith('.'))) throw new Error('temporaire restant: ' + names.join(','));
const files = ['image-web.png', 'image-web-2.png', 'image-web-4.png', path.basename(a), path.basename(b)];
for (const name of files) {
  const st = await fs.stat(path.join(dir, name));
  if ((st.mode & 0o777) !== 0o644) throw new Error('mode non 644: ' + name);
}
UNIT
  unit_dir="$tmpdir/unit-write"; mkdir -p "$unit_dir"
  if ! "$real_node" "$tmpdir/unit-write.mjs" "$unit_dir" > "$tmpdir/unit-write.out" 2> "$tmpdir/unit-write.err"; then
    err "ecriture exclusive/collision : $(cat "$tmpdir/unit-write.err")"
  fi
  parity_case "search valide" accept '{"type":"search","query":"abeilles"}'
  parity_case "fetch valide" accept '{"type":"fetch","url":"https://example.com/"}'
fi

if [ -z "$real_node" ]; then
  echo "node absent : node --check non verifie (test continue)"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "atelier-web: arguments, cwd confine, schema jq, search/fetch/image, environnement et node/script absents verifies"
