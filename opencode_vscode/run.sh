#!/usr/bin/env bash
set -euo pipefail

OPTIONS=/data/options.json
# Mode famille : profil dedie (sans tunnel VS Code, sans /share ni /config).
FAMILY_MODE="$(jq -r '.family_mode // false' "$OPTIONS")"
# L'agent atelier n'est livre que par le profil famille : defaut false pour ne
# pas l'ajouter aux deux profils existants.
ATELIER_AGENT="$(jq -r 'if .atelier_agent_enabled == true then "true" else "false" end' "$OPTIONS")"
if [ "$FAMILY_MODE" = "true" ] && [ "$ATELIER_AGENT" != "true" ]; then
  echo "[erreur] 'atelier_agent_enabled' ne peut pas etre false en mode famille"
  exit 1
fi
TUNNEL_NAME="$(jq -r '.tunnel_name // "opencode"' "$OPTIONS")"
ACCEPT="$(jq -r '.accept_license // false' "$OPTIONS")"
PASSWORD="$(jq -r '.opencode_password // ""' "$OPTIONS")"
PUBLIC_URL="$(jq -r '.public_url // ""' "$OPTIONS")"
MCP_URL="$(jq -r '.ha_mcp_url // ""' "$OPTIONS")"
# Portail famille : lus ici, jamais exportes ni passes en argument au serveur
# (family-portal.mjs relit /data/options.json lui-meme).
PORTAL_PORT="$(jq -r '.portal_port // 4097' "$OPTIONS")"
PORTAL_ADMIN_PASSWORD="$(jq -r '.portal_admin_password // ""' "$OPTIONS")"
# Pin livre par l'image : source unique de la version par defaut (ADR-0037).
# Une option vide suit ce pin ; une valeur explicite (x.y.z, latest) gagne.
OC_PIN="2.6.7"
OC_VERSION_OPT="$(jq -r '.opencode_version // ""' "$OPTIONS")"
DEFAULT_AGENT_OPT="$(jq -r '.default_agent // ""' "$OPTIONS")"
DEFAULT_MODEL_OPT="$(jq -r '.default_model // ""' "$OPTIONS")"
# Agents integres : 'read_only' desactive build et general (ecriture hors
# workspace et acces large), laisse plan et explore (lecture seule) et les trois
# agents masques. Toute autre valeur, absente comprise, ecrit disabled: false :
# un `true` residuel d un demarrage en read_only est donc efface.
BUILTIN_AGENTS="$(jq -r '.builtin_agents // "full"' "$OPTIONS")"
BUILTIN_READ_ONLY=false
if [ "$BUILTIN_AGENTS" = "read_only" ]; then
  BUILTIN_READ_ONLY=true
fi
# jq '//' traite false comme absent : comparer explicitement pour garder le defaut vrai
HARDEN_DENY_SECRETS="$(jq -r 'if .hardening_deny_secrets == false then "false" else "true" end' "$OPTIONS")"
HARDEN_ASK_CONFIG="$(jq -r 'if .hardening_ask_config_edit == true then "true" else "false" end' "$OPTIONS")"
HARDEN_ASK_SHELL="$(jq -r 'if .hardening_ask_shell == true then "true" else "false" end' "$OPTIONS")"
SEED_AGENTS_MD="$(jq -r 'if .seed_agents_md == false then "false" else "true" end' "$OPTIONS")"
INSTALL_OC_EXT="$(jq -r 'if .install_opencode_extension == false then "false" else "true" end' "$OPTIONS")"
ASSIST_AGENT="$(jq -r 'if .assist_agent_enabled == false then "false" else "true" end' "$OPTIONS")"
RETRIEVAL_AGENT="$(jq -r 'if .retrieval_agent_enabled == false then "false" else "true" end' "$OPTIONS")"
REVIEWER_AGENT="$(jq -r 'if .reviewer_agent_enabled == false then "false" else "true" end' "$OPTIONS")"
ORCHESTRATOR_AGENT="$(jq -r 'if .orchestrator_agent_enabled == false then "false" else "true" end' "$OPTIONS")"
# En mode famille, l'agent par defaut est atelier, sans dependre d une option.
if [ "$FAMILY_MODE" = "true" ]; then
  DEFAULT_AGENT_OPT="atelier"
fi
# Un orchestrator desactive ne peut pas rester l'agent par defaut : repli sur plan.
if [ "$ORCHESTRATOR_AGENT" = "false" ] && [ "$DEFAULT_AGENT_OPT" = "orchestrator" ]; then
  DEFAULT_AGENT_OPT="plan"
  echo "[opencode] orchestrator desactive : default_agent replie sur plan"
fi
# Filet pour une option absente (null) : le Supervisor ecrit normalement les
# defauts de config.yaml dans options.json. Le profil ro est le seul a livrer
# coder, ha-writer, git-writer, github-writer et memory-writer a false ; le
# profil standard les livre a true.
RO_PROFILE=false
config_opts="$(sed -n 's|^[^ ]* /config [^ ]* \([^ ]*\).*|\1|p' /proc/mounts | head -n1)"
case ",$config_opts," in
  *,ro,*) RO_PROFILE=true ;;
esac
CODER_DEFAULT=true
HA_WRITER_DEFAULT=true
GIT_WRITER_DEFAULT=true
GITHUB_WRITER_DEFAULT=true
MEMORY_WRITER_DEFAULT=true
if [ "$RO_PROFILE" = "true" ]; then
  CODER_DEFAULT=false
  HA_WRITER_DEFAULT=false
  GIT_WRITER_DEFAULT=false
  GITHUB_WRITER_DEFAULT=false
  MEMORY_WRITER_DEFAULT=false
fi
CODER_AGENT="$(jq -r --argjson d "$CODER_DEFAULT" 'if .coder_agent_enabled == null then $d elif .coder_agent_enabled == false then false else true end' "$OPTIONS")"
HA_WRITER_AGENT="$(jq -r --argjson d "$HA_WRITER_DEFAULT" 'if .ha_writer_agent_enabled == null then $d elif .ha_writer_agent_enabled == false then false else true end' "$OPTIONS")"
GIT_WRITER_AGENT="$(jq -r --argjson d "$GIT_WRITER_DEFAULT" 'if .git_writer_agent_enabled == null then $d elif .git_writer_agent_enabled == false then false else true end' "$OPTIONS")"
GITHUB_WRITER_AGENT="$(jq -r --argjson d "$GITHUB_WRITER_DEFAULT" 'if .github_writer_agent_enabled == null then $d elif .github_writer_agent_enabled == false then false else true end' "$OPTIONS")"
MEMORY_WRITER_AGENT="$(jq -r --argjson d "$MEMORY_WRITER_DEFAULT" 'if .memory_writer_agent_enabled == null then $d elif .memory_writer_agent_enabled == false then false else true end' "$OPTIONS")"
# Le verificateur de doc n'ecrit rien : livre dans les deux profils.
DOCS_CHECKER_AGENT="$(jq -r 'if .docs_checker_agent_enabled == false then "false" else "true" end' "$OPTIONS")"
# L'agent de captures n'ecrit rien hors du workspace (wrapper borne) : livre dans les deux profils.
PLAYWRIGHT_AGENT="$(jq -r 'if .playwright_agent_enabled == false then "false" else "true" end' "$OPTIONS")"
# L'agent image n'ecrit que dans /share/opencode/images (wrapper borne) : actif
# seulement si l'option vaut explicitement true (profil rw par config.yaml ;
# absent = false).
IMAGE_AGENT="$(jq -r 'if .image_agent_enabled == true then "true" else "false" end' "$OPTIONS")"
# Chemins sensibles propres a l'installation (fichiers de secrets d'autres
# add-ons, par exemple) : refuses en lecture et en ecriture. Seuls les chemins
# absolus sont acceptes ; les autres sont signales et ignores.
EXTRA_DENY_PATHS="$(jq -c '[ (.hardening_deny_paths // [])[] | select(type == "string" and startswith("/")) ]' "$OPTIONS")"
EXTRA_DENY_DROPPED="$(jq -c '[ (.hardening_deny_paths // [])[] | select(type != "string" or (startswith("/") | not)) ]' "$OPTIONS")"

