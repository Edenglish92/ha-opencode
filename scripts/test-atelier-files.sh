#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/atelier-files.sh (profil famille) :
# le wrapper est teste avec un faux `node` (arguments, cwd, environnement,
# refus jq, consommation de la demande), puis le script Node reel est exerce
# dans une racine temporaire (mkdir, move, delete, rmdir, confinement par
# descripteurs, liens symboliques intermediaires et finaux refuses). Aucun
# acces reseau, aucun /data reel.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

src="opencode_vscode/atelier-files.sh"
mjs="opencode_vscode/atelier-files.mjs"
[ -f "$src" ] || { echo "wrapper introuvable : $src" >&2; exit 1; }
[ -f "$mjs" ] || { echo "script files introuvable : $mjs" >&2; exit 1; }
mjs_abs="$PWD/$mjs"

real_node=""
if command -v node >/dev/null 2>&1; then
  real_node="$(command -v node)"
  "$real_node" --check "$mjs" || { echo "atelier-files.mjs: syntaxe invalide (node --check)" >&2; exit 1; }
fi

tmpdir="$(mktemp -d /tmp/atelier-files-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
root="$tmpdir/atelier"
session="$root/Alice"
outside="$tmpdir/outside"
mkdir -p "$bindir" "$root" "$session" "$session/sub" "$root/bad.dir" "$outside"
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
  for v in NODE_OPTIONS NODE_PATH HTTPS_PROXY HTTP_PROXY; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  printf 'JSON_PRESENT=%s\n' "$( [ -f "${2-}" ] && printf yes || printf no )"
  for a in "$@"; do printf 'ARG=%s\n' "$a"; done
} > "__LOG__"
type_arg="${3-}"
printf 'fake-files-%s\n' "$type_arg"
FAKE
sed -i "s|__LOG__|$log|" "$bindir/node"
chmod +x "$bindir/node"

fake_script="$tmpdir/atelier-files.mjs"
printf '%s\n' '// faux script files' > "$fake_script"
wrapper="$tmpdir/atelier-files.sh"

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

run_in() {
  local dir="$1"
  shift
  rc=0
  ( cd "$dir" && "$wrapper" "$@" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}

write_req() {
  printf '%s' "$1" > "$session/.atelier-files-request.json"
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
  grep -q '^\[atelier-files\] erreur:' "$tmpdir/err" \
    || err "$label : message d'erreur absent : $(cat "$tmpdir/err")"
}

refuse_request() {
  local label="$1" json="$2"
  write_req "$json"
  refuse_in "$session" "$label"
  [ -f "$session/.atelier-files-request.json" ] \
    || err "$label : demande consommee alors qu'elle est refusee"
}

valid_case() {
  local label="$1" type="$2" json="$3"
  write_req "$json"
  : > "$log"
  run_in "$session"
  [ "$rc" -eq 0 ] || err "$label : code $rc : $(cat "$tmpdir/err")"
  [ -s "$log" ] || err "$label : node n'a pas ete appele"
  [ ! -e "$session/.atelier-files-request.json" ] || err "$label : demande non supprimee"
  if compgen -G "$session/.atelier-files-request.*.json" >/dev/null; then
    err "$label : fichier temporaire de demande restant"
  fi
  local count json_arg
  count="$(grep -c '^ARG=' "$log" || true)"
  [ "$count" -eq 4 ] || err "$label : $count arguments transmis (attendu 4)"
  [ "$(log_arg 1)" = "$fake_script" ] \
    || err "$label : script transmis inattendu : $(log_arg 1)"
  json_arg="$(log_arg 2)"
  case "$json_arg" in
    "$session_real"/.atelier-files-request.*.json) ;;
    *) err "$label : chemin JSON valide inattendu : $json_arg" ;;
  esac
  [ "$(log_arg 3)" = "$type" ] || err "$label : type transmis inattendu : $(log_arg 3)"
  [ "$(log_arg 4)" = "$session_real" ] \
    || err "$label : dossier de session transmis inattendu : $(log_arg 4)"
  [ "$(log_field JSON_PRESENT)" = "yes" ] \
    || err "$label : JSON valide absent pendant l'appel a node"
  [ "$(log_field CWD)" = "$session_real" ] \
    || err "$label : cwd inattendu : $(log_field CWD)"
  [ "$(log_field HOME)" = "/data/home" ] \
    || err "$label : HOME inattendu : $(log_field HOME)"
  [ "$(cat "$tmpdir/out")" = "fake-files-$type" ] \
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
rm -f "$session/.atelier-files-request.json"
refuse_in "$session" "demande absente"

printf '%s' '{"type":"mkdir","path":"x"}' > "$tmpdir/valid-target.json"
ln -s "$tmpdir/valid-target.json" "$session/.atelier-files-request.json"
refuse_in "$session" "demande lien symbolique"
[ -L "$session/.atelier-files-request.json" ] || err "lien symbolique supprime pendant le refus"
rm -f "$session/.atelier-files-request.json"

{
  printf '{"type":"mkdir","path":"'
  head -c 65537 /dev/zero | tr '\0' 'a'
  printf '"}'
} > "$session/.atelier-files-request.json"
refuse_in "$session" "demande trop grosse"
[ -f "$session/.atelier-files-request.json" ] || err "demande trop grosse consommee"
rm -f "$session/.atelier-files-request.json"

