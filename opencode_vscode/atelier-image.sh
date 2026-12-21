#!/bin/bash -p
# /etc/atelier-image.sh — generation d'images pour l'atelier familial.
#
# Interface : atelier-image.sh (aucun argument).
#
# La demande est lue dans ./.atelier-image-request.json, dans le dossier de
# session courant (cwd). Ce dossier doit etre un sous-dossier direct de
# /data/atelier (un seul niveau, nom [A-Za-z0-9_-]+, jamais la racine
# elle-meme). La demande est un fichier regulier (pas un lien symbolique), de
# 65 536 octets au plus, validee par jq avant tout appel a Node, puis deplacee
# pour etre consommee (aucune relecture). En cas de refus, la demande reste en
# place.
#
# Schema accepte : {"type":"image","prompt":"...","name":"..."}
#   - prompt : 1 a 500 caracteres imprimables, sans octet de controle ;
#   - name   : optionnel, [A-Za-z0-9][A-Za-z0-9_-]{0,39} ;
# champs inconnus refuses, type different refuse.
#
# Le wrapper construit les arguments de /etc/atelier-image.mjs (chemin du JSON
# valide, type) et ne transmet aucun contenu non valide. Le jeton et l'identifiant
# de compte Cloudflare sont lus par /etc/atelier-image.mjs dans
# /data/options.json ; ils ne passent jamais par l'environnement ni argv.
#
# Sortie : le chemin absolu du PNG produit sur stdout ; erreurs sur stderr avec
# le prefixe [atelier-image], code 1.
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : on fige
# l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne.
# Environnement non herite (NODE_OPTIONS, NODE_PATH, jetons, proxies, etc.) :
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
SCRIPT=/etc/atelier-image.mjs
BROWSERS_DIR=/opt/ms-playwright
REQUEST_NAME=.atelier-image-request.json
MAX_REQUEST_BYTES=65536

JQ_PROGRAM=$(cat <<'JQ'
def fail($m): error($m);
def check_keys($o; $allowed; $lbl):
  if ($o | type) != "object" then fail($lbl + " : objet attendu")
  elif ((($o | keys_unsorted) - $allowed) | length) > 0 then
    fail($lbl + " : champ(s) inconnu(s): " + (((($o | keys_unsorted) - $allowed)) | join(",")))
  else $o end;
def check_type($r):
  if ($r | type) != "object" then fail("demande : objet JSON attendu")
  elif ($r | has("type") | not) then fail("type : champ requis")
  elif ($r.type | type) != "string" then fail("type : texte attendu")
  elif $r.type != "image" then fail("type : image attendu")
  else $r.type end;
def check_prompt($p):
  if ($p | type) != "string" then fail("prompt : texte attendu")
  elif ($p | length) < 1 then fail("prompt : texte vide")
  elif ($p | length) > 500 then fail("prompt : texte trop long (max 500 caracteres)")
  elif ($p | explode | all(. >= 32 and . != 127 and (. < 128 or . > 159))) then $p
  else fail("prompt : caracteres de controle interdits") end;
def check_name($r):
  if ($r | has("name")) then
    if ($r.name | type) != "string" then fail("name : texte attendu")
    elif ($r.name | test("^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$") | not) then
      fail("name : forme invalide (1 a 40 caracteres [A-Za-z0-9_-], debut alphanumerique)")
    else $r.name end
  else "" end;
. as $r
| (check_type($r)) as $type
| (check_keys($r; ["type","prompt","name"]; "image") | check_prompt($r.prompt) | true)
| ($r | check_name(.)) as $name
| [$type, $name, "ok"] | join("\n")
JQ
)

die() {
  printf '[atelier-image] erreur: %s\n' "$*" >&2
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
[ "${#fields[@]}" -eq 3 ] || die "validation interne : sortie jq inattendue"
type="${fields[0]}"
[ "${fields[2]}" = "ok" ] || die "validation interne : marqueur jq absent"
[ "$type" = "image" ] || die "type invalide: $type"

[ -f "$SCRIPT" ] || die "script de generation introuvable: $SCRIPT"
[ -d "$BROWSERS_DIR" ] || die "navigateurs Playwright absents ($BROWSERS_DIR) : image sans Chromium ?"
command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"

validated=""
cleanup() {
  if [ -n "$validated" ] && [ -f "$validated" ] && [ ! -L "$validated" ]; then
    rm -f -- "$validated" 2>/dev/null || true
  fi
}
trap cleanup EXIT
validated="$(mktemp -- "$out_dir/.atelier-image-request.XXXXXX.json")" \
  || die "impossible de preparer la demande validee"
mv -f -- "$req_real" "$validated" || die "impossible de consommer la demande"
chmod 600 -- "$validated" 2>/dev/null || true

cd "$out_dir" || die "dossier de session introuvable: $out_dir"
rc=0
node "$SCRIPT" "$validated" "$type" || rc=$?
if [ "$rc" -ne 0 ]; then
  die "generation d'image en echec (code $rc)"
fi