# Le refus des ecritures ha-mcp doit etre ecrit a chaque demarrage, meme si
# toutes les options sont desactivees : c est la barriere qui empeche une
# session Plan d ecrire via ha-mcp. Sans ce declencheur, le bloc jq serait
# saute et le refus absent.
HA_WRITE_RULES=true

if [ -z "$PASSWORD" ]; then
  echo "[erreur] Renseigne 'opencode_password' dans la configuration de l'app, puis redemarre."
  exit 1
fi

# Un mot de passe partage protege une API qui peut lire /config et piloter
# Home Assistant : refuser les valeurs courtes plutot que de les tolerer.
MIN_PASSWORD_LENGTH=16
if [ "${#PASSWORD}" -lt "$MIN_PASSWORD_LENGTH" ]; then
  echo "[erreur] 'opencode_password' doit comporter au moins ${MIN_PASSWORD_LENGTH} caracteres (${#PASSWORD} actuellement)."
  exit 1
fi

# Portail famille : le mot de passe admin est obligatoire et long, et le port
# doit etre un port TCP valide. Rien n'est impose aux profils rw/ro.
if [ "$FAMILY_MODE" = "true" ]; then
  if [ -z "$PORTAL_ADMIN_PASSWORD" ]; then
    echo "[erreur] 'portal_admin_password' est obligatoire en mode famille (${MIN_PASSWORD_LENGTH} caracteres minimum)."
    exit 1
  fi
  if [ "${#PORTAL_ADMIN_PASSWORD}" -lt "$MIN_PASSWORD_LENGTH" ]; then
    echo "[erreur] 'portal_admin_password' doit comporter au moins ${MIN_PASSWORD_LENGTH} caracteres (${#PORTAL_ADMIN_PASSWORD} actuellement)."
    exit 1
  fi
  case "$PORTAL_PORT" in
    ''|*[!0-9]*)
      echo "[erreur] 'portal_port' doit etre un entier entre 1024 et 65535."
      exit 1
      ;;
  esac
  if [ "$PORTAL_PORT" -lt 1024 ] || [ "$PORTAL_PORT" -gt 65535 ]; then
    echo "[erreur] 'portal_port' doit etre un entier entre 1024 et 65535."
    exit 1
  fi
fi
unset PORTAL_ADMIN_PASSWORD

export HOME=/data/home
# Pas d'export de OPENCODE_PASSWORD : l'environnement de run.sh est herite par le
# service puis par le shell des outils, ou la variable serait lisible. Le client
# interne et `opencode-pair` lisent ~/.opencode-client.env, le serveur lit
# service.json : rien ne depend de cet export.
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
if [ "$FAMILY_MODE" = "true" ]; then
  WORKSPACE=/data/atelier
else
  WORKSPACE=/share/opencode
fi
mkdir -p "$HOME" "$WORKSPACE" /data/bin

# Marqueur de version : distingue l'image reellement installee du depot, et
# evite d'affirmer « je suis en X » en lisant config.yaml alors que l'app tourne
# sur une version anterieure. Alimente scripts/etat.sh.
if [ -r /app.version ]; then
  cp /app.version "$HOME/.app-version" 2>/dev/null || true
fi

# Architecture (binaires telecharges au premier demarrage)
case "$(uname -m)" in
  aarch64|arm64) ARCH=arm64 ;;
  x86_64|amd64)  ARCH=x64 ;;
  *) echo "[erreur] architecture non supportee : $(uname -m)"; exit 1 ;;
esac

# ---------------------------------------------------------------------------
# Verification d'integrite des binaires telecharges
# 0 = somme verifiee, 1 = ecart OU somme absente (installation refusee)
# ---------------------------------------------------------------------------
verify_sha256() {
  local file="$1" expected="$2" label="$3" actual
  if [ -z "$expected" ]; then
    echo "[erreur] $label : aucune somme SHA256 publiee, installation refusee."
    return 1
  fi
  actual="$(sha256sum "$file" | awk '{print $1}')"
  if [ "$actual" != "$expected" ]; then
    echo "[erreur] $label : SHA256 inattendu (attendu ${expected}, obtenu ${actual})."
    return 1
  fi
  echo "[opencode] $label : SHA256 verifie."
  return 0
}

# ---------------------------------------------------------------------------
# CLI VS Code (non embarque dans l'image ; rafraichi si le commit change)
# L'API de mise a jour publie le commit ET la somme SHA256 de l'archive :
# on s'en sert pour decider du rafraichissement et pour verifier le fichier.
# ---------------------------------------------------------------------------
if [ "$FAMILY_MODE" != "true" ]; then
CLI=/data/bin/code
CLI_META_URL="https://update.code.visualstudio.com/api/update/cli-alpine-${ARCH}/stable/latest"
CLI_META="$(curl -fsSL --max-time 20 "$CLI_META_URL" 2>/dev/null || true)"
REMOTE_COMMIT="$(printf '%s' "$CLI_META" | jq -r '.version // empty' 2>/dev/null || true)"
CLI_SHA="$(printf '%s' "$CLI_META" | jq -r '.sha256hash // empty' 2>/dev/null || true)"
CLI_URL="$(printf '%s' "$CLI_META" | jq -r '.url // empty' 2>/dev/null || true)"
if [ -z "$CLI_URL" ]; then
  # Plus de repli sans somme : l'API de mise a jour est la seule source qui
  # publie le SHA256, et une archive non verifiable n'est plus acceptee.
  if [ -x "$CLI" ]; then
    echo "[avertissement] metadonnees du CLI VS Code indisponibles : on conserve la version installee."
  else
    echo "[erreur] CLI VS Code introuvable et metadonnees indisponibles : arret."
    exit 1
  fi
fi
LOCAL_COMMIT="$(cat /data/bin/code.commit 2>/dev/null || true)"

if [ -n "$CLI_URL" ] && { [ ! -x "$CLI" ] || { [ -n "$REMOTE_COMMIT" ] && [ "$REMOTE_COMMIT" != "$LOCAL_COMMIT" ]; }; }; then
  echo "[opencode] telechargement du CLI VS Code (${ARCH})..."
  if [ -z "$CLI_SHA" ]; then
    if [ -x "$CLI" ]; then
      echo "[avertissement] aucune somme publiee pour le CLI VS Code : mise a jour ignoree."
    else
      echo "[erreur] aucune somme publiee pour le CLI VS Code : installation refusee."
      exit 1
    fi
  elif curl -fsSL --max-time 300 "$CLI_URL" -o /tmp/vscode-cli.tgz; then
    rc=0
    verify_sha256 /tmp/vscode-cli.tgz "$CLI_SHA" "CLI VS Code" || rc=$?
    if [ "$rc" -eq 1 ]; then
      rm -f /tmp/vscode-cli.tgz
      if [ -x "$CLI" ]; then
        echo "[avertissement] archive rejetee : on conserve le CLI installe."
      else
        echo "[erreur] archive du CLI VS Code rejetee (somme incorrecte) : arret."
        exit 1
      fi
    else
      tar -xzf /tmp/vscode-cli.tgz -C /data/bin
      chmod +x "$CLI"
      rm -f /tmp/vscode-cli.tgz
      if [ -n "$REMOTE_COMMIT" ]; then
        printf '%s\n' "$REMOTE_COMMIT" > /data/bin/code.commit
      fi
    fi
  else
    rm -f /tmp/vscode-cli.tgz
    if [ -x "$CLI" ]; then
      echo "[avertissement] telechargement du CLI VS Code echoue : on conserve la version installee."
    else
      echo "[erreur] CLI VS Code indisponible : arret."
      exit 1
    fi
  fi
fi
fi

# ---------------------------------------------------------------------------
# Extension VS Code OpenCode V2 (installee si absente, jamais imposee)
# ---------------------------------------------------------------------------
if [ "$FAMILY_MODE" != "true" ] && [ "$INSTALL_OC_EXT" = "true" ]; then
  EXT_DIR="$HOME/.vscode-server/extensions"
  if ! compgen -G "$EXT_DIR/opencode-v2-maker.opencode-v2-vscode-*" >/dev/null; then
    echo "[opencode] installation de l'extension VS Code OpenCode V2..."
    if ! timeout 90 "$CLI" --install-extension opencode-v2-maker.opencode-v2-vscode --force >/dev/null 2>&1; then
      echo "[avertissement] extension OpenCode non installee (marketplace indisponible ?)"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# OpenCode (binaire linux-${ARCH}, version configurable)