refuse_request "JSON invalide" '{oops'
refuse_request "type inconnu" '{"type":"rename","path":"x"}'
refuse_request "type absent" '{"path":"x"}'
refuse_request "champ inconnu" '{"type":"mkdir","path":"x","extra":1}'
refuse_request "mkdir sans path" '{"type":"mkdir"}'
refuse_request "delete path non texte" '{"type":"delete","path":42}'
refuse_request "rmdir champ from" '{"type":"rmdir","path":"x","from":"y"}'
refuse_request "rmdir recursive texte" '{"type":"rmdir","path":"x","recursive":"true"}'
refuse_request "rmdir recursive entier" '{"type":"rmdir","path":"x","recursive":1}'
refuse_request "rmdir recursive null" '{"type":"rmdir","path":"x","recursive":null}'
refuse_request "mkdir recursive refuse" '{"type":"mkdir","path":"x","recursive":true}'
refuse_request "move sans to" '{"type":"move","from":"a.png"}'
refuse_request "move to non texte" '{"type":"move","from":"a.png","to":7}'
refuse_request "chemin vide" '{"type":"mkdir","path":""}'
refuse_request "chemin 5 segments" '{"type":"mkdir","path":"a/b/c/d/e"}'
refuse_request "chemin traversee" '{"type":"delete","path":"../evasion.png"}'
refuse_request "chemin traversee interne" '{"type":"delete","path":"a/../b.png"}'
refuse_request "segment double point interne" '{"type":"delete","path":"a..b.png"}'
refuse_request "segment double point intermediaire" '{"type":"mkdir","path":"dossier..x/sous"}'
refuse_request "chemin absolu" '{"type":"mkdir","path":"/data/atelier/Alice/x"}'
refuse_request "chemin segment vide" '{"type":"mkdir","path":"a//b"}'
refuse_request "chemin slash final" '{"type":"mkdir","path":"a/"}'
refuse_request "chemin antislash" '{"type":"mkdir","path":"a\\b"}'
refuse_request "segment cache" '{"type":"mkdir","path":".cache"}'
refuse_request "segment cache intermediaire" '{"type":"mkdir","path":"a/.cache/b"}'
refuse_request "segment espace" '{"type":"mkdir","path":"a b"}'
refuse_request "segment saut de ligne" \
  "$(jq -nc '{type:"mkdir",path:("abc" + "\n")}')"
refuse_request "segment non ascii" '{"type":"mkdir","path":"é.png"}'
refuse_request "segment debut tiret" '{"type":"mkdir","path":"-bad"}'
refuse_request "segment 65 caracteres" "$(jq -nc '{type:"mkdir",path:("a"*65)}')"
refuse_request "chemin 241 caracteres" \
  "$(jq -nc '{type:"mkdir",path:(["a"*60,"b"*60,"c"*60,"d"*58] | join("/"))}')"
refuse_request "cible upload-*" '{"type":"delete","path":"upload-0123456789abcdef.png"}'
refuse_request "mkdir upload-*" '{"type":"rmdir","path":"upload-dir"}'
refuse_request "move source upload-*" '{"type":"move","from":"upload-x.png","to":"x.png"}'
refuse_request "move cible upload-*" '{"type":"move","from":"x.png","to":"exposes/upload-x.png"}'
refuse_request "mkdir segment upload-* intermediaire" '{"type":"mkdir","path":"upload-x/f.png"}'
refuse_request "delete segment upload-* intermediaire" '{"type":"delete","path":"upload-x/f.png"}'
refuse_request "move source segment upload-* intermediaire" \
  '{"type":"move","from":"upload-x/a.png","to":"b.png"}'
refuse_request "move cible segment upload-* intermediaire" \
  '{"type":"move","from":"a.png","to":"upload-x/b.png"}'
refuse_request "rmdir segment upload-* intermediaire" '{"type":"rmdir","path":"upload-x/sous"}'
refuse_request "batch segment upload-* intermediaire" \
  '{"type":"batch","ops":[{"type":"mkdir","path":"upload-x/f.png"}]}'
[ ! -e "$session/upload-x" ] || err "segment upload-* : cible creee"
refuse_request "batch ops vide" '{"type":"batch","ops":[]}'
refuse_request "batch ops non liste" '{"type":"batch","ops":"mkdir"}'
refuse_request "batch 51 operations" \
  "$(jq -nc '{type:"batch",ops:[range(51)|{type:"mkdir",path:("d"+tostring)}]}')"
refuse_request "batch champ inconnu" '{"type":"batch","ops":[{"type":"mkdir","path":"a"}],"x":1}'
refuse_request "batch op non objet" '{"type":"batch","ops":["mkdir"]}'
refuse_request "batch op sans type" '{"type":"batch","ops":[{"path":"a"}]}'
refuse_request "batch op type inconnu" '{"type":"batch","ops":[{"type":"rename","path":"a"}]}'
refuse_request "batch op champ inconnu" '{"type":"batch","ops":[{"type":"mkdir","path":"a","extra":1}]}'
refuse_request "batch imbrique" \
  '{"type":"batch","ops":[{"type":"batch","ops":[{"type":"mkdir","path":"a"}]}]}'
refuse_request "batch une op invalide" \
  '{"type":"batch","ops":[{"type":"mkdir","path":"ok"},{"type":"delete","path":"../evasion.png"}]}'
rm -f "$session/.atelier-files-request.json"

# (c) cas valides : arguments fixes, demande consommee, stdout relaye.
valid_case "mkdir valide" mkdir '{"type":"mkdir","path":"exposes/abeilles"}'
valid_case "move valide" move '{"type":"move","from":"presentation.pptx","to":"exposes/abeilles.pptx"}'
valid_case "move 4 segments" move '{"type":"move","from":"a","to":"b/c/d/e.png"}'
valid_case "delete valide" delete '{"type":"delete","path":"exposes/vieux-brouillon.png"}'
valid_case "rmdir valide" rmdir '{"type":"rmdir","path":"exposes/vide"}'
valid_case "rmdir recursive true valide" rmdir '{"type":"rmdir","path":"exposes/vide","recursive":true}'
valid_case "rmdir recursive false valide" rmdir '{"type":"rmdir","path":"exposes/vide","recursive":false}'
valid_case "batch valide" batch '{"type":"batch","ops":[{"type":"mkdir","path":"exposes"},{"type":"move","from":"a.png","to":"exposes/a.png"}]}'

