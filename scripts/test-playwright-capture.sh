#!/usr/bin/env bash
# Test hermetique du wrapper opencode_vscode/playwright-capture.sh (ADR-0046,
# ADR-0047) : ni Node, ni Playwright, ni Chromium, ni Poppler, ni LibreOffice
# reels. Une copie du wrapper est adaptee (chemin du script deck, script
# generique, workspace, repertoire des navigateurs, PATH de test) avec des faux
# `node`, `pdftoppm`, `pdfinfo` et `soffice` qui journalisent leurs arguments et
# leur environnement.
#
# Cas couverts :
#   (a) retrocompatibilite deck : sans sous-commande, avec `deck` explicite,
#       options --only/--no-mobile/--reduced-motion, help global et par commande ;
#   (b) PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright pose par le wrapper, le
#       repertoire de travail est le workspace, et l'environnement herite
#       (NODE_OPTIONS, NODE_PATH, CHROMIUM_PATH) n'atteint pas Node ;
#   (c) options refusees sans appeler node : --deck, --out, option inconnue,
#       argument positionnel, --only invalide/en double, chemins hors workspace,
#       .git, symlink sortant, mauvaise extension, --viewport/--wait-ms/--pages/
#       --dpi invalides ou en double, metacaracteres ;
#   (d) script absent, script generique absent, navigateurs absents, pdftoppm ou
#       soffice absents : echec explicite, node non appele ;
#   (e) page/pdf/office valides : arguments transmis, sortie captures/, et la
#       syntaxe de playwright-capture.mjs verifiee avec node --check si dispo.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

src="opencode_vscode/playwright-capture.sh"
mjs="opencode_vscode/playwright-capture.mjs"
[ -f "$src" ] || { echo "wrapper introuvable : $src" >&2; exit 1; }
[ -f "$mjs" ] || { echo "script generique introuvable : $mjs" >&2; exit 1; }

if command -v node >/dev/null 2>&1; then
  node --check "$mjs" || { echo "playwright-capture.mjs: syntaxe invalide (node --check)" >&2; exit 1; }
fi

tmpdir="$(mktemp -d /tmp/playwright-capture-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
bindir="$tmpdir/bin"
mkdir -p "$bindir" "$tmpdir/workspace/.git" "$tmpdir/browsers"
log="$tmpdir/node.log"

# Le wrapper tourne avec un PATH reduit au seul dossier de test : aucune
# commande reelle de l'hote (soffice, pdftoppm, pdfinfo, node) n'est visible.
# On n'y lie que les utilitaires de base reellement appeles par le wrapper.
link_base() {
  local dir="$1" tool tool_path
  for tool in realpath tr mkdir cat; do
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
  printf 'BROWSERS=%s\n' "${PLAYWRIGHT_BROWSERS_PATH-}"
  printf 'CAPTURES=%s\n' "${CAPTURES_DIR-}"
  for v in NODE_OPTIONS NODE_PATH CHROMIUM_PATH; do
    printf 'ENV_%s=%s\n' "$v" "${!v-}"
  done
  for a in "$@"; do printf 'ARG=%s\n' "$a"; done
} > "__LOG__"
FAKE
sed -i "s|__LOG__|$log|" "$bindir/node"
chmod +x "$bindir/node"

for tool in pdftoppm pdfinfo soffice; do
  cat > "$bindir/$tool" <<'FAKE'
#!/bin/bash
exit 0
FAKE
  chmod +x "$bindir/$tool"
done

# Faux binaires pour les cas « binaire absent » : seuls les outils listes sont
# presents, le faux node est un lien vers celui du bindir de reference.
mk_bin_without() {
  local dir="$1" skip="$2" tool
  mkdir -p "$dir"
  link_base "$dir"
  ln -sf "$bindir/node" "$dir/node"
  for tool in pdftoppm pdfinfo soffice; do
    [ "$tool" = "$skip" ] && continue
    ln -sf "$bindir/$tool" "$dir/$tool"
  done
}

make_wrapper() {
  local out="$1" script_path="$2" browsers_dir="$3" generic_path="$4" path_bin="${5:-$bindir}"
  sed \
    -e "s|^PATH=/usr/local/sbin:.*|PATH=$path_bin|" \
    -e "s|^SCRIPT=.*|SCRIPT=$script_path|" \
    -e "s|^GENERIC_SCRIPT=.*|GENERIC_SCRIPT=$generic_path|" \
    -e "s|^WORKSPACE=.*|WORKSPACE=$tmpdir/workspace|" \
    -e "s|^\[ -d /opt/ms-playwright \]|[ -d $browsers_dir ]|" \
    "$src" > "$out"
  chmod +x "$out"
}

