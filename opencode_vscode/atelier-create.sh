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
# Types acceptes : pptx, chart, image, html, preview. Le wrapper construit les
# arguments de /etc/atelier-create.mjs (chemin du JSON valide, type, dossier
# de sortie, nom final) et ne transmet aucun contenu non valide.
#
# Sortie : les chemins absolus produits par Node sur stdout, un par ligne
# (pour preview, une derniere ligne REPORT: {json}) ; erreurs sur stderr avec
# le prefixe [atelier-create], code 1.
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
def check_svg($v; $lbl):
  check_bytes($v; $lbl; 131072)
  | ([$v | capture("<[sS][vV][gG]\\b(?<attrs>[^>]*)>")] | .[0]) as $tag
  | if $tag == null then $v
    else
      ([$tag.attrs | capture("(?i)\\bviewBox\\s*=\\s*[\"'](?<vb>[^\"']*)[\"']")] | .[0]) as $vbo
      | if $vbo == null then $v
        else
          ($vbo.vb | [splits("[\\s,]+") | select(length > 0)]) as $parts
          | if ($parts | length) != 4 then
              fail($lbl + " : viewBox invalide (4 nombres attendus)")
            elif ($parts | map(test("^[+-]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][+-]?[0-9]+)?$")) | any(. == false)) then
              fail($lbl + " : viewBox invalide (nombres attendus)")
            elif ($parts | map(tonumber) | any(isfinite == false)) then
              fail($lbl + " : viewBox invalide (nombres finis attendus)")
            elif (($parts[2] | tonumber) <= 0 or ($parts[3] | tonumber) <= 0) then
              fail($lbl + " : viewBox invalide (largeur et hauteur positives attendues)")
            else $v end
        end
    end;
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
def check_bool($v; $lbl):
  if ($v | type) != "boolean" then fail($lbl + " : booleen attendu") else $v end;
def check_color($v; $lbl):
  if ($v | type) != "string" then fail($lbl + " : couleur #rrggbb attendue")
  elif ($v | test("^#[0-9A-Fa-f]{6}$") | not) then fail($lbl + " : couleur #rrggbb attendue")
  else $v end;
def check_theme($t; $lbl):
  if ($t | type) == "string" then
    if (["foret","ocean","sable","nuit","futuriste","papier","nord","retro","aubergine","moka","solaire","ardoise"] | index($t)) == null then
      fail($lbl + " : theme inconnu: " + $t + " (foret, ocean, sable, nuit, futuriste, papier, nord, retro, aubergine, moka, solaire, ardoise)")
    else $t end
  else
  check_keys($t; ["primary","accent","background","text","font"]; $lbl)
  | (if ($t | has("primary")) then check_color($t.primary; $lbl + ".primary") else $t end)
  | (if ($t | has("accent")) then check_color($t.accent; $lbl + ".accent") else $t end)
  | (if ($t | has("background")) then check_color($t.background; $lbl + ".background") else $t end)
  | (if ($t | has("text")) then check_color($t.text; $lbl + ".text") else $t end)
  | (if ($t | has("font")) then
       if ($t.font | type) != "string" then fail($lbl + ".font : texte attendu")
       elif (["Inter","JetBrains Mono","DejaVu Sans","Liberation Sans","Liberation Serif"] | index($t.font)) == null then
         fail($lbl + ".font : police non autorisee")
       else $t.font end
     else $t end)
  end;
def check_relfile($v; $lbl; $exts):
  if ($v | type) != "string" then fail($lbl + " : texte attendu")
  elif ($v | length) < 1 or ($v | length) > 128 then
    fail($lbl + " : nom de fichier invalide (1 a 128 caracteres)")
  elif ($v | test("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$") | not) then
    fail($lbl + " : chemin relatif simple attendu")
  else
    ($v | split(".") | last | ascii_downcase) as $e
    | if ((($v | contains(".")) | not) or (($exts | index($e)) == null)) then
        fail($lbl + " : extension non supportee")
      else $v end
  end;
