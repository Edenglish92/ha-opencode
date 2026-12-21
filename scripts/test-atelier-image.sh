#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/atelier-image.sh (profil famille) :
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
#       bornes de quota unitaires.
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

tmpdir="$(mktemp -d /tmp/atelier-image-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
root="$tmpdir/atelier"
session="$root/Alice"
browsers="$tmpdir/browsers"
mkdir -p "$bindir" "$root" "$session" "$session/sub" "$root/bad.dir" "$tmpdir/outside" "$browsers"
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
  local out="$1" script_path="$2" root_dir="$3" browsers_dir="$4" path_bin="${5:-$bindir}"
  sed \
    -e "s|^PATH=.*|PATH=$path_bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^BROWSERS_DIR=.*|BROWSERS_DIR=$browsers_dir|" \
    -e "s|^ATELIER_ROOT=.*|ATELIER_ROOT=$root_dir|" \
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
jq -nc --arg n "$(printf 'a%.0s' {1..41})" '{type:"image",prompt:"chat",name:$n}' \
  > "$session/.atelier-image-request.json"
refuse_in "$session" "name trop long"
rm -f "$session/.atelier-image-request.json"

# (c) cas valides.
valid_case "image valide" '{"type":"image","prompt":"un chat sur un mur"}'
valid_case "image avec nom" '{"type":"image","prompt":"une maison au bord de la mer","name":"maison"}'
valid_case "prompt 500 caracteres" "$(jq -nc '{type:"image",prompt:("x"*500)}')"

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

  cat > "$tmpdir/unit.mjs" <<UNIT
const m = await import('$mjs_url');
if (m.DAILY_ACCOUNT_LIMIT !== 8) throw new Error('limite compte');
if (m.DAILY_GLOBAL_LIMIT !== 30) throw new Error('limite globale');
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
m.assertQuotaAvailable({ date: '2026-12-20', global: 30, accounts: { lea: 8 } }, 'lea', date);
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
echo "atelier-image: arguments, cwd confine, schema jq, demande, environnement, options/quota et node/script/navigateurs absents verifies"