shoot="$tmpdir/shoot.mjs"
generic="$tmpdir/playwright-capture.mjs"
printf '%s\n' '// faux script de capture' > "$shoot"
printf '%s\n' '// faux script generique' > "$generic"
wrapper="$tmpdir/playwright-capture.sh"
make_wrapper "$wrapper" "$shoot" "$tmpdir/browsers" "$generic"

# Fichiers locaux du faux workspace.
: > "$tmpdir/workspace/demo.html"
: > "$tmpdir/workspace/page.htm"
: > "$tmpdir/workspace/diagram.svg"
: > "$tmpdir/workspace/photo.png"
: > "$tmpdir/workspace/photo.jpg"
: > "$tmpdir/workspace/photo.jpeg"
: > "$tmpdir/workspace/image.webp"
: > "$tmpdir/workspace/report.pdf"
: > "$tmpdir/workspace/slides.pptx"
: > "$tmpdir/workspace/slides.odp"
: > "$tmpdir/workspace/notes.txt"
: > "$tmpdir/workspace/.git/hook.html"
: > "$tmpdir/workspace/.git/config.pdf"
: > "$tmpdir/outside.html"
ln -s "$tmpdir/outside.html" "$tmpdir/workspace/escape.html"
ln -s "$tmpdir/workspace/demo.html" "$tmpdir/workspace/link-ok.html"
ws_real="$(realpath -e "$tmpdir/workspace")"

fail=0
err() {
  echo "erreur: $*" >&2
  fail=1
}

run_wrapper() {
  rc=0
  "$wrapper" "$@" > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
}

log_args() {
  grep '^ARG=' "$log" 2>/dev/null | sed 's/^ARG=//' | tr '\n' ' '
}

# Le PATH du wrapper de test ne contient que le bindir (hermetique).
grep -Fqx "PATH=$bindir" "$wrapper" \
  || err "(a) PATH de test non reduit au bindir : $(grep '^PATH=' "$wrapper" || true)"

# (a) et (b) : deck sans sous-commande (retrocompatible).
: > "$log"
run_wrapper --only s01,s05 --no-mobile --reduced-motion
[ "$rc" -eq 0 ] || err "(a) code $rc pour des options valides : $(cat "$tmpdir/err")"
[ -f "$log" ] || err "(a) node n'a pas ete appele"
grep -Fqx "CWD=$tmpdir/workspace" "$log" \
  || err "(b) repertoire de travail inattendu : $(grep '^CWD=' "$log" || true)"
grep -Fqx 'BROWSERS=/opt/ms-playwright' "$log" \
  || err "(b) PLAYWRIGHT_BROWSERS_PATH inattendu : $(grep '^BROWSERS=' "$log" || true)"
args="$(log_args)"
[ "$args" = "$shoot --only s01,s05 --no-mobile --reduced-motion " ] \
  || err "(a) arguments transmis inattendus : '$args'"

# (a) deck explicite.
: > "$log"
run_wrapper deck --only=s02 --no-mobile
[ "$rc" -eq 0 ] || err "(a) code $rc pour deck explicite : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$shoot --only s02 --no-mobile " ] \
  || err "(a) arguments transmis inattendus (deck --only=) : '$args'"

# (e) page valide : fichier relatif, options dans l'ordre, sortie captures/.
: > "$log"
run_wrapper page demo.html
[ "$rc" -eq 0 ] || err "(e) code $rc pour page demo.html : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic page --root $ws_real $tmpdir/workspace/demo.html " ] \
  || err "(e) arguments page inattendus : '$args'"
grep -Fqx 'CAPTURES=' "$log" \
  || err "(e) CAPTURES_DIR transmis a Node : $(grep '^CAPTURES=' "$log" || true)"
[ -d "$tmpdir/workspace/captures" ] || err "(e) dossier captures/ non cree"

: > "$log"
run_wrapper page ./diagram.svg --viewport 800x600 --full-page --wait-ms 250
[ "$rc" -eq 0 ] || err "(e) code $rc pour page svg : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic page --root $ws_real $tmpdir/workspace/diagram.svg --viewport 800x600 --full-page --wait-ms 250 " ] \
  || err "(e) arguments page svg inattendus : '$args'"

