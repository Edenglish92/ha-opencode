#!/bin/bash -p
# /etc/git-writer.sh — commit et push bornes pour l'agent git-writer.
#
# Interface :
#   git-writer.sh --branch <nom> --message <texte> --file <chemin> \
#                 [--file <chemin>...] [--dry-run]
#
# Le wrapper ne construit que ces commandes : git --literal-pathspecs add --
# <fichiers>, la review gate /etc/review-gate.sh, git commit -m <message>,
# timeout 120 git push -u origin <branche>. Si `git push` echoue ou depasse le
# timeout, le commit reste local et le push se fait a la main ; le wrapper
# n'offre pas de chemin de push seul, pour qu'aucun commit non gate ne soit
# publie par l'agent. Si l'index ne contient que le recu de la gate (second
# appel apres un commit reussi), aucun fichier nomme ne serait publie : le
# wrapper refuse le commit.
# Aucun --force, --amend, reset, clean, remote, fetch, checkout, switch ni
# push main. Le PAT et git credential restent internes a git.
set -euo pipefail
umask 077
# REVIEW_GATE_TIMEOUT et REVIEW_GATE_RETRY sont effaces par l'assainissement
# ci-dessous : on capture les deux valeurs avant, sinon les valeurs par defaut
# (1800 et 1) vaudraient toujours et le parametre serait ignore.
GATE_TIMEOUT="${REVIEW_GATE_TIMEOUT:-1800}"
case "$GATE_TIMEOUT" in ''|*[!0-9]*) GATE_TIMEOUT=1800 ;; esac
GATE_RETRY="${REVIEW_GATE_RETRY:-1}"
case "$GATE_RETRY" in ''|*[!0-9]*) GATE_RETRY=1 ;; esac
# `#!/usr/bin/env bash` + un PATH herite sont le vecteur : la regle `shell` de
# l'agent matche par sous-chaine, donc `PATH=/tmp/x:$PATH /etc/git-writer.sh ...`
# ferait resoudre bash/git vers un faux binaire (faux PASS, PAT ecrit sur stdin).
# On fige l'interpreteur et on ecrase PATH.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin
export PATH
# /data/bin porte opencode (OC_BIN dans run.sh) : la gate l'y resout via ce PATH.

# -p ferme BASH_ENV, ENV et les fonctions importees, avant la premiere ligne ;
# LD_PRELOAD reste hors de portee d'un script (voir ADR-0024).
# Environnement non herite : la regle `shell` de l'agent matche par sous-chaine,
# donc `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper
# GIT_CONFIG_VALUE_0='!...' /etc/git-writer.sh ...` est accepte et ferait jouer
# ce helper par `git credential fill`. On supprime TOUTES les variables
# exportees sauf celles que bash manipule (enumeration, pas liste noire), puis
# les fonctions exportees.
while IFS= read -r v; do
  case "$v" in PATH|PWD|SHLVL|OLDPWD|_) continue ;; esac
  unset -v "$v" 2>/dev/null || true
done < <(compgen -e)
while IFS= read -r f; do
  unset -f "$f" 2>/dev/null || true
done < <(compgen -A function)
IFS=$' \t\n'
# HOME n'est jamais lu depuis l'environnement (ni /etc/passwd) : l'app fixe
# HOME=/data/home dans run.sh ; c'est la que vivent .gitconfig, .git-credentials
# et .config/opencode dont dependent le PAT et la gate.
HOME=/data/home
export HOME
# Variables voulues, posees apres l'assainissement. GIT_CONFIG_NOSYSTEM=1 coupe
# la config systeme. Le wrapper ne pose pas GIT_CONFIG_GLOBAL ; si elle est
# heritee, elle est supprimee ; git utilise alors $HOME/.gitconfig et
# ~/.git-credentials.
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false
export SSH_ASKPASS_REQUIRE=never GIT_CONFIG_NOSYSTEM=1

REPO=/share/ha-opencode
GATE=/etc/review-gate.sh

usage() {
  cat >&2 <<'EOF'
usage: git-writer.sh --branch <nom> --message <texte> --file <chemin> [--file <chemin>...] [--dry-run]
EOF
}

die() {
  printf '[git-writer] erreur: %s\n' "$*" >&2
  exit 1
}

cd "$REPO" || { echo "[git-writer] erreur: depot introuvable: $REPO" >&2; exit 1; }
# Toute comparaison de chemin se fait sur la racine canonique : un depot
# atteint par un lien symbolique a des chemins reels qui ne commencent pas par
# $REPO, et une comparaison textuelle refuserait alors ses propres fichiers.
REPO_REAL="$(realpath -e -- "$REPO")" || die "racine du depot non resoluble: $REPO"
# Le recu de la gate ne doit pas etre reutilise : un recu pre-ecrit au hash du
# diff ne dispense pas de la relecture (voir review-gate.sh). La variable est
# prefixee sur l'appel de la gate seulement : l'exporter globalement la ferait
# heriter par le hook pre-commit du `git commit`, qui relancerait le reviewer.