def check_type($r):
  if ($r | type) != "object" then fail("demande : objet JSON attendu")
  elif ($r | has("type") | not) then fail("type : champ requis")
  elif ($r.type | type) != "string" then fail("type : texte attendu")
  elif (["pptx","chart","image","html","preview"] | index($r.type)) == null then
    fail("type inconnu: " + $r.type)
  else $r.type end;
def check_name($r):
  if ($r | has("name")) then
    if ($r.name | type) != "string" then fail("name : texte attendu")
    elif (($r.name | test("^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$")) | not) then
      fail("name : forme invalide (1 a 40 caracteres [A-Za-z0-9_-], debut alphanumerique)")
    else $r.name end
  else "" end;
def check_bullet($b):
  if ($b | type) == "string" then check_str($b; "bullet"; 300)
  elif ($b | type) == "object" then
    check_keys($b; ["text","level"]; "bullet")
    | check_str($b.text; "bullet.text"; 300)
    | (if ($b | has("level")) then check_int($b.level; "bullet.level"; 0; 2) else $b end)
  else fail("bullet : texte ou objet {text, level} attendu") end;
def check_bullets($arr; $lbl):
  if ($arr | type) != "array" then fail($lbl + " : liste attendue")
  elif ($arr | length) > 12 then fail($lbl + " : 12 puces maximum")
  else ($arr | map(check_bullet(.))) end;
def check_image_ref($o; $lbl):
  if (($o | has("svg")) and ($o | has("file"))) then fail($lbl + " : svg ou file, pas les deux")
  elif ($o | has("svg")) then check_svg($o.svg; $lbl + ".svg")
  elif ($o | has("file")) then check_relfile($o.file; $lbl + ".file"; ["png","jpg","jpeg","webp","svg"])
  else fail($lbl + " : svg ou file requis") end;
def check_table_data($t; $lbl):
  (if ($t.headers | type) != "array" then fail($lbl + ".headers : liste attendue")
   elif ($t.headers | length) < 2 then fail($lbl + ".headers : 2 colonnes minimum")
   elif ($t.headers | length) > 6 then fail($lbl + ".headers : 6 colonnes maximum")
   else ($t.headers | map(check_str(.; $lbl + ".headers"; 120))) end) as $hs
  | if ($t.rows | type) != "array" then fail($lbl + ".rows : liste attendue")
    elif ($t.rows | length) < 1 then fail($lbl + ".rows : 1 ligne minimum")
    elif ($t.rows | length) > 20 then fail($lbl + ".rows : 20 lignes maximum")
    else ($t.rows | map(
      if (type) != "array" then fail($lbl + ".rows : liste de cellules attendue")
      elif (length) != ($hs | length) then fail($lbl + ".rows : nombre de cellules different de headers")
      else (map(check_str(.; $lbl + ".rows"; 120))) end
    )) end;
def check_table($s): check_table_data($s; "slide");
def check_labels($l):
  if ($l | type) != "array" then fail("labels : liste attendue")
  elif ($l | length) < 1 then fail("labels : au moins 1 etiquette")
  elif ($l | length) > 50 then fail("labels : 50 etiquettes maximum")
  else ($l | map(check_str(.; "labels"; 300))) end;
def check_dataset($d; $lbls_count; $idx):
  check_keys($d; ["label","values"]; "dataset[" + ($idx | tostring) + "]")
  | (if ($d | has("label")) then check_str($d.label; "dataset.label"; 300) else $d end)
  | if ($d.values | type) != "array" then fail("dataset.values : liste attendue")
    elif ($d.values | length) != $lbls_count then
      fail("dataset.values : longueur (" + ($d.values | length | tostring) + ") differente de labels (" + ($lbls_count | tostring) + ")")
    else ($d.values | map(check_num(.; "dataset.values"))) end;
