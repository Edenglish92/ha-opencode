#!/bin/bash -p
# /etc/atelier-web.sh — acces web filtre pour l'atelier familial.
#
# Interface : atelier-web.sh (aucun argument).
#
# La demande est lue dans ./.atelier-web-request.json, dans le dossier de
# session courant (cwd). Ce dossier doit etre un sous-dossier direct de
# /data/atelier (un seul niveau, nom [A-Za-z0-9_-]+, jamais la racine
# elle-meme). La demande est un fichier regulier (pas un lien symbolique), de
# 65 536 octets au plus, validee par jq avant tout appel a Node, puis deplacee
# pour etre consommee (aucune relecture). En cas de refus, la demande reste en
# place.
#
# Types acceptes :
#   {"type":"search","query":"..."}  query : 1 a 200 caracteres imprimables,
#                                    sans octet de controle ;
#   {"type":"fetch","url":"https://..."}  URL https uniquement, 2 048
#                                    caracteres au plus, sans identifiants
#                                    user:pass@, sans IP litterale, sans port
#                                    autre que 443.
# Champs inconnus refuses.
#
# Le wrapper construit les arguments de /etc/atelier-web.mjs (chemin du JSON
# valide, type) et ne transmet aucun contenu non valide. Le filtrage (DNS
# familial Cloudflare for Families, adresses publiques uniquement, connexion
# epinglee sur l'IP resolue) et les bornes de reponse (12 resultats, sortie
# 20 000 / 12 000 caracteres, corps 1 Mio, 5 redirections, delai 15 s) vivent
# dans atelier-web.mjs.
#
# Sortie : le resultat sur stdout ; erreurs sur stderr avec le prefixe
# [atelier-web], code 1.
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : on fige
# l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne.
# Environnement non herite (NODE_OPTIONS, NODE_PATH, proxies, etc.) :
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
SCRIPT=/etc/atelier-web.mjs
REQUEST_NAME=.atelier-web-request.json
MAX_REQUEST_BYTES=65536

JQ_PROGRAM=$(cat <<'JQ'
def fail($m): error($m);
def check_keys($o; $allowed; $lbl):
  if ($o | type) != "object" then fail($lbl + " : objet attendu")
  elif ((($o | keys_unsorted) - $allowed) | length) > 0 then
    fail($lbl + " : champ(s) inconnu(s): " + (((($o | keys_unsorted) - $allowed)) | join(",")))
  else $o end;
def check_query($q):
  if ($q | type) != "string" then fail("query : texte attendu")
  elif ($q | length) < 1 then fail("query : texte vide")
  elif ($q | length) > 200 then fail("query : texte trop long (max 200 caracteres)")
  elif ($q | explode | all(. >= 32 and . != 127 and (. < 128 or . > 159))) then $q
  else fail("query : caracteres de controle interdits") end;
def check_url($u):
  if ($u | type) != "string" then fail("url : texte attendu")
  elif ($u | length) > 2048 then fail("url : trop longue (max 2048 caracteres)")
  elif ($u | test("^https://") | not) then fail("url : https obligatoire")
  elif ($u | test("[\\x00-\\x20\\x7f]")) then fail("url : caracteres interdits")
  else
    ($u | capture("^https://(?<auth>[^/?#]*)").auth) as $auth
    | if ($auth | length) == 0 then fail("url : hote manquant")
      elif ($auth | contains("@")) then fail("url : identifiants interdits")
      elif ($auth | test("[\\[\\]]")) then fail("url : adresse IP litterale interdite")
      elif ($auth | test(":")) then
        (if ($auth | test("^[^:]+:443$")) then ($auth | sub(":443$"; ""))
         else fail("url : port non autorise (443 seulement)") end)
      else $auth end
    | . as $host
    | if ($host | test("^[0-9.]+$")) then fail("url : adresse IP litterale interdite")
      elif ($host | test("^[0-9]+$")) then fail("url : adresse IP litterale interdite")
      elif ($host | test("^0[xX][0-9a-fA-F]+$")) then fail("url : adresse IP litterale interdite")
      elif ($host | test("^((0[xX][0-9a-fA-F]+|[0-9]+)\\.)+(0[xX][0-9a-fA-F]+|[0-9]+)\\.?$")) then
        fail("url : adresse IP litterale interdite")
      elif ($host | contains("%")) then fail("url : hote invalide")
      elif ($host | test("^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\\.?$") | not) then
        fail("url : hote invalide")
      else true end
  end;
def check_type($r):
  if ($r | type) != "object" then fail("demande : objet JSON attendu")
  elif ($r | has("type") | not) then fail("type : champ requis")
  elif ($r.type | type) != "string" then fail("type : texte attendu")
  elif (["search","fetch"] | index($r.type)) == null then fail("type inconnu: " + $r.type)
  else $r.type end;
. as $r
| (check_type($r)) as $type
| (if $type == "search" then
     (check_keys($r; ["type","query"]; "search") | check_query($r.query) | true)
   else
     (check_keys($r; ["type","url"]; "fetch") | check_url($r.url) | true)
   end)
| [$type, "ok"] | join("\n")
JQ
)

die() {
  printf '[atelier-web] erreur: %s\n' "$*" >&2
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
  search) ;;
  fetch) ;;
  *) die "type invalide: $type" ;;
esac

[ -f "$SCRIPT" ] || die "script web introuvable: $SCRIPT"
command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"

validated=""
cleanup() {
  if [ -n "$validated" ] && [ -f "$validated" ] && [ ! -L "$validated" ]; then
    rm -f -- "$validated" 2>/dev/null || true
  fi
}
trap cleanup EXIT
validated="$(mktemp -- "$out_dir/.atelier-web-request.XXXXXX.json")" \
  || die "impossible de preparer la demande validee"
mv -f -- "$req_real" "$validated" || die "impossible de consommer la demande"
chmod 600 -- "$validated" 2>/dev/null || true

cd "$out_dir" || die "dossier de session introuvable: $out_dir"
rc=0
node "$SCRIPT" "$validated" "$type" || rc=$?
if [ "$rc" -ne 0 ]; then
  die "requete web en echec (code $rc)"
fi
