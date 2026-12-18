#!/bin/bash -p
# /etc/playwright-capture.sh — captures visuelles locales (ADR-0046, ADR-0047).
#
# Interface :
#   playwright-capture.sh [deck [--only <liste>] [--no-mobile] [--reduced-motion]]
#   playwright-capture.sh page <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]
#   playwright-capture.sh pdf <fichier> [--pages <spec>] [--dpi <n>]
#   playwright-capture.sh office <fichier> [--pages <spec>] [--dpi <n>]
#   playwright-capture.sh -h|--help
#
# Sans sous-commande (ou si le premier argument commence par `-`), la commande
# est `deck` : comportement historique, script fixe
# /share/opencode/presentations/cyber-2026-12/capture/shoot.mjs.
#
# `page`, `pdf` et `office` passent par /etc/playwright-capture.mjs :
#   - page   : .html .htm .svg .png .jpg .jpeg .webp, rendu Chromium local,
#              aucune URL réseau ;
#   - pdf    : rendu Poppler (pdftoppm/pdfinfo), pages 1-based, 20 max ;
#   - office : .pptx/.odp, LibreOffice headless isole dans /tmp, puis Poppler.
# Le fichier est valide (realpath -e) : fichier regulier sous $WORKSPACE,
# jamais .git, extension conforme a la commande, symlink hors workspace refuse.
# Sortie : page, pdf et office ecrivent sous $WORKSPACE/captures/ ; deck garde
# ses sorties historiques sous presentations/cyber-2026-12/shots/. --out et
# --deck sont refuses. Aucune option inconnue, aucun doublon, aucun
# metacaractere.
#
# Navigateurs : PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright (image). Si le
# script, Node, Chromium, pdftoppm ou soffice manquent, le wrapper echoue avec
# un message clair ; il n'installe rien.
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

WORKSPACE=/share/opencode
SCRIPT=/share/opencode/presentations/cyber-2026-12/capture/shoot.mjs
GENERIC_SCRIPT=/etc/playwright-capture.mjs

OUT_DIR="$WORKSPACE/captures"
WS_REAL=""

usage_global() {
  cat <<'EOF'
usage: playwright-capture.sh [deck [--only <liste>] [--no-mobile] [--reduced-motion]]
       playwright-capture.sh page <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]
       playwright-capture.sh pdf <fichier> [--pages <spec>] [--dpi <n>]
       playwright-capture.sh office <fichier> [--pages <spec>] [--dpi <n>]
       playwright-capture.sh -h|--help

Commandes :
  deck     deck HTML cyber-2026-12 (comportement historique, sous-commande implicite)
  page     rendu Chromium d'un fichier local .html .htm .svg .png .jpg .jpeg .webp
  pdf      pages d'un PDF en PNG (pdftoppm, 20 pages max)
  office   diapositives .pptx/.odp en PNG (LibreOffice headless puis pdftoppm)

Sortie : page, pdf et office ecrivent sous /share/opencode/captures/ ;
deck ecrit sous presentations/cyber-2026-12/shots/ (inchange). Jamais /config.
EOF
}

usage_deck() {
  cat <<'EOF'
usage: playwright-capture.sh deck [--only <liste>] [--no-mobile] [--reduced-motion]
       playwright-capture.sh [--only <liste>] [--no-mobile] [--reduced-motion]

Capture le deck cyber-2026-12 via shoot.mjs. Options :
  --only <liste>     codes s01..s12 ou ids, separes par des virgules
  --no-mobile        capture bureau uniquement
  --reduced-motion   active prefers-reduced-motion: reduce
  -h, --help         affiche cette aide
--deck et --out sont refuses : le deck et la sortie sont fixes dans le workspace
(shots/ pour le deck, captures/ pour page, pdf et office).
EOF
}

usage_page() {
  cat <<'EOF'
usage: playwright-capture.sh page <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]

Rend un fichier local (.html .htm .svg .png .jpg .jpeg .webp) avec Chromium.
  --viewport <WxH>   viewport, defaut 1280x800, chaque cote entre 200 et 4096
  --full-page        capture de la page entiere
  --wait-ms <n>      attente apres chargement, 0 a 15000 ms
  -h, --help         affiche cette aide
