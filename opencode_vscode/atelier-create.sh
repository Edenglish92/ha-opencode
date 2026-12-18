#!/bin/bash -p
# /etc/atelier-create.sh — creation locale de fichiers pour l'atelier familial.
#
# Interface : atelier-create.sh (aucun argument).
#
# La demande est lue dans ./.atelier-request.json, dans le dossier de session
# courant (cwd). Ce dossier doit etre un sous-dossier direct de /data/atelier
# (un seul niveau, nom [A-Za-z0-9_-]+, jamais la racine elle-meme). La demande
# est un fichier regulier (pas un lien symbolique), de 2 097 152 octets (2 Mio)
# au plus, validee par jq avant tout appel a Node, puis deplacee pour etre consommee
# (aucune relecture). Les fichiers produits restent dans ce dossier de session.
#
# Types acceptes : pptx, chart, image, html. Le wrapper construit les
# arguments de /etc/atelier-create.mjs (chemin du JSON valide, type, dossier
# de sortie, nom final) et ne transmet aucun contenu non valide.
#
# Sortie : les chemins absolus produits par Node sur stdout, un par ligne ;
# erreurs sur stderr avec le prefixe [atelier-create], code 1.
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : on fige
# l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne.
# Environnement non herite (NODE_OPTIONS, NODE_PATH, CHROMIUM_PATH, etc.) :
# suppression de toutes les variables exportees sauf celles que bash manipule,
# puis des fonctions exportees.
while IFS= read -r v; do
  case "$v" in PATH|PWD|SHLVL|OLDPWD|_) continue ;; esac
  unset -v "$v" 2>/dev/null || true
done < <(compgen -e)
while IFS= read -r f; do
  unset -f "$f" 2>/dev/null || true
done < <(compgen -A function)
IFS=$' \t\n'
HOME=/data/home
export HOME
PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
export PLAYWRIGHT_BROWSERS_PATH

ATELIER_ROOT=/data/atelier
SCRIPT=/etc/atelier-create.mjs
BROWSERS_DIR=/opt/ms-playwright
REQUEST_NAME=.atelier-request.json
MAX_REQUEST_BYTES=2097152