def check_datasets($ds; $chart; $lbls_count):
  if ($ds | type) != "array" then fail("datasets : liste attendue")
  elif ($ds | length) < 1 then fail("datasets : au moins 1 serie")
  elif ($ds | length) > 3 then fail("datasets : 3 series maximum")
  elif (($chart == "pie" or $chart == "doughnut") and ($ds | length) != 1) then
    fail("datasets : les graphes pie et doughnut exigent exactement 1 serie")
  else ($ds | to_entries | map(check_dataset(.value; $lbls_count; .key))) end;
def check_palette($p):
  if ($p | type) != "array" then fail("palette : liste attendue")
  elif ($p | length) < 1 then fail("palette : au moins 1 couleur")
  elif ($p | length) > 8 then fail("palette : 8 couleurs maximum")
  else ($p | map(check_color(.; "palette"))) end;
def check_chart_options($r):
  (if ($r | has("xLabel")) then check_str($r.xLabel; "xLabel"; 100) else $r end)
  | (if ($r | has("yLabel")) then check_str($r.yLabel; "yLabel"; 100) else $r end)
  | (if ($r | has("unit")) then check_str($r.unit; "unit"; 20) else $r end)
  | (if ($r | has("legend")) then check_bool($r.legend; "legend") else $r end)
  | (if ($r | has("palette")) then check_palette($r.palette) else $r end)
  | (if ($r | has("width")) then check_int($r.width; "width"; 640; 2048) else $r end)
  | (if ($r | has("height")) then check_int($r.height; "height"; 480; 1536) else $r end)
  | (if ($r | has("scale")) then check_int($r.scale; "scale"; 1; 2) else $r end);
def check_chart_core($r; $lbl):
  (if ($r | has("title")) then check_str($r.title; "title"; 300) else $r end)
  | check_chart_options($r)
  | (if ($r.chart | type) != "string" then
       fail($lbl + " : bar, line, pie, doughnut, area ou stacked-bar attendu")
     elif (["bar","line","pie","doughnut","area","stacked-bar"] | index($r.chart)) == null then
       fail($lbl + " : bar, line, pie, doughnut, area ou stacked-bar attendu")
     else $r.chart end) as $ct
  | check_labels($r.labels)
  | check_datasets($r.datasets; $ct; ($r.labels | length));
def check_chart($r):
  check_keys($r; ["type","name","chart","title","xLabel","yLabel","unit","legend","palette","width","height","scale","labels","datasets"]; "chart")
  | check_chart_core($r; "chart");
def check_slide_chart($c):
  check_keys($c; ["chart","title","xLabel","yLabel","unit","legend","palette","width","height","scale","labels","datasets"]; "slide.chart")
  | check_chart_core($c; "slide.chart");