# ---------------------------------------------------------------------------
OC_BIN=/data/bin/opencode
OC_VERSION="${OC_VERSION_OPT:-$OC_PIN}"
OC_API="https://api.github.com/repos/anomalyco/opencode/releases"
RELEASE_JSON=""
if [ "$OC_VERSION" = "latest" ]; then
  # On ne se fie pas au marqueur "latest" de l'API : il a deja designe la ligne
  # V1. On prend donc la plus haute version stable v2.x de la liste, triee par
  # semver (ADR-0017).
  RELEASE_JSON="$(curl -fsSL --max-time 20 "$OC_API?per_page=100" 2>/dev/null || true)"
  OC_VERSION="$(printf '%s' "$RELEASE_JSON" | jq -r '
    [ .[] | select(.draft == false and .prerelease == false)
          | .tag_name | select(test("^v2\\.")) | ltrimstr("v") ]
    | sort_by(split(".") | map(tonumber))
    | last // empty' 2>/dev/null || true)"
  # On garde l'objet de la release retenue : il porte le digest des assets,
  # ce qui evite un second appel et une divergence entre version et somme.
  RELEASE_JSON="$(printf '%s' "$RELEASE_JSON" | jq -c --arg t "v${OC_VERSION}" \
    'first(.[] | select(.tag_name == $t)) // empty' 2>/dev/null || true)"
fi
if [ -z "$OC_VERSION" ]; then
  echo "[erreur] impossible de determiner la version d'OpenCode."
  exit 1
fi

INSTALLED_VERSION="$(cat /data/bin/opencode.version 2>/dev/null || true)"
if [ ! -x "$OC_BIN" ] || [ "$INSTALLED_VERSION" != "$OC_VERSION" ]; then
  echo "[opencode] telechargement d'OpenCode v${OC_VERSION} (linux-${ARCH})..."
  OC_ASSET="opencode-linux-${ARCH}.tar.gz"
  # GitHub publie un digest sha256 par asset de release : on compare.
  if [ -z "$RELEASE_JSON" ]; then
    RELEASE_JSON="$(curl -fsSL --max-time 20 "$OC_API/tags/v${OC_VERSION}" 2>/dev/null || true)"
  fi
  OC_SHA="$(printf '%s' "$RELEASE_JSON" | jq -r --arg n "$OC_ASSET" \
    '.assets[]? | select(.name == $n) | .digest // empty' 2>/dev/null | sed 's/^sha256://' || true)"
  if [ -z "$OC_SHA" ]; then
    if [ -x "$OC_BIN" ]; then
      echo "[avertissement] aucune somme publiee pour OpenCode ${OC_VERSION} : mise a jour ignoree."
    else
      echo "[erreur] aucune somme publiee pour OpenCode ${OC_VERSION} : installation refusee."
      exit 1
    fi
  elif curl -fsSL --max-time 300 \
      "https://github.com/anomalyco/opencode/releases/download/v${OC_VERSION}/${OC_ASSET}" \
      -o /tmp/opencode.tgz; then
    rc=0
    verify_sha256 /tmp/opencode.tgz "$OC_SHA" "OpenCode ${OC_VERSION}" || rc=$?
    if [ "$rc" -eq 1 ]; then
      rm -f /tmp/opencode.tgz
      if [ -x "$OC_BIN" ]; then
        echo "[avertissement] archive rejetee : on conserve OpenCode installe."
      else
        echo "[erreur] archive d'OpenCode rejetee (somme incorrecte) : arret."
        exit 1
      fi
    else
      tar -xzf /tmp/opencode.tgz -C /data/bin
      chmod +x "$OC_BIN"
      rm -f /tmp/opencode.tgz
      printf '%s\n' "$OC_VERSION" > /data/bin/opencode.version
    fi
  else
    rm -f /tmp/opencode.tgz
    if [ -x "$OC_BIN" ]; then
      echo "[avertissement] telechargement d'OpenCode echoue : on conserve la version installee."
    else
      echo "[erreur] OpenCode indisponible : arret."
      exit 1
    fi
  fi
fi
ln -sf "$OC_BIN" /usr/local/bin/opencode

# ---------------------------------------------------------------------------
# Secrets cote client (jamais dans les reglages VS Code)
# ---------------------------------------------------------------------------
umask 077
PASSWORD_ESC="$(printf '%s' "$PASSWORD" | sed "s/'/'\\\\''/g")"
PUBLIC_URL_ESC="$(printf '%s' "$PUBLIC_URL" | sed "s/'/'\\\\''/g")"
cat > "$HOME/.opencode-client.env" <<EOF
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD='${PASSWORD_ESC}'
OPENCODE_PASSWORD='${PASSWORD_ESC}'
OPENCODE_PUBLIC_URL='${PUBLIC_URL_ESC}'
EOF
chmod 600 "$HOME/.opencode-client.env"

# Wrapper durci : force --server si absent (jamais de service fantome)
cat > /data/bin/opencode-client <<'EOF'
#!/bin/sh
. /data/home/.opencode-client.env
OPENCODE_PASSWORD="${OPENCODE_PASSWORD:-$OPENCODE_SERVER_PASSWORD}"
export OPENCODE_PASSWORD
case " $* " in
  *" --server "*) exec /data/bin/opencode "$@" ;;
  *)              exec /data/bin/opencode --server http://127.0.0.1:4096 "$@" ;;
esac
EOF
chmod 700 /data/bin/opencode-client

# Helper de pairing : passe par l'API du serveur 4096 (pair ne sait pas cibler --server)
cat > /data/bin/opencode-pair <<'EOF'
#!/bin/sh
. /data/home/.opencode-client.env
OPENCODE_PASSWORD="${OPENCODE_PASSWORD:-$OPENCODE_SERVER_PASSWORD}"
export OPENCODE_PASSWORD
URL="${OPENCODE_PUBLIC_URL:-}"
URL="${URL%/}"
if [ -z "$URL" ]; then
  echo "[erreur] renseigne l'option 'public_url' (ex. https://opencode.example.com)" >&2
  exit 1
fi
code=$(/data/bin/opencode api --server http://127.0.0.1:4096 post /api/pair | jq -r '.code // empty')
if [ -z "$code" ]; then
  echo "[erreur] impossible de generer un code de pairing" >&2
  exit 1
fi
link="$URL/auth/connect/$code"
echo ""
echo "Lien de pairing (valide 5 min, usage unique) :"
echo "  $link"
echo ""
if command -v qrencode >/dev/null 2>&1; then
  qrencode -t ANSIUTF8 "$link"
fi
EOF
chmod 700 /data/bin/opencode-pair
ln -sf /data/bin/opencode-client /usr/local/bin/opencode-client
ln -sf /data/bin/opencode-pair /usr/local/bin/opencode-pair

# ---------------------------------------------------------------------------
# MCP ha-mcp (jeton fourni par l'option, jamais affiche)
# Fusion ciblee : preserve default_agent / model / autres cles
# ---------------------------------------------------------------------------
CFG="$HOME/.config/opencode/opencode.json"
mkdir -p "$(dirname "$CFG")"

# Memoire des chemins refuses au demarrage precedent : sans elle, retirer un
# chemin de l'option laisserait ses regles en place indefiniment.
EXTRA_STATE="$HOME/.config/opencode/.ha-opencode-extra-paths.json"
if [ -f "$EXTRA_STATE" ] && jq -e . "$EXTRA_STATE" >/dev/null 2>&1; then
  EXTRA_DENY_PREVIOUS="$(jq -c '[ .[] | select(type == "string") ]' "$EXTRA_STATE")"
else
  EXTRA_DENY_PREVIOUS='[]'
fi
EXTRA_COUNT="$(printf '%s' "$EXTRA_DENY_PATHS" | jq 'length')"
PREV_COUNT="$(printf '%s' "$EXTRA_DENY_PREVIOUS" | jq 'length')"
DROPPED_COUNT="$(printf '%s' "$EXTRA_DENY_DROPPED" | jq 'length')"
if [ "$DROPPED_COUNT" -gt 0 ]; then
  echo "[avertissement] 'hardening_deny_paths' ignore ${DROPPED_COUNT} entree(s) non absolue(s) : $(printf '%s' "$EXTRA_DENY_DROPPED" | jq -r 'join(", ")')"
fi

# Un JSON invalide ne doit pas etre ignore : demarrer sans les regles gerees
# reviendrait a desactiver le durcissement en silence. On conserve l'original
# puis on repart d'une base vide, que les blocs suivants reecrivent.
ensure_valid_config() {
  if [ ! -f "$CFG" ]; then
    echo '{}' > "$CFG"
    return 0
  fi
  if jq -e . "$CFG" >/dev/null 2>&1; then
    return 0
  fi
  local backup
  backup="$CFG.invalide.$(date +%Y%m%d-%H%M%S)"
  mv "$CFG" "$backup"
  echo '{}' > "$CFG"
  echo "[avertissement] $CFG n'etait pas un JSON valide : conserve dans $backup, configuration reinitialisee."
}
ensure_valid_config

# L'URL contient le jeton : on valide sa forme sans jamais l'afficher, et une
# valeur invalide est traitee comme absente (la cle MCP obsolete est retiree).
if [ -n "$MCP_URL" ]; then
  case "$MCP_URL" in
    http://*|https://*) ;;
    *)
      echo "[erreur] 'ha_mcp_url' doit commencer par http:// ou https:// (valeur non affichee) : MCP non configure."
      MCP_URL=""
      ;;
  esac
