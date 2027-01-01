#!/usr/bin/env bash
# Test hermetique de /etc/memory-writer.sh (ADR-0034) :
#   - interface : --help sort en 0, --message-file est obligatoire (code 2 sans
#     lui), et les arguments inconnus sont refuses — dont les options de fichier
#     de git-writer (--file, --branch) et tout chemin de push, qui n'a aucun
#     sens dans un wrapper commit-only ;
#   - preconditions : depot absent, branche courante differente de master, HEAD
#     detache, `.git` en fichier (gitdir externe), distant present, configuration
#     locale executante ou detournante (filter.* dans .git/config et dans
#     .git/config.worktree, core.worktree),
#     message absent/vide/sans `docs(memory):`/sans § dans le corps (un § present
#     seulement dans le sujet est refuse), index deja sale, diff
#     vide — chaque refus laisse le depot sans commit ;
#   - allowlist : seuls PLAN-ADDON.md, MEMORY/INDEX.md, MEMORY/QUESTIONS.md,
#     EXPLOITATION.md, ROTATION-SECRETS.md et MEMORY/eval entrent dans le
#     commit ; MEMORY/journal/**, secrets.yaml et un fichier quelconque ne sont
#     jamais indexes, meme presents dans le depot ;
#     MEMORY/QUESTIONS.md absent est ignore ; un lien symbolique a la place d'une
#     entree est refuse, et un depot imbrique sous MEMORY/eval aussi (gitlink :
#     `git add` sort en 0 et son contenu n'entre pas dans le commit) ;
#   - EXPLOITATION.md (ADR-0042) : modifiee seule, elle est commitee et la gate
#     documentaire est appelee ; un fichier voisin du workspace
#     (MATTER-THREAD-INSTALLATION.md) reste refuse ;
#   - ROTATION-SECRETS.md (ADR-0059) : modifiee seule, elle est commitee et la
#     gate documentaire est appelee ; MATTER-THREAD-INSTALLATION.md reste refuse ;
#   - MEMORY/eval est exerce reellement : modification, creation et suppression
#     (non stagee) entrent dans le commit ; un .gitignore qui masquerait un
#     fichier ne peut pas produire un succes partiel silencieux ;
#   - cas nominal : un commit, auteur `memory writer <memory-writer@localhost>`,
#     sortie du wrapper avec SHA et `remote: absent`, depot toujours sans
#     distant ;
#   - dry-run : les commandes sont imprimees, aucun commit, index inchange ;
#   - message consomme (ADR-0107) : supprime apres un commit reussi, garde en
#     dry-run et sur refus, jamais supprime dans le depot ; un second appel sans
#     nouvelle ecriture echoue sur « fichier de message introuvable » ;
#   - hooks pre-commit ET post-commit executables deposes dans le depot : aucun
#     temoin n'apparait (core.hooksPath=/dev/null ; --no-verify ne suffirait pas
#     pour post-commit) ;
#   - absence de reseau et neutralisation de la config git : preuve statique sur
#     le texte du wrapper (GIT_CONFIG_GLOBAL/GIT_CONFIG_NOSYSTEM, les cinq
#     options de GIT_SAFE, aucune invocation de git hors GIT_SAFE, et les
#     sous-commandes distantes — push, fetch, pull, clone, ls-remote,
#     send-email — cherchees comme mots, sans prefixe `git `) ;
#   - check_no_partial_commit : son appel est verifie statiquement, APRES la
#     ligne de commit. C'est une defense en profondeur dont la branche d'echec
#     n'est pas atteignable par un test deterministe (voir le commentaire du
#     cas dans le fichier).
#   - refus de la gate : la desindexation de l'allowlist (ADR-0041) laisse
#     l'index vide, le code de sortie inchange, la modification dans l'arbre de
#     travail, et un second appel atteint de nouveau la gate au lieu d'etre
#     bloque par check_index_clean ;
# Aucun commit hors des depots temporaires crees par le test.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

wrapper="$(pwd)/opencode_vscode/memory-writer.sh"
mkdir -p /tmp/opencode
tmpdir="$(mktemp -d /tmp/opencode/memory-writer-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
mkdir -p "$tmpdir/home"
export HOME="$tmpdir/home"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
# Le test pose GIT_CONFIG_GLOBAL=/dev/null, comme le wrapper : aucune config
# globale n'est lue. Ce fichier n'est donc pas la source de l'identite (les
# depots de test posent user.* en local, et le wrapper passe -c) ; il rend
# seulement visible une regression qui relirait la config globale.
cat > "$tmpdir/home/.gitconfig" <<'EOF'
[user]
	name = test-global
	email = test-global@example.invalid
EOF

# Copie de travail : le wrapper livre cd /share/opencode et HOME=/data/home ; en
# CI le depot de test est ailleurs. La copie ne change que les lignes REPO, GATE
# et HOME, le reste du script teste est identique. GATE est remplace par une
# fausse gate : aucune execution de la vraie gate (elle coute une passe de modele
# et ecrit un recu). Le PATH epingle du wrapper est conserve (c'est lui qui rend
# un faux binaire inutile).
make_wrapper() {
  local out="$1" repo="$2" gate="${3:-$default_gate}"
  awk -v repo="$repo" -v gate="$gate" -v home="$tmpdir/home" '
    $0 == "REPO=/share/opencode" { print "REPO=" repo; next }
    $0 == "GATE=/etc/review-gate.sh" { print "GATE=" gate; next }
    $0 == "HOME=/data/home" { print "HOME=" home; next }
    { print }' "$wrapper" > "$out"
  chmod +x "$out"
  grep -Fq "REPO=$repo" "$out" || { echo "erreur: copie du wrapper sans REPO" >&2; exit 1; }
  grep -Fq "GATE=$gate" "$out" || { echo "erreur: copie du wrapper sans GATE" >&2; exit 1; }
  grep -Fq "HOME=$tmpdir/home" "$out" || { echo "erreur: copie du wrapper sans HOME temporaire" >&2; exit 1; }
  if grep -Eq '^[[:space:]]*HOME=/data/home' "$out"; then
    echo "erreur: copie du wrapper dependant de /data/home" >&2
    exit 1
  fi
}

# Fausse gate : journalise ses arguments et les REVIEW_GATE_* recus, puis rend un
# code et un texte fixes. Les valeurs sont cuites dans le fichier (le wrapper
# assainit l'environnement : une variable exportee par le test ne la joindrait
# pas). `receipt` optionnel : un fichier ecrit a cet emplacement, pour prouver
# qu'il n'entre ni dans l'index ni dans le commit.
write_fake_gate() {
  local out="$1" log="$2" rc="$3" msg="$4" receipt="${5:-}"
  {
    printf '#!/bin/bash\n'
    printf 'printf "args: %%s\\n" "$*" >> %q\n' "$log"
    printf 'env | grep -E "^REVIEW_GATE_" | sort >> %q\n' "$log"
    if [ -n "$receipt" ]; then
      printf 'mkdir -p %q\n' "$(dirname -- "$receipt")"
      printf 'printf "{}\\n" > %q\n' "$receipt"
    fi
    printf 'printf "%%s\\n" %q\n' "$msg"
    printf 'exit %s\n' "$rc"
  } > "$out"
  chmod +x "$out"
}

# Derniere copie preparee (evite de lancer make_wrapper en sous-shell).
GATE_LOG="$tmpdir/gate.log"
default_gate="$tmpdir/gate-default.sh"
write_fake_gate "$default_gate" "$GATE_LOG" 0 'DOC_CHECK: PASS'
: > "$GATE_LOG"

W=""
wrapper_for() {
  W="$tmpdir/w-$1.sh"
  make_wrapper "$W" "$2" "${3:-$default_gate}"
}

fail=0
ok() { printf 'ok: %s\n' "$1"; }
ko() { printf 'erreur: %s\n' "$1" >&2; fail=1; }

run_ok() {
  local desc="$1"
  shift
  if "$@" >"$tmpdir/out" 2>"$tmpdir/err"; then
    ok "$desc"
  else
    ko "$desc (rc non nul)"
    sed 's/^/  /' "$tmpdir/err" >&2
  fi
}

run_fail() {
  local desc="$1"
  shift
  if "$@" >"$tmpdir/out" 2>"$tmpdir/err"; then
    ko "$desc (aurait du echouer)"
  else
    ok "$desc"
  fi
}

# Echec attendu, avec un motif present sur stderr : sans le motif, un refus
# pour une autre raison passerait pour le bon.
run_fail_msg() {
  local desc="$1" pattern="$2"
  shift 2
  if "$@" >"$tmpdir/out" 2>"$tmpdir/err"; then
    ko "$desc (aurait du echouer)"
  elif grep -qF -- "$pattern" "$tmpdir/err"; then
    ok "$desc"
  else
    ko "$desc (message attendu absent: $pattern)"
    sed 's/^/  /' "$tmpdir/err" >&2
  fi
}

commit_count() { git -C "$1" rev-list --count HEAD; }

# Depot de test standard : master, un commit initial, l'allowlist complete et
# AUCUN distant — c'est justement l'absence de distant qui est testee.
new_repo() {
  local dir="$1" branch="${2:-master}" with_questions="${3:-yes}"
  git init -q -b "$branch" "$dir"
  git -C "$dir" config user.email test@example.invalid
  git -C "$dir" config user.name test
  mkdir -p "$dir/MEMORY/eval"
  printf 'plan initial\n' > "$dir/PLAN-ADDON.md"
  printf 'index initial\n' > "$dir/MEMORY/INDEX.md"
  if [ "$with_questions" = yes ]; then
    printf 'questions initiales\n' > "$dir/MEMORY/QUESTIONS.md"
  fi
  printf 'feuille initiale\n' > "$dir/EXPLOITATION.md"
  printf 'rotation initiale\n' > "$dir/ROTATION-SECRETS.md"
  printf 'eval initiale\n' > "$dir/MEMORY/eval/case.md"
  git -C "$dir" add -A
  git -C "$dir" commit -qm init
}

# Plan structure pour les cas de perimetre (ADR-0038) : §2 et §3 portent
# l'autorite, §4 et §5 non.
write_structured_plan() {
  cat > "$1/PLAN-ADDON.md" <<'PLAN'
# Plan de test

## 1. Intro
introduction

## 2. Autorite
decision deux

## 3. Sections
decision trois

## 4. Annexes
annexe quatre

## 5. Suivi
suivi cinq
PLAN
}

new_plan_repo() {
  local dir="$1"
  new_repo "$dir"
  write_structured_plan "$dir"
  git -C "$dir" add PLAN-ADDON.md
  git -C "$dir" commit -qm "plan structure"
}