def check_slide($s):
  if ($s | type) != "object" then fail("slide : objet attendu")
  else
    (if ($s | has("layout")) then
       if ($s.layout | type) != "string" then fail("slide.layout : texte attendu")
       elif (["title","section","bullets","two-columns","image","image-text","quote","table","chart"] | index($s.layout)) == null then
         fail("slide.layout : title, section, bullets, two-columns, image, image-text, quote, table ou chart attendu")
       else $s.layout end
     else "bullets" end) as $layout
    | (["title","notes","layout"] + (
        if $layout == "bullets" then ["bullets"]
        elif $layout == "two-columns" then ["columns"]
        elif $layout == "image" then ["svg","file","caption"]
        elif $layout == "image-text" then ["svg","file","caption","bullets"]
        elif $layout == "quote" then ["text","author"]
        elif $layout == "table" then ["headers","rows"]
        elif $layout == "chart" then ["chart"]
        else [] end)) as $allowed
    | check_keys($s; $allowed; "slide")
    | (if ($layout == "title" or $layout == "section") then
         check_str($s.title; "slide.title"; 300)
       else
         (if ($s | has("title")) then check_str($s.title; "slide.title"; 300) else $s end)
       end)
    | (if ($s | has("notes")) then check_str($s.notes; "slide.notes"; 500) else $s end)
    | if $layout == "bullets" then
        (if ($s | has("bullets")) then check_bullets($s.bullets; "slide.bullets") else $s end)
      elif $layout == "two-columns" then
        (if ($s.columns | type) != "array" then fail("slide.columns : liste attendue")
         elif ($s.columns | length) < 2 then fail("slide.columns : 2 colonnes minimum")
         elif ($s.columns | length) > 3 then fail("slide.columns : 3 colonnes maximum")
         else ($s.columns | to_entries | map(
           .value as $c | .key as $i
           | check_keys($c; ["title","bullets"]; "slide.columns[" + ($i | tostring) + "]")
           | (if ($c | has("title")) then check_str($c.title; "column.title"; 300) else $c end)
           | if ($c | has("bullets")) then check_bullets($c.bullets; "column.bullets")
             else fail("column.bullets : liste attendue") end
         )) end)
      elif $layout == "image" then
        (check_image_ref($s; "slide")
         | (if ($s | has("caption")) then check_str($s.caption; "slide.caption"; 300) else $s end))
      elif $layout == "image-text" then
        (check_image_ref($s; "slide")
         | (if ($s | has("caption")) then check_str($s.caption; "slide.caption"; 300) else $s end)
         | (if ($s | has("bullets")) then check_bullets($s.bullets; "slide.bullets") else $s end))
      elif $layout == "quote" then
        ((if ($s | has("text")) then check_str($s.text; "slide.text"; 500)
          else fail("slide.text : texte requis pour quote") end)
         | (if ($s | has("author")) then check_str($s.author; "slide.author"; 200) else $s end))
      elif $layout == "table" then
        check_table($s)
      elif $layout == "chart" then
        (if ($s | has("chart")) then check_slide_chart($s.chart)
         else fail("slide.chart : objet requis pour le layout chart") end)
      else $s end
  end;
def check_slides($sl):
  if ($sl | type) != "array" then fail("slides : liste attendue")
  elif ($sl | length) < 1 then fail("slides : au moins 1 diapositive")
  elif ($sl | length) > 20 then fail("slides : 20 diapositives maximum")
  else ($sl | map(check_slide(.))) end;
def check_pptx($r):
  check_keys($r; ["type","name","title","subtitle","slides","theme"]; "pptx")
  | check_str($r.title; "title"; 300)
  | (if ($r | has("subtitle")) then check_str($r.subtitle; "subtitle"; 300) else $r end)
  | (if ($r | has("theme")) then check_theme($r.theme; "theme") else $r end)
  | check_slides($r.slides);
def check_image($r):
  check_keys($r; ["type","name","format","svg","width","height"]; "image")
  | (if ($r | has("format")) then
       if ($r.format | type) != "string" then fail("format : texte attendu")
       elif ($r.format != "png" and $r.format != "svg") then fail("format : png ou svg attendu")
       else $r.format end
     else "png" end)
  | check_svg($r.svg; "svg")
  | (if ($r | has("width")) then check_int($r.width; "width"; 200; 2048) else 1280 end)
  | (if ($r | has("height")) then check_int($r.height; "height"; 200; 2048) else 800 end);
def check_html_block($b; $i):
  check_keys($b; ["heading","paragraphs","bullets","image","table","callout"]; "blocks[" + ($i | tostring) + "]")
  | (if ($b | has("heading")) then check_str($b.heading; "block.heading"; 300) else $b end)
  | (if ($b | has("paragraphs")) then
       if ($b.paragraphs | type) != "array" then fail("block.paragraphs : liste attendue")
       elif ($b.paragraphs | length) < 1 then fail("block.paragraphs : 1 paragraphe minimum")
       elif ($b.paragraphs | length) > 20 then fail("block.paragraphs : 20 paragraphes maximum")
       else ($b.paragraphs | map(check_str(.; "block.paragraphs"; 400))) end
     else $b end)
  | (if ($b | has("bullets")) then
       if ($b.bullets | type) != "array" then fail("block.bullets : liste attendue")
       elif ($b.bullets | length) > 12 then fail("block.bullets : 12 puces maximum")
       else ($b.bullets | map(check_str(.; "block.bullets"; 300))) end
     else $b end)
  | (if ($b | has("image")) then
       check_keys($b.image; ["svg","file","caption"]; "block.image")
       | check_image_ref($b.image; "block.image")
       | (if ($b.image | has("caption")) then check_str($b.image.caption; "block.image.caption"; 300)
          else $b.image end)
     else $b end)
  | (if ($b | has("table")) then
       check_keys($b.table; ["headers","rows"]; "block.table")
       | check_table_data($b.table; "block.table")
     else $b end)
  | (if ($b | has("callout")) then check_str($b.callout; "block.callout"; 400) else $b end);