: > "$log"
run_wrapper page photo.png --viewport=200x200 --wait-ms=0
[ "$rc" -eq 0 ] || err "(e) code $rc pour page png : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic page --root $ws_real $tmpdir/workspace/photo.png --viewport 200x200 --wait-ms 0 " ] \
  || err "(e) arguments page png inattendus : '$args'"

for f in page.htm photo.jpg photo.jpeg image.webp; do
  : > "$log"
  run_wrapper page "$f"
  [ "$rc" -eq 0 ] || err "(e) code $rc pour page $f : $(cat "$tmpdir/err")"
  [ -s "$log" ] || err "(e) page $f : node n'a pas ete appele"
done
: > "$log"
run_wrapper page link-ok.html
[ "$rc" -eq 0 ] || err "(e) code $rc pour symlink interne : $(cat "$tmpdir/err")"

# (e) pdf et office valides.
: > "$log"
run_wrapper pdf report.pdf --pages 1-3,5 --dpi 150
[ "$rc" -eq 0 ] || err "(e) code $rc pour pdf : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic pdf --root $ws_real $tmpdir/workspace/report.pdf --pages 1-3,5 --dpi 150 " ] \
  || err "(e) arguments pdf inattendus : '$args'"

: > "$log"
run_wrapper pdf report.pdf
[ "$rc" -eq 0 ] || err "(e) code $rc pour pdf defaut : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic pdf --root $ws_real $tmpdir/workspace/report.pdf " ] \
  || err "(e) arguments pdf defaut inattendus : '$args'"

: > "$log"
run_wrapper office slides.pptx --pages=2,4-5 --dpi=110
[ "$rc" -eq 0 ] || err "(e) code $rc pour office pptx : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic office --root $ws_real $tmpdir/workspace/slides.pptx --pages 2,4-5 --dpi 110 " ] \
  || err "(e) arguments office pptx inattendus : '$args'"

: > "$log"
run_wrapper office slides.odp
[ "$rc" -eq 0 ] || err "(e) code $rc pour office odp : $(cat "$tmpdir/err")"
args="$(log_args)"
[ "$args" = "$generic office --root $ws_real $tmpdir/workspace/slides.odp " ] \
  || err "(e) arguments office odp inattendus : '$args'"

# (a) aide : global et par commande, sans appeler node.
for help_case in "--help" "deck --help" "page --help" "pdf --help" "office --help"; do
  : > "$log"
  # shellcheck disable=SC2086  # decoupage volontaire des cas
  run_wrapper $help_case
  [ "$rc" -eq 0 ] || err "(a) $help_case : code $rc (attendu 0)"
  [ ! -s "$log" ] || err "(a) $help_case : node a ete appele"
  [ -s "$tmpdir/out" ] || err "(a) $help_case : aide vide"
done
: > "$log"
run_wrapper --help
grep -q 'office <fichier>' "$tmpdir/out" || err "(a) --help ne liste pas office"
grep -q 'pdf <fichier>' "$tmpdir/out" || err "(a) --help ne liste pas pdf"
grep -q 'deck' "$tmpdir/out" || err "(a) --help ne liste pas deck"
run_wrapper page --help
grep -q 'page <fichier>' "$tmpdir/out" || err "(a) page --help sans page <fichier>"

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

: > "$log"
rc=0
env NODE_OPTIONS=--require=/tmp/x.js NODE_PATH=/tmp/modules CHROMIUM_PATH=/tmp/chromium \
  "$wrapper" page demo.html > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 0 ] || err "(b) page code $rc avec variables d'environnement : $(cat "$tmpdir/err")"
for v in NODE_OPTIONS NODE_PATH CHROMIUM_PATH; do
  grep -Fqx "ENV_$v=" "$log" \
    || err "(b) page $v transmis a node"
done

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

# deck (historique)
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
refuse "--no-mobile en double" --no-mobile --no-mobile
refuse "--reduced-motion en double" --reduced-motion --reduced-motion
refuse "--only metacaractere" --only 's01;id'
refuse "--only substitution" --only "s01,\$(id)"
refuse "--only traversee" --only ../s01
refuse "--only espace" --only 's01 s02'
refuse "--only puis --deck" --only s01 --deck /x
refuse "enchainement dans un argument" '--only s01 && id'
refuse "redirection dans un argument" '--only s01>out'
refuse "sous-commande inconnue" inconnue
refuse "deck --deck" deck --deck /x
refuse "deck --out" deck --out /tmp/x