# Fichiers de message, ecrits une fois : le corps porte un § (condition 4).
msg_ok="$tmpdir/msg-ok.txt"
msg_no_prefix="$tmpdir/msg-sans-prefixe.txt"
msg_no_section="$tmpdir/msg-sans-section.txt"
# Deux variantes du § mal place : dans le sujet seul, puis dans le sujet avec un
# corps qui n'en porte pas. Le § exige porte sur le corps (a partir de la
# deuxieme ligne).
msg_subject_only="$tmpdir/msg-sujet-seul-section.txt"
msg_subject_body_no_section="$tmpdir/msg-sujet-et-corps-sans-section.txt"
msg_empty="$tmpdir/msg-vide.txt"
msg_missing="$tmpdir/msg-absent.txt"
# Le wrapper consomme le fichier de message apres un commit reussi (ADR-0107) :
# chaque appel doit donc repartir d'un fichier present. Ce helper le reecrit et
# rend son chemin, si bien que chaque invocation du wrapper recoit un message
# frais — comme l'appelant reel, qui fait ecrire le message avant chaque appel.
msg_file_ok() {
  printf 'docs(memory): decision test\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_ok"
  printf '%s' "$msg_ok"
}
msg_file_ok >/dev/null
printf 'decision sans prefixe\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_no_prefix"
printf 'docs(memory): decision test\n\nSans reference de section.\n' > "$msg_no_section"
printf 'docs(memory): §2.38 sans corps\n' > "$msg_subject_only"
printf 'docs(memory): §2.38 decision test\n\nCorps sans reference de section.\n' > "$msg_subject_body_no_section"
: > "$msg_empty"

# --- interface -------------------------------------------------------------
baserepo="$tmpdir/repo-base"
new_repo "$baserepo"
wrapper_for base "$baserepo"

run_ok "--help sort en 0" "$W" --help
grep -q '^usage: memory-writer.sh --message-file' "$tmpdir/err" \
  || ko "--help: usage absent de la sortie"

# Les options de fichier et de push de git-writer n'existent pas ici : elles
# doivent etre refusees comme arguments inconnus, pas ignorees.
run_fail_msg "argument inconnu --push" "argument inconnu: --push" \
  "$W" --message-file "$(msg_file_ok)" --push
run_fail_msg "argument inconnu --branch" "argument inconnu: --branch" \
  "$W" --branch master --message-file "$(msg_file_ok)"
run_fail_msg "argument inconnu --file" "argument inconnu: --file" \
  "$W" --message-file "$(msg_file_ok)" --file PLAN-ADDON.md
run_fail_msg "argument inconnu --message" "argument inconnu: --message" \
  "$W" --message test

# --message-file obligatoire : usage puis code 2 (et non 1 comme un refus).
for args in "" "--dry-run"; do
  set +e
  # shellcheck disable=SC2086  # decoupage volontaire des deux cas
  "$W" $args >"$tmpdir/out" 2>"$tmpdir/err"
  missing_rc=$?
  set -e
  if [ "$missing_rc" -eq 2 ]; then
    ok "sans --message-file (${args:-aucun argument}): code 2"
  else
    ko "sans --message-file (${args:-aucun argument}): code $missing_rc (2 attendu)"
    sed 's/^/  /' "$tmpdir/err" >&2
  fi
done

# --- fichier de message ----------------------------------------------------
msgrepo="$tmpdir/repo-message"
new_repo "$msgrepo"
wrapper_for message "$msgrepo"
printf 'modif message\n' >> "$msgrepo/PLAN-ADDON.md"
msg_base="$(commit_count "$msgrepo")"
run_fail_msg "message absent" "fichier de message introuvable" \
  "$W" --message-file "$msg_missing"
run_fail_msg "message vide" "fichier de message vide" \
  "$W" --message-file "$msg_empty"
run_fail_msg "message sans docs(memory):" "sans prefixe 'docs(memory):'" \
  "$W" --message-file "$msg_no_prefix"
run_fail_msg "message sans §" "sans reference '§'" \
  "$W" --message-file "$msg_no_section"
# Le § exigé porte sur le corps (à partir de la 2e ligne), pas sur le sujet.
# Deux cas distincts, chacun vérifié par l'absence de commit (git rev-list
# --count HEAD), pour qu'un refus pour une autre raison ne passe pas.
run_fail_msg "§ uniquement dans le sujet: refus" \
  "sans reference '§' dans le corps" \
  "$W" --message-file "$msg_subject_only"
if [ "$(commit_count "$msgrepo")" = "$msg_base" ]; then
  ok "§ uniquement dans le sujet: aucun commit"
else
  ko "§ uniquement dans le sujet: un commit a ete cree"
fi
run_fail_msg "§ dans le sujet mais corps sans §: refus" \
  "sans reference '§' dans le corps" \
  "$W" --message-file "$msg_subject_body_no_section"
if [ "$(commit_count "$msgrepo")" = "$msg_base" ]; then
  ok "§ dans le sujet, corps sans §: aucun commit"
else
  ko "§ dans le sujet, corps sans §: un commit a ete cree"
fi
if [ "$(commit_count "$msgrepo")" = "$msg_base" ]; then
  ok "message refuse: aucun commit cree"
else
  ko "message refuse: un commit a ete cree"
fi

# --- preconditions de depot ------------------------------------------------
branchrepo="$tmpdir/repo-branche"
new_repo "$branchrepo" feat/x
wrapper_for branche "$branchrepo"
printf 'modif branche\n' >> "$branchrepo/PLAN-ADDON.md"
branch_base="$(commit_count "$branchrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "branche feat/x (aurait du echouer)"
elif grep -qF 'feat/x' "$tmpdir/err" && grep -qF 'master' "$tmpdir/err"; then
  ok "branche feat/x: refus nommant la branche courante et master"
else
  ko "branche feat/x: message de refus attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$branchrepo")" = "$branch_base" ]; then
  ok "branche feat/x: aucun commit"
else
  ko "branche feat/x: un commit a eu lieu"
fi

detrepo="$tmpdir/repo-detache"
new_repo "$detrepo"
git -C "$detrepo" checkout -q --detach
wrapper_for detache "$detrepo"
printf 'modif detache\n' >> "$detrepo/PLAN-ADDON.md"
det_base="$(commit_count "$detrepo")"
run_fail_msg "HEAD detache" "HEAD detache" "$W" --message-file "$(msg_file_ok)"
if [ "$(commit_count "$detrepo")" = "$det_base" ]; then
  ok "HEAD detache: aucun commit"
else
  ko "HEAD detache: un commit a eu lieu"
fi

# .git en fichier : gitdir externe. check_repo refuse avant toute lecture de
# configuration, car $REPO/.git/config serait le fichier de renvoi et la vraie
# configuration (dans le gitdir) echapperait au controle. Refuser plutot que de
# resoudre le gitdir : la memoire est un depot local ordinaire.
gitdirrepo="$tmpdir/repo-gitdir"
git init -q -b master --separate-git-dir "$tmpdir/gitdir-externe" "$gitdirrepo"
git -C "$gitdirrepo" config user.email test@example.invalid
git -C "$gitdirrepo" config user.name test
mkdir -p "$gitdirrepo/MEMORY/eval"
printf 'plan initial\n' > "$gitdirrepo/PLAN-ADDON.md"
printf 'index initial\n' > "$gitdirrepo/MEMORY/INDEX.md"
printf 'questions initiales\n' > "$gitdirrepo/MEMORY/QUESTIONS.md"
printf 'eval initiale\n' > "$gitdirrepo/MEMORY/eval/case.md"
git -C "$gitdirrepo" add -A
git -C "$gitdirrepo" commit -qm init
wrapper_for gitdir "$gitdirrepo"
printf 'modif gitdir\n' >> "$gitdirrepo/PLAN-ADDON.md"
gitdir_base="$(commit_count "$gitdirrepo")"
if [ -f "$gitdirrepo/.git" ]; then
  ok "gitdir externe: le depot de test a bien .git en fichier (cas valide)"
else
  ko "gitdir externe: .git n'est pas un fichier (test invalide)"
fi
run_fail_msg "gitdir externe (.git en fichier)" "depot a .git en fichier" \
  "$W" --message-file "$(msg_file_ok)"
if [ "$(commit_count "$gitdirrepo")" = "$gitdir_base" ]; then
  ok "gitdir externe: aucun commit"
else
  ko "gitdir externe: un commit a eu lieu"
fi

remoterepo="$tmpdir/repo-distant"
new_repo "$remoterepo"
git init -q --bare "$tmpdir/distant.git"
git -C "$remoterepo" remote add origin "$tmpdir/distant.git"
wrapper_for distant "$remoterepo"
printf 'modif distant\n' >> "$remoterepo/PLAN-ADDON.md"
remote_base="$(commit_count "$remoterepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "distant present (aurait du echouer)"
elif grep -qF 'distant present' "$tmpdir/err" && grep -qF 'origin' "$tmpdir/err"; then
  ok "distant present: refus nommant origin"
else
  ko "distant present: message de refus attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$remoterepo")" = "$remote_base" ]; then
  ok "distant present: aucun commit"
else
  ko "distant present: un commit a eu lieu"
fi

# Index sale avant execution : le staging de l'utilisateur ne doit pas partir
# dans le commit, et le refus doit nommer le premier intrus.
dirtyrepo="$tmpdir/repo-index-sale"
new_repo "$dirtyrepo"
wrapper_for index-sale "$dirtyrepo"
printf 'hors allowlist\n' > "$dirtyrepo/extra.txt"
git -C "$dirtyrepo" add extra.txt
printf 'modif index sale\n' >> "$dirtyrepo/PLAN-ADDON.md"
dirty_base="$(commit_count "$dirtyrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "index sale (aurait du echouer)"
elif grep -qF 'index non vide avant staging' "$tmpdir/err" \
     && grep -qF 'extra.txt' "$tmpdir/err"; then
  ok "index sale: refus avant staging, intrus nomme"
else
  ko "index sale: message de refus attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$dirtyrepo")" = "$dirty_base" ]; then
  ok "index sale: aucun commit"
else
  ko "index sale: un commit a eu lieu"
fi
if grep -qxF 'extra.txt' <<<"$(git -C "$dirtyrepo" diff --cached --name-only)"; then
  ok "index sale: le staging de l'utilisateur est intact"
else
  ko "index sale: le wrapper a touche l'index de l'utilisateur"
fi

# Aucun des chemins de l'allowlist n'existe dans le depot : rien a commiter,
# refus explicite plutot qu'un `git add` sur une liste vide.
nopathrepo="$tmpdir/repo-sans-allowlist"
git init -q -b master "$nopathrepo"
git -C "$nopathrepo" config user.email test@example.invalid
git -C "$nopathrepo" config user.name test
printf 'readme\n' > "$nopathrepo/README.md"
git -C "$nopathrepo" add README.md
git -C "$nopathrepo" commit -qm init
wrapper_for sans-allowlist "$nopathrepo"
run_fail_msg "aucun chemin de l'allowlist present" "aucun chemin de l'allowlist" \
  "$W" --message-file "$(msg_file_ok)"

# Aucun chemin de l'allowlist modifie : diff vide, pas de commit.
nodiffrepo="$tmpdir/repo-diff-vide"
new_repo "$nodiffrepo"
wrapper_for diff-vide "$nodiffrepo"
nodiff_base="$(commit_count "$nodiffrepo")"
run_fail_msg "diff vide" "diff vide" "$W" --message-file "$(msg_file_ok)"
if [ "$(commit_count "$nodiffrepo")" = "$nodiff_base" ]; then
  ok "diff vide: aucun commit"
else
  ko "diff vide: un commit a ete cree"
fi