JQ_PROGRAM=$(cat <<'JQ'
def fail($m): error($m);
def check_keys($o; $allowed; $lbl):
  if ($o | type) != "object" then fail($lbl + " : objet attendu")
  elif ((($o | keys_unsorted) - $allowed) | length) > 0 then
    fail($lbl + " : champ(s) inconnu(s): " + (((($o | keys_unsorted) - $allowed)) | join(",")))
  else $o end;
def check_str($v; $lbl; $max):
  if ($v | type) != "string" then fail($lbl + " : texte attendu")
  elif ($v | length) > $max then fail($lbl + " : texte trop long (max " + ($max | tostring) + " caracteres)")
  else $v end;
def check_bytes($v; $lbl; $max):
  if ($v | type) != "string" then fail($lbl + " : texte attendu")
  elif ($v | utf8bytelength) > $max then fail($lbl + " : trop volumineux (max " + ($max | tostring) + " octets)")
  else $v end;
def check_num($v; $lbl):
  if ($v | type) != "number" then fail($lbl + " : nombre attendu")
  elif ($v | isfinite) != true then fail($lbl + " : nombre fini attendu")
  elif $v < -1e12 or $v > 1e12 then fail($lbl + " : nombre hors bornes (|v| <= 1e12)")
  else $v end;
def check_int($v; $lbl; $min; $max):
  if ($v | type) != "number" then fail($lbl + " : nombre entier attendu")
  elif ($v | isfinite) != true then fail($lbl + " : nombre fini attendu")
  elif ($v | floor) != $v then fail($lbl + " : nombre entier attendu")
  elif $v < $min or $v > $max then
    fail($lbl + " : hors bornes (" + ($min | tostring) + "-" + ($max | tostring) + ")")
  else $v end;
def check_type($r):
  if ($r | type) != "object" then fail("demande : objet JSON attendu")
  elif ($r | has("type") | not) then fail("type : champ requis")
  elif ($r.type | type) != "string" then fail("type : texte attendu")
  elif (["pptx","chart","image","html"] | index($r.type)) == null then
    fail("type inconnu: " + $r.type)
  else $r.type end;
def check_name($r):
  if ($r | has("name")) then
    if ($r.name | type) != "string" then fail("name : texte attendu")
    elif (($r.name | test("^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$")) | not) then
      fail("name : forme invalide (1 a 40 caracteres [A-Za-z0-9_-], debut alphanumerique)")
    else $r.name end
  else "" end;
def check_slide($s):
  check_keys($s; ["title","bullets","notes"]; "slide")
  | (if ($s | has("title")) then check_str($s.title; "slide.title"; 300) else $s end)
  | (if ($s | has("notes")) then check_str($s.notes; "slide.notes"; 300) else $s end)
  | if ($s.bullets | type) != "array" then fail("slide.bullets : liste attendue")
    elif ($s.bullets | length) > 12 then fail("slide.bullets : 12 puces maximum")
    else ($s.bullets | map(check_str(.; "slide.bullets"; 300))) end;
def check_slides($sl):
  if ($sl | type) != "array" then fail("slides : liste attendue")
  elif ($sl | length) < 1 then fail("slides : au moins 1 diapositive")
  elif ($sl | length) > 20 then fail("slides : 20 diapositives maximum")
  else ($sl | map(check_slide(.))) end;
def check_pptx($r):
  check_keys($r; ["type","name","title","subtitle","slides"]; "pptx")
  | check_str($r.title; "title"; 300)
  | (if ($r | has("subtitle")) then check_str($r.subtitle; "subtitle"; 300) else $r end)
  | check_slides($r.slides);
def check_labels($l):
  if ($l | type) != "array" then fail("labels : liste attendue")
  elif ($l | length) < 1 then fail("labels : au moins 1 etiquette")
  elif ($l | length) > 50 then fail("labels : 50 etiquettes maximum")
  else ($l | map(check_str(.; "labels"; 300))) end;
def check_dataset($d; $chart; $lbls_count; $idx):
  check_keys($d; ["label","values"]; "datasets[" + ($idx | tostring) + "]")
  | (if ($d | has("label")) then check_str($d.label; "dataset.label"; 300) else $d end)
  | if ($d.values | type) != "array" then fail("dataset.values : liste attendue")
    elif ($d.values | length) != $lbls_count then
      fail("dataset.values : longueur (" + ($d.values | length | tostring) + ") differente de labels (" + ($lbls_count | tostring) + ")")
    else ($d.values | map(check_num(.; "dataset.values"))) end;
def check_datasets($ds; $chart; $lbls_count):
  if ($ds | type) != "array" then fail("datasets : liste attendue")
  elif ($ds | length) < 1 then fail("datasets : au moins 1 serie")
  elif ($ds | length) > 3 then fail("datasets : 3 series maximum")
  elif $chart == "pie" and ($ds | length) != 1 then
    fail("datasets : le graphe pie exige exactement 1 serie")
  else ($ds | to_entries | map(check_dataset(.value; $chart; $lbls_count; .key))) end;
def check_chart($r):
  check_keys($r; ["type","name","chart","title","labels","datasets"]; "chart")
  | (if ($r | has("title")) then check_str($r.title; "title"; 300) else $r end)
  | (if ($r.chart | type) != "string" then fail("chart : bar, line ou pie attendu")
     elif (["bar","line","pie"] | index($r.chart)) == null then fail("chart : bar, line ou pie attendu")
     else $r.chart end)
  | check_labels($r.labels)
  | check_datasets($r.datasets; $r.chart; ($r.labels | length));
def check_image($r):
  check_keys($r; ["type","name","format","svg","width","height"]; "image")
  | (if ($r | has("format")) then
       if ($r.format | type) != "string" then fail("format : texte attendu")
       elif ($r.format != "png" and $r.format != "svg") then fail("format : png ou svg attendu")
       else $r.format end
     else "png" end)
  | check_bytes($r.svg; "svg"; 131072)
  | (if ($r | has("width")) then check_int($r.width; "width"; 200; 2048) else 1280 end)
  | (if ($r | has("height")) then check_int($r.height; "height"; 200; 2048) else 800 end);
def check_html($r):
  check_keys($r; ["type","name","content"]; "html")
  | check_bytes($r.content; "content"; 262144);
. as $r
| (check_type($r)) as $type
| (check_name($r)) as $name
| (if $type == "pptx" then check_pptx($r)
   elif $type == "chart" then check_chart($r)
   elif $type == "image" then check_image($r)
   else check_html($r) end)
| (if $type == "image" then (if ($r | has("format")) then $r.format else "png" end) else "" end) as $fmt
| [$type, $name, $fmt, "ok"] | join("\n")
JQ
)

