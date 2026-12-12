#!/bin/bash -p
# /etc/memory-writer.sh — commit de la memoire du projet (/share/opencode), hors reseau.
#
# Interface :
#   memory-writer.sh --message-file <chemin> [--dry-run]
#
# Les chemins committables sont fixes DANS le script (ALLOWLIST) : le wrapper
# n'offre aucune option de fichier, contrairement a git-writer.sh. Il ne
# construit que deux commandes — `git add -A -f -- <chemins de l'allowlist
# presents>` (avec --literal-pathspecs) puis `git commit --no-verify -m
# <message>` — et des lectures pour le compte rendu (git show, git status).
# Aucune commande reseau : `git remote` est seulement lu, pour exiger qu'aucun
# distant n'existe ; ni --amend, ni reset, ni changement de branche.
#
# Preconditions verifiees, pas supposees : le depot REPO est sur la branche
# EXPECTED_BRANCH avec HEAD attache ; son .git est un repertoire (un .git en
# fichier renvoie vers un gitdir externe, dont la configuration echapperait au
# controle) ; `git remote` est vide ; la config LOCALE du depot ne porte aucune
# cle executante ; aucun depot imbrique sous MEMORY/eval (un sous-depot devient
# un gitlink, son contenu n'entre pas dans le commit et `git add` sort en 0) ; le
# message dont la premiere ligne commence par `docs(memory):` cite un § dans son
# corps (a partir de la deuxieme ligne) ; l'index
# est vide avant le staging et ne contient, apres, que l'allowlist ; le diff n'est
# pas vide ; apres le commit, aucun chemin de l'allowlist ne reste modifie ou non
# suivi.
#
# Neutralisation de la configuration : GIT_CONFIG_GLOBAL=/dev/null et
# GIT_CONFIG_NOSYSTEM=1 coupent la config globale et la config systeme ; chaque
# appel git porte GIT_SAFE (`-c core.hooksPath=/dev/null -c core.fsmonitor=false
# -c core.pager=cat -c core.attributesFile=/dev/null --no-optional-locks`) et
# --no-verify saute les hooks pre-commit et commit-msg. La config LOCALE du
# depot echappe a ces -c : check_git_config refuse en plus les cles qui
# executent du code (filter.*, include, includeIf, pager.*, credential.*,
# core.fsmonitor, core.hooksPath, core.pager, core.sshCommand,
# core.attributesFile, *.textconv, *.command) et celles qui deplaceraient
# l'arbre de travail (core.worktree : le contenu commite sous un nom de
# l'allowlist pourrait alors venir d'ailleurs), dans les DEUX fichiers que git
# lit : .git/config et .git/config.worktree (ce dernier des que
# extensions.worktreeConfig est vrai). Ce sont des barrieres, pas une
# preuve d'impossibilite : un git substitue, ou des droits elargis sur le
# depot, restent hors de portee du script.
#
# Decision : ADR-0034 (docs/adr/0034-memory-commit-writer.md).
set -euo pipefail
umask 077
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : on fige
# l'interpreteur et on ecrase PATH, pour qu'un faux bash/git ne soit pas resolu.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne ;
# LD_PRELOAD reste hors de portee d'un script (voir ADR-0024).
# Environnement non herite : on supprime TOUTES les variables exportees sauf
# celles que bash manipule (enumeration, pas liste noire), puis les fonctions
# exportees.
while IFS= read -r v; do
  case "$v" in PATH|PWD|SHLVL|OLDPWD|_) continue ;; esac
  unset -v "$v" 2>/dev/null || true
done < <(compgen -e)
while IFS= read -r f; do
  unset -f "$f" 2>/dev/null || true