# --- chemins hors allowlist presents dans le depot -------------------------
# MEMORY/journal/**, secrets.yaml et NOTE.md existent mais ne doivent jamais
# entrer dans le commit : l'allowlist est fixee dans le script, il n'y a pas
# d'argument fichier.
foreignrepo="$tmpdir/repo-hors-allowlist"
new_repo "$foreignrepo"
wrapper_for hors-allowlist "$foreignrepo"
mkdir -p "$foreignrepo/MEMORY/journal"
printf 'journal\n' > "$foreignrepo/MEMORY/journal/2026-12-11.md"
printf 'secret\n' > "$foreignrepo/secrets.yaml"
printf 'note\n' > "$foreignrepo/NOTE.md"
printf 'modif allowlist\n' >> "$foreignrepo/PLAN-ADDON.md"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "hors allowlist: le commit du fichier autorise passe"
else
  ko "hors allowlist: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
foreign_files="$(git -C "$foreignrepo" show --name-only --format= HEAD)"
if [ "$foreign_files" = "PLAN-ADDON.md" ]; then
  ok "hors allowlist: le commit ne contient que PLAN-ADDON.md"
else
  ko "hors allowlist: contenu du commit inattendu: $foreign_files"
fi
foreign_tracked="$(git -C "$foreignrepo" ls-files)"
case "$foreign_tracked" in
  *MEMORY/journal/*|*secrets.yaml*|*NOTE.md*)
    ko "hors allowlist: un chemin interdit est suivi par git ($foreign_tracked)"
    ;;
  *)
    ok "hors allowlist: MEMORY/journal, secrets.yaml et NOTE.md restent non suivis"
    ;;
esac
if [ -z "$(git -C "$foreignrepo" diff --cached --name-only)" ]; then
  ok "hors allowlist: index vide apres le commit"
else
  ko "hors allowlist: un chemin interdit est encore stage"
fi

# --- fichier voisin du workspace : hors allowlist --------------------------
# MATTER-THREAD-INSTALLATION.md est un fichier de la racine du workspace, comme
# dans /share/opencode, mais il ne fait pas partie de l'allowlist : ADR-0042 et
# ADR-0059 ne l'etendent qu'a EXPLOITATION.md et ROTATION-SECRETS.md, en plus
# des trois chemins d'ADR-0034. Seul ce fichier modifie => aucun chemin de
# l'allowlist ne change, le wrapper refuse.
neighrepo="$tmpdir/repo-voisin-workspace"
new_repo "$neighrepo"
wrapper_for voisin-workspace "$neighrepo"
printf 'doc voisine initiale\n' > "$neighrepo/MATTER-THREAD-INSTALLATION.md"
git -C "$neighrepo" add MATTER-THREAD-INSTALLATION.md
git -C "$neighrepo" commit -qm "doc voisine initiale"
printf 'doc voisine modifiee\n' >> "$neighrepo/MATTER-THREAD-INSTALLATION.md"
neigh_base="$(commit_count "$neighrepo")"
run_fail_msg "voisin du workspace: refus (aucun chemin de l'allowlist modifie)" "diff vide" \
  "$W" --message-file "$(msg_file_ok)"
if [ "$(commit_count "$neighrepo")" = "$neigh_base" ]; then
  ok "voisin du workspace: aucun commit"
else
  ko "voisin du workspace: un commit a ete cree"
fi
if git -C "$neighrepo" diff --quiet -- MATTER-THREAD-INSTALLATION.md; then
  ko "voisin du workspace: la modification a disparu de l'arbre de travail"
else
  ok "voisin du workspace: la modification reste non commitee"
fi

# MEMORY/QUESTIONS.md absent : ignore, pas d'erreur.
noqrepo="$tmpdir/repo-sans-questions"
new_repo "$noqrepo" master no
wrapper_for sans-questions "$noqrepo"
printf 'modif sans questions\n' >> "$noqrepo/PLAN-ADDON.md"
if [ -e "$noqrepo/MEMORY/QUESTIONS.md" ]; then
  ko "sans QUESTIONS.md: le depot de test le contient (test invalide)"
fi
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "MEMORY/QUESTIONS.md absent: chemin ignore, le commit passe"
else
  ko "MEMORY/QUESTIONS.md absent: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -z "$(git -C "$noqrepo" show --name-only --format= HEAD | grep -F 'MEMORY/QUESTIONS.md' || true)" ]; then
  ok "MEMORY/QUESTIONS.md absent: absent du commit"
else
  ko "MEMORY/QUESTIONS.md absent: present dans le commit"
fi

# --- MEMORY/eval exerce reellement -----------------------------------------
# Le repertoire de l'allowlist n'est pas qu'une entree : `git add -A -f --
# MEMORY/eval` doit couvrir son contenu, creations comprises, et une suppression
# non stagee doit etre enregistree par le commit.
evalrepo="$tmpdir/repo-eval"
new_repo "$evalrepo"
wrapper_for eval "$evalrepo"
printf 'eval modifiee\n' >> "$evalrepo/MEMORY/eval/case.md"
mkdir -p "$evalrepo/MEMORY/eval/sub"
printf 'nouvelle eval\n' > "$evalrepo/MEMORY/eval/sub/x.md"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "MEMORY/eval: le commit passe avec une modification et une creation"
else
  ko "MEMORY/eval: echec inattendu sur modification + creation"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
eval_files="$(git -C "$evalrepo" show --name-only --format= HEAD | sort)"
eval_expected="$(printf 'MEMORY/eval/case.md\nMEMORY/eval/sub/x.md\n' | sort)"
if [ "$eval_files" = "$eval_expected" ]; then
  ok "MEMORY/eval: modification et creation sont dans le commit"
else
  ko "MEMORY/eval: contenu du commit inattendu: $eval_files"
fi
# Suppression NON stagee : `rm` et non `git rm` (git rm stage la suppression, ce
# que check_index_clean refuse a juste titre — comportement deja teste). C'est
# l'etat que -A doit rattraper.
rm -f "$evalrepo/MEMORY/eval/sub/x.md"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "MEMORY/eval: le commit passe apres une suppression non stagee"
else
  ko "MEMORY/eval: echec inattendu apres suppression non stagee"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if grep -qxF 'MEMORY/eval/sub/x.md' <<<"$(git -C "$evalrepo" show --name-only --format= HEAD)"; then
  # Comportement exige : la suppression entre dans le commit. Sur git >= 2.0 un
  # `add <repertoire>` simple la stage aussi ; c'est l'assertion dry-run qui
  # epingle litteralement le -A, pas ce cas.
  ok "MEMORY/eval: la suppression est enregistree par le commit"
else
  ko "MEMORY/eval: la suppression n'est pas dans le commit"
fi
if git -C "$evalrepo" ls-files --error-unmatch MEMORY/eval/sub/x.md >/dev/null 2>&1; then
  ko "MEMORY/eval: le fichier supprime est encore suivi"
else
  ok "MEMORY/eval: le fichier supprime n'est plus suivi"
fi

# --- .gitignore sous MEMORY/eval : pas de succes partiel -------------------
# case.md est rendu non suivi, puis ignore par MEMORY/eval/.gitignore ; il est
# aussi modifie, et PLAN-ADDON.md avec lui. Avec -f le fichier ignore entre dans
# le commit ; sinon le wrapper doit echouer, jamais annoncer un SHA en laissant
# case.md dehors. L'assertion porte sur l'etat final, pas sur le message.
ignrepo="$tmpdir/repo-gitignore"
new_repo "$ignrepo"
git -C "$ignrepo" rm -q --cached MEMORY/eval/case.md
git -C "$ignrepo" commit -qm "case.md rendu non suivi"
printf '*.md\n' > "$ignrepo/MEMORY/eval/.gitignore"
printf 'modif ignoree\n' >> "$ignrepo/MEMORY/eval/case.md"
printf 'modif plan\n' >> "$ignrepo/PLAN-ADDON.md"
wrapper_for gitignore "$ignrepo"
ign_head="$(git -C "$ignrepo" rev-parse HEAD)"
ign_rc=0
"$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err" || ign_rc=$?
if [ "$ign_rc" -eq 0 ]; then
  if grep -qF 'modif ignoree' <<<"$(git -C "$ignrepo" show HEAD:MEMORY/eval/case.md 2>/dev/null)"; then
    ok "MEMORY/eval ignore par .gitignore: -f stage le fichier, il est dans le commit"
  else
    ko "MEMORY/eval ignore par .gitignore: succes annonce mais case.md reste dehors"
  fi
else
  if grep -qF '[memory-writer] SHA:' "$tmpdir/out"; then
    ko "MEMORY/eval ignore par .gitignore: echec apres avoir annonce un SHA"
  elif [ "$(git -C "$ignrepo" rev-parse HEAD)" != "$ign_head" ]; then
    ko "MEMORY/eval ignore par .gitignore: echec annonce mais un commit a ete cree"
  else
    ok "MEMORY/eval ignore par .gitignore: refus (rc=$ign_rc), aucun commit partiel"
  fi
fi

# --- depot imbrique sous MEMORY/eval ---------------------------------------
# Un sous-depot devient un gitlink : `git add -A -f -- MEMORY/eval` sort en 0,
# le contenu du sous-depot n'entre pas dans le commit, et le wrapper annoncerait
# un commit partiel. Refus explicite, nommant le .git trouve sous MEMORY/eval.
nestedrepo="$tmpdir/repo-imbrique"
new_repo "$nestedrepo"
git init -q -b master "$nestedrepo/MEMORY/eval/sous"
git -C "$nestedrepo/MEMORY/eval/sous" config user.email test@example.invalid
git -C "$nestedrepo/MEMORY/eval/sous" config user.name test
printf 'sous-depot\n' > "$nestedrepo/MEMORY/eval/sous/f.md"
git -C "$nestedrepo/MEMORY/eval/sous" add -A
git -C "$nestedrepo/MEMORY/eval/sous" commit -qm init
printf 'modif imbriquee\n' >> "$nestedrepo/PLAN-ADDON.md"
wrapper_for imbrique "$nestedrepo"
nested_base="$(commit_count "$nestedrepo")"
if [ -e "$nestedrepo/MEMORY/eval/sous/.git" ]; then
  ok "depot imbrique: le depot de test a bien un .git sous MEMORY/eval"
else
  ko "depot imbrique: .git du sous-depot introuvable (test invalide)"
fi
run_fail_msg "depot imbrique sous MEMORY/eval" "depot imbrique sous MEMORY/eval: " \
  "$W" --message-file "$(msg_file_ok)"
if [ "$(commit_count "$nestedrepo")" = "$nested_base" ]; then
  ok "depot imbrique: aucun commit"
else
  ko "depot imbrique: un commit a eu lieu"
fi
if [ -n "$(git -C "$nestedrepo" ls-files -- MEMORY/eval/sous)" ]; then
  ko "depot imbrique: un gitlink a ete indexe"
else
  ok "depot imbrique: aucun gitlink indexe"
fi

# --- configuration locale dangereuse ---------------------------------------
# filter.*.clean execute une commande : le wrapper doit refuser le depot, pas
# se contenter des -c de GIT_SAFE.
cfgrepo="$tmpdir/repo-config"
new_repo "$cfgrepo"
printf 'modif config\n' >> "$cfgrepo/PLAN-ADDON.md"
cat >> "$cfgrepo/.git/config" <<'EOF'

[filter "x"]
	clean = /bin/true
EOF
wrapper_for config "$cfgrepo"
cfg_base="$(commit_count "$cfgrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "config locale [filter]: le depot aurait du etre refuse"
elif grep -qF 'configuration locale interdite' "$tmpdir/err" \
     && grep -qF 'filter' "$tmpdir/err"; then
  ok "config locale [filter]: refus, section/cle nommee"
else
  ko "config locale [filter]: refus sans le message attendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$cfgrepo")" = "$cfg_base" ]; then
  ok "config locale [filter]: aucun commit"
else
  ko "config locale [filter]: un commit a ete cree"
fi

# .git/config.worktree : git le lit des que extensions.worktreeConfig est vrai,
# et il echappe a un controle limite a .git/config. Meme cle executante, meme
# refus ; le message doit nommer le fichier fautif, pas seulement la section.
wtcfgrepo="$tmpdir/repo-config-worktree"
new_repo "$wtcfgrepo"
printf 'modif worktree\n' >> "$wtcfgrepo/PLAN-ADDON.md"
cat > "$wtcfgrepo/.git/config.worktree" <<'EOF'
[filter "y"]
	clean = /bin/true
EOF
wrapper_for config-worktree "$wtcfgrepo"
wtcfg_base="$(commit_count "$wtcfgrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "config locale .git/config.worktree [filter]: le depot aurait du etre refuse"
elif grep -qF 'configuration locale interdite' "$tmpdir/err" \
     && grep -qF '.git/config.worktree' "$tmpdir/err" \
     && grep -qF 'filter' "$tmpdir/err"; then
  ok "config locale .git/config.worktree [filter]: refus, fichier et section nommes"
else
  ko "config locale .git/config.worktree [filter]: refus sans le message attendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$wtcfgrepo")" = "$wtcfg_base" ]; then
  ok "config locale .git/config.worktree: aucun commit"
else
  ko "config locale .git/config.worktree: un commit a ete cree"
fi

# core.worktree deplace l'arbre de travail : le contenu commite sous un nom de
# l'allowlist pourrait venir d'ailleurs que du depot. La cle est refusee comme
# les cles executantes ; le message doit la nommer.
wtrepo="$tmpdir/repo-core-worktree"
new_repo "$wtrepo"
printf 'modif core.worktree\n' >> "$wtrepo/PLAN-ADDON.md"
cat >> "$wtrepo/.git/config" <<EOF

[core]
	worktree = $wtrepo
EOF
wrapper_for core-worktree "$wtrepo"
wt_base="$(commit_count "$wtrepo")"
run_fail_msg "config locale core.worktree" "core.worktree" \
  "$W" --message-file "$(msg_file_ok)"
if [ "$(commit_count "$wtrepo")" = "$wt_base" ]; then
  ok "config locale core.worktree: aucun commit"
else
  ko "config locale core.worktree: un commit a ete cree"
fi

# --- lien symbolique dans l'allowlist --------------------------------------
# MEMORY/eval remplace par un lien vers un repertoire hors depot : le wrapper
# doit refuser l'entree elle-meme (controle -L), sans stager ni commiter. Le
# second garde-fou (realpath sous REPO_REAL) refuserait aussi ; l'assertion
# porte sur le message du premier, pour qu'il ne soit pas contourne en silence.
symrepo="$tmpdir/repo-lien"
new_repo "$symrepo"
mv "$symrepo/MEMORY/eval" "$tmpdir/eval-cible"
ln -s "$tmpdir/eval-cible" "$symrepo/MEMORY/eval"
printf 'modif lien\n' >> "$symrepo/PLAN-ADDON.md"
wrapper_for lien "$symrepo"
sym_base="$(commit_count "$symrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "allowlist lien symbolique: le depot aurait du etre refuse"
elif grep -qF 'est un lien symbolique: MEMORY/eval' "$tmpdir/err"; then
  ok "allowlist lien symbolique: refus par le controle -L, entree fautive nommee"
else
  ko "allowlist lien symbolique: refus sans le message attendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$symrepo")" = "$sym_base" ]; then
  ok "allowlist lien symbolique: aucun commit"
else
  ko "allowlist lien symbolique: un commit a ete cree"
fi

# --- cas nominal -----------------------------------------------------------
nominal="$tmpdir/repo-nominal"
new_repo "$nominal"
wrapper_for nominal "$nominal"
printf 'modif nominale\n' >> "$nominal/PLAN-ADDON.md"
# Le wrapper est execute directement : son shebang (#!/bin/bash -p) est exerce.
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "nominal: commit cree"
else
  ko "nominal: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(git -C "$nominal" log -1 --format=%s)" = "docs(memory): decision test" ]; then
  ok "nominal: message du commit issu du fichier"
else
  ko "nominal: message du commit inattendu"
fi
if [ "$(git -C "$nominal" log -1 --format=%b)" = "Voir PLAN-ADDON.md §2.38." ]; then
  ok "nominal: corps du message issu du fichier (section citee)"
else
  ko "nominal: corps du message inattendu"
fi
if [ "$(git -C "$nominal" log -1 --format='%an <%ae>')" = "memory writer <memory-writer@localhost>" ]; then
  ok "nominal: auteur memory writer <memory-writer@localhost>"
else
  ko "nominal: auteur inattendu: $(git -C "$nominal" log -1 --format='%an <%ae>')"
fi
nominal_files="$(git -C "$nominal" show --name-only --format= HEAD)"
if [ "$nominal_files" = "PLAN-ADDON.md" ]; then
  ok "nominal: le commit ne contient que PLAN-ADDON.md"
else
  ko "nominal: contenu du commit inattendu: $nominal_files"
fi
grep -q '^\[memory-writer\] SHA: ' "$tmpdir/out" \
  || ko "nominal: la sortie ne porte pas [memory-writer] SHA:"
grep -q '^\[memory-writer\] remote: absent$' "$tmpdir/out" \
  || ko "nominal: la sortie ne porte pas [memory-writer] remote: absent"
grep -q 'fichiers: PLAN-ADDON.md' "$tmpdir/out" \
  || ko "nominal: la sortie ne liste pas les fichiers du commit"
if [ -z "$(git -C "$nominal" remote)" ]; then
  ok "nominal: le depot n'a toujours aucun distant"
else
  ko "nominal: un distant est apparu"
fi
if [ -z "$(git -C "$nominal" status --porcelain)" ]; then
  ok "nominal: plus rien a commiter apres le commit"
else
  ko "nominal: index ou arbre de travail encore modifie"
fi

# --- dry-run ---------------------------------------------------------------
dryrepo="$tmpdir/repo-dry-run"
new_repo "$dryrepo"
wrapper_for dry-run "$dryrepo"
printf 'modif dry-run\n' >> "$dryrepo/PLAN-ADDON.md"
dry_head="$(git -C "$dryrepo" rev-parse HEAD)"
run_ok "dry-run: sortie 0" "$W" --message-file "$(msg_file_ok)" --dry-run
# Les chemins sont fixes : la ligne imprimee doit etre exactement l'allowlist
# complete, pas un chemin fourni par l'appelant, avec la neutralisation GIT_SAFE
# et le staging des suppressions (-A) et des fichiers ignores (-f).
add_line="$(grep -m1 '^\[dry-run\] git ' "$tmpdir/out" || true)"
add_expected='[dry-run] git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.pager=cat -c core.attributesFile=/dev/null --no-optional-locks --literal-pathspecs add -A -f -- PLAN-ADDON.md MEMORY/INDEX.md MEMORY/QUESTIONS.md MEMORY/eval EXPLOITATION.md ROTATION-SECRETS.md'
if [ "$add_line" = "$add_expected" ]; then
  ok "dry-run: git add (GIT_SAFE, literal-pathspecs, -A -f) sur l'allowlist fixee"
else
  ko "dry-run: ligne git add inattendue: $add_line"
fi
grep -q 'commit --no-verify' "$tmpdir/out" \
  || ko "dry-run: commit absent"
grep -q 'core.hooksPath=/dev/null' "$tmpdir/out" \
  || ko "dry-run: neutralisation des hooks absente"
if [ "$(git -C "$dryrepo" rev-parse HEAD)" = "$dry_head" ]; then
  ok "dry-run: aucun commit cree"
else
  ko "dry-run: un commit a ete cree"
fi
if [ -z "$(git -C "$dryrepo" diff --cached --name-only)" ]; then
  ok "dry-run: index inchange"
else
  ko "dry-run: l'index a ete modifie"
fi

# --- hooks neutralises -----------------------------------------------------
# Deux hooks sont deposes, chacun ecrivant un temoin : pre-commit sort en 1
# (saute par --no-verify) et post-commit sort en 0 (que --no-verify ne saute
# PAS : seul core.hooksPath=/dev/null l'empeche). Signaux verifies separement :
# temoins absents, et un seul commit ajoute.
hookrepo="$tmpdir/repo-hook"
new_repo "$hookrepo"
pre_marker="$tmpdir/hook-temoin-pre-commit"
post_marker="$tmpdir/hook-temoin-post-commit"
rm -f "$pre_marker" "$post_marker"
cat > "$hookrepo/.git/hooks/pre-commit" <<EOF
#!/bin/sh
printf 'execute\n' > "$pre_marker"
exit 1
EOF
chmod +x "$hookrepo/.git/hooks/pre-commit"
cat > "$hookrepo/.git/hooks/post-commit" <<EOF
#!/bin/sh
printf 'execute\n' > "$post_marker"
exit 0
EOF
chmod +x "$hookrepo/.git/hooks/post-commit"
printf 'modif hook\n' >> "$hookrepo/PLAN-ADDON.md"
wrapper_for hook "$hookrepo"
hook_base="$(commit_count "$hookrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "hooks: le commit passe malgre pre-commit et post-commit executables"
else
  ko "hooks: le commit a echoue (un hook a ete execute)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -e "$pre_marker" ]; then
  ko "hook pre-commit: temoin present (le hook a ete execute)"
else
  ok "hook pre-commit: temoin absent (--no-verify + core.hooksPath=/dev/null)"
fi
if [ -e "$post_marker" ]; then
  ko "hook post-commit: temoin present (core.hooksPath non neutralise ?)"
else
  ok "hook post-commit: temoin absent (core.hooksPath=/dev/null, pas --no-verify)"
fi
if [ "$(commit_count "$hookrepo")" = "$((hook_base + 1))" ]; then
  ok "hooks: un seul commit ajoute"
else
  ko "hooks: nombre de commits inattendu"
fi

# --- gate documentaire (ADR-0038) ------------------------------------------
# Une fausse gate remplace /etc/review-gate.sh via l'ancre GATE= : elle journalise
# ses arguments et son environnement REVIEW_GATE_*, puis rend un code et un texte
# fixes. Aucune execution de la vraie gate.
gate_calls() { grep -c '^args: ' "$GATE_LOG" 2>/dev/null || true; }
reset_gate_log() { : > "$GATE_LOG"; }

# L'environnement exact attendu par l'appel de memory-writer.
gate_env_ok() {
  local kv
  for kv in \
    "REVIEW_GATE_NO_REUSE=1" \
    "REVIEW_GATE_TIMEOUT=1800" \
    "REVIEW_GATE_RETRY=1" \
    "REVIEW_GATE_AGENT=docs-checker" \
    "REVIEW_GATE_VERDICT=DOC_CHECK" \
    "REVIEW_GATE_PROMPT=/etc/review-gate-docs-prompt.txt" \
    "REVIEW_GATE_RISKS=none" \
    "REVIEW_GATE_RECEIPT_DIR=.git/doccheck" \
    "REVIEW_GATE_NO_STAGE=1"; do
    grep -qxF -- "$kv" "$GATE_LOG" || { ko "gate: environnement $kv absent"; return 1; }
  done
  return 0
}

# INDEX modifie : la gate est appelee, avec l'environnement et les arguments
# exacts, puis le commit passe quand elle rend PASS.
gateidx="$tmpdir/repo-gate-index"
new_repo "$gateidx"
wrapper_for gate-index "$gateidx"
printf 'index modifie\n' >> "$gateidx/MEMORY/INDEX.md"
reset_gate_log
gateidx_base="$(commit_count "$gateidx")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "gate: INDEX modifie -> commit apres PASS"
else
  ko "gate: INDEX modifie -> echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
[ "$(gate_calls)" -eq 1 ] || ko "gate: INDEX modifie -> $(gate_calls) appel(s), un attendu"
grep -qxF 'args: precommit master' "$GATE_LOG" || ko "gate: arguments autres que 'precommit master'"
gate_env_ok || true
if [ "$(commit_count "$gateidx")" = "$((gateidx_base + 1))" ]; then
  ok "gate: PASS -> un commit cree"
else
  ko "gate: PASS -> aucun commit alors qu'il devait passer"
fi

# BLOCK : aucun commit, message clair, allowlist desindexee (ADR-0041).
gateblock="$tmpdir/gate-block.sh"
write_fake_gate "$gateblock" "$GATE_LOG" 1 'DOC_CHECK: BLOCK'
blockrepo="$tmpdir/repo-gate-block"
new_repo "$blockrepo"
wrapper_for gate-block "$blockrepo" "$gateblock"
printf 'index bloque\n' >> "$blockrepo/MEMORY/INDEX.md"
reset_gate_log
block_base="$(commit_count "$blockrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "gate BLOCK: aurait du echouer"
elif grep -qF 'gate documentaire non PASS' "$tmpdir/err"; then
  ok "gate BLOCK: refus avec message clair"
else
  ko "gate BLOCK: message de refus attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$blockrepo")" = "$block_base" ]; then
  ok "gate BLOCK: aucun commit"
else
  ko "gate BLOCK: un commit a ete cree"
fi
if [ -z "$(git -C "$blockrepo" diff --cached --name-only)" ]; then
  ok "gate BLOCK: index desindexe apres le refus (ADR-0041)"
else
  ko "gate BLOCK: l'index est encore stagé apres le refus"
fi

# Refus de la gate : le depot est rejouable (ADR-0041). Avant, le premier refus
# laissait l'allowlist dans l'index et le second appel etait refuse par
# check_index_clean (« index non vide avant staging ») : corriger le texte ne
# suffisait pas, il fallait desindexer a la main, ce qu'un agent ne peut pas
# faire (ADR-0034). Le code de sortie doit rester celui d'avant (1), la
# modification doit survivre dans l'arbre de travail, et le second appel doit
# atteindre de nouveau la gate.
unstagerepo="$tmpdir/repo-gate-unstage"
new_repo "$unstagerepo"
wrapper_for gate-unstage "$unstagerepo" "$gateblock"
printf 'index desindexe\n' >> "$unstagerepo/MEMORY/INDEX.md"
reset_gate_log
unstage_base="$(commit_count "$unstagerepo")"
unstage_rc=0
"$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err" || unstage_rc=$?
if [ "$unstage_rc" -eq 1 ]; then
  ok "gate refusee: code de sortie inchange (1)"
else
  ko "gate refusee: code $unstage_rc (1 attendu)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$unstagerepo")" = "$unstage_base" ]; then
  ok "gate refusee: aucun commit"
else
  ko "gate refusee: un commit a ete cree"
fi
if [ -z "$(git -C "$unstagerepo" diff --cached --name-only)" ]; then
  ok "gate refusee: index vide apres le refus"
else
  ko "gate refusee: index encore stagé: $(git -C "$unstagerepo" diff --cached --name-only)"
fi
if grep -qF 'index desindexe' "$unstagerepo/MEMORY/INDEX.md"; then
  ok "gate refusee: la modification reste dans l'arbre de travail"
else
  ko "gate refusee: la modification de l'allowlist a ete perdue"
fi
reset_gate_log
unstage_rc2=0
"$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err" || unstage_rc2=$?
if grep -qF 'index non vide avant staging' "$tmpdir/err"; then
  ko "gate refusee: le second appel est bloque par check_index_clean"
  sed 's/^/  /' "$tmpdir/err" >&2
elif [ "$(gate_calls)" -ge 1 ]; then
  ok "gate refusee: le second appel atteint de nouveau la gate"
else
  ko "gate refusee: le second appel n'atteint pas la gate (rc=$unstage_rc2)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$unstagerepo")" = "$unstage_base" ]; then
  ok "gate refusee: le second appel n'ecrit aucun commit"
else
  ko "gate refusee: le second appel a cree un commit"
fi

# MEMORY/eval present mais vide (aucun fichier suivi) : `git add` sort en 0, le
# pathspec sans correspondance etant ignore, mais `git restore --staged -- <tous
# les chemins>` echouerait en bloc et laisserait INDEX.md stagé. C'est ce cas qui
# impose une desindexation chemin par chemin dans le trap.
emptyrepo="$tmpdir/repo-gate-unstage-vide"
new_repo "$emptyrepo"
rm -f "$emptyrepo/MEMORY/eval/case.md"
git -C "$emptyrepo" add -A
git -C "$emptyrepo" commit -qm "eval vide"
mkdir -p "$emptyrepo/MEMORY/eval"
wrapper_for gate-unstage-vide "$emptyrepo" "$gateblock"
printf 'index desindexe eval vide\n' >> "$emptyrepo/MEMORY/INDEX.md"
reset_gate_log
empty_base="$(commit_count "$emptyrepo")"
empty_rc=0
"$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err" || empty_rc=$?
if [ "$empty_rc" -eq 1 ]; then
  ok "MEMORY/eval vide: refus avec le code 1"
else
  ko "MEMORY/eval vide: code $empty_rc (1 attendu)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -z "$(git -C "$emptyrepo" diff --cached --name-only)" ]; then
  ok "MEMORY/eval vide: index vide apres le refus"
else
  ko "MEMORY/eval vide: index encore stagé: $(git -C "$emptyrepo" diff --cached --name-only)"
fi
if [ "$(commit_count "$emptyrepo")" = "$empty_base" ]; then
  ok "MEMORY/eval vide: aucun commit"
else
  ko "MEMORY/eval vide: un commit a ete cree"
fi

# Sortie sans `DOC_CHECK: PASS` (code 0) : refus ferme, aucun commit.
gatemsg="$tmpdir/gate-nomsg.sh"
write_fake_gate "$gatemsg" "$GATE_LOG" 0 'rien a signaler'
nomsgrepo="$tmpdir/repo-gate-nomsg"
new_repo "$nomsgrepo"
wrapper_for gate-nomsg "$nomsgrepo" "$gatemsg"
printf 'index sans marqueur\n' >> "$nomsgrepo/MEMORY/INDEX.md"
reset_gate_log
nomsg_base="$(commit_count "$nomsgrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "gate sans DOC_CHECK: PASS: aurait du echouer"
elif grep -qF "sans 'DOC_CHECK: PASS'" "$tmpdir/err"; then
  ok "gate sans DOC_CHECK: PASS: refus ferme"
else
  ko "gate sans DOC_CHECK: PASS: message attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(commit_count "$nomsgrepo")" = "$nomsg_base" ]; then
  ok "gate sans DOC_CHECK: PASS: aucun commit"
else
  ko "gate sans DOC_CHECK: PASS: un commit a ete cree"
fi

# Modification dans §2 : la gate est appelee.
p2repo="$tmpdir/repo-gate-s2"
new_plan_repo "$p2repo"
wrapper_for gate-s2 "$p2repo"
sed -i 's/^decision deux$/decision deux modifiee/' "$p2repo/PLAN-ADDON.md"
reset_gate_log
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "gate: modification en §2 -> commit"
else
  ko "gate: modification en §2 -> echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
[ "$(gate_calls)" -ge 1 ] || ko "gate: modification en §2 -> gate non appelee"

# Modification dans §4 et §5 seulement : pas de gate.
p45repo="$tmpdir/repo-gate-s45"
new_plan_repo "$p45repo"
wrapper_for gate-s45 "$p45repo"
sed -i -e 's/^annexe quatre$/annexe quatre modifiee/' \
       -e 's/^suivi cinq$/suivi cinq modifie/' "$p45repo/PLAN-ADDON.md"
reset_gate_log
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "gate: §4/§5 seulement -> commit"
else
  ko "gate: §4/§5 seulement -> echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(gate_calls)" -eq 0 ]; then
  ok "gate: §4/§5 seulement -> pas de gate"
else
  ko "gate: §4/§5 seulement -> gate appelee a tort"
fi

# Commit limite a MEMORY/eval/** : pas de gate.
evalgate="$tmpdir/repo-gate-eval"
new_repo "$evalgate"
wrapper_for gate-eval "$evalgate"
printf 'eval modifiee pour la gate\n' >> "$evalgate/MEMORY/eval/case.md"
reset_gate_log
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "gate: MEMORY/eval seul -> commit"
else
  ko "gate: MEMORY/eval seul -> echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(gate_calls)" -eq 0 ]; then
  ok "gate: MEMORY/eval seul -> pas de gate"
else
  ko "gate: MEMORY/eval seul -> gate appelee a tort"
fi

# --- EXPLOITATION.md seule : allowlist et gate (ADR-0042) -------------------
# La feuille d'exploitation est committable meme quand elle est le seul fichier
# modifie, et la gate documentaire la juge : ses affirmations sont des
# commandes. Meme forme que le cas INDEX : commit apres PASS, un seul appel.
sheetrepo="$tmpdir/repo-gate-exploitation"
new_repo "$sheetrepo"
wrapper_for gate-exploitation "$sheetrepo"
printf 'feuille modifiee pour la gate\n' >> "$sheetrepo/EXPLOITATION.md"
reset_gate_log
sheet_base="$(commit_count "$sheetrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "EXPLOITATION.md seule: le commit passe apres PASS"
else
  ko "EXPLOITATION.md seule: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
[ "$(gate_calls)" -eq 1 ] || ko "EXPLOITATION.md seule: $(gate_calls) appel(s) de gate, un attendu"
grep -qxF 'args: precommit master' "$GATE_LOG" || ko "EXPLOITATION.md seule: arguments autres que 'precommit master'"
gate_env_ok || true
if [ "$(commit_count "$sheetrepo")" = "$((sheet_base + 1))" ]; then
  ok "EXPLOITATION.md seule: un commit cree"
else
  ko "EXPLOITATION.md seule: aucun commit alors qu'il devait passer"
fi
sheet_files="$(git -C "$sheetrepo" show --name-only --format= HEAD)"
if [ "$sheet_files" = "EXPLOITATION.md" ]; then
  ok "EXPLOITATION.md seule: le commit ne contient que la feuille"
else
  ko "EXPLOITATION.md seule: contenu du commit inattendu: $(printf '%s' "$sheet_files" | tr '\n' ' ')"
fi

# --- ROTATION-SECRETS.md seule : allowlist et gate (ADR-0059) ---------------
# La feuille de rotation des secrets est committable meme quand elle est le seul
# fichier modifie, et la gate documentaire la juge : elle porte l'inventaire et
# les procedures de rotation. Meme forme que le cas EXPLOITATION.md.
rotrepo="$tmpdir/repo-gate-rotation"
new_repo "$rotrepo"
wrapper_for gate-rotation "$rotrepo"
printf 'rotation modifiee pour la gate\n' >> "$rotrepo/ROTATION-SECRETS.md"
reset_gate_log
rot_base="$(commit_count "$rotrepo")"
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "ROTATION-SECRETS.md seule: le commit passe apres PASS"
else
  ko "ROTATION-SECRETS.md seule: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
[ "$(gate_calls)" -eq 1 ] || ko "ROTATION-SECRETS.md seule: $(gate_calls) appel(s) de gate, un attendu"
grep -qxF 'args: precommit master' "$GATE_LOG" || ko "ROTATION-SECRETS.md seule: arguments autres que 'precommit master'"
gate_env_ok || true
if [ "$(commit_count "$rotrepo")" = "$((rot_base + 1))" ]; then
  ok "ROTATION-SECRETS.md seule: un commit cree"
else
  ko "ROTATION-SECRETS.md seule: aucun commit alors qu'il devait passer"
fi
rot_files="$(git -C "$rotrepo" show --name-only --format= HEAD)"
if [ "$rot_files" = "ROTATION-SECRETS.md" ]; then
  ok "ROTATION-SECRETS.md seule: le commit ne contient que la feuille"
else
  ko "ROTATION-SECRETS.md seule: contenu du commit inattendu: $(printf '%s' "$rot_files" | tr '\n' ' ')"
fi

# Deux hunks, un dans §2 et un dans §5 : la gate tourne (une seule suffit).
p25repo="$tmpdir/repo-gate-s25"
new_plan_repo "$p25repo"
wrapper_for gate-s25 "$p25repo"
sed -i -e 's/^decision deux$/decision deux modifiee/' \
       -e 's/^suivi cinq$/suivi cinq modifie/' "$p25repo/PLAN-ADDON.md"
reset_gate_log
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "gate: deux hunks (§2 et §5) -> commit"
else
  ko "gate: deux hunks (§2 et §5) -> echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
[ "$(gate_calls)" -ge 1 ] || ko "gate: deux hunks (§2 et §5) -> gate non appelee"

# --- formes d'en-tete de hunk (ADR-0038) -----------------------------------
# Un cote sans compte (`@@ -L +L @@`) est la forme que l'ancien parseur
# decalait (champs lus a=5 b=5 c=2 d="" pour `@@ -5 +5,2 @@`). Chaque forme est
# jouee dans §2 (gate attendue) et hors §2/§3 (aucune gate), et l'en-tete
# reellement produit par git est asserte avant l'execution : le cas doit exercer
# la forme visee, pas une autre.
write_fixed_plan() {
  cat > "$1/PLAN-ADDON.md" <<'PLAN'
# Plan de test

## 1. Intro
intro

## 2. Autorite
deux-a
deux-b
deux-c

## 3. Sections
trois-a
trois-b
trois-c

## 4. Annexes
quatre-a
quatre-b
quatre-c

## 5. Suivi
cinq-a
cinq-b
cinq-c
PLAN
}

fixed_plan_repo() {
  local dir="$1"
  new_repo "$dir"
  write_fixed_plan "$dir"
  git -C "$dir" add PLAN-ADDON.md
  git -C "$dir" commit -qm "plan fixe"
}

# $1 nom, $2 gate attendue (1/0), $3 programme awk, $4 en-tete de hunk attendu.
hunk_shape_case() {
  local name="$1" want_gate="$2" prog="$3" want_hunk="$4"
  local dir="$tmpdir/repo-shape-$name" hunk base rc
  fixed_plan_repo "$dir"
  wrapper_for "shape-$name" "$dir"
  awk "$prog" "$dir/PLAN-ADDON.md" > "$tmpdir/plan-mute" || {
    ko "hunk $name: mutation impossible"
    return
  }
  cat "$tmpdir/plan-mute" > "$dir/PLAN-ADDON.md"
  hunk="$(git -C "$dir" diff -U0 --no-renames -- PLAN-ADDON.md \
    | sed -nE 's/^(@@ -[0-9]+(,[0-9]+)? \+[0-9]+(,[0-9]+)? @@).*/\1/p' | head -1)"
  if [ "$hunk" = "$want_hunk" ]; then
    ok "hunk $name: en-tete $want_hunk"
  else
    ko "hunk $name: en-tete '$hunk' (attendu '$want_hunk')"
  fi
  reset_gate_log
  base="$(commit_count "$dir")"
  if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then rc=0; else rc=1; fi
  if grep -q 'integer expression expected' "$tmpdir/err"; then
    ko "hunk $name: erreur arithmetique dans le wrapper"
  fi
  if [ "$rc" -ne 0 ]; then
    ko "hunk $name: echec inattendu"
    sed 's/^/  /' "$tmpdir/err" >&2
  elif [ "$(commit_count "$dir")" = "$((base + 1))" ]; then
    ok "hunk $name: commit cree"
  else
    ko "hunk $name: aucun commit"
  fi
  if [ "$want_gate" = 1 ]; then
    if [ "$(gate_calls)" -ge 1 ]; then ok "hunk $name: gate appelee"; else ko "hunk $name: gate non appelee"; fi
  else
    if [ "$(gate_calls)" -eq 0 ]; then ok "hunk $name: pas de gate"; else ko "hunk $name: gate appelee a tort"; fi
  fi
}