die() {
  printf '[atelier-create] erreur: %s\n' "$*" >&2
  exit 1
}

if [ "$#" -gt 0 ]; then
  die "aucun argument attendu : la demande passe par $REQUEST_NAME"
fi

root_real="$(realpath -e -- "$ATELIER_ROOT" 2>/dev/null)" \
  || die "racine introuvable: $ATELIER_ROOT"
[ -d "$root_real" ] || die "racine invalide: $ATELIER_ROOT"
cwd="$(realpath -e -- . 2>/dev/null)" || die "dossier de session introuvable"
case "$cwd" in
  "$root_real"/?*) ;;
  *) die "dossier de session hors de $ATELIER_ROOT: $cwd" ;;
esac
account="${cwd#"$root_real"/}"
[[ "$account" =~ ^[A-Za-z0-9_-]+$ ]] \
  || die "dossier de session invalide (un seul niveau, nom [A-Za-z0-9_-]+): $cwd"
out_dir="$cwd"

req="$out_dir/$REQUEST_NAME"
[ -e "$req" ] || [ -L "$req" ] || die "demande absente: $REQUEST_NAME"
[ ! -L "$req" ] || die "demande interdite (lien symbolique): $REQUEST_NAME"
[ -f "$req" ] || die "demande invalide (fichier regulier attendu): $REQUEST_NAME"
req_real="$(realpath -e -- "$req" 2>/dev/null)" || die "demande introuvable: $REQUEST_NAME"
[ "$req_real" = "$req" ] || die "demande hors du dossier de session: $req_real"
size="$(stat -c %s -- "$req_real" 2>/dev/null)" || die "taille de la demande illisible"
[[ "$size" =~ ^[0-9]+$ ]] || die "taille de la demande invalide"
[ "$size" -le "$MAX_REQUEST_BYTES" ] \
  || die "demande trop volumineuse ($size octets, max $MAX_REQUEST_BYTES octets / 2 Mio)"

if ! info="$(jq -r -e "$JQ_PROGRAM" "$req_real" 2>&1)"; then
  info="${info//$'\n'/ }"
  die "demande refusee: $info"
fi
mapfile -t fields <<< "$info"
[ "${#fields[@]}" -eq 4 ] || die "validation interne : sortie jq inattendue"
type="${fields[0]}"
name="${fields[1]}"
fmt="${fields[2]}"
[ "${fields[3]}" = "ok" ] || die "validation interne : marqueur jq absent"

case "$type" in
  pptx) ;;
  chart) ;;
  image) ;;
  html) ;;
  *) die "type invalide: $type" ;;
esac
if [ -n "$name" ]; then
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$ ]] || die "nom invalide: $name"
else
  case "$type" in
    pptx) name=presentation ;;
    chart) name=graphique ;;
    image) name=image ;;
    html) name=page ;;
  esac
fi
case "$type" in
  pptx) ext=pptx ;;
  chart) ext=png ;;
  image)
    case "$fmt" in
      png|svg) ext="$fmt" ;;
      *) die "format invalide: $fmt" ;;
    esac
    ;;
  html) ext=html ;;
esac

[ -f "$SCRIPT" ] || die "script de creation introuvable: $SCRIPT"
[ -d "$BROWSERS_DIR" ] || die "navigateurs Playwright absents ($BROWSERS_DIR) : image sans Chromium ?"
command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"

final_name="$name"
suffix=2
while [ -e "$out_dir/$final_name.$ext" ] || [ -L "$out_dir/$final_name.$ext" ]; do
  final_name="$name-$suffix"
  suffix=$((suffix + 1))
done

validated=""
cleanup() {
  if [ -n "$validated" ] && [ -f "$validated" ] && [ ! -L "$validated" ]; then
    rm -f -- "$validated" 2>/dev/null || true
  fi
}
trap cleanup EXIT
validated="$(mktemp -- "$out_dir/.atelier-request.XXXXXX.json")" \
  || die "impossible de preparer la demande validee"
mv -f -- "$req_real" "$validated" || die "impossible de consommer la demande"
chmod 600 -- "$validated" 2>/dev/null || true

cd "$out_dir" || die "dossier de session introuvable: $out_dir"
rc=0
node "$SCRIPT" "$validated" "$type" "$out_dir" "$final_name" || rc=$?
if [ "$rc" -ne 0 ]; then
  die "creation en echec (code $rc)"
fi