Aucune URL reseau : les requetes hors file:/data:/blob: sont bloquees.
Sortie : /share/opencode/captures/.
EOF
}

usage_pdf() {
  cat <<'EOF'
usage: playwright-capture.sh pdf <fichier> [--pages <spec>] [--dpi <n>]

Convertit des pages d'un PDF local en PNG (Poppler/pdftoppm).
  --pages <spec>     pages 1-based : 1, 1-3, 2,4-5 ; 20 pages maximum
  --dpi <n>          resolution, defaut 110, entre 72 et 300
  -h, --help         affiche cette aide
Sortie : /share/opencode/captures/.
EOF
}

usage_office() {
  cat <<'EOF'
usage: playwright-capture.sh office <fichier> [--pages <spec>] [--dpi <n>]

Convertit un .pptx/.odp local en PNG (LibreOffice headless puis pdftoppm).
  --pages <spec>     pages 1-based : 1, 1-3, 2,4-5 ; 20 pages maximum
  --dpi <n>          resolution, defaut 110, entre 72 et 300
  -h, --help         affiche cette aide
Sortie : /share/opencode/captures/.
EOF
}

die() {
  printf '[playwright-capture] erreur: %s\n' "$*" >&2
  exit 1
}

validate_only() {
  local value="$1"
  [ -n "$value" ] || die "--only : liste vide"
  [ "${#value}" -le 200 ] || die "--only : liste trop longue"
  [[ "$value" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*(,[A-Za-z0-9][A-Za-z0-9_-]*)*$ ]] \
    || die "--only : liste invalide (codes ou ids separes par des virgules, sans virgule vide)"
}

require_int_range() {
  local label="$1" value="$2" min="$3" max="$4" n
  [[ "$value" =~ ^[0-9]{1,5}$ ]] || die "$label : valeur numerique invalide"
  n=$((10#$value))
  [ "$n" -ge "$min" ] && [ "$n" -le "$max" ] \
    || die "$label : hors bornes ($min-$max)"
  printf '%s' "$n"
}

validate_viewport() {
  local value="$1" w h
  [[ "$value" =~ ^[0-9]{1,4}x[0-9]{1,4}$ ]] \
    || die "--viewport : format attendu <largeur>x<hauteur> (ex. 1280x800)"
  w="${value%x*}"
  h="${value#*x}"
  w="$(require_int_range "--viewport largeur" "$w" 200 4096)" || exit 1
  h="$(require_int_range "--viewport hauteur" "$h" 200 4096)" || exit 1
  printf '%sx%s' "$w" "$h"
}

validate_pages_spec() {
  local spec="$1" part a b n p count=0 seen=","
  [[ "$spec" =~ ^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$ ]] \
    || die "--pages : specification invalide (ex. 1, 1-3, 2,4-5)"
  [ "${#spec}" -le 200 ] || die "--pages : specification trop longue"
  local parts=()
  IFS=',' read -r -a parts <<< "$spec"
  for part in "${parts[@]}"; do
    if [[ "$part" == *-* ]]; then
      a="${part%-*}"
      b="${part#*-}"
      [[ "$a" =~ ^[0-9]+$ && "$b" =~ ^[0-9]+$ ]] || die "--pages : plage invalide"
      a=$((10#$a))
      b=$((10#$b))
      [ "$a" -ge 1 ] && [ "$b" -ge "$a" ] || die "--pages : plage invalide"
      [ "$b" -le 10000 ] || die "--pages : page hors bornes"
      for ((p = a; p <= b; p++)); do
        case "$seen" in *",$p,"*) die "--pages : page $p en double" ;; esac
        seen="$seen$p,"
        count=$((count + 1))
        [ "$count" -le 20 ] || die "--pages : 20 pages maximum"
      done
    else
      [[ "$part" =~ ^[0-9]+$ ]] || die "--pages : page invalide"
      n=$((10#$part))
      [ "$n" -ge 1 ] || die "--pages : page 0 interdite"
      case "$seen" in *",$n,"*) die "--pages : page $n en double" ;; esac
      seen="$seen$n,"
      count=$((count + 1))
    fi
    [ "$count" -le 20 ] || die "--pages : 20 pages maximum"
  done
  printf '%s' "$spec"
}

validate_file() {
  local cmd="$1" raw="$2" allow_ext="$3" resolved ws base ext
  [ -n "$raw" ] || die "chemin manquant"
  case "$raw" in
    *[[:cntrl:]]*) die "chemin invalide (caractere de controle)" ;;
    *';'*|*'&'*|*'|'*|*'$'*|*'`'*|*"'"*|*'"'*|*'<'*|*'>'*|*'('*|*')'*|\
    *'{'*|*'}'*|*'['*|*']'*|*'*'*|*'?'*|*\\*|*'!'*|*'~'*|*'#'*)
      die "chemin invalide (metacaractere)" ;;
  esac
  case "$raw" in
    /*) ;;
    *) raw="$WORKSPACE/$raw" ;;
  esac
  resolved="$(realpath -e -- "$raw" 2>/dev/null)" || die "fichier introuvable: $raw"
  [ -f "$resolved" ] || die "pas un fichier regulier: $resolved"
  ws="$(realpath -e -- "$WORKSPACE" 2>/dev/null)" || die "workspace introuvable: $WORKSPACE"
  case "$resolved" in
    "$ws"/?*) ;;
    *) die "chemin hors du workspace: $resolved" ;;
  esac
  case "$resolved" in
    */.git|*/.git/*) die "chemin interdit (.git): $resolved" ;;
  esac
  base="${resolved##*/}"
  [ "$base" != "$resolved" ] || die "extension absente: $resolved"
  case "$base" in
    *.*) ext="${base##*.}" ;;
    *) die "extension absente: $resolved" ;;
  esac
  ext="$(printf '%s' "$ext" | tr '[:upper:]' '[:lower:]')"
  case " $allow_ext " in
    *" $ext "*) ;;
    *) die "extension non supportee pour $cmd: .$ext (attendu: $allow_ext)" ;;
  esac
  printf '%s' "$resolved"
}