# Remplacement 1 -> 1 : `@@ -L +L @@` (compte omis des deux cotes).
hunk_shape_case remplace-s2 1 'NR==8{print "DEUX-B"; next} {print}' '@@ -8 +8 @@'
hunk_shape_case remplace-s4 0 'NR==18{print "QUATRE-B"; next} {print}' '@@ -18 +18 @@'
# 1 -> 2 : `@@ -L +L,2 @@`.
hunk_shape_case ajoute-s2 1 'NR==8{print "DEUX-B1"; print "DEUX-B2"; next} {print}' '@@ -8 +8,2 @@'
hunk_shape_case ajoute-s4 0 'NR==18{print "QUATRE-B1"; print "QUATRE-B2"; next} {print}' '@@ -18 +18,2 @@'
# 2 -> 1 : `@@ -L,2 +L @@`.
hunk_shape_case reduit-s2 1 'NR==8{print "DEUX-BC"; next} NR==9{next} {print}' '@@ -8,2 +8 @@'
hunk_shape_case reduit-s4 0 'NR==18{print "QUATRE-BC"; next} NR==19{next} {print}' '@@ -18,2 +18 @@'
# Insertion : `@@ -L,0 +M,3 @@`.
hunk_shape_case insere-s2 1 'NR==7{print; print "INS-1"; print "INS-2"; print "INS-3"; next} {print}' '@@ -7,0 +8,3 @@'
hunk_shape_case insere-s4 0 'NR==17{print; print "INS-1"; print "INS-2"; print "INS-3"; next} {print}' '@@ -17,0 +18,3 @@'
# Suppression : `@@ -L,3 +M,0 @@`.
hunk_shape_case supprime-s2 1 'NR>=7 && NR<=9{next} {print}' '@@ -7,3 +6,0 @@'
hunk_shape_case supprime-s4 0 'NR>=17 && NR<=19{next} {print}' '@@ -17,3 +16,0 @@'
# Insertion a la fin de §2 (derniere ligne de contenu) : la position NOUVELLE
# tombe dans §2 de l'index, c'est le cas que le decalage laissait passer.
hunk_shape_case insere-fin-s2 1 'NR==9{print; print "FIN-1"; print "FIN-2"; print "FIN-3"; next} {print}' '@@ -9,0 +10,3 @@'
# Derniere ligne de §3 : gate. Premiere ligne de §4 : pas de gate.
hunk_shape_case derniere-s3 1 'NR==14{print "TROIS-C"; next} {print}' '@@ -14 +14 @@'
hunk_shape_case premiere-s4 0 'NR==17{print "QUATRE-A"; next} {print}' '@@ -17 +17 @@'