# (d) environnement herite vide et HOME fige.
write_req '{"type":"mkdir","path":"propre"}'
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
wrapper_nonode="$tmpdir/atelier-files-nonode.sh"
make_wrapper "$wrapper_nonode" "$fake_script" "$root" "$nonode_bin"
write_req '{"type":"mkdir","path":"x"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_nonode" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "node absent : code $rc (attendu 1)"
grep -q 'node introuvable' "$tmpdir/err" \
  || err "node absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "node absent : node a ete appele"
rm -f "$session/.atelier-files-request.json"

wrapper_noscript="$tmpdir/atelier-files-noscript.sh"
make_wrapper "$wrapper_noscript" "$tmpdir/absent.mjs" "$root"
write_req '{"type":"mkdir","path":"x"}'
: > "$log"
rc=0
( cd "$session" && "$wrapper_noscript" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "script absent : code $rc (attendu 1)"
grep -q 'script d.organisation introuvable' "$tmpdir/err" \
  || err "script absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "script absent : node a ete appele"
rm -f "$session/.atelier-files-request.json"

# (f) parite jq <-> --validate.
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
    if [ "$want_rc" -eq 1 ] && ! grep -q '^\[atelier-files\] erreur:' "$tmpdir/parity.err"; then
      err "parite $label : message node absent : $(cat "$tmpdir/parity.err")"
    fi
    rm -f "$session/.atelier-files-request.json"
  }
  parity_case "mkdir valide" accept '{"type":"mkdir","path":"exposes/abeilles"}'
  parity_case "move valide" accept '{"type":"move","from":"a.png","to":"b/a.png"}'
  parity_case "delete valide" accept '{"type":"delete","path":"a.png"}'
  parity_case "rmdir valide" accept '{"type":"rmdir","path":"exposes/vide"}'
  parity_case "rmdir recursive true" accept '{"type":"rmdir","path":"exposes/vide","recursive":true}'
  parity_case "rmdir recursive false" accept '{"type":"rmdir","path":"exposes/vide","recursive":false}'
  parity_case "batch rmdir recursive" accept \
    '{"type":"batch","ops":[{"type":"rmdir","path":"exposes/vide","recursive":true}]}'
  parity_case "rmdir recursive texte" refuse '{"type":"rmdir","path":"x","recursive":"true"}'
  parity_case "rmdir recursive entier" refuse '{"type":"rmdir","path":"x","recursive":1}'
  parity_case "rmdir recursive null" refuse '{"type":"rmdir","path":"x","recursive":null}'
  parity_case "mkdir recursive" refuse '{"type":"mkdir","path":"x","recursive":true}'
  parity_case "batch rmdir recursive non booleen" refuse \
    '{"type":"batch","ops":[{"type":"rmdir","path":"x","recursive":"oui"}]}'
  parity_case "mkdir segment upload intermediaire" refuse \
    '{"type":"mkdir","path":"upload-x/f.png"}'
  parity_case "delete segment upload intermediaire" refuse \
    '{"type":"delete","path":"upload-x/f.png"}'
  parity_case "move source segment upload intermediaire" refuse \
    '{"type":"move","from":"upload-x/a.png","to":"b.png"}'
  parity_case "move cible segment upload intermediaire" refuse \
    '{"type":"move","from":"a.png","to":"upload-x/b.png"}'
  parity_case "rmdir segment upload intermediaire" refuse \
    '{"type":"rmdir","path":"upload-x/sous"}'
  parity_case "batch segment upload intermediaire" refuse \
    '{"type":"batch","ops":[{"type":"mkdir","path":"upload-x/f.png"}]}'
  parity_case "batch valide" accept \
    '{"type":"batch","ops":[{"type":"mkdir","path":"exposes"},{"type":"move","from":"a.png","to":"exposes/a.png"}]}'
  parity_case "batch 50 operations" accept \
    "$(jq -nc '{type:"batch",ops:[range(50)|{type:"mkdir",path:("d"+tostring)}]}')"
  parity_case "batch vide" refuse '{"type":"batch","ops":[]}'
  parity_case "batch ops non liste" refuse '{"type":"batch","ops":{"type":"mkdir"}}'
  parity_case "batch 51 operations" refuse \
    "$(jq -nc '{type:"batch",ops:[range(51)|{type:"mkdir",path:("d"+tostring)}]}')"
  parity_case "batch champ inconnu" refuse '{"type":"batch","ops":[{"type":"mkdir","path":"a"}],"x":1}'
  parity_case "batch op non objet" refuse '{"type":"batch","ops":["a"]}'
  parity_case "batch op champ inconnu" refuse '{"type":"batch","ops":[{"type":"mkdir","path":"a","x":1}]}'
  parity_case "batch imbrique" refuse \
    '{"type":"batch","ops":[{"type":"batch","ops":[{"type":"mkdir","path":"a"}]}]}'
  parity_case "batch une op invalide" refuse \
    '{"type":"batch","ops":[{"type":"mkdir","path":"ok"},{"type":"delete","path":"../evasion.png"}]}'
  parity_case "batch upload cible" refuse \
    '{"type":"batch","ops":[{"type":"move","from":"a.png","to":"upload-x.png"}]}'
  parity_case "type inconnu" refuse '{"type":"rename","path":"a"}'
  parity_case "champ inconnu" refuse '{"type":"mkdir","path":"a","x":1}'
  parity_case "path absolu" refuse '{"type":"delete","path":"/a.png"}'
  parity_case "traversee" refuse '{"type":"delete","path":"../a.png"}'
  parity_case "segment double point" refuse '{"type":"delete","path":"a..b.png"}'
  parity_case "cache" refuse '{"type":"delete","path":"a/.cache.png"}'
  parity_case "segment saut de ligne" refuse \
    "$(jq -nc '{type:"mkdir",path:("abc" + "\n")}')"
  parity_case "batch segment saut de ligne" refuse \
    "$(jq -nc '{type:"batch",ops:[{type:"mkdir",path:("abc" + "\n")}]}')"
  parity_case "5 segments" refuse '{"type":"mkdir","path":"a/b/c/d/e"}'
  parity_case "segment vide" refuse '{"type":"mkdir","path":"a//b"}'
  parity_case "segment invalide" refuse '{"type":"mkdir","path":"a b"}'
  parity_case "upload cible" refuse '{"type":"delete","path":"upload-x.png"}'
  parity_case "upload source move" refuse '{"type":"move","from":"upload-x.png","to":"x.png"}'
  parity_case "move sans to" refuse '{"type":"move","from":"a.png"}'
  parity_case "backslash" refuse '{"type":"mkdir","path":"a\\b"}'