prepare_out_dir() {
  local out_real
  WS_REAL="$(realpath -e -- "$WORKSPACE" 2>/dev/null)" \
    || die "workspace introuvable: $WORKSPACE"
  if [ -L "$OUT_DIR" ]; then
    die "dossier de sortie interdit (lien symbolique): $OUT_DIR"
  fi
  if [ -e "$OUT_DIR" ]; then
    [ -d "$OUT_DIR" ] || die "dossier de sortie invalide: $OUT_DIR"
  else
    mkdir -p -- "$OUT_DIR" || die "impossible de creer la sortie: $OUT_DIR"
  fi
  if [ -L "$OUT_DIR" ]; then
    die "dossier de sortie interdit (lien symbolique): $OUT_DIR"
  fi
  out_real="$(realpath -e -- "$OUT_DIR" 2>/dev/null)" \
    || die "dossier de sortie introuvable: $OUT_DIR"
  case "$out_real" in
    "$WS_REAL"/?*) ;;
    *) die "dossier de sortie hors du workspace: $out_real" ;;
  esac
  OUT_DIR="$out_real"
}

parse_deck_args() {
  local only_seen=0 no_mobile_seen=0 reduced_seen=0
  ARGS=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h|--help)
        usage_deck
        exit 0
        ;;
      --no-mobile)
        [ "$no_mobile_seen" -eq 0 ] || die "--no-mobile en double"
        ARGS+=("$1")
        no_mobile_seen=1
        shift
        ;;
      --reduced-motion)
        [ "$reduced_seen" -eq 0 ] || die "--reduced-motion en double"
        ARGS+=("$1")
        reduced_seen=1
        shift
        ;;
      --only)
        [ "$only_seen" -eq 0 ] || die "--only en double"
        [ "$#" -ge 2 ] || die "--only : valeur manquante"
        validate_only "$2"
        ARGS+=("--only" "$2")
        only_seen=1
        shift 2
        ;;
      --only=*)
        [ "$only_seen" -eq 0 ] || die "--only en double"
        validate_only "${1#--only=}"
        ARGS+=("--only" "${1#--only=}")
        only_seen=1
        shift
        ;;
      --deck|--deck=*|--out|--out=*)
        die "option interdite: le deck et le dossier de sortie sont fixes par le wrapper"
        ;;
      *)
        die "argument refuse (voir --help)"
        ;;
    esac
  done
}