# Reçu ecrit par la gate sous .git/doccheck : ni indexe ni commite.
recgate="$tmpdir/gate-receipt.sh"
recrepo="$tmpdir/repo-gate-receipt"
new_repo "$recrepo"
write_fake_gate "$recgate" "$GATE_LOG" 0 'DOC_CHECK: PASS' "$recrepo/.git/doccheck/fake.json"
wrapper_for gate-receipt "$recrepo" "$recgate"
printf 'index avec recu\n' >> "$recrepo/MEMORY/INDEX.md"
reset_gate_log
if "$W" --message-file "$(msg_file_ok)" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "gate reçu: commit apres PASS"
else
  ko "gate reçu: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if grep -q 'doccheck' <<<"$(git -C "$recrepo" show --name-only --format= HEAD)"; then
  ko "gate reçu: le reçu figure dans le commit"
else
  ok "gate reçu: absent du commit"
fi
if grep -q 'doccheck' <<<"$(git -C "$recrepo" ls-files)"; then
  ko "gate reçu: le reçu est indexe/suivi"
else
  ok "gate reçu: jamais indexe ni suivi"
fi
if [ -z "$(git -C "$recrepo" diff --cached --name-only)" ]; then
  ok "gate reçu: index vide apres le commit"
else
  ko "gate reçu: index encore sale apres le commit"