# page : chemin, extension, options
refuse "page fichier manquant" page
refuse "page mauvais type" page notes.txt
refuse "page extension absente" page demo
refuse "page hors workspace relative" page ../outside.html
refuse "page hors workspace absolue" page "$tmpdir/outside.html"
refuse "page symlink sortant" page escape.html
refuse "page .git" page .git/hook.html
refuse "page fichier introuvable" page absent.html
refuse "page --out" page demo.html --out /tmp/x
refuse "page --out=" page demo.html --out=/tmp/x
refuse "page --deck" page demo.html --deck demo.html
refuse "page option inconnue" page demo.html --foo
refuse "page deux fichiers" page demo.html diagram.svg
refuse "page viewport trop petit" page demo.html --viewport 100x800
refuse "page viewport trop grand" page demo.html --viewport 1280x5000
refuse "page viewport invalide" page demo.html --viewport 1280X800
refuse "page viewport abc" page demo.html --viewport=abc
refuse "page viewport sans valeur" page demo.html --viewport
refuse "page viewport en double" page demo.html --viewport 800x600 --viewport 800x600
refuse "page wait-ms negatif" page demo.html --wait-ms -1
refuse "page wait-ms trop grand" page demo.html --wait-ms 15001
refuse "page wait-ms abc" page demo.html --wait-ms abc
refuse "page wait-ms sans valeur" page demo.html --wait-ms
refuse "page wait-ms en double" page demo.html --wait-ms 0 --wait-ms=10
refuse "page full-page en double" page demo.html --full-page --full-page
refuse "page metacaractere ;" page 'demo.html;id'
refuse "page metacaractere \$" page "demo\$(id).html"
refuse "page redirection" page 'demo.html>out'
refuse "page commentaire" page 'demo.html#x'

# pdf
refuse "pdf fichier manquant" pdf
refuse "pdf mauvaise extension" pdf demo.html
refuse "pdf notes" pdf notes.txt
refuse "pdf --out" pdf report.pdf --out /tmp/x
refuse "pdf option inconnue" pdf report.pdf --foo
refuse "pdf deux fichiers" pdf report.pdf notes.txt
refuse "pdf pages zero" pdf report.pdf --pages 0
refuse "pdf pages plage inversee" pdf report.pdf --pages 3-1
refuse "pdf pages plus de 20" pdf report.pdf --pages 1-21
refuse "pdf pages invalide" pdf report.pdf --pages 1,y
refuse "pdf pages sans valeur" pdf report.pdf --pages
refuse "pdf pages en double" pdf report.pdf --pages 1 --pages 2
refuse "pdf pages doublon" pdf report.pdf --pages 2,2
refuse "pdf pages doublon plage" pdf report.pdf --pages 1-3,2
refuse "pdf dpi trop bas" pdf report.pdf --dpi 71
refuse "pdf dpi trop haut" pdf report.pdf --dpi 301
refuse "pdf dpi abc" pdf report.pdf --dpi abc
refuse "pdf dpi sans valeur" pdf report.pdf --dpi
refuse "pdf dpi en double" pdf report.pdf --dpi 110 --dpi=120
refuse "pdf metacaractere" pdf 'report.pdf;id'

# office
refuse "office fichier manquant" office
refuse "office mauvaise extension" office report.pdf
refuse "office demo" office demo.html
refuse "office --out" office slides.pptx --out /tmp/x
refuse "office option inconnue" office slides.odp --foo
refuse "office pages plus de 20" office slides.pptx --pages 1-21
refuse "office dpi trop haut" office slides.pptx --dpi 400
refuse "office --deck" office slides.pptx --deck slides.pptx
refuse "office pages doublon" office slides.pptx --pages 2,2

# (c) dossier captures/ symlinke hors workspace : refus, node non appele.
rm -rf "$tmpdir/workspace/captures"
mkdir -p "$tmpdir/outside-captures"
ln -s "$tmpdir/outside-captures" "$tmpdir/workspace/captures"
refuse "captures symlink hors workspace" page demo.html
grep -q 'dossier de sortie interdit' "$tmpdir/err" \
  || err "(c) captures symlink : message absent : $(cat "$tmpdir/err")"
refuse "captures symlink hors workspace (pdf)" pdf report.pdf
rm -f "$tmpdir/workspace/captures"
mkdir -p "$tmpdir/workspace/captures"