done < <(compgen -A function)
IFS=$' \t\n'
# HOME n'est jamais lu depuis l'environnement (ni /etc/passwd) : l'app fixe
# HOME=/data/home dans run.sh ; c'est la que vivent .gitconfig et
# .git-credentials dont git a besoin.
HOME=/data/home
export HOME
# Variables voulues, posees apres l'assainissement. GIT_CONFIG_NOSYSTEM=1 coupe
# la config systeme. Aucun distant n'est attendu : askpass et prompt sont
# neutralises en ceinture, et check_remote refuse le commit si un distant
# apparait.
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false
export SSH_ASKPASS_REQUIRE=never GIT_CONFIG_NOSYSTEM=1
# Le depot de la memoire n'a besoin d'aucune config globale : l'identite passe
# par -c, et il n'y a pas de distant. GIT_CONFIG_GLOBAL=/dev/null rend
# $HOME/.gitconfig inoperant, y compris pour les lectures.
export GIT_CONFIG_GLOBAL=/dev/null
# Tous les appels git passent par ce tableau : les cles de configuration qui
# executent du code ou changent le comportement d'une commande sont neutralisees
# sur chaque invocation, lectures comprises. Les -c user.* du commit s'y
# ajoutent pour la seule commande de commit.
GIT_SAFE=(git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.pager=cat -c core.attributesFile=/dev/null --no-optional-locks)

REPO=/share/opencode
EXPECTED_BRANCH=master
# Allowlist fixee : trois fichiers et un repertoire. Tout autre chemin est
# refuse, y compris MEMORY/journal/**, secrets.yaml et .storage.
ALLOWLIST=(PLAN-ADDON.md MEMORY/INDEX.md MEMORY/QUESTIONS.md MEMORY/eval)

usage() {
  cat >&2 <<'EOF'
usage: memory-writer.sh --message-file <chemin> [--dry-run]
EOF
}

die() {
  printf '[memory-writer] erreur: %s\n' "$*" >&2
  exit 1
}

# 1. Depot. Toute comparaison de chemin passe par la racine canonique : un
# depot atteint par un lien symbolique reste dans ses bornes.
REPO_REAL=""
check_repo() {
  [ -d "$REPO" ] || die "depot introuvable: $REPO"
  REPO_REAL="$(realpath -e -- "$REPO" 2>/dev/null)" || die "racine du depot non resoluble: $REPO"
  cd "$REPO_REAL" || die "depot introuvable: $REPO"
  "${GIT_SAFE[@]}" rev-parse --git-dir >/dev/null 2>&1 || die "pas un depot git: $REPO_REAL"
  # Un .git en fichier est un gitdir externe (`git init --separate-git-dir`,
  # `git worktree add`). check_git_config lit $REPO_REAL/.git/config : avec un
  # .git en fichier, ce chemin est le fichier de renvoi, et la vraie config
  # echapperait au controle. Refuser est plus simple que resoudre le gitdir, et
  # suffisant : la memoire est un depot local ordinaire.
  [ -d "$REPO_REAL/.git" ] || die "depot a .git en fichier (gitdir externe): controle de configuration impossible"
}

# 2. Branche : master, attachee. Le wrapper ne cree ni ne change de branche.
check_branch() {
  local current
  current="$("${GIT_SAFE[@]}" symbolic-ref --short HEAD 2>/dev/null || true)"
  if [ -z "$current" ]; then
    die "HEAD detache : le depot doit etre sur la branche '$EXPECTED_BRANCH'"
  fi
  if [ "$current" != "$EXPECTED_BRANCH" ]; then
    die "branche courante '$current' : la memoire ne se commite que sur '$EXPECTED_BRANCH'"
  fi
}

# 3. Aucun distant. La garantie « pas de reseau » est une precondition verifiee,
# pas une propriete du depot : si un distant apparait, le wrapper s'arrete.
check_remote() {
  local remotes
  remotes="$("${GIT_SAFE[@]}" remote)" || die "git remote a echoue"
  if [ -n "$remotes" ]; then
    die "distant present (le wrapper ne pousse pas): $(printf '%s' "$remotes" | tr '\n' ' ')"
  fi
}