fi

# --dry-run : la commande de gate est imprimee, jamais executee.
drygate="$tmpdir/repo-gate-dry"
new_repo "$drygate"
wrapper_for gate-dry "$drygate"
printf 'index dry gate\n' >> "$drygate/MEMORY/INDEX.md"
reset_gate_log
drygate_head="$(git -C "$drygate" rev-parse HEAD)"
run_ok "gate dry-run: sortie 0" "$W" --message-file "$(msg_file_ok)" --dry-run
grep -qF 'REVIEW_GATE_VERDICT=DOC_CHECK' "$tmpdir/out" \
  || ko "gate dry-run: ligne de gate absente de la sortie"
grep -qF 'REVIEW_GATE_AGENT=docs-checker' "$tmpdir/out" \
  || ko "gate dry-run: agent docs-checker absent de la sortie"
grep -qF 'precommit master' "$tmpdir/out" \
  || ko "gate dry-run: arguments 'precommit master' absents"
if [ "$(gate_calls)" -eq 0 ]; then
  ok "gate dry-run: gate non executee"
else
  ko "gate dry-run: la gate a ete executee"
fi
if [ "$(git -C "$drygate" rev-parse HEAD)" = "$drygate_head" ]; then
  ok "gate dry-run: aucun commit"
else
  ko "gate dry-run: un commit a ete cree"
fi

# --- absence de reseau : preuve statique -----------------------------------
# Aucune commande reseau dans le wrapper. Les sous-commandes git qui parlent a un
# distant sont cherchees comme MOTS, sans prefixe `git ` : `"${GIT_SAFE[@]}"
# fetch` ou `command push` les declencheraient aussi, et un `git push` litteral
# ne verrait pas la premiere forme. Les outils reseau directs (curl, wget, nc)
# sont cherches comme mots pour la meme raison : le litteral 'nc ' matchait
# 'donc '. `remote` n'est pas banni : `git remote` est lu pour exiger qu'aucun
# distant n'existe.
net_hits=""
for sub in push fetch pull clone ls-remote send-email; do
  if grep -Eq "(^|[^[:alnum:]_-])${sub}([^[:alnum:]_-]|\$)" "$wrapper"; then
    net_hits="$net_hits [$sub]"
  fi
