#!/bin/bash -p
# /etc/atelier-files.sh — organisation des fichiers de l'atelier familial.
#
# Interface : atelier-files.sh (aucun argument).
#
# La demande est lue dans ./.atelier-files-request.json, dans le dossier de
# session courant (cwd). Ce dossier doit etre un sous-dossier direct de
# /data/atelier (un seul niveau, nom [A-Za-z0-9_-]+, jamais la racine
# elle-meme). La demande est un fichier regulier (pas un lien symbolique), de
# 65 536 octets au plus, validee par jq avant tout appel a Node, puis deplacee
# pour etre consommee avant l'appel a Node (aucune relecture). Un refus de
# validation jq laisse la demande en place ; une fois validee et deplacee, un
# refus d'execution Node (cible existante, dossier non vide, lien, extension…)
# la consomme : il faut ecrire une nouvelle demande avant de reessayer.
#
# Types acceptes (champs inconnus refuses ; une operation simple par demande,
# ou un lot `batch` de 1 a 50 operations simples executees dans l'ordre) :
#   {"type":"mkdir","path":"exposes/abeilles"}
#   {"type":"move","from":"presentation.pptx","to":"exposes/abeilles.pptx"}
#   {"type":"delete","path":"exposes/vieux-brouillon.png"}
#   {"type":"rmdir","path":"exposes/vide"}
#   {"type":"rmdir","path":"exposes/abeilles","recursive":true}
#   {"type":"batch","ops":[{"type":"mkdir","path":"exposes"},{"type":"move","from":"presentation.pptx","to":"exposes/abeilles.pptx"}]}
# `rmdir` accepte un champ optionnel booleen strict `recursive` (defaut false).
# `recursive:false` supprime un dossier vide uniquement ; `recursive:true`
# supprime le dossier et tout son contenu, uniquement sur demande explicite de
# l'utilisateur, avec preflight complet avant toute suppression (refus si lien
# symbolique, type inattendu, nom cache ou upload-* a n'importe quel niveau,
# plafonds d'entrees et de profondeur), suppression post-ordre par
# /proc/self/fd et jamais un dossier protege. Les chemins sont relatifs au
# dossier de session : 1 a 4 segments, separateur
# `/`, chaque segment ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$, total 240 caracteres
# au plus ; aucun segment cache (commencant par `.`), aucun segment contenant
# `..` et aucun segment `upload-*` (pieces jointes protegees, a tout niveau). Le
# confinement (descripteurs, O_NOFOLLOW), les regles de type, d'extension et de
# dossier vide vivent dans /etc/atelier-files.mjs, qui revalide la demande.
#
# Sortie : pour une operation simple, le chemin absolu de la cible affectee
# (creee, destination ou supprimee) sur stdout, une ligne. Pour un lot `batch`,
# une ligne par operation (`OK <n> <chemin absolu>` ou `ERR <n> <message>`,
# n = index 1-based dans ops) puis `BATCH: <ok> ok, <erreurs> erreur(s)` ; code
# 0 si toutes les operations reussissent, 1 sinon (le wrapper signale l'echec
# sur stderr sans masquer stdout). Erreurs sur stderr avec le prefixe
# [atelier-files], code 1.
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : on fige
# l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne.
# Environnement non herite (NODE_OPTIONS, NODE_PATH, etc.) :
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

ATELIER_ROOT=/data/atelier
SCRIPT=/etc/atelier-files.mjs
REQUEST_NAME=.atelier-files-request.json
MAX_REQUEST_BYTES=65536