# 4. Configuration locale du depot. Les -c de GIT_SAFE ne couvrent que les cles
# qu'ils nomment ; une cle locale peut executer du code (filter.*, core.fsmonitor,
# core.pager, core.sshCommand, *.textconv, *.command, credential.helper) ou
# detourner une lecture (include, includeIf, core.hooksPath,
# core.attributesFile). On refuse le depot plutot que de faire confiance a la
# neutralisation. Le fichier est lu ligne a ligne, section et cle separees,
# insensible a la casse : `[filter "x"]` + `clean = ...` est nomme `filter.clean`.
# Deux fichiers sont examines par check_git_config : .git/config et
# .git/config.worktree, que git lit quand extensions.worktreeConfig est vrai ;
# sans ce second controle, une cle executante y echapperait. Le nom du fichier
# fautif est rappele dans le message.
# core.worktree est refusee comme une cle executante : elle deplace l'arbre de
# travail, donc le contenu commite sous un nom de l'allowlist peut venir
# d'ailleurs que de REPO_REAL.
check_git_config_file() {
  local cfg="$1" line lineno section key full
  [ -e "$cfg" ] || return 0
  [ -f "$cfg" ] || die "configuration locale illisible (pas un fichier): $cfg"
  section=""
  lineno=0
  while IFS= read -r line || [ -n "$line" ]; do
    lineno=$((lineno + 1))
    if [[ "$line" =~ ^[[:space:]]*\[([^]]*)\] ]]; then
      section="${BASH_REMATCH[1]}"
      section="${section%%[[:space:]]*}"
      section="$(printf '%s' "$section" | tr '[:upper:]' '[:lower:]')"
      case "$section" in
        filter|filter.*|include|include.*|includeif|includeif.*|pager|pager.*|credential|credential.*)
          die "configuration locale interdite: $cfg: section '$section' ligne $lineno: $line"
          ;;
      esac
      continue
    fi
    key="${line#"${line%%[![:space:]]*}"}"
    key="${key%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    [ -n "$key" ] || continue
    case "$key" in
      \#*|';'*) continue ;;
    esac
    full="$section.$(printf '%s' "$key" | tr '[:upper:]' '[:lower:]')"
    case "$full" in
      core.fsmonitor|core.hookspath|core.pager|core.sshcommand|core.attributesfile|core.worktree|filter.*|include.*|includeif.*|pager.*|credential.*|*.textconv|*.command)
        die "configuration locale interdite: $cfg: cle '$full' ligne $lineno: $line"
        ;;
    esac
  done < "$cfg"
}

check_git_config() {
  check_git_config_file "$REPO_REAL/.git/config"
  check_git_config_file "$REPO_REAL/.git/config.worktree"
}

# 5. Message : fichier lisible et non vide, premiere ligne `docs(memory):`, et
# un § dans le corps — c'est-a-dire a partir de la deuxieme ligne, le sujet etant
# la premiere. Un § dans le sujet seul ne suffit donc pas.
check_message() {
  local file="$1" first
  [ -f "$file" ] || die "fichier de message introuvable: $file"
  [ -s "$file" ] || die "fichier de message vide: $file"
  first="$(sed -n '1p' -- "$file")" || die "fichier de message illisible: $file"
  case "$first" in
    docs\(memory\):*) ;;
    *) die "premiere ligne sans prefixe 'docs(memory):': $file" ;;
  esac
  # `tail -n +2` saute le sujet : un § present seulement dans la premiere ligne
  # ne vaut pas reference de section. La substitution de processus evite que
  # pipefail ne transforme en refus le SIGPIPE de `tail` quand `grep -q` sort
  # des la premiere correspondance sur un message volumineux.
  grep -qF -- '§' <(tail -n +2 -- "$file") \
    || die "message sans reference '§' dans le corps (apres la premiere ligne): $file"
}

# 6. Index vide avant le staging : sinon un fichier deja stage (secrets.yaml,
# MEMORY/journal/...) partirait dans le commit sous couvert de l'allowlist.
# `--no-renames` est indispensable : un `git mv secrets.yaml PLAN-ADDON.md`
# stage n'affiche que le nouveau nom, et le contenu interdit passerait sous un
# nom autorise. `-z` garde les noms avec espaces, sans decoupage.
check_index_clean() {
  local entry list
  list="$(mktemp /tmp/memory-writer-index.XXXXXX)" || die "mktemp a echoue"
  if ! "${GIT_SAFE[@]}" diff --cached --no-renames --name-only -z > "$list"; then
    rm -f "$list"
    die "controle de l'index impossible (git diff --cached a echoue)"
  fi
  entry=""
  while IFS= read -r -d '' entry; do break; done < "$list"
  rm -f "$list"
  [ -z "$entry" ] || die "index non vide avant staging: $entry"
}