done
for tool in curl wget nc; do
  if grep -Eq "(^|[^[:alnum:]_-])${tool}([^[:alnum:]_-]|\$)" "$wrapper"; then
    net_hits="$net_hits [$tool]"
  fi
done
if [ -z "$net_hits" ]; then
  ok "absence de reseau: aucune sous-commande distante ni outil reseau dans le wrapper"
else
  ko "absence de reseau: motif(s) trouve(s):$net_hits"
fi

# --- configuration git neutralisee : preuve statique -----------------------
# Le texte du wrapper doit porter les deux coupures d'environnement et les cinq
# options de GIT_SAFE : les cas fonctionnels n'exercent que celles qu'un depot
# de test declenche, pas la neutralisation complete (pager, fsmonitor,
# attributesFile, --no-optional-locks).
# Les deux coupures sont epinglees sur leur ligne `export`, pas sur le texte
# libre : les commentaires d'en-tete nomment les memes variables et suffiraient
# a faire passer l'assertion alors que l'export aurait disparu.
if grep -Eq '^export GIT_CONFIG_GLOBAL=/dev/null$' "$wrapper"; then
  ok "config git: GIT_CONFIG_GLOBAL=/dev/null exporte"
else
  ko "config git: GIT_CONFIG_GLOBAL=/dev/null non exporte par le wrapper"
fi
if grep -Eq '^export .*GIT_CONFIG_NOSYSTEM=1$' "$wrapper"; then
  ok "config git: GIT_CONFIG_NOSYSTEM=1 exporte"
else
  ko "config git: GIT_CONFIG_NOSYSTEM=1 non exporte par le wrapper"
fi
safe_line="$(grep -m1 '^GIT_SAFE=(' "$wrapper" || true)"
if [ -n "$safe_line" ]; then
  ok "config git: tableau GIT_SAFE declare"
else
  ko "config git: tableau GIT_SAFE introuvable dans le wrapper"
fi
for opt in 'core.hooksPath=/dev/null' 'core.fsmonitor=false' 'core.pager=cat' 'core.attributesFile=/dev/null' '--no-optional-locks'; do
  if grep -Fq -- "$opt" <<<"$safe_line"; then
    ok "config git: GIT_SAFE porte $opt"
  else
    ko "config git: GIT_SAFE ne porte pas $opt"
  fi
done

# Toute invocation de git doit passer par "${GIT_SAFE[@]}" : un `git` nu
# echapperait aux -c (hooks, pager, fsmonitor, attributesFile). Un simple
# comptage de `git ` serait faux — commentaires et messages d'erreur en
# contiennent —, donc on retire les commentaires (y compris indentés), la
# definition du tableau et les chaines entre guillemets, puis tout `git` restant
# comme mot de commande est un echec. Ce test est plus strict que « aucune ligne
# ne commence par un espace suivi de git » : il attrape aussi `x=1 + git ...` et
# `then git ...`.
if grep -Fq -- '=git ' "$wrapper"; then
  ko "config git: ligne contenant '=git ' (invocation hors GIT_SAFE)"
else
  ok "config git: aucune ligne ne contient '=git '"
fi
bare_git=""
while IFS= read -r cfg_line; do
  case "$cfg_line" in ''|'#'*) continue ;; esac
  case "$cfg_line" in 'GIT_SAFE='*) continue ;; esac
  # Commentaire indenté : premier caractere non blanc `#`.
  trimmed_line="${cfg_line#"${cfg_line%%[![:space:]]*}"}"
  case "$trimmed_line" in '#'*) continue ;; esac
  cleaned_line="$(printf '%s' "$cfg_line" | sed -e 's/"[^"]*"//g')"
  if grep -Eq '(^|[^[:alnum:]_./:-])git([[:space:]]|$)' <<<"$cleaned_line"; then
    bare_git="$bare_git [$cfg_line]"
  fi
done < "$wrapper"
if [ -z "$bare_git" ]; then
  ok "config git: aucun git nu hors GIT_SAFE"
else
  ko "config git: invocation(s) hors GIT_SAFE:$bare_git"
fi

# --- check_no_partial_commit : appel apres le commit -----------------------
# Defense en profondeur. Avec `add -A -f` sur des chemins fixes, aucun
# declencheur deterministe n'a ete trouve dans un depot sain : un .gitignore ou
# .git/info/exclude est passe outre par -f ; le bit skip-worktree fait echouer
# `git add` (le wrapper s'arrete, aucun commit) ; un sous-depot est refuse avant
# par collect_paths. La branche d'echec n'est donc pas exercable par un test
# deterministe : on epingle l'appel — une seule occurrence, placee apres la ligne
# de commit, et non court-circuitee.
npc_calls="$(grep -cE '^check_no_partial_commit$' "$wrapper" || true)"
# shellcheck disable=SC2016  # motif litteral : "$MESSAGE" n'est pas a developper
commit_ln="$(grep -nF 'commit --no-verify -m "$MESSAGE" 2>&1' "$wrapper" | head -1 | cut -d: -f1 || true)"
npc_ln="$(grep -nE '^check_no_partial_commit$' "$wrapper" | head -1 | cut -d: -f1 || true)"
if [ "$npc_calls" = 1 ]; then
  ok "check_no_partial_commit: un seul appel"
else
  ko "check_no_partial_commit: $npc_calls appel(s) (1 attendu)"
fi
if [ -n "$commit_ln" ] && [ -n "$npc_ln" ] && [ "$npc_ln" -gt "$commit_ln" ]; then
  ok "check_no_partial_commit: appele apres la ligne de commit ($npc_ln > $commit_ln)"
else
  ko "check_no_partial_commit: appel absent ou place avant le commit (commit=$commit_ln, appel=$npc_ln)"
fi

# --- fichier de message consomme apres un commit reussi (ADR-0107) ----------
# Le wrapper supprime le fichier de message apres COMMITTED=1 : un second appel
# sans nouvelle ecriture echoue sur « fichier de message introuvable » (et non
# sur un commit vide, ni sur le meme message rejoue). Dry-run et echec le
# laissent en place : un refus doit pouvoir etre rejoue avec le meme message.
msg_cons="$tmpdir/msg-consomme.txt"
repo_cons="$tmpdir/repo-consomme"
new_repo "$repo_cons"
wrapper_for consomme "$repo_cons"
printf 'plan modifie\n' >> "$repo_cons/PLAN-ADDON.md"
printf 'docs(memory): consommation du message\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_cons"
if "$W" --message-file "$msg_cons" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "message consomme: commit reussi"
else
  ko "message consomme: le commit aurait du reussir"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -e "$msg_cons" ]; then
  ko "message consomme: fichier de message encore present apres le commit"
else
  ok "message consomme: fichier supprime apres le commit"
fi
run_fail_msg "message consomme: second appel refuse" "fichier de message introuvable" \
  "$W" --message-file "$msg_cons"
if [ -e "$msg_cons" ]; then
  ko "message consomme: le refus a recree le fichier"
else
  ok "message consomme: le refus ne recree pas le fichier"
fi

# Dry-run : le fichier reste en place (aucune suppression sans commit).
msg_dry="$tmpdir/msg-garde-dry.txt"
repo_dry="$tmpdir/repo-msg-dry"
new_repo "$repo_dry"
wrapper_for dryrun "$repo_dry"
printf 'plan modifie\n' >> "$repo_dry/PLAN-ADDON.md"
printf 'docs(memory): dry-run garde le message\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_dry"
run_ok "dry-run: le message est garde (sortie 0)" "$W" --message-file "$msg_dry" --dry-run
if [ -s "$msg_dry" ]; then
  ok "dry-run: fichier de message conserve"
else
  ko "dry-run: fichier de message supprime (il devait rester)"
fi

# Echec avant le commit (diff vide) : le fichier reste, l'appel est rejouable.
msg_fail="$tmpdir/msg-garde-echec.txt"
repo_fail="$tmpdir/repo-garde-echec"
new_repo "$repo_fail"
wrapper_for echec "$repo_fail"
printf 'docs(memory): echec rejouable\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_fail"
run_fail_msg "echec (diff vide): refus" "diff vide" \
  "$W" --message-file "$msg_fail"
if [ -s "$msg_fail" ]; then
  ok "echec: fichier de message conserve"
else
  ko "echec: fichier de message supprime (il devait rester pour le rejeu)"
fi
# Meme chose apres un staging puis un refus de la gate : le message survit.
msg_gate="$tmpdir/msg-garde-gate.txt"
repo_gate="$tmpdir/repo-garde-gate"
new_repo "$repo_gate"
write_structured_plan "$repo_gate"
git -C "$repo_gate" add PLAN-ADDON.md
git -C "$repo_gate" commit -qm "plan structure"
gate_refus="$tmpdir/gate-refus-conso.sh"
write_fake_gate "$gate_refus" "$GATE_LOG" 1 'DOC_CHECK: BLOCK'
wrapper_for conso-gate "$repo_gate" "$gate_refus"
printf 'feuille modifiee pour la gate\n' >> "$repo_gate/EXPLOITATION.md"
printf 'docs(memory): gate refusee, message garde\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_gate"
run_fail_msg "echec (gate non PASS): refus" "gate documentaire" \
  "$W" --message-file "$msg_gate"
if [ -s "$msg_gate" ]; then
  ok "echec gate: fichier de message conserve"
else
  ko "echec gate: fichier de message supprime (il devait rester)"
fi
# Le rejeu avec le meme message aboutit une fois la gate revenue a PASS.
wrapper_for conso-gate-ok "$repo_gate"
run_ok "echec gate: rejeu avec le meme message" "$W" --message-file "$msg_gate"
if [ -e "$msg_gate" ]; then
  ko "rejeu: fichier de message encore present apres le commit"
else
  ok "rejeu: fichier supprime apres le commit reussi"
fi

# Un fichier de message situe dans le depot n'est jamais supprime.
msg_dans="$repo_cons/MEMORY/eval/msg-test.md"
mkdir -p "$repo_cons/MEMORY/eval"
printf 'docs(memory): message dans le depot\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_dans"
printf 'plan modifie bis\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-dans "$repo_cons"
if "$W" --message-file "$msg_dans" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "message dans le depot: commit reussi"
else
  ko "message dans le depot: le commit aurait du reussir"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -f "$msg_dans" ]; then
  ok "message dans le depot: fichier conserve (jamais supprime dans le depot)"
else
  ko "message dans le depot: fichier supprime"
fi

# --- garde de la consommation : chemin donne ET chemin resolu (ADR-0107) ----
# Un chemin absolu canonique ne suffit pas : il faut que le chemin RELATIF depuis
# la racine du depot, le chemin avec `..` et un lien symbolique pose DANS le
# depot et pointant dehors soient conserves aussi. Une comparaison de prefixe
# brute (sans canonicalisation) laisserait filer le relatif ; une garde qui ne
# juge que la cible du lien supprimerait le lien lui-meme, donc un chemin du
# depot.
msg_rel="$repo_cons/MEMORY/eval/msg-rel.md"
printf 'docs(memory): chemin relatif\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_rel"
printf 'plan modifie rel\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-rel "$repo_cons"
# Le wrapper se place lui-meme dans REPO : un chemin relatif est relatif a la
# racine du depot, pas au repertoire d'appel.
if "$W" --message-file "MEMORY/eval/msg-rel.md" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "garde: chemin relatif dans le depot, commit reussi"
else
  ko "garde: chemin relatif dans le depot, echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -f "$msg_rel" ]; then
  ok "garde: chemin relatif conserve"