JQ_PROGRAM=$(cat <<'JQ'
def fail($m): error($m);
def check_keys($o; $allowed; $lbl):
  if ($o | type) != "object" then fail($lbl + " : objet attendu")
  elif ((($o | keys_unsorted) - $allowed) | length) > 0 then
    fail($lbl + " : champ(s) inconnu(s): " + (((($o | keys_unsorted) - $allowed)) | join(",")))
  else $o end;
def check_path($v; $lbl):
  if ($v | type) != "string" then fail($lbl + " : texte attendu")
  elif ($v | length) < 1 then fail($lbl + " : chemin vide")
  elif ($v | length) > 240 then fail($lbl + " : chemin trop long (max 240 caracteres)")
  elif ($v | contains("\\")) then fail($lbl + " : separateur interdit")
  else
    ($v | split("/")) as $segs
    | if ($segs | length) < 1 or ($segs | length) > 4 then
        fail($lbl + " : 1 a 4 segments attendus")
      elif ($segs | map(length == 0) | any) then
        fail($lbl + " : segment vide interdit")
      elif ($segs | map(startswith(".")) | any) then
        fail($lbl + " : segment cache interdit")
      elif ($segs | map(contains("..")) | any) then
        fail($lbl + " : segment .. interdit")
      elif ($segs | map(test("\\A[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\z")) | any(. == false)) then
        fail($lbl + " : segment invalide (1 a 64 caracteres, [A-Za-z0-9][A-Za-z0-9._-]*)")
      elif ($segs | map(startswith("upload-")) | any) then
        fail($lbl + " : segment upload-* interdit")
      else $v end
  end;
def pfx($l; $m): if $l == "" then $m else ($l + " : " + $m) end;
def label_for($l; $leaf): if $l == "" then $leaf else pfx($l; $leaf) end;
def check_simple($o; $l):
  if ($o | type) != "object" then fail(pfx($l; "objet attendu"))
  elif ($o | has("type") | not) then fail(pfx($l; "type : champ requis"))
  elif ($o.type | type) != "string" then fail(pfx($l; "type : texte attendu"))
  elif $o.type == "batch" then fail(pfx($l; "batch imbrique interdit"))
  elif (["mkdir","move","delete","rmdir"] | index($o.type)) == null then
    fail(pfx($l; "type inconnu: " + ($o.type | tostring)))
  elif $o.type == "mkdir" then
    (check_keys($o; ["type","path"]; label_for($l; "mkdir"))
     | check_path($o.path; label_for($l; "path"))
     | true)
  elif $o.type == "move" then
    (check_keys($o; ["type","from","to"]; label_for($l; "move"))
     | check_path($o.from; label_for($l; "from"))
     | check_path($o.to; label_for($l; "to"))
     | true)
  elif $o.type == "delete" then
    (check_keys($o; ["type","path"]; label_for($l; "delete"))
     | check_path($o.path; label_for($l; "path"))
     | true)
  else
    (check_keys($o; ["type","path","recursive"]; label_for($l; "rmdir"))
     | check_path($o.path; label_for($l; "path"))
     | if ($o | has("recursive")) then
         if ($o.recursive | type) != "boolean" then
           fail(label_for($l; "recursive") + " : booleen attendu")
         else true end
       else true end)
  end;
. as $r
| if ($r | type) != "object" then fail("demande : objet attendu")
  elif ($r | has("type") | not) then fail("type : champ requis")
  elif ($r.type | type) != "string" then fail("type : texte attendu")
  elif (["mkdir","move","delete","rmdir","batch"] | index($r.type)) == null then
    fail("type inconnu: " + $r.type)
  elif $r.type == "batch" then
    (check_keys($r; ["type","ops"]; "batch")
     | if ($r.ops | type) != "array" then fail("batch.ops : liste attendue")
       elif (($r.ops | length) < 1) or (($r.ops | length) > 50) then
         fail("batch.ops : 1 a 50 operations attendues")
       else
         ($r.ops | to_entries | map(
           .key as $i | .value as $op
           | ($op | type) as $t
           | if $t != "object" then
               fail("batch.ops[" + (($i + 1) | tostring) + "] : objet attendu")
             else
               check_simple($op; "batch.ops[" + (($i + 1) | tostring) + "]")
             end
         ) | length)
         | if . != ($r.ops | length) then fail("batch.ops : validation interne") else true end
       end)
  else
    check_simple($r; "")
  end
| [$r.type, "ok"] | join("\n")
JQ
)

die() {
  printf '[atelier-files] erreur: %s\n' "$*" >&2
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
  || die "demande trop volumineuse ($size octets, max $MAX_REQUEST_BYTES octets)"

if ! info="$(jq -r -e "$JQ_PROGRAM" "$req_real" 2>&1)"; then
  info="${info//$'\n'/ }"
  die "demande refusee: $info"
fi
mapfile -t fields <<< "$info"
[ "${#fields[@]}" -eq 2 ] || die "validation interne : sortie jq inattendue"
type="${fields[0]}"
[ "${fields[1]}" = "ok" ] || die "validation interne : marqueur jq absent"

case "$type" in
  mkdir) ;;
  move) ;;
  delete) ;;
  rmdir) ;;
  batch) ;;
  *) die "type invalide: $type" ;;
esac

[ -f "$SCRIPT" ] || die "script d'organisation introuvable: $SCRIPT"
command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"

validated=""
cleanup() {
  if [ -n "$validated" ] && [ -f "$validated" ] && [ ! -L "$validated" ]; then
    rm -f -- "$validated" 2>/dev/null || true
  fi
}
trap cleanup EXIT
validated="$(mktemp -- "$out_dir/.atelier-files-request.XXXXXX.json")" \
  || die "impossible de preparer la demande validee"
mv -f -- "$req_real" "$validated" || die "impossible de consommer la demande"
chmod 600 -- "$validated" 2>/dev/null || true

cd "$out_dir" || die "dossier de session introuvable: $out_dir"
rc=0
node "$SCRIPT" "$validated" "$type" "$out_dir" || rc=$?
if [ "$rc" -ne 0 ]; then
  die "organisation en echec (code $rc)"
fi