# Chemins de l'allowlist presents dans le depot. Un chemin absent est ignore
# (MEMORY/QUESTIONS.md peut ne pas exister) ; aucun chemin existant apres
# filtrage = rien a commiter. Chaque entree existante est verifiee : ni lien
# symbolique (l'entree elle-meme, et pas un parent qui la detournerait), un
# fichier pour les trois fichiers et un repertoire pour MEMORY/eval, un chemin
# canonique qui reste sous REPO_REAL, et aucun depot imbrique sous MEMORY/eval
# (gitlink).
PATHS=()
collect_paths() {
  local rel target real nested
  PATHS=()
  for rel in "${ALLOWLIST[@]}"; do
    target="$REPO_REAL/$rel"
    if [ ! -e "$target" ] && [ ! -L "$target" ]; then
      continue
    fi
    if [ -L "$target" ]; then
      die "entree de l'allowlist est un lien symbolique: $rel"
    fi
    if [ "$rel" = "MEMORY/eval" ]; then
      if [ ! -d "$target" ]; then
        die "entree de l'allowlist n'est pas un repertoire: $rel"
      fi
      # Un depot imbrique sous MEMORY/eval devient un gitlink : `git add` sort
      # en 0, le contenu du sous-depot n'entre pas dans le commit, et le commit
      # annonce serait partiel. On refuse le depot plutot que de le commiter a
      # moitie ; resoudre le cas (submodule) n'a pas de sens pour la memoire.
      nested="$(find "$target" -name .git -print -quit)" || die "recherche de depot imbrique impossible: $rel"
      if [ -n "$nested" ]; then
        die "depot imbrique sous MEMORY/eval: $nested"
      fi
    else
      if [ ! -f "$target" ]; then
        die "entree de l'allowlist n'est pas un fichier: $rel"
      fi
    fi
    real="$(realpath -e -- "$target" 2>/dev/null)" || die "chemin de l'allowlist non resoluble: $rel"
    if [ "$real" != "$target" ]; then
      die "entree de l'allowlist hors du depot (lien symbolique dans le chemin ?): $rel -> $real"
    fi
    PATHS+=("$rel")
  done
  [ "${#PATHS[@]}" -gt 0 ] || die "aucun chemin de l'allowlist n'existe dans $REPO_REAL"
}

# Apres le commit : un chemin de l'allowlist encore modifie ou non suivi prouve
# que le commit est partiel (un filtre, un chemin saute). Les modifications du
# depot hors allowlist ne declenchent pas ce refus.
# Defense en profondeur, pas un test de comportement : avec `add -A -f` sur des
# chemins fixes, aucun declencheur deterministe n'a ete trouve dans un depot
# sain — un .gitignore ou .git/info/exclude est passe outre par -f, le bit
# skip-worktree fait echouer `git add` (donc pas de commit), et un sous-depot
# est refuse avant par collect_paths. La branche d'echec n'est donc pas
# atteignable par un test deterministe : le test verifie seulement que l'appel
# suit le commit.
# Limite connue : un chemin marque assume-unchanged (`git update-index
# --assume-unchanged`) est invisible pour `git status`, donc pour cette garde ;
# ce cas suppose une manipulation locale de l'index.
check_no_partial_commit() {
  local status_out line path rel
  status_out="$("${GIT_SAFE[@]}" status --porcelain)" || die "git status a echoue"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    path="${line:3}"
    case "$path" in
      *" -> "*) path="${path##* -> }" ;;
    esac
    case "$path" in
      \"*\") path="${path#\"}"; path="${path%\"}" ;;
    esac
    for rel in "${PATHS[@]}"; do
      if [ "$path" = "$rel" ] || [ "${path#"$rel"/}" != "$path" ] || [ "${rel#"$path"/}" != "$rel" ]; then
        die "commit partiel: $path reste non commite"
      fi
    done
  done <<< "$status_out"
}