else
  ko "garde: chemin relatif supprime"
fi

msg_dotdot="$repo_cons/MEMORY/eval/msg-dotdot.md"
printf 'docs(memory): chemin avec point point\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_dotdot"
printf 'plan modifie dotdot\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-dotdot "$repo_cons"
if "$W" --message-file "MEMORY/eval/../eval/msg-dotdot.md" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "garde: chemin avec '..' dans le depot, commit reussi"
else
  ko "garde: chemin avec '..' dans le depot, echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -f "$msg_dotdot" ]; then
  ok "garde: chemin avec '..' conserve"
else
  ko "garde: chemin avec '..' supprime"
fi

# Lien symbolique dans le depot, hors allowlist (donc jamais stage), pointant
# sur un message valide situe hors depot : le lien est un chemin du depot.
msg_ext="$tmpdir/msg-externe.txt"
msg_lien="$repo_cons/msg-lien.md"
printf 'docs(memory): lien symbolique\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_ext"
ln -s "$msg_ext" "$msg_lien"
printf 'plan modifie lien\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-lien "$repo_cons"
if "$W" --message-file "$msg_lien" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "garde: lien symbolique dans le depot, commit reussi"
else
  ko "garde: lien symbolique dans le depot, echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -L "$msg_lien" ] && [ -f "$msg_ext" ]; then
  ok "garde: lien symbolique conserve (ni lien ni cible supprimes)"
else
  ko "garde: lien symbolique ou sa cible supprime"
fi
if grep -Fq 'fichier de message dans le depot, conserve' "$tmpdir/err"; then
  ok "garde: avertissement 'dans le depot' sur stderr"
else
  ko "garde: avertissement 'dans le depot' absent de stderr"
fi

# Les cas precedents passent tous un chemin DONNE deja sous la racine : seule
# la comparaison du chemin donne (memory-writer.sh:634-642) intervient. Ici le
# chemin donne est HORS depot — un lien de REPERTOIRE hors depot pointe dans le
# depot — et c'est l'ENTREE resolue (parent resolu + nom, `:648-650`) qui tombe
# dans le depot. Le second cas rend le fichier lui-meme un lien vers un message
# exterieur : la CIBLE resolue sort du depot (`:651-653` ne mord pas), seule la
# comparaison d'entree protege alors le lien.
mkdir -p "$repo_cons/MEMORY/eval"
lnk_eval="$tmpdir/lnk-eval"
ln -s "$repo_cons/MEMORY/eval" "$lnk_eval"
msg_eval="$repo_cons/MEMORY/eval/msg-eval.md"
printf 'docs(memory): lien de repertoire vers eval\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_eval"
printf 'plan modifie eval\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-lnk-eval "$repo_cons"
if "$W" --message-file "$lnk_eval/msg-eval.md" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "garde: lien de repertoire hors depot vers le depot, commit reussi"
else
  ko "garde: lien de repertoire hors depot vers le depot, echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -f "$msg_eval" ]; then
  ok "garde: entree par lien de repertoire conservee"
else
  ko "garde: entree par lien de repertoire supprimee"
fi
if grep -Fq 'fichier de message dans le depot, conserve' "$tmpdir/err"; then
  ok "garde: lien de repertoire: avertissement 'dans le depot'"
else
  ko "garde: lien de repertoire: avertissement absent"
fi

mkdir -p "$repo_cons/sous"
lnk_sous="$tmpdir/lnk-sous"
ln -s "$repo_cons/sous" "$lnk_sous"
msg_ext2="$tmpdir/msg-externe2.txt"
printf 'docs(memory): entree dans le depot, cible dehors\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_ext2"
msg_entree="$repo_cons/sous/msg-entree.md"
ln -s "$msg_ext2" "$msg_entree"
printf 'plan modifie entree\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-entree "$repo_cons"
if "$W" --message-file "$lnk_sous/msg-entree.md" >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "garde: entree dans le depot, cible dehors, commit reussi"
else
  ko "garde: entree dans le depot, cible dehors, echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -L "$msg_entree" ] && [ -f "$msg_ext2" ]; then
  ok "garde: entree dans le depot conservee (seule la comparaison d'entree la protege)"
else
  ko "garde: entree dans le depot supprimee (comparaison d'entree absente ?)"
fi
if grep -Fq 'fichier de message dans le depot, conserve' "$tmpdir/err"; then
  ok "garde: entree dans le depot: avertissement 'dans le depot'"
else
  ko "garde: entree dans le depot: avertissement absent"
fi

# Echec de `rm` : chemin qui ne peut pas etre supprime (/dev/fd/N sur /proc
# rend EPERM meme a root). Le commit est fait, l'avertissement sort sur stderr
# et le code de sortie reste 0 ; le fichier n'existe que par son descripteur.
msg_fd="$tmpdir/msg-fd.txt"
printf 'docs(memory): echec de rm\n\nVoir PLAN-ADDON.md §2.38.\n' > "$msg_fd"
printf 'plan modifie fd\n' >> "$repo_cons/PLAN-ADDON.md"
wrapper_for conso-fd "$repo_cons"
if 3<>"$msg_fd" "$W" --message-file /dev/fd/3 >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "echec de rm: commit reussi, code de sortie 0"
else
  ko "echec de rm: code de sortie non nul alors que le commit est fait"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if grep -Fq 'fichier de message non supprime: /dev/fd/3' "$tmpdir/err"; then
  ok "echec de rm: avertissement 'non supprime' sur stderr"
else
  ko "echec de rm: avertissement 'non supprime' absent de stderr"
fi
if [ -f "$msg_fd" ] && grep -Fq '[memory-writer] SHA: ' "$tmpdir/out"; then
  ok "echec de rm: compte rendu imprime, fichier intact"
else
  ko "echec de rm: compte rendu absent ou fichier touche"
fi

# Echec ferme de la canonicalisation : `realpath -m` en echec doit CONSERVER le
# fichier. Le cas n'est pas atteignable par un appel reel (un chemin que
# realpath ne resout pas n'est pas un fichier lisible), donc on epingle le code
# du wrapper : les deux resolutions degradent en chaine vide, la chaine vide
# donne msg_keep=2, et le seul `rm -f` du wrapper est dans la branche `*)`.
# shellcheck disable=SC2016  # motifs litteraux : "$MESSAGE_FILE" n'est pas a developper
if grep -Fq 'msg_dir_real="$(realpath -m -- "$(dirname -- "$MESSAGE_FILE")" 2>/dev/null)" || msg_dir_real=""' "$wrapper" \
  && grep -Fq 'msg_real="$(realpath -m -- "$MESSAGE_FILE" 2>/dev/null)" || msg_real=""' "$wrapper"; then
  ok "canonicalisation: echec de realpath degrade en chaine vide"
else
  ko "canonicalisation: repli silencieux sur le chemin brut"
fi
# shellcheck disable=SC2016  # motifs litteraux : les variables sont celles du wrapper
if grep -Fq 'if [ -z "$msg_dir_real" ] || [ -z "$msg_real" ]; then' "$wrapper" \
  && grep -Fq 'chemin de message non resolu, fichier conserve' "$wrapper"; then
  ok "canonicalisation: echec ferme (msg_keep=2, fichier conserve)"
else
  ko "canonicalisation: branche d'echec ferme absente"
fi
# shellcheck disable=SC2016  # motif litteral, sans expansion
rm_lines="$(grep -nF 'rm -f -- "$MESSAGE_FILE"' "$wrapper" | cut -d: -f1 | tr '\n' ' ')"
if [ "$(printf '%s' "$rm_lines" | wc -w)" -eq 1 ]; then
  ok "canonicalisation: un seul rm -f dans le wrapper"
else
  ko "canonicalisation: rm -f attendu une fois, vu: $rm_lines"
fi
guard_ln="$(grep -nF 'msg_keep=0' "$wrapper" | cut -d: -f1 | head -1)"
rm_ln="${rm_lines%% *}"
if [ -n "$guard_ln" ] && [ -n "$rm_ln" ] && [ "$rm_ln" -gt "$guard_ln" ]; then
  ok "canonicalisation: le rm -f est apres la garde ($rm_ln > $guard_ln)"
else
  ko "canonicalisation: rm -f avant la garde ($rm_ln, garde $guard_ln)"
fi
# Lien entre msg_keep=2 et la CONSERVATION du fichier : inverser le bras `2)`
# avec `*)` (ou sortir le rm du case) ferait supprimer le fichier sur un echec
# de canonicalisation. On lit donc le `case "$msg_keep"` du wrapper : le bras
# `2)` porte l'avertissement « non resolu » et aucun `rm` ; le seul `rm -f` est
# dans le bras `*)`, entre le debut de ce bras et le `esac`.
# shellcheck disable=SC2016  # motif litteral : "$msg_keep" n'est pas a developper
mkc_start="$(grep -nF 'case "$msg_keep" in' "$wrapper" | cut -d: -f1 | head -1)"
mkc_end="$(awk -v s="${mkc_start:-0}" 'NR>s && $0=="esac" {print NR; exit}' "$wrapper")"
mkc_arm2="$(awk -v s="${mkc_start:-0}" -v e="${mkc_end:-0}" 'NR>s && NR<e && $0=="  2)" {print NR; exit}' "$wrapper")"
mkc_star="$(awk -v s="${mkc_start:-0}" -v e="${mkc_end:-0}" 'NR>s && NR<e && $0=="  *)" {print NR; exit}' "$wrapper")"
if [ -n "$mkc_arm2" ] && [ -n "$mkc_end" ]; then
  mkc_arm2_end="$(awk -v s="$mkc_arm2" -v e="$mkc_end" 'NR>s && NR<e && $0=="    ;;" {print NR; exit}' "$wrapper")"
  arm2_text="$(sed -n "${mkc_arm2},${mkc_arm2_end:-$mkc_arm2}p" "$wrapper")"
  if grep -Fq 'chemin de message non resolu, fichier conserve' <<<"$arm2_text" \
    && ! grep -Eq '(^|[^[:alnum:]_])rm([[:space:]]|$)' <<<"$arm2_text"; then
    ok "msg_keep=2: le bras 2) avertit 'non resolu' et ne supprime rien"
  else
    ko "msg_keep=2: le bras 2) n'avertit pas 'non resolu' ou contient un rm"
  fi
else
  ko "msg_keep=2: bras 2) introuvable dans le case (debut $mkc_start, fin ${mkc_end:-?})"
fi
mkc_star_end="$(awk -v s="${mkc_star:-0}" -v e="${mkc_end:-0}" 'NR>s && NR<e && $0=="    ;;" {print NR; exit}' "$wrapper")"
if [ -n "$mkc_star" ] && [ -n "$mkc_star_end" ] && [ -n "$rm_ln" ] \
  && [ "$rm_ln" -gt "$mkc_star" ] && [ "$rm_ln" -lt "$mkc_star_end" ]; then
  ok "msg_keep: rm -f dans le bras *) du case ($mkc_star < $rm_ln < $mkc_star_end)"
else
  ko "msg_keep: rm -f hors du bras *) du case (rm $rm_ln, bras *) ${mkc_star:-?}..${mkc_star_end:-?})"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "memory-writer: interface, preconditions, allowlist (eval incluse), config locale, reseau absent, dry-run et hooks bornes"
