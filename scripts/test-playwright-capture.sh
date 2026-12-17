#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/playwright-capture.sh (ADR-0046) :
# ni Node, ni Playwright, ni Chromium reels. Une copie du wrapper est adaptee
# (chemin du script, workspace, repertoire des navigateurs, PATH de test) avec
# un faux `node` qui journalise ses arguments et son environnement.
#
# Cas couverts :
#   (a) options acceptees : --only s01,s05, --only=..., --no-mobile,
#       --reduced-motion, -h ; arguments transmis tels quels, ordre conserve ;
#   (b) PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright pose par le wrapper, le
#       repertoire de travail est le workspace, et l'environnement herite
#       (NODE_OPTIONS, NODE_PATH, CHROMIUM_PATH) n'atteint pas Node ;
#   (c) options refusees sans appeler node : --deck, --out (et formes =),
#       option inconnue, argument positionnel, --only sans valeur, --only vide,
#       --only en double, jeton avec metacaractere, traversee (../), espace ;
#   (d) script absent et navigateurs absents : echec explicite, node non appele.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

src="opencode_vscode/playwright-capture.sh"
[ -f "$src" ] || { echo "wrapper introuvable : $src" >&2; exit 1; }

tmpdir="$(mktemp -d /tmp/playwright-capture-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
mkdir -p "$bindir" "$tmpdir/workspace" "$tmpdir/browsers"
log="$tmpdir/node.log"

cat > "$bindir/node" <<'FAKE'
#!/usr/bin/env bash
{
  printf 'CWD=%s\n' "$(pwd)"
  printf 'BROWSERS=%s\n' "${PLAYWRIGHT_BROWSERS_PATH-}"
  for v in NODE_OPTIONS NODE_PATH CHROMIUM_PATH; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  for a in "$@"; do printf 'ARG=%s\n' "$a"; done
} > "__LOG__"
FAKE
sed -i "s|__LOG__|$log|" "$bindir/node"
chmod +x "$bindir/node"

make_wrapper() {
  local out="$1" script_path="$2" browsers_dir="$3"
  sed \
    -e "s|^PATH=/usr/local/sbin:.*|PATH=$bindir:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^WORKSPACE=.*|WORKSPACE=$tmpdir/workspace|" \
    -e "s|^\[ -d /opt/ms-playwright \]|[ -d $browsers_dir ]|" \
    "$src" > "$out"
  chmod +x "$out"
}

shoot="$tmpdir/shoot.mjs"
printf '%s\n' '// faux script de capture' > "$shoot"
wrapper="$tmpdir/playwright-capture.sh"
make_wrapper "$wrapper" "$shoot" "$tmpdir/browsers"

fail=0
err() {
  echo "erreur: $*" >&2
  fail=1
}

run_wrapper() {
  rc=0
  "$wrapper" "$@" > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}

# (a) et (b) : options acceptees.
: > "$log"
run_wrapper --only s01,s05 --no-mobile --reduced-motion
[ "$rc" -eq 0 ] || err "(a) code $rc pour des options valides : $(cat "$tmpdir/err")"
[ -f "$log" ] || err "(a) node n'a pas ete appele"
grep -Fqx "CWD=$tmpdir/workspace" "$log" \
  || err "(b) repertoire de travail inattendu : $(grep '^CWD=' "$log" || true)"
grep -Fqx 'BROWSERS=/opt/ms-playwright' "$log" \
  || err "(b) PLAYWRIGHT_BROWSERS_PATH inattendu : $(grep '^BROWSERS=' "$log" || true)"
args="$(grep '^ARG=' "$log" | sed 's/^ARG=//' | tr '\n' ' ')"
[ "$args" = "$shoot --only s01,s05 --no-mobile --reduced-motion " ] \
  || err "(a) arguments transmis inattendus : '$args'"