# (d) script absent : erreur claire, node non appele.
missing_wrapper="$tmpdir/playwright-capture-missing-script.sh"
make_wrapper "$missing_wrapper" "$tmpdir/absent.mjs" "$tmpdir/browsers" "$generic"
: > "$log"
rc=0
"$missing_wrapper" --only s01 > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "(d) script absent : code $rc (attendu 1)"
grep -q 'script de capture introuvable' "$tmpdir/err" \
  || err "(d) script absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "(d) script absent : node a ete appele"

# (d) script generique absent : erreur claire pour page/pdf, node non appele.
missing_generic="$tmpdir/playwright-capture-missing-generic.sh"
make_wrapper "$missing_generic" "$shoot" "$tmpdir/browsers" "$tmpdir/absent.mjs"
for sub in "page demo.html" "pdf report.pdf" "office slides.pptx"; do
  : > "$log"
  rc=0
  # shellcheck disable=SC2086  # decoupage volontaire des cas
  "$missing_generic" $sub > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
  [ "$rc" -eq 1 ] || err "(d) script generique absent ($sub) : code $rc (attendu 1)"
  grep -q 'script de capture introuvable' "$tmpdir/err" \
    || err "(d) script generique absent ($sub) : message absent : $(cat "$tmpdir/err")"
  [ ! -s "$log" ] || err "(d) script generique absent ($sub) : node a ete appele"
done

# (d) navigateurs absents : erreur claire, node non appele (deck et page).
nobrowser_wrapper="$tmpdir/playwright-capture-no-browser.sh"
make_wrapper "$nobrowser_wrapper" "$shoot" "$tmpdir/absent-browsers" "$generic"
for sub in "--only s01" "page demo.html"; do
  : > "$log"
  rc=0
  # shellcheck disable=SC2086  # decoupage volontaire des cas
  "$nobrowser_wrapper" $sub > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
  [ "$rc" -eq 1 ] || err "(d) navigateurs absents ($sub) : code $rc (attendu 1)"
  grep -q 'navigateurs Playwright absents' "$tmpdir/err" \
    || err "(d) navigateurs absents ($sub) : message absent : $(cat "$tmpdir/err")"
  [ ! -s "$log" ] || err "(d) navigateurs absents ($sub) : node a ete appele"
done

# (d) pdftoppm puis pdfinfo puis soffice absents : message clair, node non appele.
bin_no_pdftoppm="$tmpdir/bin-no-pdftoppm"
mk_bin_without "$bin_no_pdftoppm" pdftoppm
nopop_wrapper="$tmpdir/playwright-capture-no-pdftoppm.sh"
make_wrapper "$nopop_wrapper" "$shoot" "$tmpdir/browsers" "$generic" "$bin_no_pdftoppm"
: > "$log"
rc=0
"$nopop_wrapper" pdf report.pdf > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "(d) pdftoppm absent : code $rc (attendu 1)"
grep -q 'pdftoppm introuvable' "$tmpdir/err" \
  || err "(d) pdftoppm absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "(d) pdftoppm absent : node a ete appele"

bin_no_pdfinfo="$tmpdir/bin-no-pdfinfo"
mk_bin_without "$bin_no_pdfinfo" pdfinfo
noinfo_wrapper="$tmpdir/playwright-capture-no-pdfinfo.sh"
make_wrapper "$noinfo_wrapper" "$shoot" "$tmpdir/browsers" "$generic" "$bin_no_pdfinfo"
: > "$log"
rc=0
"$noinfo_wrapper" pdf report.pdf > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "(d) pdfinfo absent : code $rc (attendu 1)"
grep -q 'pdfinfo introuvable' "$tmpdir/err" \
  || err "(d) pdfinfo absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "(d) pdfinfo absent : node a ete appele"

bin_no_soffice="$tmpdir/bin-no-soffice"
mk_bin_without "$bin_no_soffice" soffice
noso_wrapper="$tmpdir/playwright-capture-no-soffice.sh"
make_wrapper "$noso_wrapper" "$shoot" "$tmpdir/browsers" "$generic" "$bin_no_soffice"
: > "$log"
rc=0
"$noso_wrapper" office slides.pptx > "$tmpdir/out" 2> "$tmpdir/err" || rc=$?
[ "$rc" -eq 1 ] || err "(d) soffice absent : code $rc (attendu 1)"
grep -q 'soffice introuvable' "$tmpdir/err" \
  || err "(d) soffice absent : message absent : $(cat "$tmpdir/err")"
[ ! -s "$log" ] || err "(d) soffice absent : node a ete appele"

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "playwright-capture: deck, page, pdf, office, refus d'arguments, chemin confine et environnement verifies"