# La branche doit etre la branche courante, valide, et jamais main/HEAD/refs.
# Le depot doit deja etre sur la branche de travail : le wrapper ne cree ni ne
# change de branche (pas de switch/checkout, ADR-0024).
check_branch() {
  local b="$1" current
  [ -n "$b" ] || die "branche vide"
  case "$b" in
    -*|HEAD|refs/*|main|*..*) die "branche interdite: $b" ;;
  esac
  [[ "$b" =~ ^[A-Za-z0-9._/-]+$ ]] || die "branche invalide: $b"
  current="$(git symbolic-ref --short HEAD 2>/dev/null || true)"
  if [ -z "$current" ] || [ "$current" = "main" ]; then
    die "branche courante '${current:-detachee}' : creez d'abord la branche de travail (git switch -c <nom>) ; le wrapper ne cree ni ne change de branche"
  fi
  [ "$current" = "$b" ] || die "branche demandee '$b' differente de la branche courante '$current'"
}

# Chaque fichier doit exister, etre un fichier regulier sous le depot, et ne pas
# toucher aux zones interdites. Le chemin relatif sert a git add --. Les
# comparaisons portent sur $REPO_REAL : un depot atteint par un lien symbolique
# reste dans ses bornes. `.git` est refuse qu'il soit un repertoire (depot
# normal) ou un fichier (worktree lie, ou le motif `.git/*` ne matche rien).
FILES_REL=()
# Recu extrait de la sortie de la gate (unique chemin .review-gate accepte).
RECEIPT=""
check_file() {
  local f="$1" real rel
  real="$(realpath -e -- "$f" 2>/dev/null)" || die "fichier introuvable: $f"
  [ -f "$real" ] || die "pas un fichier regulier: $f"
  case "$real" in
    "$REPO_REAL"/*) ;;
    *) die "fichier hors $REPO_REAL: $real" ;;
  esac
  case "$real" in
    "$REPO_REAL"/.git|"$REPO_REAL"/.git/*|"$REPO_REAL"/.review-gate|"$REPO_REAL"/.review-gate/*) die "fichier interdit: $real" ;;
    */secrets.yaml|*/.git-credentials|*/.storage|*/.storage/*) die "fichier interdit: $real" ;;
  esac
  rel="$(realpath --relative-to="$REPO_REAL" -- "$real")" || die "chemin relatif impossible: $real"
  FILES_REL+=("$rel")
}

# Apres la gate, l'index doit contenir exactement les fichiers demandes plus le
# recu designe par la sortie de CETTE gate (RECEIPT) : ce que le coder aurait pu
# stager (secrets.yaml, .storage, .git/*, un recu pre-ecrit) ferait echouer le
# commit. `-z` garde les noms avec espaces, sans decoupage. `--no-renames` est
# indispensable : un `git mv secrets.yaml README.md` stage n'affiche que
# `README.md`, le contenu interdit passerait sous un nom autorise.
INDEX_BAD=""
# Entrees stagees, telles que lues par check_index (recu compris) : le garde
# « recu seul » les recompte sans relancer `git diff`.
STAGED_REL=()
check_index() {
  local entry rel list bad=0
  STAGED_REL=()
  list="$(mktemp /tmp/git-writer-index.XXXXXX)" || return 1
  if ! git diff --cached --no-renames --name-only -z > "$list"; then
    rm -f "$list"
    INDEX_BAD="(git diff --cached a echoue)"
    return 1
  fi
  while IFS= read -r -d '' entry; do
    STAGED_REL+=("$entry")
    case "$entry" in
      .review-gate/*)
        if [ -n "$RECEIPT" ] && [ "$entry" = "$RECEIPT" ]; then
          continue
        fi
        ;;
    esac
    bad=1
    for rel in "${FILES_REL[@]}"; do
      if [ "$entry" = "$rel" ]; then
        bad=0
        break
      fi
    done
    if [ "$bad" = 1 ]; then
      INDEX_BAD="$entry"
      break
    fi
  done < "$list"
  rm -f "$list"
  [ "$bad" = 0 ]
}

BRANCH=""
MESSAGE=""
DRY_RUN=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --branch) [ "$#" -ge 2 ] || die "--branch attend une valeur"; BRANCH="$2"; shift 2 ;;
    --message) [ "$#" -ge 2 ] || die "--message attend une valeur"; MESSAGE="$2"; shift 2 ;;
    --file) [ "$#" -ge 2 ] || die "--file attend un chemin"; check_file "$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "argument inconnu: $1" ;;
  esac
done

[ -n "$BRANCH" ] || { usage; exit 2; }
[ -n "$MESSAGE" ] || { usage; exit 2; }
[ "${#FILES_REL[@]}" -gt 0 ] || { usage; exit 2; }
check_branch "$BRANCH"

print_cmd() {
  printf '[dry-run]'
  printf ' %q' "$@"
  printf '\n'
}

if [ "$DRY_RUN" = 1 ]; then
  # --literal-pathspecs : sans lui, `--` n'annule que les options ; `*`, `:` et
  # `:(glob)*` restent des pathspecs et stageraient d'autres fichiers.
  print_cmd git --literal-pathspecs add -- "${FILES_REL[@]}"
  print_cmd env "REVIEW_GATE_NO_REUSE=1" "REVIEW_GATE_TIMEOUT=$GATE_TIMEOUT" "REVIEW_GATE_RETRY=$GATE_RETRY" /bin/bash "$GATE" precommit
  print_cmd git commit -m "$MESSAGE"
  print_cmd timeout 120 git push -u origin "$BRANCH"
  exit 0
fi

git --literal-pathspecs add -- "${FILES_REL[@]}"

# Pre-controle AVANT la gate : l'index ne doit contenir que les fichiers nommes.
# Sinon un fichier deja stage par le coder (secrets.yaml, faux recu...) partirait
# dans le diff envoye au reviewer. RECEIPT vide : aucune exception .review-gate.
check_index || die "index contient un fichier non valide avant la gate: ${INDEX_BAD:-inconnu}"

# REVIEW_GATE_NO_REUSE=1 : la gate relance le reviewer au lieu d'accepter un
# recu existant, qu'un coder aurait pu pre-ecrire au hash du diff. La variable
# est prefixee via `env` sur l'appel de la gate seulement (jamais exportee
# globalement), et le dry-run imprime exactement cette commande.
gate_out="$(env REVIEW_GATE_NO_REUSE=1 "REVIEW_GATE_TIMEOUT=$GATE_TIMEOUT" "REVIEW_GATE_RETRY=$GATE_RETRY" /bin/bash "$GATE" precommit 2>&1)" || {
  printf '%s\n' "$gate_out"
  die "gate non PASS : arret sans commit"
}
printf '%s\n' "$gate_out"
grep -q '^review-gate: PASS' <<<"$gate_out" || die "gate sans PASS : arret sans commit"
# Lier le recu a CETTE sortie : un fichier .review-gate pre-ecrit ne compte pas.
RECEIPT="$(printf '%s\n' "$gate_out" | sed -nE 's/^review-gate: PASS .* — (\.review-gate\/[0-9a-f]{64}\.json)$/\1/p' | tail -n1)"
[ -n "$RECEIPT" ] || die "gate PASS sans recu identifiable : arret sans commit"

check_index || die "index contient un fichier non valide: ${INDEX_BAD:-inconnu}"

# Second appel apres un commit reussi : les fichiers nommes sont deja commites,
# `git add` ne stage donc rien, la gate relance le reviewer et n'ajoute que son
# recu. Un commit ne contenant que le recu ne publierait aucun fichier nomme :
# refus explicite. Le compte porte sur les entrees deja lues par check_index
# (aucun second `git diff`) ; `.review-gate/*` n'est jamais dans FILES_REL, donc
# le recu ne compte pas.
NAMED_STAGED=0
for entry in "${STAGED_REL[@]}"; do
  for rel in "${FILES_REL[@]}"; do
    if [ "$entry" = "$rel" ]; then
      NAMED_STAGED=$((NAMED_STAGED + 1))
      break
    fi
  done
done
[ "$NAMED_STAGED" -gt 0 ] || die "aucun fichier nomme n'est modifie : pas de commit (recu seul)"

commit_out="$(git commit -m "$MESSAGE" 2>&1)" || {
  printf '%s\n' "$commit_out"
  die "commit echoue"
}
printf '%s\n' "$commit_out"
sha="$(git rev-parse HEAD)" || die "SHA introuvable apres commit"

push_out="$(timeout 120 git push -u origin "$BRANCH" 2>&1)" || {
  printf '%s\n' "$push_out"
  die "push echoue"
}
printf '%s\n' "$push_out"

printf '[git-writer] gate: PASS\n'
printf '[git-writer] SHA: %s\n' "$sha"
printf '[git-writer] branche: %s\n' "$BRANCH"
printf '[git-writer] push: ok\n'