# Appartenance a l'allowlist : le fichier exact, ou tout ce qui est sous un
# repertoire de l'allowlist (MEMORY/eval/**). Refus explicite de tout chemin de
# .git, en defense en profondeur : collect_paths refuse deja un sous-depot.
allowed_entry() {
  local entry="$1" rel
  case "$entry" in
    */.git|*/.git/*) return 1 ;;
  esac
  for rel in "${PATHS[@]}"; do
    if [ "$entry" = "$rel" ]; then
      return 0
    fi
    case "$entry" in
      "$rel"/*) return 0 ;;
    esac
  done
  return 1
}

# Apres staging : tout ce qui est indexe appartient a l'allowlist (meme controle
# que check_index de git-writer, sans exception : il n'y a pas de recu ici), et
# au moins un fichier de l'allowlist est indexe — sinon le diff est vide et il
# n'y a rien a commiter.
INDEX_BAD=""
INDEX_COUNT=0
check_index_allowed() {
  local entry list
  list="$(mktemp /tmp/memory-writer-stage.XXXXXX)" || die "mktemp a echoue"
  if ! "${GIT_SAFE[@]}" diff --cached --no-renames --name-only -z > "$list"; then
    rm -f "$list"
    die "controle de l'index impossible (git diff --cached a echoue)"
  fi
  INDEX_BAD=""
  INDEX_COUNT=0
  while IFS= read -r -d '' entry; do
    INDEX_COUNT=$((INDEX_COUNT + 1))
    if ! allowed_entry "$entry"; then
      INDEX_BAD="$entry"
      break
    fi
  done < "$list"
  rm -f "$list"
  [ -z "$INDEX_BAD" ] || die "index contient un fichier hors allowlist: $INDEX_BAD"
  [ "$INDEX_COUNT" -gt 0 ] || die "diff vide: aucun fichier de l'allowlist n'est modifie, pas de commit"
}

MESSAGE_FILE=""
DRY_RUN=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --message-file)
      [ "$#" -ge 2 ] || die "--message-file attend un chemin"
      MESSAGE_FILE="$2"
      shift 2
      ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "argument inconnu: $1" ;;
  esac
done

if [ -z "$MESSAGE_FILE" ]; then
  usage
  exit 2
fi

check_repo
check_branch
check_remote
check_git_config
check_message "$MESSAGE_FILE"
check_index_clean
collect_paths

MESSAGE="$(< "$MESSAGE_FILE")" || die "fichier de message illisible: $MESSAGE_FILE"

print_cmd() {
  printf '[dry-run]'
  printf ' %q' "$@"
  printf '\n'
}

if [ "$DRY_RUN" = 1 ]; then
  # --literal-pathspecs : sans lui, `--` n'annule que les options ; `*`, `:` et
  # `:(glob)*` resteraient des pathspecs. -A stage aussi les suppressions, -f
  # passe outre un .gitignore qui masquerait un fichier de l'allowlist. La
  # commande imprimee est exactement celle qui serait executee.
  print_cmd "${GIT_SAFE[@]}" --literal-pathspecs add -A -f -- "${PATHS[@]}"
  print_cmd "${GIT_SAFE[@]}" -c user.name="memory writer" -c user.email="memory-writer@localhost" commit --no-verify -m "$MESSAGE"
  exit 0
fi

"${GIT_SAFE[@]}" --literal-pathspecs add -A -f -- "${PATHS[@]}" || die "git add a echoue"

check_index_allowed

# Identite de commit fixee : le depot de la memoire peut n'avoir aucun user.*
# configure, et l'auteur doit rester identifiable. --no-verify et
# core.hooksPath=/dev/null (dans GIT_SAFE) neutralisent les hooks pre-commit et
# commit-msg du depot ; les cles de configuration locales sont refusees en amont
# par check_git_config (voir la neutralisation en tete de script).
commit_out="$("${GIT_SAFE[@]}" -c user.name="memory writer" -c user.email="memory-writer@localhost" commit --no-verify -m "$MESSAGE" 2>&1)" || {
  printf '%s\n' "$commit_out"
  die "commit echoue"
}
printf '%s\n' "$commit_out"
sha="$("${GIT_SAFE[@]}" rev-parse HEAD)" || die "SHA introuvable apres commit"

check_no_partial_commit

# Le compte rendu est imprime par le wrapper : l'appelant n'a pas a relire git.
"${GIT_SAFE[@]}" show --stat --oneline HEAD || die "git show a echoue"
"${GIT_SAFE[@]}" status --porcelain || die "git status a echoue"
files_list="$("${GIT_SAFE[@]}" show --name-only --format= HEAD)" || die "liste des fichiers du commit introuvable"

printf '[memory-writer] SHA: %s\n' "$sha"
printf '[memory-writer] fichiers: %s\n' "$(printf '%s' "$files_list" | tr '\n' ' ' | sed -e 's/[[:space:]]*$//')"
printf '[memory-writer] remote: absent\n'