parse_page_args() {
  local file="" file_seen=0 viewport_seen=0 full_seen=0 wait_seen=0
  local viewport="1280x800" wait_ms=""
  OPT_ARGS=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h|--help)
        usage_page
        exit 0
        ;;
      --deck|--deck=*|--out|--out=*)
        die "option interdite: la sortie est fixe ($OUT_DIR) et le deck passe par la sous-commande deck"
        ;;
      --full-page)
        [ "$full_seen" -eq 0 ] || die "--full-page en double"
        full_seen=1
        OPT_ARGS+=("--full-page")
        shift
        ;;
      --viewport)
        [ "$#" -ge 2 ] || die "--viewport : valeur manquante"
        [ "$viewport_seen" -eq 0 ] || die "--viewport en double"
        viewport="$(validate_viewport "$2")" || exit 1
        viewport_seen=1
        OPT_ARGS+=("--viewport" "$viewport")
        shift 2
        ;;
      --viewport=*)
        [ "$viewport_seen" -eq 0 ] || die "--viewport en double"
        viewport="$(validate_viewport "${1#--viewport=}")" || exit 1
        viewport_seen=1
        OPT_ARGS+=("--viewport" "$viewport")
        shift
        ;;
      --wait-ms)
        [ "$#" -ge 2 ] || die "--wait-ms : valeur manquante"
        [ "$wait_seen" -eq 0 ] || die "--wait-ms en double"
        wait_ms="$(require_int_range "--wait-ms" "$2" 0 15000)" || exit 1
        wait_seen=1
        OPT_ARGS+=("--wait-ms" "$wait_ms")
        shift 2
        ;;
      --wait-ms=*)
        [ "$wait_seen" -eq 0 ] || die "--wait-ms en double"
        wait_ms="$(require_int_range "--wait-ms" "${1#--wait-ms=}" 0 15000)" || exit 1
        wait_seen=1
        OPT_ARGS+=("--wait-ms" "$wait_ms")
        shift
        ;;
      -*)
        die "option inconnue: $1 (voir --help)"
        ;;
      *)
        [ "$file_seen" -eq 0 ] || die "un seul fichier attendu"
        file="$(validate_file page "$1" "html htm svg png jpg jpeg webp")" || exit 1
        file_seen=1
        shift
        ;;
    esac
  done
  [ "$file_seen" -eq 1 ] || die "fichier manquant: page <fichier> ..."
  ARGS=("$file" "${OPT_ARGS[@]}")
}

parse_pdf_like_args() {
  local cmd="$1"
  shift
  local file="" file_seen=0 pages_seen=0 dpi_seen=0 pages="" dpi=""
  OPT_ARGS=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h|--help)
        if [ "$cmd" = "pdf" ]; then usage_pdf; else usage_office; fi
        exit 0
        ;;
      --deck|--deck=*|--out|--out=*)
        die "option interdite: la sortie est fixe ($OUT_DIR)"
        ;;
      --pages)
        [ "$#" -ge 2 ] || die "--pages : valeur manquante"
        [ "$pages_seen" -eq 0 ] || die "--pages en double"
        pages="$(validate_pages_spec "$2")" || exit 1
        pages_seen=1
        OPT_ARGS+=("--pages" "$pages")
        shift 2
        ;;
      --pages=*)
        [ "$pages_seen" -eq 0 ] || die "--pages en double"
        pages="$(validate_pages_spec "${1#--pages=}")" || exit 1
        pages_seen=1
        OPT_ARGS+=("--pages" "$pages")
        shift
        ;;
      --dpi)
        [ "$#" -ge 2 ] || die "--dpi : valeur manquante"
        [ "$dpi_seen" -eq 0 ] || die "--dpi en double"
        dpi="$(require_int_range "--dpi" "$2" 72 300)" || exit 1
        dpi_seen=1
        OPT_ARGS+=("--dpi" "$dpi")
        shift 2
        ;;
      --dpi=*)
        [ "$dpi_seen" -eq 0 ] || die "--dpi en double"
        dpi="$(require_int_range "--dpi" "${1#--dpi=}" 72 300)" || exit 1
        dpi_seen=1
        OPT_ARGS+=("--dpi" "$dpi")
        shift
        ;;
      -*)
        die "option inconnue: $1 (voir --help)"
        ;;
      *)
        [ "$file_seen" -eq 0 ] || die "un seul fichier attendu"
        if [ "$cmd" = "pdf" ]; then
          file="$(validate_file pdf "$1" "pdf")" || exit 1
        else
          file="$(validate_file office "$1" "pptx odp")" || exit 1
        fi
        file_seen=1
        shift
        ;;
    esac
  done
  [ "$file_seen" -eq 1 ] || die "fichier manquant: $cmd <fichier> ..."
  ARGS=("$file" "${OPT_ARGS[@]}")
}