else
  echo "node absent : node --check et parite non verifies (test continue)"
fi

# (g) exercice reel du script Node via le wrapper (racine temporaire).
if [ -n "$real_node" ]; then
  real_bin="$tmpdir/real-bin"
  mkdir -p "$real_bin"
  link_base "$real_bin"
  ln -sf "$real_node" "$real_bin/node"
  wrapper_real="$tmpdir/atelier-files-real.sh"
  make_wrapper "$wrapper_real" "$mjs_abs" "$root" "$real_bin"
  real_session="$root/Bob"
  mkdir -p "$real_session/existing" "$real_session/dir-to-move/sub" \
    "$real_session/nonempty" "$real_session/exposes"
  real_session_real="$(realpath -e "$real_session")"
  printf 'PPTX' > "$real_session/presentation.pptx"
  printf 'PNG' > "$real_session/photo.PNG"
  printf 'A' > "$real_session/a.png"
  printf 'T' > "$real_session/existing/target.png"
  printf 'N' > "$real_session/nonempty/garde.png"
  printf 'U' > "$real_session/upload-abc.png"
  printf 'D' > "$real_session/dir-to-move/sub/fichier.png"
  printf 'SECRET' > "$outside/secret.png"
  ln -s "$outside" "$real_session/linkout"
  ln -s "$outside/secret.png" "$real_session/linkfile.png"

  real_run() {
    local json="$1"
    printf '%s' "$json" > "$real_session/.atelier-files-request.json"
    rc=0
    ( cd "$real_session" && "$wrapper_real" ) > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
  }
  real_ok() {
    local label="$1" json="$2" expected="$3"
    real_run "$json"
    [ "$rc" -eq 0 ] || err "$label : code $rc : $(cat "$tmpdir/err")"
    [ "$(cat "$tmpdir/out")" = "$expected" ] \
      || err "$label : stdout $(cat "$tmpdir/out") (attendu $expected)"
    [ ! -e "$real_session/.atelier-files-request.json" ] \
      || err "$label : demande non consommee"
    if compgen -G "$real_session/.atelier-files-request.*.json" >/dev/null; then
      err "$label : temporaire de demande restant"
    fi
  }
  real_fail() {
    local label="$1" json="$2" stay="${3:-}"
    real_run "$json"
    [ "$rc" -eq 1 ] || err "$label : code $rc (attendu 1)"
    grep -q '^\[atelier-files\] erreur:' "$tmpdir/err" \
      || err "$label : message d'erreur absent : $(cat "$tmpdir/err")"
    if [ "$stay" = "stay" ]; then
      [ -f "$real_session/.atelier-files-request.json" ] \
        || err "$label : demande consommee alors que jq l'a refusee"
      rm -f "$real_session/.atelier-files-request.json"
    else
      [ ! -e "$real_session/.atelier-files-request.json" ] \
        || err "$label : demande non consommee apres refus Node"
    fi
  }

  # mkdir : simple, imbrique (parents crees), mode 700 (umask 077), existe deja.
  real_ok "mk real simple" '{"type":"mkdir","path":"rangees"}' "$real_session_real/rangees"

  [ -d "$real_session/rangees" ] || err "mk real simple : dossier absent"
  [ "$(stat -c %a "$real_session/rangees")" = "700" ] \
    || err "mk real simple : mode $(stat -c %a "$real_session/rangees") (attendu 700)"
  real_ok "mk real imbrique" '{"type":"mkdir","path":"nouveau/sous/dossier"}' \
    "$real_session_real/nouveau/sous/dossier"
  [ -d "$real_session/nouveau/sous/dossier" ] || err "mk real imbrique : absent"
  real_fail "mk real existe dossier" '{"type":"mkdir","path":"rangees"}'
  [ -d "$real_session/rangees" ] || err "mk real existe dossier : dossier supprime"
  real_fail "mk real existe fichier" '{"type":"mkdir","path":"presentation.pptx"}'
  real_fail "mk real existe lien" '{"type":"mkdir","path":"linkfile.png"}'
  [ -L "$real_session/linkfile.png" ] || err "mk real existe lien : lien altere"
  real_fail "mk real parent lien" '{"type":"mkdir","path":"linkout/evasion"}'
  [ ! -e "$outside/evasion" ] || err "mk real parent lien : dossier cree hors racine"

  # move : fichier, renommage meme extension (casse ignoree), changement refuse.
  real_ok "mv real fichier" '{"type":"move","from":"presentation.pptx","to":"exposes/abeilles.pptx"}' \
    "$real_session_real/exposes/abeilles.pptx"
  [ ! -e "$real_session/presentation.pptx" ] || err "mv real fichier : source restante"
  [ -f "$real_session/exposes/abeilles.pptx" ] || err "mv real fichier : cible absente"
  real_ok "mv real renommage casse ext" '{"type":"move","from":"photo.PNG","to":"photo2.png"}' \
    "$real_session_real/photo2.png"
  [ -f "$real_session/photo2.png" ] || err "mv real renommage : cible absente"
  real_fail "mv real changement ext" '{"type":"move","from":"a.png","to":"a.jpeg"}'
  [ -f "$real_session/a.png" ] || err "mv real changement ext : source alteree"
  real_fail "mv real destination existe" '{"type":"move","from":"a.png","to":"existing/target.png"}'
  [ -f "$real_session/a.png" ] && [ -f "$real_session/existing/target.png" ] \
    || err "mv real destination existe : fichier altere"
  real_fail "mv real parent absent" '{"type":"move","from":"a.png","to":"absent/a.png"}'
  [ -f "$real_session/a.png" ] || err "mv real parent absent : source alteree"
  real_fail "mv real source=destination" '{"type":"move","from":"a.png","to":"a.png"}'
  real_fail "mv real upload source" '{"type":"move","from":"upload-abc.png","to":"x.png"}' stay
  [ -f "$real_session/upload-abc.png" ] || err "mv real upload source : piece jointe alteree"
  real_fail "mv real source lien" '{"type":"move","from":"linkfile.png","to":"deplace.png"}'
  [ -L "$real_session/linkfile.png" ] || err "mv real source lien : lien altere"
  real_fail "mv real destination lien" '{"type":"move","from":"a.png","to":"linkfile.png"}'
  real_fail "mv real parent lien" '{"type":"move","from":"a.png","to":"linkout/x.png"}'
  [ ! -e "$outside/x.png" ] || err "mv real parent lien : fichier cree hors racine"

  # move : dossier, dans lui-meme refuse.
  real_ok "mv real dossier" '{"type":"move","from":"dir-to-move","to":"exposes/dossier"}' \
    "$real_session_real/exposes/dossier"
  [ -f "$real_session/exposes/dossier/sub/fichier.png" ] \
    || err "mv real dossier : contenu absent"
  real_fail "mv real dossier dans lui-meme" '{"type":"move","from":"exposes","to":"exposes/sous"}'
  [ -d "$real_session/exposes" ] || err "mv real dossier dans lui-meme : dossier altere"
  real_fail "mv real dossier sous-dossier" '{"type":"move","from":"exposes","to":"exposes/sous/x"}'
  real_fail "mv real lien dossier" '{"type":"move","from":"linkout","to":"dedans"}'
  [ -L "$real_session/linkout" ] || err "mv real lien dossier : lien altere"
  [ ! -e "$outside/dedans" ] || err "mv real lien dossier : creation hors racine"

  # delete : fichier, dossier refuse, lien refuse, absent, parent lien.
  printf 'A-SUPPRIMER' > "$real_session/a-supprimer.png"
  real_ok "del real fichier" '{"type":"delete","path":"a-supprimer.png"}' \
    "$real_session_real/a-supprimer.png"
  [ ! -e "$real_session/a-supprimer.png" ] || err "del real fichier : toujours present"
  real_fail "del real dossier" '{"type":"delete","path":"existing"}'
  [ -d "$real_session/existing" ] || err "del real dossier : dossier supprime"
  real_fail "del real lien" '{"type":"delete","path":"linkfile.png"}'
  [ -L "$real_session/linkfile.png" ] || err "del real lien : lien supprime"
  [ "$(cat "$outside/secret.png")" = "SECRET" ] || err "del real lien : cible hors racine alteree"
  real_fail "del real absent" '{"type":"delete","path":"absent.png"}'
  real_fail "del real parent lien" '{"type":"delete","path":"linkout/secret.png"}'
  [ "$(cat "$outside/secret.png")" = "SECRET" ] || err "del real parent lien : hors racine altere"
  real_fail "del real upload" '{"type":"delete","path":"upload-abc.png"}' stay
  [ -f "$real_session/upload-abc.png" ] || err "del real upload : piece jointe supprimee"

  # rmdir : vide ok, non vide refuse, fichier refuse, lien refuse, racine refusee.
  real_ok "rm real vide" '{"type":"rmdir","path":"rangees"}' "$real_session_real/rangees"
  [ ! -e "$real_session/rangees" ] || err "rm real vide : dossier toujours present"
  real_fail "rm real non vide" '{"type":"rmdir","path":"nonempty"}'
  [ -f "$real_session/nonempty/garde.png" ] || err "rm real non vide : contenu altere"
  real_fail "rm real fichier" '{"type":"rmdir","path":"a.png"}'
  [ -f "$real_session/a.png" ] || err "rm real fichier : fichier altere"
  real_fail "rm real lien" '{"type":"rmdir","path":"linkout"}'
  [ -L "$real_session/linkout" ] || err "rm real lien : lien supprime"
  [ -d "$outside" ] || err "rm real lien : hors racine altere"
  real_fail "rm real racine" '{"type":"rmdir","path":"."}' stay
  real_fail "rm real vide chemin" '{"type":"rmdir","path":""}' stay
  [ -d "$real_session" ] || err "rm real racine : session supprimee"
  real_fail "rm real sous-lien" '{"type":"rmdir","path":"linkout/sous"}'

  # rmdir recursif (ADR-0097) : arbre imbrique supprime, voisin intact.
  mkdir -p "$real_session/arbre/sous/vide" "$real_session/arbre/autre"
  printf 'F1' > "$real_session/arbre/sous/f1.png"
  printf 'F2' > "$real_session/arbre/autre/f2.png"
  printf 'RACINE' > "$real_session/arbre/r.png"
  printf 'KEEP' > "$real_session/conserve.png"
  real_ok "rm real recursif" '{"type":"rmdir","path":"arbre","recursive":true}' \
    "$real_session_real/arbre"
  [ ! -e "$real_session/arbre" ] || err "rm real recursif : dossier restant"
  [ -f "$real_session/conserve.png" ] || err "rm real recursif : voisin altere"

  # Sans recursive (ou recursive:false), un dossier non vide reste refuse.
  mkdir -p "$real_session/arbre-refus/sous"
  printf 'G' > "$real_session/arbre-refus/sous/g.png"
  real_fail "rm real non vide recursive false" \
    '{"type":"rmdir","path":"arbre-refus","recursive":false}'
  [ -f "$real_session/arbre-refus/sous/g.png" ] \
    || err "rm real non vide recursive false : contenu altere"

  # Preflight : lien symbolique, upload-* ou nom cache a un niveau => refus
  # sans aucune suppression (pas de suppression partielle).
  mkdir -p "$real_session/arbre-lien/sous"
  printf 'AVANT' > "$real_session/arbre-lien/sous/avant.png"
  ln -s "$outside/secret.png" "$real_session/arbre-lien/sous/lien.png"
  real_fail "rm real recursif lien" '{"type":"rmdir","path":"arbre-lien","recursive":true}'
  [ -f "$real_session/arbre-lien/sous/avant.png" ] \
    && [ -L "$real_session/arbre-lien/sous/lien.png" ] \
    || err "rm real recursif lien : suppression partielle"
  [ "$(cat "$outside/secret.png")" = "SECRET" ] \
    || err "rm real recursif lien : hors racine altere"

  mkdir -p "$real_session/arbre-upload"
  printf 'AVANT' > "$real_session/arbre-upload/avant.png"
  printf 'U' > "$real_session/arbre-upload/upload-gardee.png"
  real_fail "rm real recursif upload" '{"type":"rmdir","path":"arbre-upload","recursive":true}'
  [ -f "$real_session/arbre-upload/avant.png" ] \
    && [ -f "$real_session/arbre-upload/upload-gardee.png" ] \
    || err "rm real recursif upload : suppression partielle"

  mkdir -p "$real_session/arbre-cache/sous"
  printf 'AVANT' > "$real_session/arbre-cache/avant.png"
  printf 'H' > "$real_session/arbre-cache/sous/.cache.png"
  real_fail "rm real recursif cache" '{"type":"rmdir","path":"arbre-cache","recursive":true}'
  [ -f "$real_session/arbre-cache/avant.png" ] \
    && [ -f "$real_session/arbre-cache/sous/.cache.png" ] \
    || err "rm real recursif cache : suppression partielle"

  # Cible dont un segment parent est upload-* : refuse des la validation jq
  # (demande laissee en place, rien cree ni supprime).
  mkdir -p "$real_session/upload-parent/sous"
  printf 'X' > "$real_session/upload-parent/sous/x.png"
  real_fail "rm real recursif parent upload" \
    '{"type":"rmdir","path":"upload-parent/sous","recursive":true}' stay
  [ -f "$real_session/upload-parent/sous/x.png" ] \
    || err "rm real recursif parent upload : contenu altere"

  # Plafond de profondeur (16 segments depuis la racine du compte) : refus
  # avant toute suppression.
  mkdir -p "$real_session/profond"
  deep="$real_session/profond"
  for d in $(seq 1 16); do
    deep="$deep/d$d"
    mkdir "$deep"
  done
  printf 'PROFOND' > "$deep/prof.png"
  real_fail "rm real recursif trop profond" \
    '{"type":"rmdir","path":"profond","recursive":true}'
  [ -f "$deep/prof.png" ] || err "rm real recursif trop profond : suppression partielle"

  # Plafond d'entrees (2000) : 2001 fichiers => refus avant toute suppression.
  mkdir -p "$real_session/trop-gros"
  ( cd "$real_session/trop-gros" && seq -f 'f%.0f.png' 1 2001 | xargs touch )
  real_fail "rm real recursif trop gros" \
    '{"type":"rmdir","path":"trop-gros","recursive":true}'
  [ "$(find "$real_session/trop-gros" -mindepth 1 -maxdepth 1 | wc -l)" -eq 2001 ] \
    || err "rm real recursif trop gros : suppression partielle"
  rm -rf "$real_session/trop-gros" "$real_session/profond" "$real_session/arbre-refus" \
    "$real_session/arbre-lien" "$real_session/arbre-upload" "$real_session/arbre-cache" \
    "$real_session/upload-parent"

  # Lot batch (ADR-0096) : ordre respecte, lignes OK et bilan, code 0.
  # Chaque batch verifie en interne /proc/self/fd (fuite => erreur explicite).
  batch_session="$root/Cleo"
  mkdir -p "$batch_session/vide" "$batch_session/garde"
  batch_real="$(realpath -e "$batch_session")"
  printf 'F1' > "$batch_session/f1.png"
  printf 'A-SUPPRIMER' > "$batch_session/a-supprimer.png"
  printf 'F2' > "$batch_session/f2.png"
  printf 'GARDE' > "$batch_session/garde/garde.png"
  printf 'UPLOAD' > "$batch_session/upload-keep.png"
  ln -s "$outside" "$batch_session/lien-dossier"
  expected_batch="$(cat <<EOF