fi

if [ -n "$MCP_URL" ]; then
  # Le jeton passe par un fichier 600 plutot que par la ligne de commande de
  # jq, ou /proc/<pid>/cmdline le rendrait visible.
  MCP_URL_FILE="$(mktemp)"
  printf '%s' "$MCP_URL" > "$MCP_URL_FILE"
  if jq --rawfile u "$MCP_URL_FILE" \
      '.mcp.servers["ha-mcp"] = {type:"remote",url:$u,oauth:false,protocol:"auto"}' \
      "$CFG" > "$CFG.tmp"; then
    mv "$CFG.tmp" "$CFG"
    chmod 600 "$CFG"
    echo "[opencode] MCP ha-mcp configure"
  else
    rm -f "$CFG.tmp"
    echo "[erreur] echec de la fusion MCP (jq)."
  fi
  rm -f "$MCP_URL_FILE"
else
  # Option vide (ou invalide) : retirer une eventuelle configuration obsolete
  if jq 'del(.mcp.servers["ha-mcp"])' "$CFG" > "$CFG.tmp"; then
    mv "$CFG.tmp" "$CFG"
    chmod 600 "$CFG"
    echo "[opencode] MCP ha-mcp retire (option vide)"
  else
    rm -f "$CFG.tmp"
  fi
fi