SUB=deck
if [ "$#" -gt 0 ]; then
  case "$1" in
    -h|--help)
      usage_global
      exit 0
      ;;
    deck)
      SUB=deck
      shift
      ;;
    page)
      SUB=page
      shift
      ;;
    pdf)
      SUB=pdf
      shift
      ;;
    office)
      SUB=office
      shift
      ;;
    -*)
      SUB=deck
      ;;
    *)
      die "sous-commande inconnue: $1 (voir --help)"
      ;;
  esac
fi

case "$SUB" in
  deck)
    parse_deck_args "$@"
    [ -f "$SCRIPT" ] || die "script de capture introuvable: $SCRIPT"
[ -d /opt/ms-playwright ] || die "navigateurs Playwright absents (/opt/ms-playwright) : image sans Chromium ?"
    command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"
    cd "$WORKSPACE" || die "workspace introuvable: $WORKSPACE"
    exec node "$SCRIPT" "${ARGS[@]}"
    ;;
  page)
    parse_page_args "$@"
    [ -f "$GENERIC_SCRIPT" ] || die "script de capture introuvable: $GENERIC_SCRIPT"
[ -d /opt/ms-playwright ] || die "navigateurs Playwright absents (/opt/ms-playwright) : image sans Chromium ?"
    command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"
    prepare_out_dir
    cd "$WORKSPACE" || die "workspace introuvable: $WORKSPACE"
    exec node "$GENERIC_SCRIPT" page --root "$WS_REAL" "${ARGS[@]}"
    ;;
  pdf)
    parse_pdf_like_args pdf "$@"
    [ -f "$GENERIC_SCRIPT" ] || die "script de capture introuvable: $GENERIC_SCRIPT"
    command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"
    command -v pdftoppm >/dev/null 2>&1 || die "pdftoppm introuvable (paquet poppler-utils) : image sans Poppler ?"
    command -v pdfinfo >/dev/null 2>&1 || die "pdfinfo introuvable (paquet poppler-utils) : image sans Poppler ?"
    prepare_out_dir
    cd "$WORKSPACE" || die "workspace introuvable: $WORKSPACE"
    exec node "$GENERIC_SCRIPT" pdf --root "$WS_REAL" "${ARGS[@]}"
    ;;
  office)
    parse_pdf_like_args office "$@"
    [ -f "$GENERIC_SCRIPT" ] || die "script de capture introuvable: $GENERIC_SCRIPT"
    command -v node >/dev/null 2>&1 || die "node introuvable : image sans Node 22 ?"
    command -v pdftoppm >/dev/null 2>&1 || die "pdftoppm introuvable (paquet poppler-utils) : image sans Poppler ?"
    command -v pdfinfo >/dev/null 2>&1 || die "pdfinfo introuvable (paquet poppler-utils) : image sans Poppler ?"
    command -v soffice >/dev/null 2>&1 || die "soffice introuvable (paquet libreoffice-impress) : image sans LibreOffice ?"
    prepare_out_dir
    cd "$WORKSPACE" || die "workspace introuvable: $WORKSPACE"
    exec node "$GENERIC_SCRIPT" office --root "$WS_REAL" "${ARGS[@]}"
    ;;
  *)
    die "sous-commande inconnue: $SUB"
    ;;
esac
