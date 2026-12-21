#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/atelier-web.sh (profil famille,
# etape 3) : aucun acces reseau ni Node reel n'est utilise pour le wrapper.
# Une copie du wrapper est adaptee (racine /data/atelier, script, PATH de
# test) avec un faux `node` qui journalise son cwd, ses arguments et son
# environnement, et imprime un marqueur. Seul `node --check` reel de
# atelier-web.mjs utilise Node quand il est present sur l'hote.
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
mkdir -p "$bindir" "$root" "$session" "$session/sub" "$root/bad.dir" "$tmpdir/outside"
log="$tmpdir/node.log"
: > "$log"

# Le wrapper tourne avec un PATH reduit au seul dossier de test : aucune
# commande reelle de l'hote n'est visible hors des liens explicites ci-dessous.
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
  for v in NODE_OPTIONS NODE_PATH HTTPS_PROXY HTTP_PROXY; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  printf 'JSON_PRESENT=%s\n' "$( [ -f "${2-}" ] && printf yes || printf no )"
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
  local out="$1" script_path="$2" root_dir="$3" path_bin="${4:-$bindir}"
  sed \
    -e "s|^PATH=.*|PATH=$path_bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^ATELIER_ROOT=.*|ATELIER_ROOT=$root_dir|" \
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
  '[reponse tronquee a 1 Mio]'; do
  grep -Fq -- "$needle" "$mjs" || err "bornes web ADR-0077 : '$needle' absent de $mjs"
done
for old in \
  'const MAX_RESULTS = 8;' \
  'const MAX_REDIRECTS = 3;' \
  'const DEADLINE_MS = 12000;' \
  'const MAX_FETCH_OUTPUT_CHARS = 12000;' \
  'const MAX_SEARCH_OUTPUT_CHARS = 8000;' \
  'const MAX_BODY_BYTES = 512 * 1024;' \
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

if [ -z "$real_node" ]; then
  echo "node absent : node --check non verifie (test continue)"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "atelier-web: arguments, cwd confine, schema jq, search/fetch, environnement et node/script absents verifies"