# ---------------------------------------------------------------------------
# Configuration OpenCode : agent et modele par defaut, permissions et policies
# gerees. L option controle l emission ; les regles deja ecrites restent dans
# opencode.json quand elle passe a false (l app ne peut pas les distinguer
# d une regle utilisateur identique) ; les regles portant sur d autres actions
# ou chemins sont conservees.
#
# Deux niveaux, volontairement :
#   permissions -> `ask` / `deny`, surchargeables (config de projet, agent) ;
#   policies    -> `deny` uniquement, evalue apres tout le reste et jamais
#                  surchargeable. C'est la couche qui tient face a un
#                  opencode.json de projet ecrit par l'agent lui-meme.
# ---------------------------------------------------------------------------
if [ -n "$DEFAULT_AGENT_OPT$DEFAULT_MODEL_OPT" ] \
   || [ "$BUILTIN_READ_ONLY" = "true" ] \
   || [ "$HARDEN_DENY_SECRETS" = "true" ] \
   || [ "$HARDEN_ASK_CONFIG" = "true" ] \
   || [ "$HARDEN_ASK_SHELL" = "true" ] \
   || [ "$EXTRA_COUNT" -gt 0 ] \
   || [ "$PREV_COUNT" -gt 0 ] \
   || [ "$ASSIST_AGENT" = "true" ] \
   || [ "$RETRIEVAL_AGENT" = "true" ] \
   || [ "$REVIEWER_AGENT" = "true" ] \
   || [ "$ORCHESTRATOR_AGENT" = "true" ] \
   || [ "$CODER_AGENT" = "true" ] \
   || [ "$HA_WRITER_AGENT" = "true" ] \
   || [ "$GIT_WRITER_AGENT" = "true" ] \
   || [ "$GITHUB_WRITER_AGENT" = "true" ] \
   || [ "$MEMORY_WRITER_AGENT" = "true" ] \
   || [ "$DOCS_CHECKER_AGENT" = "true" ] \
   || [ "$PLAYWRIGHT_AGENT" = "true" ] \
   || [ "$IMAGE_AGENT" = "true" ] \
   || [ "$ATELIER_AGENT" = "true" ] \
   || [ "$HA_WRITE_RULES" = "true" ] \
   || { [ -f "$CFG" ] && jq -e '.agents.assist // .agents.retrieval // .agents.reviewer // .agents.orchestrator // .agents.coder // .agents["ha-writer"] // .agents["git-writer"] // .agents["github-writer"] // .agents["memory-writer"] // .agents["docs-checker"] // .agents.playwright // .agents.image // .agents.build.disabled // .agents.general.disabled' "$CFG" >/dev/null 2>&1; }; then
  if jq \
      --arg agent "$DEFAULT_AGENT_OPT" \
      --arg model "$DEFAULT_MODEL_OPT" \
      --argjson deny_secrets "$HARDEN_DENY_SECRETS" \
      --argjson ask_config "$HARDEN_ASK_CONFIG" \
      --argjson ask_shell "$HARDEN_ASK_SHELL" \
      --argjson extra_paths "$EXTRA_DENY_PATHS" \
      --argjson previous_paths "$EXTRA_DENY_PREVIOUS" \
      --argjson assist "$ASSIST_AGENT" \
      --argjson retrieval "$RETRIEVAL_AGENT" \
      --argjson reviewer "$REVIEWER_AGENT" \
      --argjson orchestrator "$ORCHESTRATOR_AGENT" \
      --argjson coder "$CODER_AGENT" \
      --argjson ha_writer "$HA_WRITER_AGENT" \
      --argjson git_writer "$GIT_WRITER_AGENT" \
      --argjson github_writer "$GITHUB_WRITER_AGENT" \
      --argjson memory_writer "$MEMORY_WRITER_AGENT" \
      --argjson docs_checker "$DOCS_CHECKER_AGENT" \
      --argjson playwright "$PLAYWRIGHT_AGENT" \
      --argjson image "$IMAGE_AGENT" \
      --argjson atelier "$ATELIER_AGENT" \
      --argjson family_mode "$FAMILY_MODE" \
      --argjson builtin_read_only "$BUILTIN_READ_ONLY" \
      --slurpfile assistfile /etc/assist-agent.json \
      --slurpfile retrievalfile /etc/retrieval-agent.json \
      --slurpfile reviewerfile /etc/reviewer-agent.json \
      --slurpfile orchestratorfile /etc/orchestrator-agent.json \
      --slurpfile coderfile /etc/coder-agent.json \
      --slurpfile ha_writerfile /etc/ha-writer-agent.json \
      --slurpfile git_writerfile /etc/git-writer-agent.json \
      --slurpfile github_writerfile /etc/github-writer-agent.json \
      --slurpfile memory_writerfile /etc/memory-writer-agent.json \
      --slurpfile docs_checkerfile /etc/docs-checker-agent.json \
      --slurpfile playwrightfile /etc/playwright-agent.json \
      --slurpfile imagefile /etc/image-agent.json \
      --slurpfile atelierfile /etc/atelier-agent.json '
        # BEGIN JQ PROGRAM
        def items($v): ($v // []) | if type == "array" then .[] else empty end;
        def managed_rules:
          [ {action:"shell", resource:"*secrets.yaml*"},
            {action:"shell", resource:"*/.storage*"},
            {action:"shell", resource:"*/.config/opencode/*"},
            {action:"shell", resource:"*/.local/share/opencode/*"},
            {action:"shell", resource:"*/.vscode/cli/*"},
            {action:"shell", resource:"*/.copilot/*"},
            {action:"shell", resource:"*/.git-credentials*"},
            {action:"shell", resource:"*/.opencode-client.env*"},
            {action:"shell", resource:"*/.bash_history*"},
            {action:"shell", resource:"*/data/options.json*"},
            {action:"edit",  resource:"/config/secrets.yaml"},
            {action:"edit",  resource:"/config/.storage/*"},
            {action:"edit",  resource:"/data/*"},
            {action:"read",  resource:"/config/secrets.yaml"},
            {action:"read",  resource:"/config/.storage/*"},
            {action:"read",  resource:"/data/*"},
            {action:"read",  resource:"/data/home/.opencode/plan/*"},
            {action:"read",  resource:"/data/atelier/*"},
            {action:"edit",  resource:"/data/atelier/*"},
            {action:"read",  resource:"/share/opencode/opencode.json"},
            {action:"edit",  resource:"/share/opencode/opencode.json"},
            {action:"read",  resource:"/share/opencode/opencode.jsonc"},
            {action:"edit",  resource:"/share/opencode/opencode.jsonc"},
            {action:"read",  resource:"/share/opencode/.opencode/*"},
            {action:"edit",  resource:"/share/opencode/.opencode/*"},
            {action:"shell", resource:"*/share/opencode/opencode.json*"},
            {action:"shell", resource:"*/share/opencode/.opencode/*"},
            # Forme relative : pour une session ouverte DANS /share/opencode, la
            # ressource de fichier interne est relative a la Location. Sans ces
            # regles, les denies en absolu ci-dessus ne s appliquent pas (0.9.1).
            {action:"read",  resource:"opencode.json"},
            {action:"edit",  resource:"opencode.json"},
            {action:"read",  resource:"opencode.jsonc"},
            {action:"edit",  resource:"opencode.jsonc"},
            {action:"read",  resource:".opencode/*"},
            {action:"edit",  resource:".opencode/*"},
            {action:"shell", resource:"*opencode.json*"},
            {action:"shell", resource:"*.opencode*"},
            {action:"shell", resource:"*/share/opencode/.opencode/*"},
            # Motif 0.9.1, conserve pour le nettoyage uniquement : le prune le
            # supprime et il n est plus emis (le motif sans slash le couvre).
            {action:"shell", resource:"*.opencode/*"} ];
        # Outils ha-mcp : toute ecriture est refusee, seules les lectures sont
        # autorisees. ha-writer re-autorise ha_call_service dans sa propre
        # definition (regles d agent ajoutees apres les regles globales).
        def ha_write_deny:
          [ {action:"ha-mcp_*", resource:"*", effect:"deny"} ];
        def ha_read_allows:
          [ {action:"ha-mcp_ha_get_*", resource:"*", effect:"allow"},
            {action:"ha-mcp_ha_config_get_*", resource:"*", effect:"allow"},
            {action:"ha-mcp_ha_config_list_*", resource:"*", effect:"allow"},
            {action:"ha-mcp_ha_list_*", resource:"*", effect:"allow"},
            {action:"ha-mcp_ha_search", resource:"*", effect:"allow"},
            {action:"ha-mcp_ha_eval_template", resource:"*", effect:"allow"} ];
        def ha_write_rules: ha_write_deny + ha_read_allows;
        def is_managed($r):
          (any(ha_write_rules[]; .action == $r.action and .resource == $r.resource and .effect == $r.effect)
           or ($deny_secrets
               and any(managed_rules[]; .action == $r.action and .resource == $r.resource))
           or ($ask_shell and $r.action == "shell" and $r.resource == "*" and $r.effect == "ask")
           or ($ask_config and $r.action == "edit" and $r.resource == "/config/*" and $r.effect == "ask"));

        def managed_policies:
          [ {action:"tool.use", resource:"read:/config/secrets.yaml"},
            {action:"tool.use", resource:"edit:/config/secrets.yaml"},
            {action:"tool.use", resource:"read:/config/.storage/*"},
            {action:"tool.use", resource:"edit:/config/.storage/*"},
            {action:"tool.use", resource:"read:/data/options.json"},
            {action:"tool.use", resource:"edit:/data/options.json"},
            {action:"tool.use", resource:"read:/data/home/.config/opencode/*"},
            {action:"tool.use", resource:"edit:/data/home/.config/opencode/*"},
            {action:"tool.use", resource:"read:/data/home/.local/share/opencode/*"},
            {action:"tool.use", resource:"edit:/data/home/.local/share/opencode/*"},
            {action:"tool.use", resource:"read:/data/home/.vscode/cli/*"},
            {action:"tool.use", resource:"edit:/data/home/.vscode/cli/*"},
            {action:"tool.use", resource:"read:/data/home/.copilot/*"},
            {action:"tool.use", resource:"edit:/data/home/.copilot/*"},
            {action:"tool.use", resource:"read:/data/home/.git-credentials"},
            {action:"tool.use", resource:"edit:/data/home/.git-credentials"},
            {action:"tool.use", resource:"read:/data/home/.opencode-client.env"},
            {action:"tool.use", resource:"edit:/data/home/.opencode-client.env"},
            {action:"tool.use", resource:"read:/data/home/.bash_history"},
            {action:"tool.use", resource:"edit:/data/home/.bash_history"},
            {action:"tool.use", resource:"shell:*secrets.yaml*"},
            {action:"tool.use", resource:"shell:*/.storage*"},
            {action:"tool.use", resource:"shell:*/.config/opencode/*"},
            {action:"tool.use", resource:"shell:*/.local/share/opencode/*"},
            {action:"tool.use", resource:"shell:*/.vscode/cli/*"},
            {action:"tool.use", resource:"shell:*/.copilot/*"},
            {action:"tool.use", resource:"shell:*/.git-credentials*"},
            {action:"tool.use", resource:"shell:*/.opencode-client.env*"},
            {action:"tool.use", resource:"shell:*/.bash_history*"},
            {action:"tool.use", resource:"shell:*/data/options.json*"},
            {action:"tool.use", resource:"read:/share/opencode/opencode.json"},
            {action:"tool.use", resource:"edit:/share/opencode/opencode.json"},
            {action:"tool.use", resource:"read:/share/opencode/opencode.jsonc"},
            {action:"tool.use", resource:"edit:/share/opencode/opencode.jsonc"},
            {action:"tool.use", resource:"shell:*/share/opencode/opencode.json*"},
            {action:"tool.use", resource:"read:/share/opencode/.opencode/*"},
            {action:"tool.use", resource:"edit:/share/opencode/.opencode/*"},
            {action:"tool.use", resource:"shell:*/share/opencode/.opencode/*"},
            {action:"tool.use", resource:"read:opencode.json"},
            {action:"tool.use", resource:"edit:opencode.json"},
            {action:"tool.use", resource:"read:opencode.jsonc"},
            {action:"tool.use", resource:"edit:opencode.jsonc"},
            {action:"tool.use", resource:"read:.opencode/*"},
            {action:"tool.use", resource:"edit:.opencode/*"},
            {action:"tool.use", resource:"shell:*opencode.json*"},
            {action:"tool.use", resource:"shell:*.opencode*"},
            {action:"tool.use", resource:"grep:*"} ];
        def legacy_policies:
          [ {action:"tool.use", resource:"shell:*.opencode/*"},
            {action:"tool.use", resource:"shell:*/share/opencode/.opencode/*"} ];
        # Policy emise par les versions <= 0.11.23, retiree en 0.11.24 : purge
        # d un opencode.json existant (comparaison sur le nom sans :* comme
        # ha_write_policies), jamais re-emise.
        def retired_policies:
          [ {action:"tool.use", resource:"ha-mcp_ha_config_set_dashboard:*"} ];
        # Ecritures ha-mcp hors ha_call_service et ha_config_set_dashboard :
        # refusees aussi en policies, donc non surchargeables par une config de
        # projet ou un allow d agent. ha_call_service et ha_config_set_dashboard
        # restent en permissions d agent : une policy ne peut pas les autoriser
        # a ha-writer.
        def ha_write_policies:
          [ {action:"tool.use", resource:"ha-mcp_ha_set_integration:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_reload_core:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_set_automation:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_set_script:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_set_scene:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_set_helper:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_delete_dashboard:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_set_dashboard_resource:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_delete_dashboard_resource:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_remove_automation:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_remove_script:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_remove_scene:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_remove_helper:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_config_remove_dashboard:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_remove_entity:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_remove_helpers_integrations:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_set_entity:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_updates:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_backup:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_radio:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_logs:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_energy_prefs:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_theme:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_manage_security_policy:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_dev_manage_settings:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_dev_manage_server:*", effect:"deny"},
            {action:"tool.use", resource:"ha-mcp_ha_report_issue:*", effect:"deny"} ];
        def is_managed_policy($p):
          (($p.resource | type) == "string")
          and ( ($deny_secrets and any(managed_policies[]; .action == $p.action and .resource == $p.resource))
                or any((ha_write_policies + retired_policies)[];
                       .action == $p.action
                       and ((.resource | sub(":\\*$"; "")) == ($p.resource | sub(":\\*$"; "")))) );

        # hardening_ask_shell : convertit en ask les allow shell de l agent, sur
        # place. Les deny restent apres et gagnent ; pour l orchestrateur, une
        # commande hors liste blanche reste deny. Agents reecrits a chaque
        # demarrage ; l option controle l emission, les regles deja ecrites
        # restent dans opencode.json quand elle passe a false (l app ne peut pas
        # les distinguer d une regle utilisateur identique).
        def with_ask_shell($obj):
          if (($obj.permissions // []) | type) == "array" then
            $obj | .permissions = [ .permissions[]
              | if (.action == "shell" and .effect == "allow") then .effect = "ask" else . end ]
          else $obj end;

        # Ne pas exposer une route subagent vers un agent desactive.
        def gate_subagents($obj):
          $obj | .permissions = [ (.permissions // [])[] | select(
            (.action != "subagent")
            or (.resource == "retrieval" and $retrieval)
            or (.resource == "reviewer" and $reviewer)
            or (.resource == "coder" and $coder)
            or (.resource == "ha-writer" and $ha_writer)
            or (.resource == "git-writer" and $git_writer)
            or (.resource == "github-writer" and $github_writer)
            or (.resource == "memory-writer" and $memory_writer)
            or (.resource == "docs-checker" and $docs_checker)
            or (.resource == "playwright" and $playwright)
            or (.resource == "image" and $image)
            or (.resource == "atelier" and $atelier and $family_mode)
          ) ];

        # Chemins ajoutes via hardening_deny_paths
        def extra_perms($paths):
          [ $paths[] as $p
            | {action:"read", resource:$p, effect:"deny"},
              {action:"edit", resource:$p, effect:"deny"} ];
        def extra_policies($paths):
          [ $paths[] as $p
            | {action:"tool.use", resource:("read:" + $p), effect:"deny"},
              {action:"tool.use", resource:("edit:" + $p), effect:"deny"},
              {action:"tool.use", resource:("shell:*" + $p + "*"), effect:"deny"} ];
        def in_list($r; $list):
          any($list[]; .action == $r.action and .resource == $r.resource);
        # Un deny/ask utilisateur qui doit passer apres les read allows de
        # l app : uniquement les actions HA. Un deny non-HA reste a sa place.
        # Le garde de type evite un test() sur une action absente/non textuelle.
        def is_user_read_override($r):
          ( if ($r.action | type) == "string"
            then (($r.action | startswith("ha-mcp_")) and $r.effect == "deny")
                 or (($r.action | test("^ha-mcp_(ha_get_|ha_config_get_|ha_config_list_|ha_list_|ha_search$|ha_eval_template$)")) and $r.effect == "ask")
            else false end );

        . as $cfg
        | ([ items($cfg.permissions) | select((is_managed(.) or in_list(.; extra_perms($previous_paths))) | not) ]) as $existing
        | ([ $existing[] | select(is_user_read_override(.)) ]) as $user_read_overrides
        | ([ $existing[] | select(is_user_read_override(.) | not) ]
           + (if $ask_shell then [{action:"shell", resource:"*", effect:"ask"}] else [] end)
           + (if $ask_config then [{action:"edit", resource:"/config/*", effect:"ask"}] else [] end)
           + (if $deny_secrets then [
                {action:"edit", resource:"/config/secrets.yaml", effect:"deny"},
                {action:"edit", resource:"/config/.storage/*", effect:"deny"},
                {action:"edit", resource:"/data/*", effect:"deny"},
                {action:"read", resource:"/config/secrets.yaml", effect:"deny"},
                {action:"read", resource:"/config/.storage/*", effect:"deny"},
                {action:"read", resource:"/data/*", effect:"deny"},
                {action:"read", resource:"/data/home/.opencode/plan/*", effect:"allow"},
                {action:"shell", resource:"*secrets.yaml*", effect:"deny"},
                {action:"shell", resource:"*/.storage*", effect:"deny"},
                {action:"shell", resource:"*/.config/opencode/*", effect:"deny"},
                {action:"shell", resource:"*/.local/share/opencode/*", effect:"deny"},
                {action:"shell", resource:"*/.vscode/cli/*", effect:"deny"},
                {action:"shell", resource:"*/.copilot/*", effect:"deny"},
                {action:"shell", resource:"*/.git-credentials*", effect:"deny"},
                {action:"shell", resource:"*/.opencode-client.env*", effect:"deny"},
                {action:"shell", resource:"*/.bash_history*", effect:"deny"},
                {action:"shell", resource:"*/data/options.json*", effect:"deny"},
                {action:"read", resource:"/share/opencode/opencode.json", effect:"deny"},
                {action:"edit", resource:"/share/opencode/opencode.json", effect:"deny"},
                {action:"read", resource:"/share/opencode/opencode.jsonc", effect:"deny"},
                {action:"edit", resource:"/share/opencode/opencode.jsonc", effect:"deny"},
                {action:"shell", resource:"*/share/opencode/opencode.json*", effect:"deny"},
                {action:"read", resource:"/share/opencode/.opencode/*", effect:"deny"},
                {action:"edit", resource:"/share/opencode/.opencode/*", effect:"deny"},
                {action:"shell", resource:"*/share/opencode/.opencode/*", effect:"deny"},
                {action:"read", resource:"opencode.json", effect:"deny"},
                {action:"edit", resource:"opencode.json", effect:"deny"},
                {action:"read", resource:"opencode.jsonc", effect:"deny"},
                {action:"edit", resource:"opencode.jsonc", effect:"deny"},
                {action:"read", resource:".opencode/*", effect:"deny"},
                {action:"edit", resource:".opencode/*", effect:"deny"},
                {action:"shell", resource:"*opencode.json*", effect:"deny"},
                {action:"shell", resource:"*.opencode*", effect:"deny"}
              ]
              else [] end)
           + ha_write_deny
           + ha_read_allows
           + $user_read_overrides
           + extra_perms($extra_paths)) as $rules
        | ([ items($cfg.policies)
             | select((is_managed_policy(.) or in_list(.; legacy_policies) or in_list(.; extra_policies($previous_paths))) | not) ]
           + (if $deny_secrets then [ managed_policies[] | .effect = "deny" ] else [] end)
           + ha_write_policies
           + extra_policies($extra_paths)) as $pol
        | (if ($rules | length) > 0 then .permissions = $rules else del(.permissions) end)
        | (if ($pol | length) > 0 then .policies = $pol else del(.policies) end)
        | (if $agent != "" then .default_agent = $agent else . end)
        # Coherence : un orchestrator desactive ne reste pas l agent par defaut.
        | (if ($orchestrator | not) and (.default_agent == "orchestrator") then .default_agent = "plan" else . end)
        | (if $model != "" then .model = $model else . end)
        # Nom d utilisateur porte par la configuration : OpenCode 2.6.0 exige
        # cette cle pour l authentification Basic des clients API (ADR-0051).
        | .username = "opencode"
        | (if $assist and ($assistfile | length) > 0 then
             .agents.assist = $assistfile[0]
           else del(.agents.assist) end)
        | (if $retrieval and ($retrievalfile | length) > 0 then
             .agents.retrieval = $retrievalfile[0]
           else del(.agents.retrieval) end)
        | (if $reviewer and ($reviewerfile | length) > 0 then
             .agents.reviewer = $reviewerfile[0]
           else del(.agents.reviewer) end)
        | (if $orchestrator and ($orchestratorfile | length) > 0 then
             .agents.orchestrator = gate_subagents($orchestratorfile[0])
           else del(.agents.orchestrator) end)
        | (if $coder and ($coderfile | length) > 0 then
             .agents.coder = $coderfile[0]
           else del(.agents.coder) end)
        | (if $ha_writer and ($ha_writerfile | length) > 0 then
             .agents["ha-writer"] = $ha_writerfile[0]
           else del(.agents["ha-writer"]) end)
         | (if $git_writer and ($git_writerfile | length) > 0 then
             .agents["git-writer"] = $git_writerfile[0]
           else del(.agents["git-writer"]) end)
         | (if $github_writer and ($github_writerfile | length) > 0 then
             .agents["github-writer"] = $github_writerfile[0]
           else del(.agents["github-writer"]) end)
         | (if $memory_writer and ($memory_writerfile | length) > 0 then
             .agents["memory-writer"] = $memory_writerfile[0]
           else del(.agents["memory-writer"]) end)
         | (if $docs_checker and ($docs_checkerfile | length) > 0 then
             .agents["docs-checker"] = $docs_checkerfile[0]
           else del(.agents["docs-checker"]) end)
         | (if $playwright and ($playwrightfile | length) > 0 then
             .agents.playwright = $playwrightfile[0]
           else del(.agents.playwright) end)
         | (if $image and ($imagefile | length) > 0 then
             .agents.image = $imagefile[0]
           else del(.agents.image) end)
         | (if $family_mode then
             (if $atelier and ($atelierfile | length) > 0 then
                .agents.atelier = $atelierfile[0]
              else del(.agents.atelier) end)
           else . end)
         # builtin_agents : les deux agents integres qui ecrivent hors du
         # workspace ou disposent d un acces large recoivent toujours une cle
         # `disabled` explicite. read_only l ecrit a true ; toute autre valeur
         # (full, defaut) a false, ce qui efface un `true` residuel d un
         # demarrage precedent. plan et explore restent (lecture seule), ainsi
         # que compaction, title et summary (agents masques : leur documentation
         # ne dit pas qu ils acceptent disabled) : aucune cle pour eux hors mode
         # famille, ou plan et explore recoivent disabled: true.
         | .agents.build = ((.agents.build // {}) + {disabled: $builtin_read_only})
         | .agents.general = ((.agents.general // {}) + {disabled: $builtin_read_only})
         # Mode famille : les deux agents integres encore actifs (plan et explore)
         # sont aussi desactives explicitement.
         | (if $family_mode then
             .agents.plan = ((.agents.plan // {}) + {disabled: true})
             | .agents.explore = ((.agents.explore // {}) + {disabled: true})
           else . end)
        # Le ask global (permissions racine) couvre plan/build et les agents sans
        # regle shell. Pour orchestrator, coder, git-writer, github-writer,
        # memory-writer, playwright et image, seuls agents a declarer leur propre
        # allow shell, l option convertit ces allow en ask sur place : les deny
        # restent et gagnent. Le
        # shell * ask racine reste quand l option repasse a false ; la conversion
        # est reevaluee a chaque demarrage et disparait avec l option (definitions
        # reecrites depuis l image). Les agents utilisateur ne sont pas modifies.
        | (if $ask_shell then
             (if (.agents.orchestrator // null) != null then .agents.orchestrator |= with_ask_shell(.) else . end)
             | (if (.agents.coder // null) != null then .agents.coder |= with_ask_shell(.) else . end)
             | (if (.agents["git-writer"] // null) != null then .agents["git-writer"] |= with_ask_shell(.) else . end)
             | (if (.agents["github-writer"] // null) != null then .agents["github-writer"] |= with_ask_shell(.) else . end)
             | (if (.agents["memory-writer"] // null) != null then .agents["memory-writer"] |= with_ask_shell(.) else . end)
             | (if (.agents.playwright // null) != null then .agents.playwright |= with_ask_shell(.) else . end)
             | (if (.agents.image // null) != null then .agents.image |= with_ask_shell(.) else . end)
             | (if $family_mode and (.agents.atelier // null) != null then .agents.atelier |= with_ask_shell(.) else . end)
           else . end)
        | (if (.agents // {}) == {} then del(.agents) else . end)
        # END JQ PROGRAM
      ' "$CFG" > "$CFG.tmp"; then
      mv "$CFG.tmp" "$CFG"
      chmod 600 "$CFG"
      echo "[opencode] agent/modele, permissions et policies mis a jour"
      # Memoire des chemins appliques, pour pouvoir les retirer proprement.
      if [ "$EXTRA_COUNT" -gt 0 ]; then
        printf '%s' "$EXTRA_DENY_PATHS" > "$EXTRA_STATE"
        chmod 600 "$EXTRA_STATE"
        echo "[opencode] ${EXTRA_COUNT} chemin(s) supplementaire(s) refuse(s)"
      else
        rm -f "$EXTRA_STATE"
      fi
    else
      rm -f "$CFG.tmp"
      echo "[erreur] echec de la fusion agent/permissions (jq) : arret pour ne pas demarrer sans regles."
      exit 1
    fi
fi

# ---------------------------------------------------------------------------
# AGENTS.md : modele seme uniquement s'il est absent (jamais ecrase)
# ---------------------------------------------------------------------------
if [ "$FAMILY_MODE" != "true" ] && [ "$SEED_AGENTS_MD" = "true" ] && [ ! -f /share/opencode/AGENTS.md ]; then
  cat > /share/opencode/AGENTS.md <<'EOF'
# Regles du projet

## Avant d'agir

- L'etat du projet se lit dans `PLAN-ADDON.md` (§1 fait, §5 a faire) : ne jamais
  affirmer un etat sans l'avoir lu.
- Toute action sur un secret se lit dans `ROTATION-SECRETS.md` (§2 inventaire,
  §3 fiches) avant d'etre entreprise.
- Une version ne se bump qu'avec sa section `CHANGELOG` : le job `release` en
  tire ses notes et la CI compare la premiere section au `version` des apps.
- Le `CHANGELOG.md` racine de `ha-opencode` est la source ; les deux copies se
  mettent a jour par copie, jamais a la main.
- Une decision structurante se note dans `PLAN-ADDON.md` §2.x le jour meme.
- Toute affirmation de comportement (bloque, autorise, only, always, never, par
  defaut) cite la ligne de code ; sinon, ne l'ecris pas. Le `docs-checker` le
  verifie avant le `reviewer`.
- `scripts/etat.sh` donne l'instantane (version installee vs depot, coherence
  des CHANGELOG, compteurs de regles).

## Regles

- Lecture seule par defaut : demander avant toute modification.
- Ne jamais afficher, copier ou committer un secret, un jeton ou un mot de passe.
- Ne jamais editer `secrets.yaml` ni `.storage` a la main.
- Pour Home Assistant : charger `home-assistant-workflow` si present, puis
  `home-assistant-best-practices` (MCP) avant toute ecriture.
- Avant une modification : cible, changement, effet attendu, retour arriere ;
  attendre l'accord explicite.
- Apres une modification : verifier par une lecture ou un controle de sante.
- Pour une recherche documentaire ou de configuration, delegue au sous-agent
  `retrieval` ; son rapport est une allegation, pas une preuve : verifie par une
  lecture ciblee tout chiffre ou numero de ligne que tu repetes.
- Pour une relecture adversariale, utilise le sous-agent `reviewer` sur un corpus
  fixe ; il juge, il n'execute pas les tests.
- Les agents `orchestrator`, `coder`, `ha-writer`, `git-writer`,
  `github-writer`, `docs-checker`, `playwright` et `image` sont fournis par l'app :
  l'orchestrator route, le coder ecrit, le ha-writer appelle un service
  approuve, le git-writer committe et pousse une branche, le github-writer
  passe par `/etc/github-api.sh` (dry-run d'abord), le docs-checker verifie la
  doc avant le reviewer, le playwright produit les captures visuelles locales
  via `/etc/playwright-capture.sh` (deck, page HTML/SVG/image, PDF, PPTX/ODP ;
  `page`/`pdf`/`office` ecrivent dans `/share/opencode/captures/`, `deck` dans
  `presentations/cyber-2026-12/shots/` ; options bornees, jamais `/config`),
  et l'image genere une image via `/etc/atelier-image.sh` a partir d'une
  description seule, dans `/share/opencode/images/` (Workers AI 20/jour puis Muse Image 2 en repli ; `quality:"best"` = Muse direct, sans plafond quotidien Muse).
  Pour utiliser l'orchestrator par defaut : option `default_agent: orchestrator`.
- `/share/opencode` = espace de travail, `/config` = configuration Home Assistant,
  `/data` = etat prive de l'app.

## Discipline de session

- Un livrable par tour : une question, un changement, une reponse. Decoupe plutot que d'enchainer.
- Session neuve au-dela d'un seuil de taille : un contexte qui a servi longtemps coute plus qu'il n'aide.
- `Esc` immediat sur une boucle : si le meme outil est rappele avec les memes arguments, arrete et dis ce qui bloque.

Ce fichier est consultatif : les permissions OpenCode, les policies et le
montage de `/config` restent les seules barrieres appliquees par le runtime.
EOF
  chmod 644 /share/opencode/AGENTS.md
  echo "[opencode] AGENTS.md cree (modele par defaut)"
fi

# ---------------------------------------------------------------------------
# Reglages VS Code (machine) : extension -> serveur local, sans secret
# ---------------------------------------------------------------------------
if [ "$FAMILY_MODE" != "true" ]; then
MACHINE_SETTINGS="$HOME/.vscode-server/data/Machine/settings.json"
if [ ! -f "$MACHINE_SETTINGS" ]; then
  mkdir -p "$(dirname "$MACHINE_SETTINGS")"
  cat > "$MACHINE_SETTINGS" <<'EOF'
{
  "opencode.serverUrl": "http://127.0.0.1:4096",
  "opencode.command": "/data/bin/opencode-client",
  "remote.autoForwardPorts": false,
  "remote.otherPortsAttributes": {
    "onAutoForward": "ignore"
  }
}
EOF
fi
fi

# ---------------------------------------------------------------------------
# Tunnel VS Code en tache de fond (relance automatique)
# ---------------------------------------------------------------------------
if [ "$FAMILY_MODE" != "true" ]; then
echo "[opencode] demarrage du tunnel: $TUNNEL_NAME"
(
  while true; do
    ARGS=(tunnel --name "$TUNNEL_NAME" --disable-telemetry)
    if [ "$ACCEPT" = "true" ]; then
      ARGS+=(--accept-server-license-terms)
    fi
    "$CLI" "${ARGS[@]}" || true
    sleep 5
  done
) &
fi

# ---------------------------------------------------------------------------
# Serveur OpenCode : service managé (un seul serveur, decouvrable par le CLI)
# ---------------------------------------------------------------------------
cd "$WORKSPACE"

echo "[opencode] configuration du service OpenCode"
# service.json est écrit directement : passer le mot de passe en argument au
# CLI le ferait journaliser en clair dans opencode.log.
SVC="$HOME/.config/opencode/service.json"
mkdir -p "$(dirname "$SVC")"
if [ -f "$SVC" ] && jq -e . "$SVC" >/dev/null 2>&1; then
  SVC_BASE="$(cat "$SVC")"
else
  SVC_BASE='{}'
fi
SERVICE_HOST="0.0.0.0"
if [ "$FAMILY_MODE" = "true" ]; then
  SERVICE_HOST="127.0.0.1"
fi
# Le mot de passe passe par un fichier 600 plutot que par la ligne de commande
# de jq, ou /proc/<pid>/cmdline le rendrait visible le temps de l'appel.
PASSWORD_FILE="$(mktemp)"
printf '%s' "$PASSWORD" > "$PASSWORD_FILE"
if printf '%s' "$SVC_BASE" | jq --rawfile p "$PASSWORD_FILE" --arg host "$SERVICE_HOST" \
     '.hostname = $host | .port = 4096 | .password = $p' > "$SVC.tmp"; then
  mv "$SVC.tmp" "$SVC"
  chmod 600 "$SVC"
else
  rm -f "$SVC.tmp"
  echo "[erreur] impossible d'écrire $SVC : mot de passe non configuré."
  rm -f "$PASSWORD_FILE"
  exit 1
fi
rm -f "$PASSWORD_FILE"

# ---------------------------------------------------------------------------
# Journal du service : expurgation a la source, puis miroir filtre
# L'historique est nettoye au demarrage, et le flux continu est filtre avant
# d'arriver au journal de l'app (visible par tout administrateur HA).
# ---------------------------------------------------------------------------
LOG="$HOME/.local/share/opencode/log/opencode.log"
mkdir -p "$(dirname "$LOG")"

escape_sed() {
  local value
  value="$(printf '%s' "$1" | sed 's/[][\\.*^$/&]/\\&/g')"
  printf '%s' "${value//$'\n'/\\n}"
}

REDACT_SCRIPT="$(mktemp)"
{
  printf '%s\n' 's/args="\[[^]]*password[^]]*\]"/args="[redacted]"/g'
  if [ -n "$PASSWORD" ]; then
    printf 's/%s/[redacted]/g\n' "$(escape_sed "$PASSWORD")"
  fi
  if [ -n "$MCP_URL" ]; then
    printf 's/%s/[redacted]/g\n' "$(escape_sed "$MCP_URL")"
  fi
} > "$REDACT_SCRIPT"
chmod 600 "$REDACT_SCRIPT"

if [ -f "$LOG" ]; then
  sed -i -f "$REDACT_SCRIPT" "$LOG" || true
fi

echo "[opencode] demarrage du service OpenCode"
if ! "$OC_BIN" service start; then
  echo "[avertissement] 'service start' a echoue : on tente le demarrage direct."
fi

# Le service peut mettre plus de trois secondes sur un Pi : sonder jusqu'a
# 30 s avant de conclure, sinon le repli 'serve' tente de binder le meme port
# qu'un service simplement lent.
attempt=0
ready=""
while [ "$attempt" -lt 30 ]; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 http://127.0.0.1:4096/api/info || true)
  if [ -n "$code" ] && [ "$code" != "000" ]; then
    ready=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done
if [ -z "$ready" ]; then
  echo "[opencode] service manage indisponible apres 30 s : repli sur 'serve'"
  if [ "$FAMILY_MODE" = "true" ]; then
    # Mode famille : le repli ne doit pas remplacer le script (portail, miroir
    # des logs et surveillance qui suivent). On le lance en tache de fond.
    "$OC_BIN" serve --hostname "$SERVICE_HOST" --port 4096 &
  else
    exec "$OC_BIN" serve --hostname "$SERVICE_HOST" --port 4096
  fi
fi

# Portail famille : lance apres que le serveur OpenCode repond, avec relance.
# Le serveur lit ses secrets lui-meme (options.json, service.json) : rien en
# argument ni dans l'environnement.
if [ "$FAMILY_MODE" = "true" ]; then
  echo "[opencode] portail famille demarre sur :$PORTAL_PORT"
  ( while true; do node /etc/family-portal.mjs || true; sleep 5; done ) &
fi

# Miroir des logs du service vers le journal de l'app, filtre en continu.
# -n 0 : seules les nouvelles lignes, sinon chaque demarrage rejoue tout
# l'historique de opencode.log dans le journal de l'app.
touch "$LOG"
tail -n 0 -F "$LOG" | sed -u -f "$REDACT_SCRIPT" &
# sed a lu le script au demarrage : on supprime le fichier pour ne pas laisser
# le mot de passe sur disque.
sleep 1
rm -f "$REDACT_SCRIPT"

# Surveillance : relance le service si le port ne repond plus
while true; do
  sleep 30
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 http://127.0.0.1:4096/api/info || true)
  if [ -z "$code" ] || [ "$code" = "000" ]; then
    echo "[opencode] serveur injoignable, redemarrage du service"
    "$OC_BIN" service start || true
  fi
done