: > "$log"
run_wrapper --only=s02 -h
[ "$rc" -eq 0 ] || err "(a) code $rc pour --only= et -h : $(cat "$tmpdir/err")"
args="$(grep '^ARG=' "$log" | sed 's/^ARG=//' | tr '\n' ' ')"
[ "$args" = "$shoot --only s02 -h " ] \
  || err "(a) arguments transmis inattendus (--only=, -h) : '$args'"

# (b) l'environnement herite est assaini : les variables posees par l'appelant
# ne parviennent pas a Node.
: > "$log"
run_wrapper_env() {
  rc=0
  env NODE_OPTIONS=--require=/tmp/x.js NODE_PATH=/tmp/modules CHROMIUM_PATH=/tmp/chromium \
    "$wrapper" --only s01 > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}
run_wrapper_env
[ "$rc" -eq 0 ] || err "(b) code $rc avec variables d'environnement posees : $(cat "$tmpdir/err")"
for v in NODE_OPTIONS NODE_PATH CHROMIUM_PATH; do
  grep -Fqx "ENV_$v=" "$log" \
    || err "(b) $v transmis a node : $(grep "^ENV_$v=" "$log" || true)"
done
grep -Fqx 'BROWSERS=/opt/ms-playwright' "$log" \
  || err "(b) PLAYWRIGHT_BROWSERS_PATH perdu apres assainissement"

# (c) options et arguments refuses : code 1, node jamais appele.
refuse() {
  local label="$1"; shift
  : > "$log"
  run_wrapper "$@"
  [ "$rc" -eq 1 ] || err "(c) $label : code $rc (attendu 1)"
  [ ! -s "$log" ] || err "(c) $label : node a ete appele"
  grep -q '^\[playwright-capture\] erreur:' "$tmpdir/err" \
    || err "(c) $label : message d'erreur absent : $(cat "$tmpdir/err")"
}
refuse "--deck" --deck /etc/passwd
refuse "--deck=" --deck=/etc/passwd
refuse "--out" --out /tmp/x
refuse "--out=" --out=/tmp/x
refuse "option inconnue" --foo
refuse "argument positionnel" s01
refuse "--only sans valeur" --only
refuse "--only vide" --only=
refuse "--only virgule finale" --only s01,
refuse "--only virgule finale (forme =)" --only=s01,
refuse "--only jeton vide intermediaire" --only s01,,s02
refuse "--only en double" --only s01 --only s02
refuse "--only separateur seul" --only ,
refuse "--only metacaractere" --only 's01;id'
refuse "--only substitution" --only "s01,\$(id)"
refuse "--only traversee" --only ../s01
refuse "--only espace" --only 's01 s02'
refuse "--only puis --deck" --only s01 --deck /x
refuse "enchainement dans un argument" '--only s01 && id'
refuse "redirection dans un argument" '--only s01>out'

# (d) script absent : erreur claire, node non appele.
missing_wrapper="$tmpdir/playwright-capture-missing-script.sh"
make_wrapper "$missing_wrapper" "$tmpdir/absent.mjs" "$tmpdir/browsers"
: > "$log"
rc=0
"$missing_wrapper" --only s01 > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "(d) script absent : code $rc (attendu 1)"
grep -q 'script de capture introuvable' "$tmpdir/err" \
  || err "(d) script absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "(d) script absent : node a ete appele"

# (d) navigateurs absents : erreur claire, node non appele.
nobrowser_wrapper="$tmpdir/playwright-capture-no-browser.sh"
make_wrapper "$nobrowser_wrapper" "$shoot" "$tmpdir/absent-browsers"
: > "$log"
rc=0
"$nobrowser_wrapper" --only s01 > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "(d) navigateurs absents : code $rc (attendu 1)"
grep -q 'navigateurs Playwright absents' "$tmpdir/err" \
  || err "(d) navigateurs absents : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "(d) navigateurs absents : node a ete appele"

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "playwright-capture: options acceptees, refus d'arguments, chemin fixe et environnement verifies"