OK 1 $batch_real/exposes
OK 2 $batch_real/exposes/sous
OK 3 $batch_real/exposes/f1.png
OK 4 $batch_real/a-supprimer.png
OK 5 $batch_real/vide
BATCH: 5 ok, 0 erreur(s)
EOF
)"
  printf '%s' '{"type":"batch","ops":[{"type":"mkdir","path":"exposes"},{"type":"mkdir","path":"exposes/sous"},{"type":"move","from":"f1.png","to":"exposes/f1.png"},{"type":"delete","path":"a-supprimer.png"},{"type":"rmdir","path":"vide"}]}' \
    > "$batch_session/.atelier-files-request.json"
  rc=0
  ( cd "$batch_session" && "$wrapper_real" ) > "$tmpdir/batch.out" 2> "$tmpdir/batch.err" || rc=$?
  [ "$rc" -eq 0 ] || err "batch succes : code $rc : $(cat "$tmpdir/batch.err")"
  if grep -q 'fuite de descripteurs' "$tmpdir/batch.err"; then
    err "batch succes : fuite de descripteurs signalee : $(cat "$tmpdir/batch.err")"
  fi
  [ "$(cat "$tmpdir/batch.out")" = "$expected_batch" ] \
    || err "batch succes : stdout inattendu : $(cat "$tmpdir/batch.out")"
  [ -f "$batch_session/exposes/f1.png" ] || err "batch succes : f1 non deplace"
  [ -d "$batch_session/exposes/sous" ] || err "batch succes : sous non cree"
  [ ! -e "$batch_session/a-supprimer.png" ] || err "batch succes : a-supprimer toujours present"
  [ ! -e "$batch_session/vide" ] || err "batch succes : vide toujours present"
  [ ! -e "$batch_session/.atelier-files-request.json" ] || err "batch succes : demande non consommee"
  if compgen -G "$batch_session/.atelier-files-request.*.json" >/dev/null; then
    err "batch succes : temporaire de demande restant"
  fi

  # Lot partiel : une erreur n'arrete pas les operations suivantes, code 1,
  # stdout complet conserve malgre l'erreur wrapper sur stderr.
  printf '%s' '{"type":"batch","ops":[{"type":"move","from":"absent.png","to":"x.png"},{"type":"mkdir","path":"apres"},{"type":"move","from":"f2.png","to":"apres/f2.png"},{"type":"delete","path":"garde"},{"type":"delete","path":"apres/f2.png"},{"type":"rmdir","path":"apres"}]}' \
    > "$batch_session/.atelier-files-request.json"
  rc=0
  ( cd "$batch_session" && "$wrapper_real" ) > "$tmpdir/batch.out" 2> "$tmpdir/batch.err" || rc=$?
  [ "$rc" -eq 1 ] || err "batch partiel : code $rc (attendu 1)"
  grep -q '^\[atelier-files\] erreur:' "$tmpdir/batch.err" \
    || err "batch partiel : message d'erreur wrapper absent : $(cat "$tmpdir/batch.err")"
  grep -Fqx "OK 2 $batch_real/apres" "$tmpdir/batch.out" \
    || err "batch partiel : OK 2 absent : $(cat "$tmpdir/batch.out")"
  grep -Fqx "OK 3 $batch_real/apres/f2.png" "$tmpdir/batch.out" \
    || err "batch partiel : OK 3 absent : $(cat "$tmpdir/batch.out")"
  grep -Fqx "OK 5 $batch_real/apres/f2.png" "$tmpdir/batch.out" \
    || err "batch partiel : OK 5 absent : $(cat "$tmpdir/batch.out")"
  grep -Fqx "OK 6 $batch_real/apres" "$tmpdir/batch.out" \
    || err "batch partiel : OK 6 absent : $(cat "$tmpdir/batch.out")"
  grep -q '^ERR 1 ' "$tmpdir/batch.out" \
    || err "batch partiel : ERR 1 absent : $(cat "$tmpdir/batch.out")"
  grep -q '^ERR 4 ' "$tmpdir/batch.out" \
    || err "batch partiel : ERR 4 absent : $(cat "$tmpdir/batch.out")"
  [ "$(tail -n 1 "$tmpdir/batch.out")" = "BATCH: 4 ok, 2 erreur(s)" ] \
    || err "batch partiel : bilan inattendu : $(tail -n 1 "$tmpdir/batch.out")"
  [ -d "$batch_session/garde" ] || err "batch partiel : dossier garde altere"
  [ -f "$batch_session/garde/garde.png" ] || err "batch partiel : contenu garde altere"
  [ ! -e "$batch_session/apres" ] || err "batch partiel : dossier apres restant"
  [ ! -e "$batch_session/f2.png" ] || err "batch partiel : f2 restant"
  [ ! -e "$batch_session/.atelier-files-request.json" ] || err "batch partiel : demande non consommee"

  # Confinement dans un lot : lien symbolique refuse par operation (les
  # suivantes tournent), rien hors racine.
  printf '%s' '{"type":"batch","ops":[{"type":"mkdir","path":"lien-dossier/evasion"},{"type":"mkdir","path":"ok-dossier"}]}' \
    > "$batch_session/.atelier-files-request.json"
  rc=0
  ( cd "$batch_session" && "$wrapper_real" ) > "$tmpdir/batch.out" 2> "$tmpdir/batch.err" || rc=$?
  [ "$rc" -eq 1 ] || err "batch lien : code $rc (attendu 1)"
  grep -q '^ERR 1 ' "$tmpdir/batch.out" \
    || err "batch lien : ERR 1 absent : $(cat "$tmpdir/batch.out")"
  grep -Fqx "OK 2 $batch_real/ok-dossier" "$tmpdir/batch.out" \
    || err "batch lien : OK 2 absent : $(cat "$tmpdir/batch.out")"
  [ -d "$batch_session/ok-dossier" ] || err "batch lien : ok-dossier absent"
  [ ! -e "$outside/evasion" ] || err "batch lien : evasion creee hors racine"

  # Lot avec rmdir recursif : preflight, post-ordre, aucun fd conserve.
  mkdir -p "$batch_session/arb/sous"
  printf 'B1' > "$batch_session/arb/b1.png"
  printf 'B2' > "$batch_session/arb/sous/b2.png"
  printf 'TEMOIN' > "$batch_session/temoin.png"
  expected_recursive_batch="$(cat <<EOF