def check_html($r):
  if ($r | has("content")) then
    check_keys($r; ["type","name","content"]; "html")
    | check_bytes($r.content; "content"; 262144)
  else
    check_keys($r; ["type","name","title","subtitle","theme","blocks"]; "html")
    | check_str($r.title; "title"; 300)
    | (if ($r | has("subtitle")) then check_str($r.subtitle; "subtitle"; 300) else $r end)
    | (if ($r | has("theme")) then check_theme($r.theme; "theme") else $r end)
    | if ($r.blocks | type) != "array" then fail("blocks : liste attendue")
      elif ($r.blocks | length) < 1 then fail("blocks : 1 bloc minimum")
      elif ($r.blocks | length) > 20 then fail("blocks : 20 blocs maximum")
      else ($r.blocks | to_entries | map(check_html_block(.value; .key))) end
  end;
def check_preview($r):
  check_keys($r; ["type","name","source","pages","dpi","width","fullPage","scale"]; "preview")
  | check_relfile($r.source; "source"; ["html","htm","svg","png","jpg","jpeg","webp","pptx","odp"])
  | (if ($r | has("pages")) then
       if ($r.pages | type) != "array" then fail("pages : liste attendue")
       elif ($r.pages | length) < 1 then fail("pages : au moins 1 page")
       elif ($r.pages | length) > 20 then fail("pages : 20 pages maximum")
       elif (($r.pages | map(check_int(.; "pages"; 1; 10000)) | unique | length) != ($r.pages | length)) then
         fail("pages : page en double")
       else $r.pages end
     else $r end)
  | (if ($r | has("dpi")) then check_int($r.dpi; "dpi"; 72; 200) else $r end)
  | (if ($r | has("width")) then check_int($r.width; "width"; 320; 2048) else $r end)
  | (if ($r | has("fullPage")) then check_bool($r.fullPage; "fullPage") else $r end)
  | (if ($r | has("scale")) then check_int($r.scale; "scale"; 1; 2) else $r end);
. as $r
| (check_type($r)) as $type
| (check_name($r)) as $name
| (if $type == "pptx" then check_pptx($r)
   elif $type == "chart" then check_chart($r)
   elif $type == "image" then check_image($r)
   elif $type == "html" then check_html($r)
   else check_preview($r) end)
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
  preview) ;;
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
    preview) name=apercu ;;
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
  preview) ext=png ;;
esac

[ -f "$SCRIPT" ] || die "script de creation introuvable: $SCRIPT"
[ -d "$BROWSERS_DIR" ] || die "navigateurs Playwright absents ($BROWSERS_DIR) : image sans Chromium ?"
command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"

final_name="$name"
suffix=2
if [ "$type" = "preview" ]; then
  while [ -e "$out_dir/$final_name-1.png" ] || [ -L "$out_dir/$final_name-1.png" ]; do
    final_name="$name-$suffix"
    suffix=$((suffix + 1))
  done
else
  while [ -e "$out_dir/$final_name.$ext" ] || [ -L "$out_dir/$final_name.$ext" ]; do
    final_name="$name-$suffix"
    suffix=$((suffix + 1))
  done
fi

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