OK 1 $batch_real/arb/temoin.png
OK 2 $batch_real/arb
OK 3 $batch_real/apres-arb
BATCH: 3 ok, 0 erreur(s)
EOF
)"
  printf '%s' '{"type":"batch","ops":[{"type":"move","from":"temoin.png","to":"arb/temoin.png"},{"type":"rmdir","path":"arb","recursive":true},{"type":"mkdir","path":"apres-arb"}]}' \
    > "$batch_session/.atelier-files-request.json"
  rc=0
  ( cd "$batch_session" && "$wrapper_real" ) > "$tmpdir/batch.out" 2> "$tmpdir/batch.err" || rc=$?
  [ "$rc" -eq 0 ] || err "batch recursif : code $rc : $(cat "$tmpdir/batch.err")"
  if grep -q 'fuite de descripteurs' "$tmpdir/batch.err"; then
    err "batch recursif : fuite de descripteurs signalee : $(cat "$tmpdir/batch.err")"
  fi
  [ "$(cat "$tmpdir/batch.out")" = "$expected_recursive_batch" ] \
    || err "batch recursif : stdout inattendu : $(cat "$tmpdir/batch.out")"
  [ ! -e "$batch_session/arb" ] || err "batch recursif : dossier arb restant"
  [ -d "$batch_session/apres-arb" ] || err "batch recursif : apres-arb absent"

  # Lot avec rmdir recursif refuse (symlink) : rien supprime, l'operation
  # suivante tourne, code 1.
  mkdir -p "$batch_session/arb-lien"
  printf 'AVANT' > "$batch_session/arb-lien/avant.png"
  ln -s "$outside/secret.png" "$batch_session/arb-lien/lien.png"
  printf '%s' '{"type":"batch","ops":[{"type":"rmdir","path":"arb-lien","recursive":true},{"type":"mkdir","path":"apres-lien"}]}' \
    > "$batch_session/.atelier-files-request.json"
  rc=0
  ( cd "$batch_session" && "$wrapper_real" ) > "$tmpdir/batch.out" 2> "$tmpdir/batch.err" || rc=$?
  [ "$rc" -eq 1 ] || err "batch recursif refuse : code $rc (attendu 1)"
  if grep -q 'fuite de descripteurs' "$tmpdir/batch.err"; then
    err "batch recursif refuse : fuite de descripteurs signalee : $(cat "$tmpdir/batch.err")"
  fi
  grep -q '^ERR 1 ' "$tmpdir/batch.out" \
    || err "batch recursif refuse : ERR 1 absent : $(cat "$tmpdir/batch.out")"
  grep -Fqx "OK 2 $batch_real/apres-lien" "$tmpdir/batch.out" \
    || err "batch recursif refuse : OK 2 absent : $(cat "$tmpdir/batch.out")"
  [ -f "$batch_session/arb-lien/avant.png" ] \
    && [ -L "$batch_session/arb-lien/lien.png" ] \
    || err "batch recursif refuse : arbre-lien altere"
  [ -d "$batch_session/apres-lien" ] || err "batch recursif refuse : apres-lien absent"

  # Une seule operation invalide (traversee ou upload-*) refuse tout le lot,
  # sans rien executer, demande laissee en place.
  for bad in \
    '{"type":"batch","ops":[{"type":"mkdir","path":"ne-doit-pas"},{"type":"delete","path":"../evasion.png"}]}' \
    '{"type":"batch","ops":[{"type":"mkdir","path":"ne-doit-pas"},{"type":"delete","path":"upload-keep.png"}]}'; do
    printf '%s' "$bad" > "$batch_session/.atelier-files-request.json"
    rc=0
    ( cd "$batch_session" && "$wrapper_real" ) > "$tmpdir/batch.out" 2> "$tmpdir/batch.err" || rc=$?
    [ "$rc" -eq 1 ] || err "batch invalide : code $rc (attendu 1)"
    [ ! -e "$batch_session/ne-doit-pas" ] || err "batch invalide : operation executee"
    [ -f "$batch_session/upload-keep.png" ] || err "batch invalide : upload altere"
    [ -f "$batch_session/.atelier-files-request.json" ] \
      || err "batch invalide : demande consommee"
  done
  rm -f "$batch_session/.atelier-files-request.json"

  # Confinement : aucune creation hors racine depuis les tests precedents.
  outside_entries="$(find "$outside" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort | tr '\n' ',')"
  [ "$outside_entries" = "secret.png," ] \
    || err "confinement : contenu de outside inattendu : $outside_entries"
  [ -f "$real_session/upload-abc.png" ] || err "confinement : upload-abc.png altere"
else
  echo "node absent : exercices reels non executes (test continue)"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "atelier-files: arguments, cwd confine, schema jq, demande, environnement, node/script absents, confinement, operations mkdir/move/delete/rmdir et batch verifies"
