#!/usr/bin/env bash
# Test hermétique de /etc/git-writer.sh :
#   - --dry-run valide imprime les commandes et n'execute rien ;
#   - REVIEW_GATE_RETRY exporte est capture (l'assainissement l'efface), valide
#     numeriquement et transmis a la gate ; valeur par defaut : 1 ;
#   - branche main/HEAD/+x/'x -f'/feat/../x refusee, main-fix/domain-fix acceptees ;
#   - fichier hors depot et .git/config refuses ;
#   - `.git` fichier d'un worktree lie refuse comme le repertoire ; `.review-gate`
#     fichier (et non repertoire) refuse par la regle « fichier interdit » ; depot
#     atteint par un lien symbolique : ses fichiers restent acceptes ;
#   - renommage `git mv secrets.yaml README.md` refuse AVANT la gate
#     (`--no-renames` dans le controle d'index) ;
#   - secrets.yaml, .git-credentials, .storage/x et .review-gate/x refuses par la
#     regle « fichier interdit », pas par « hors depot » ;
#   - PATH hostile : un faux bash/git place en tete de PATH n'est jamais appele,
#     car le wrapper fige l'interpreteur (#!/bin/bash -p) et ecrase PATH ; la
#     gate factice imprime un PASS SANS recu, donc le wrapper s'arrete sur
#     « PASS sans recu identifiable » et ne commite pas ;
#   - recu lie : une gate qui ecrit et indexe son recu (.review-gate/<64 hex>.json)
#     laisse le wrapper committer et pousser vers un origin local (cas nominal) ;
#   - recu pre-ecrit : un .review-gate/<hash>.json deja stage est refuse par le
#     pre-controle de l'index, avant la gate ;
#   - index sale : un fichier stage hors --file fait echouer le wrapper AVANT la
#     gate (marqueur de la gate temoin absent), sans commit ;
#   - option de push seul refusee comme argument inconnu ;
#   - recu seul : un second appel apres un commit reussi (index propre, la gate
#     n'ajoute que son recu) est refuse — aucun commit ne contient que le recu ;
#   - aucun commit ni push hors des depots temporaires crees par le test.
# L'assainissement de l'environnement (variables exportees, HOME) est teste dans
# scripts/test-github-api.sh ; le bloc est identique dans les deux wrappers et
# scripts/check-writer-agents.sh verifie sa presence dans les deux.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

wrapper="$(pwd)/opencode_vscode/git-writer.sh"
mkdir -p /tmp/opencode
tmpdir="$(mktemp -d /tmp/opencode/git-writer-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
mkdir -p "$tmpdir/home"
export HOME="$tmpdir/home"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
# Le wrapper assaini supprime GIT_CONFIG_GLOBAL : les `git commit` internes
# lisent $HOME/.gitconfig, d'ou ce fichier. Sans lui, le test dependrait du
# .gitconfig de l'hote (/data/home).
cat > "$tmpdir/home/.gitconfig" <<'EOF'
[user]
	name = test
	email = test@example.invalid
EOF

# Copie de travail : le wrapper livre cd /share/ha-opencode (verifie par
# check-writer-agents.sh) ; en CI le depot est ailleurs. La copie ne change que
# les lignes REPO, GATE et HOME, le reste du script teste est identique. HOME
# est redirige vers un repertoire temporaire : les `git commit` internes lisent
# le .gitconfig du test, jamais celui de l'hote (/data/home). Le PATH epingle du
# wrapper est conserve (c'est lui qui rend un faux binaire inutile).
make_wrapper() {
  local out="$1" repo="$2" gate="$3"
  awk -v repo="$repo" -v gate="$gate" -v home="$tmpdir/home" '
    $0 == "REPO=/share/ha-opencode" { print "REPO=" repo; next }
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

# Depot de travail des tests de branche et de fichier (aucun commit : le
# dry-run ne doit rien stager ni committer).
repo="$tmpdir/repo"
git init -q -b feat/x "$repo"
git -C "$repo" config user.email test@example.invalid
git -C "$repo" config user.name test
printf 'readme\n' > "$repo/README.md"
printf 'secret\n' > "$repo/secrets.yaml"
printf 'cred\n' > "$repo/.git-credentials"
mkdir -p "$repo/.storage" "$repo/.review-gate"
printf 'x\n' > "$repo/.storage/x"
printf 'x\n' > "$repo/.review-gate/x"
# Un commit initial rend feat/x commutable (branche reelle), sans quoi
# `git switch feat/x` echouerait sur une reference inexistante.
git -C "$repo" add README.md
git -C "$repo" commit -qm init
repo_head="$(git -C "$repo" rev-parse HEAD)"

run_wrapper="$tmpdir/git-writer.sh"
make_wrapper "$run_wrapper" "$repo" "$tmpdir/gate.sh"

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

# Echec attendu sur un fichier du depot temporaire, avec le message de la regle
# « fichier interdit » (et non « hors depot », qui ne testerait rien).
run_fail_file() {
  local desc="$1" file="$2"
  if bash "$run_wrapper" \
      --branch feat/x --message test --file "$file" --dry-run \
      >"$tmpdir/out" 2>"$tmpdir/err"; then
    ko "$desc (aurait du echouer)"
  elif grep -q 'fichier interdit' "$tmpdir/err" && ! grep -q 'hors' "$tmpdir/err"; then
    ok "$desc"
  else
    ko "$desc (message inattendu)"
    sed 's/^/  /' "$tmpdir/err" >&2
  fi
}

# --- dry-run valide --------------------------------------------------------
run_ok "dry-run valide" bash "$run_wrapper" \
  --branch feat/x --message "test 0.11.2" --file README.md --dry-run
grep -q '^\[dry-run\] git --literal-pathspecs add -- README.md$' "$tmpdir/out" \
  || ko "dry-run: git add (literal-pathspecs) absent"
grep -q 'REVIEW_GATE_NO_REUSE=1' "$tmpdir/out" \
  || ko "dry-run: REVIEW_GATE_NO_REUSE=1 absent de l'appel de la gate"
grep -q 'gate.sh precommit' "$tmpdir/out" \
  || ko "dry-run: gate absente"
grep -q 'git commit -m' "$tmpdir/out" \
  || ko "dry-run: git commit absent"
grep -q 'git push -u origin feat/x' "$tmpdir/out" \
  || ko "dry-run: git push absent"
grep -q 'timeout 120 git push -u origin feat/x' "$tmpdir/out" \
  || ko "dry-run: git push sans timeout 120"
if grep -Eqi 'authorization|bearer|ghp_|github_pat_|credential' "$tmpdir/out" "$tmpdir/err"; then
  ko "dry-run: un secret ou un credential apparait"
fi

# REVIEW_GATE_RETRY (0.11.6) : capture avant l'assainissement (toute variable
# exportee est effacee ligne par ligne), validation numerique, puis transmission
# par `env` a la gate. Sans la capture, la gate retomberait toujours sur sa
# valeur par defaut (1).
grep -q 'REVIEW_GATE_RETRY=1' "$tmpdir/out" \
  || ko "dry-run: REVIEW_GATE_RETRY par defaut (1) non transmis a la gate"
if REVIEW_GATE_RETRY=3 bash "$run_wrapper" \
    --branch feat/x --message test --file README.md --dry-run \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  grep -q 'REVIEW_GATE_RETRY=3' "$tmpdir/out" \
    || ko "dry-run: REVIEW_GATE_RETRY=3 exporte non transmis a la gate"
else
  ko "dry-run: REVIEW_GATE_RETRY exporte casse l'appel"
fi
if REVIEW_GATE_RETRY=abc bash "$run_wrapper" \
    --branch feat/x --message test --file README.md --dry-run \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  grep -q 'REVIEW_GATE_RETRY=1' "$tmpdir/out" \
    || ko "dry-run: REVIEW_GATE_RETRY non numerique n'est pas ramene a 1"
else
  ko "dry-run: REVIEW_GATE_RETRY non numerique casse l'appel"
fi

# --- branches refusees -----------------------------------------------------
run_fail "branche main" bash "$run_wrapper" \
  --branch main --message test --file README.md --dry-run
run_fail "branche HEAD" bash "$run_wrapper" \
  --branch HEAD --message test --file README.md --dry-run
run_fail "branche +x" bash "$run_wrapper" \
  --branch +x --message test --file README.md --dry-run
run_fail "branche 'x -f'" bash "$run_wrapper" \
  --branch "x -f" --message test --file README.md --dry-run
run_fail "branche refs/heads/x" bash "$run_wrapper" \
  --branch refs/heads/x --message test --file README.md --dry-run
run_fail "branche feat/../x" bash "$run_wrapper" \
  --branch feat/../x --message test --file README.md --dry-run
git -C "$repo" switch -q -c main-fix
run_ok "branche main-fix acceptee" bash "$run_wrapper" \
  --branch main-fix --message test --file README.md --dry-run
git -C "$repo" switch -q -c domain-fix
run_ok "branche domain-fix acceptee" bash "$run_wrapper" \
  --branch domain-fix --message test --file README.md --dry-run
git -C "$repo" switch -q feat/x
run_fail "branche non courante" bash "$run_wrapper" \
  --branch other/branch --message test --file README.md --dry-run

# --- prerequis de branche : depot deja sur la branche de travail -----------
# Sur main (ou HEAD detache), le wrapper ne cree ni ne change de branche : il
# explique le prerequis au lieu d'echouer sur un simple ecart de nom.
repo_main="$tmpdir/repo-main"
git init -q -b main "$repo_main"
printf 'readme\n' > "$repo_main/README.md"
main_wrapper="$tmpdir/git-writer-main.sh"
make_wrapper "$main_wrapper" "$repo_main" "$tmpdir/gate.sh"
if bash "$main_wrapper" --branch main-fix --message test --file README.md --dry-run \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "depot sur main (aurait du echouer)"
elif grep -q "git switch -c" "$tmpdir/err" && grep -q "ne cree ni ne change de branche" "$tmpdir/err"; then
  ok "depot sur main: prerequis de branche explicite"
else
  ko "depot sur main: message de prerequis absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
repo_det="$tmpdir/repo-detached"
git init -q -b feat/x "$repo_det"
git -C "$repo_det" config user.email test@example.invalid
git -C "$repo_det" config user.name test
printf 'readme\n' > "$repo_det/README.md"
git -C "$repo_det" add README.md
git -C "$repo_det" commit -qm init
git -C "$repo_det" checkout -q --detach
det_wrapper="$tmpdir/git-writer-detached.sh"
make_wrapper "$det_wrapper" "$repo_det" "$tmpdir/gate.sh"
if bash "$det_wrapper" --branch feat/x --message test --file README.md --dry-run \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "HEAD detache (aurait du echouer)"
elif grep -q "git switch -c" "$tmpdir/err"; then
  ok "HEAD detache: prerequis de branche explicite"
else
  ko "HEAD detache: message de prerequis absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi

# --- fichiers refuses ------------------------------------------------------
run_fail_file "fichier secrets.yaml du depot" secrets.yaml
run_fail_file "fichier .git-credentials" .git-credentials
run_fail_file "fichier .storage/x" .storage/x
run_fail_file "fichier .review-gate/x" .review-gate/x
run_fail "fichier hors depot" bash "$run_wrapper" \
  --branch feat/x --message test --file /etc/hostname --dry-run
run_fail "fichier .git/config" bash "$run_wrapper" \
  --branch feat/x --message test --file .git/config --dry-run
run_fail "sans fichier" bash "$run_wrapper" \
  --branch feat/x --message test --dry-run
run_fail "message vide" bash "$run_wrapper" \
  --branch feat/x --message "" --file README.md --dry-run
# Option de push seul retiree : elle doit etre refusee comme argument inconnu,
# pas ignoree (un commit non gate ne doit pas etre publie par l'agent).
if bash "$run_wrapper" --branch feat/x --message test --file README.md \
    --push --dry-run >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "option --push (aurait du etre refusee)"
elif grep -q 'argument inconnu: --push' "$tmpdir/err"; then
  ok "option --push refusee comme argument inconnu"
else
  ko "option --push: message 'argument inconnu' absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi

# --- `.git` fichier : worktree lie ----------------------------------------
# Dans un worktree lie, `.git` est un fichier regulier : `-f` passe et le motif
# `.git/*` ne matche rien. Le refus doit nommer `.git` lui-meme.
wtrepo="$tmpdir/wt-repo"
git init -q -b feat/x "$wtrepo"
git -C "$wtrepo" config user.email test@example.invalid
git -C "$wtrepo" config user.name test
printf 'readme\n' > "$wtrepo/README.md"
git -C "$wtrepo" add README.md
git -C "$wtrepo" commit -qm init
wtlinked="$tmpdir/wt-linked"
git -C "$wtrepo" worktree add -q -b feat/wt "$wtlinked"
if [ ! -f "$wtlinked/.git" ]; then
  ko "worktree lie: le worktree n'a pas de fichier .git (test invalide)"
else
  wtwrapper="$tmpdir/git-writer-wt.sh"
  make_wrapper "$wtwrapper" "$wtlinked" "$tmpdir/gate.sh"
  if bash "$wtwrapper" --branch feat/wt --message test --file .git --dry-run \
      >"$tmpdir/out" 2>"$tmpdir/err"; then
    ko ".git fichier d'un worktree lie (aurait du echouer)"
  elif grep -q 'fichier interdit' "$tmpdir/err" && grep -qF '/.git' "$tmpdir/err"; then
    ok ".git fichier d'un worktree lie: refuse comme le repertoire"
  else
    ko ".git fichier d'un worktree lie: message de refus absent"
    sed 's/^/  /' "$tmpdir/err" >&2
  fi
fi

# --- `.review-gate` fichier : refus nomme ----------------------------------
# `.review-gate/` est un repertoire normal, mais rien n'empeche un fichier
# regulier du meme nom : le motif `.review-gate/*` ne le couvre pas.
rgfile="$tmpdir/review-gate-file-repo"
git init -q -b feat/x "$rgfile"
git -C "$rgfile" config user.email test@example.invalid
git -C "$rgfile" config user.name test
printf 'readme\n' > "$rgfile/README.md"
printf 'pas un repertoire\n' > "$rgfile/.review-gate"
rgfilewrapper="$tmpdir/git-writer-rgfile.sh"
make_wrapper "$rgfilewrapper" "$rgfile" "$tmpdir/gate.sh"
if bash "$rgfilewrapper" --branch feat/x --message test --file .review-gate --dry-run \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko ".review-gate fichier (aurait du echouer)"
elif grep -q 'fichier interdit' "$tmpdir/err" && grep -qF '/.review-gate' "$tmpdir/err"; then
  ok ".review-gate fichier: refuse comme le repertoire"
else
  ko ".review-gate fichier: message de refus absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi

# --- racine atteinte par un lien symbolique --------------------------------
# Le wrapper resout la racine avec `realpath -e` : un depot atteint par un lien
# doit accepter ses propres fichiers, pas les refuser « hors depot ».
lnrepo="$tmpdir/ln-repo"
git init -q -b feat/x "$lnrepo"
git -C "$lnrepo" config user.email test@example.invalid
git -C "$lnrepo" config user.name test
printf 'readme\n' > "$lnrepo/README.md"
git -C "$lnrepo" add README.md
git -C "$lnrepo" commit -qm init
lnlink="$tmpdir/ln-link"
ln -s "$lnrepo" "$lnlink"
lnwrapper="$tmpdir/git-writer-ln.sh"
make_wrapper "$lnwrapper" "$lnlink" "$tmpdir/gate.sh"
if bash "$lnwrapper" --branch feat/x --message test --file README.md --dry-run \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  if grep -q '^\[dry-run\] git --literal-pathspecs add -- README.md$' "$tmpdir/out"; then
    ok "depot atteint par un lien symbolique: fichier accepte"
  else
    ko "lien symbolique: commande git add inattendue"
    sed 's/^/  /' "$tmpdir/out" >&2
  fi
else
  ko "depot atteint par un lien symbolique (aurait du etre accepte)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi

# --- aucun git reel (hors depots temporaires crees par le test) ------------
if [ "$(git -C "$repo" rev-parse HEAD)" = "$repo_head" ] \
   && [ -z "$(git -C "$repo" diff --cached --name-only)" ]; then
  ok "dry-run: aucun nouveau commit ni fichier stage dans le depot de test"
else
  ko "dry-run: un commit ou un fichier a ete stage"
fi

# --- PATH hostile : faux bash/git jamais appeles, PASS sans recu refuse -----
# Vecteur : la regle `shell` de l'agent matche par sous-chaine, donc
# `PATH=/tmp/x:$PATH /etc/git-writer.sh ...` est permis. Le wrapper fige
# l'interpreteur (#!/bin/bash -p) et ecrase PATH : le faux bash/git doit rester
# inutilise. La gate factice ci-dessous imprime un PASS sans recu : apres la
# liaison du recu, le wrapper doit s'arreter la, sans commit.
hostilebin="$tmpdir/hostilebin"
hostile_marker="$tmpdir/hostile-called"
mkdir -p "$hostilebin"
for fake in bash git curl; do
  cat > "$hostilebin/$fake" <<EOF
#!/bin/sh
printf '%s\n' "\$0" >> "$hostile_marker"
case "\$0" in
  *bash) printf 'review-gate: PASS (faux) — .review-gate/%064d.json\n' 0 ;;
esac
exit 0
EOF
  chmod +x "$hostilebin/$fake"
done
hostrepo="$tmpdir/hostile-repo"
hostbare="$tmpdir/hostile-bare.git"
git init -q -b feat/x "$hostrepo"
git -C "$hostrepo" config user.email test@example.invalid
git -C "$hostrepo" config user.name test
printf 'readme\n' > "$hostrepo/README.md"
git init -q --bare "$hostbare"
git -C "$hostrepo" remote add origin "$hostbare"
hostgate="$tmpdir/hostile-gate.sh"
cat > "$hostgate" <<'EOF'
#!/bin/bash
printf 'review-gate: PASS (precommit vs origin/main)\n'
EOF
chmod +x "$hostgate"
hostwrapper="$tmpdir/git-writer-hostile.sh"
make_wrapper "$hostwrapper" "$hostrepo" "$hostgate"
set +e
PATH="$hostilebin:$PATH" HOSTILE_MARKER="$hostile_marker" \
  "$hostwrapper" --branch feat/x --message test --file README.md \
  >"$tmpdir/out" 2>"$tmpdir/err"
hostile_rc=$?
set -e
if [ -e "$hostile_marker" ]; then
  ko "PATH hostile: un faux binaire a ete appele: $(tr '\n' ';' < "$hostile_marker")"
else
  ok "PATH hostile: faux bash/git/curl jamais appeles (PATH epingle)"
fi
if [ "$hostile_rc" -eq 0 ]; then
  ko "PATH hostile: le wrapper a reussi alors que la gate n'a pas de recu"
elif grep -q 'PASS sans recu identifiable' "$tmpdir/err"; then
  ok "PATH hostile: PASS sans recu identifiable refuse (rc=$hostile_rc)"
else
  ko "PATH hostile: message 'PASS sans recu identifiable' absent (rc=$hostile_rc)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if git -C "$hostrepo" rev-parse --verify -q HEAD >/dev/null \
   || git -C "$hostbare" rev-parse --verify -q refs/heads/feat/x >/dev/null; then
  ko "PATH hostile: un commit ou un push a eu lieu malgre le refus"
else
  ok "PATH hostile: aucun commit, aucun push"
fi

# --- recu lie : gate nominale, recu ecrit/indexe, commit + push -------------
# Cas nominal de bout en bout : la gate ecrit .review-gate/<hash>.json, l'ajoute
# a l'index et imprime `review-gate: PASS (test) — .review-gate/<hash>.json`.
# Le wrapper doit accepter CE recu (check_index), committer et pousser vers un
# origin local. Le wrapper est execute directement : son shebang est exerce.
okrepo="$tmpdir/receipt-ok-repo"
okbare="$tmpdir/receipt-ok-bare.git"
git init -q -b feat/x "$okrepo"
git -C "$okrepo" config user.email test@example.invalid
git -C "$okrepo" config user.name test
printf 'readme\n' > "$okrepo/README.md"
git -C "$okrepo" add README.md
git -C "$okrepo" commit -qm init
git init -q --bare "$okbare"
git -C "$okrepo" remote add origin "$okbare"
ok_hash="$(printf 'recu-nominal' | sha256sum | cut -d' ' -f1)"
okgate="$tmpdir/ok-gate.sh"
cat > "$okgate" <<EOF
#!/bin/bash
printf '%s' "\${REVIEW_GATE_NO_REUSE:-unset}" > "$tmpdir/ok-gate-no-reuse"
mkdir -p .review-gate
printf '{"verdict":"PASS","hash":"$ok_hash","session":"ses_test"}\n' > ".review-gate/$ok_hash.json"
git add ".review-gate/$ok_hash.json"
printf 'review-gate: PASS (test) — .review-gate/$ok_hash.json\n'
EOF
chmod +x "$okgate"
okwrapper="$tmpdir/git-writer-ok.sh"
make_wrapper "$okwrapper" "$okrepo" "$okgate"
printf 'change\n' >> "$okrepo/README.md"
if "$okwrapper" --branch feat/x --message "test recu lie" --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "recu lie: gate PASS avec recu, le wrapper commite et pousse"
else
  ko "recu lie: echec inattendu"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(git -C "$okrepo" log --format=%s -1)" = "test recu lie" ]; then
  ok "recu lie: commit present sur feat/x"
else
  ko "recu lie: commit absent"
fi
if commit_files="$(git -C "$okrepo" show --name-only --format= HEAD)" \
    && grep -Fxq ".review-gate/$ok_hash.json" <<<"$commit_files"; then
  ok "recu lie: le recu de la gate est dans le commit"
else
  ko "recu lie: recu absent du commit"
fi
if git -C "$okbare" rev-parse --verify -q refs/heads/feat/x >/dev/null; then
  ok "recu lie: branche poussee vers l'origin local"
else
  ko "recu lie: branche non poussee"
fi
grep -q '^\[git-writer\] push: ok$' "$tmpdir/out" \
  || ko "recu lie: la sortie du wrapper ne confirme pas le push"
if [ "$(cat "$tmpdir/ok-gate-no-reuse" 2>/dev/null)" = "1" ]; then
  ok "recu lie: REVIEW_GATE_NO_REUSE=1 transmis a la gate"
else
  ko "recu lie: REVIEW_GATE_NO_REUSE non transmis"
fi

# --- recu seul : second appel apres un commit, garde « aucun fichier nomme » -
# Une gate reecrit son recu a chaque run (created_at change). Apres un commit
# reussi, les fichiers nommes ne sont plus modifies : `git add` ne stage rien,
# la gate relance le reviewer, reecrit le recu et l'ajoute. Sans garde, `git
# commit` creerait un commit qui ne contient QUE le recu.
againrepo="$tmpdir/receipt-only-repo"
againbare="$tmpdir/receipt-only-bare.git"
git init -q -b feat/x "$againrepo"
git -C "$againrepo" config user.email test@example.invalid
git -C "$againrepo" config user.name test
printf 'readme\n' > "$againrepo/README.md"
git -C "$againrepo" add README.md
git -C "$againrepo" commit -qm init
git init -q --bare "$againbare"
git -C "$againrepo" remote add origin "$againbare"
again_hash="$(printf 'receipt-only' | sha256sum | cut -d' ' -f1)"
agate="$tmpdir/receipt-only-gate.sh"
cat > "$agate" <<EOF
#!/bin/bash
mkdir -p .review-gate
printf '{"verdict":"PASS","hash":"$again_hash","session":"ses_%s"}\n' "\$RANDOM\$(date +%s%N)" \
  > ".review-gate/$again_hash.json"
git add ".review-gate/$again_hash.json"
printf 'review-gate: PASS (test) — .review-gate/$again_hash.json\n'
EOF
chmod +x "$agate"
againwrapper="$tmpdir/git-writer-receipt-only.sh"
make_wrapper "$againwrapper" "$againrepo" "$agate"
printf 'change\n' >> "$againrepo/README.md"
if "$againwrapper" --branch feat/x --message "test recu seul premier" --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ok "recu seul: premier appel nominal (fichier modifie) commite"
else
  ko "recu seul: premier appel nominal en echec (le garde mord trop tot)"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
again_head="$(git -C "$againrepo" rev-parse HEAD)"
if "$againwrapper" --branch feat/x --message "test recu seul second" --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "recu seul (aurait du echouer: le commit ne contiendrait que le recu)"
elif grep -qF "aucun fichier nomme n'est modifie : pas de commit (recu seul)" "$tmpdir/err"; then
  ok "recu seul: second appel refuse par le garde « recu seul »"
else
  ko "recu seul: message « aucun fichier nomme n'est modifie » absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ "$(git -C "$againrepo" rev-parse HEAD)" = "$again_head" ]; then
  ok "recu seul: aucun commit supplementaire"
else
  ko "recu seul: un commit ne contenant que le recu a ete cree"
fi

# --- recu pre-ecrit : le pre-controle refuse un recu deja stage -------------
recetwo="$tmpdir/receipt-repo"
git init -q -b feat/x "$recetwo"
git -C "$recetwo" config user.email test@example.invalid
git -C "$recetwo" config user.name test
printf 'readme\n' > "$recetwo/README.md"
fake_hash="$(printf 'recu-pre-ecrit' | sha256sum | cut -d' ' -f1)"
gate_hash="$(printf 'recu-de-la-gate' | sha256sum | cut -d' ' -f1)"
mkdir -p "$recetwo/.review-gate"
printf '{"verdict":"PASS","hash":"%s","session":"ses_faux"}\n' "$fake_hash" \
  > "$recetwo/.review-gate/$fake_hash.json"
git -C "$recetwo" add -f ".review-gate/$fake_hash.json"
receipt_marker="$tmpdir/receipt-gate-called"
rm -f "$receipt_marker"
receiptgate="$tmpdir/receipt-gate.sh"
cat > "$receiptgate" <<EOF
#!/bin/bash
printf 'called\n' > "$receipt_marker"
printf 'review-gate: PASS (precommit vs origin/main) — .review-gate/$gate_hash.json\n'
EOF
chmod +x "$receiptgate"
receiptwrapper="$tmpdir/git-writer-receipt.sh"
make_wrapper "$receiptwrapper" "$recetwo" "$receiptgate"
if bash "$receiptwrapper" --branch feat/x --message test --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "recu pre-ecrit (aurait du echouer)"
elif grep -q 'fichier non valide' "$tmpdir/err" \
     && grep -qF ".review-gate/$fake_hash.json" "$tmpdir/err"; then
  ok "recu pre-ecrit: pre-controle refuse le recu hors sortie de la gate"
else
  ko "recu pre-ecrit: refus de check_index absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -e "$receipt_marker" ]; then
  ko "recu pre-ecrit: la gate a ete appelee alors que l'index etait sale"
else
  ok "recu pre-ecrit: la gate n'a pas ete appelee (pre-controle)"
fi
if git -C "$recetwo" rev-parse --verify -q HEAD >/dev/null; then
  ko "recu pre-ecrit: un commit a eu lieu malgre le refus"
else
  ok "recu pre-ecrit: aucun commit"
fi

# --- index sale avant la gate : refus sans lancer la review -----------------
# Le coder peut avoir stage un fichier hors --file (secrets.yaml, faux recu...).
# Le pre-controle doit refuser AVANT la gate : rien de cet index ne doit partir
# vers le reviewer. La gate temoin ecrit un marqueur si elle est appelee.
guardrepo="$tmpdir/guard-repo"
guardbare="$tmpdir/guard-bare.git"
git init -q -b feat/x "$guardrepo"
git -C "$guardrepo" config user.email test@example.invalid
git -C "$guardrepo" config user.name test
printf 'readme\n' > "$guardrepo/README.md"
git -C "$guardrepo" add README.md
git -C "$guardrepo" commit -qm init
guard_head="$(git -C "$guardrepo" rev-parse HEAD)"
git init -q --bare "$guardbare"
git -C "$guardrepo" remote add origin "$guardbare"
printf 'hors --file\n' > "$guardrepo/extra.txt"
git -C "$guardrepo" add extra.txt
gate_marker="$tmpdir/guard-gate-called"
rm -f "$gate_marker"
guardgate="$tmpdir/guard-gate.sh"
cat > "$guardgate" <<EOF
#!/bin/bash
printf 'called\n' >> "$gate_marker"
printf 'review-gate: PASS (temoin)\n'
EOF
chmod +x "$guardgate"
guardwrapper="$tmpdir/git-writer-guard.sh"
make_wrapper "$guardwrapper" "$guardrepo" "$guardgate"
if "$guardwrapper" --branch feat/x --message test --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "index sale avant gate (aurait du echouer)"
elif grep -q 'index contient un fichier non valide avant la gate' "$tmpdir/err" \
     && grep -qF 'extra.txt' "$tmpdir/err"; then
  ok "index sale avant gate: refus avant la gate, chemin nomme"
else
  ko "index sale avant gate: message attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -e "$gate_marker" ]; then
  ko "index sale avant gate: la gate a ete appelee (marqueur ecrit)"
else
  ok "index sale avant gate: la gate n'a pas ete appelee (marqueur absent)"
fi
if [ "$(git -C "$guardrepo" rev-parse HEAD)" = "$guard_head" ]; then
  ok "index sale avant gate: aucun commit"
else
  ko "index sale avant gate: un commit a eu lieu"
fi

# Temoin : le meme depot avec un index propre appelle bien la gate. La gate
# temoin ne produit aucun recu : le wrapper s'arrete sur « PASS sans recu »,
# mais le marqueur prouve l'appel.
git -C "$guardrepo" reset -q -- extra.txt
rm -f "$gate_marker"
if "$guardwrapper" --branch feat/x --message test --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "temoin index propre (aurait du echouer: gate sans recu)"
elif grep -q 'PASS sans recu identifiable' "$tmpdir/err"; then
  ok "temoin index propre: gate appelee puis arret sur PASS sans recu"
else
  ko "temoin index propre: message 'PASS sans recu identifiable' absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -e "$gate_marker" ]; then
  ok "temoin index propre: la gate a bien ete appelee (marqueur ecrit)"
else
  ko "temoin index propre: la gate n'a pas ete appelee"
fi
if [ "$(git -C "$guardrepo" rev-parse HEAD)" = "$guard_head" ]; then
  ok "temoin index propre: aucun commit"
else
  ko "temoin index propre: un commit a eu lieu"
fi

# --- renommage : `git mv secrets.yaml README.md` refuse avant la gate ------
# Sans --no-renames, `git diff --cached --name-only` n'affiche que README.md :
# le pre-controle passerait, la gate verrait un diff propre et le commit
# publierait le contenu interdit sous un nom autorise. README.md existe mais
# n'est pas suivi : `git mv` produit alors un renommage (A README.md + D
# secrets.yaml) ; avec un README.md deja suivi, git afficherait les deux noms et
# le test ne dependrait pas du drapeau.
renrepo="$tmpdir/rename-repo"
renbare="$tmpdir/rename-bare.git"
git init -q -b feat/x "$renrepo"
git -C "$renrepo" config user.email test@example.invalid
git -C "$renrepo" config user.name test
printf 'readme\n' > "$renrepo/README.md"
printf 'contenu interdit\n' > "$renrepo/secrets.yaml"
git -C "$renrepo" add secrets.yaml
git -C "$renrepo" commit -qm init
ren_head="$(git -C "$renrepo" rev-parse HEAD)"
git init -q --bare "$renbare"
git -C "$renrepo" remote add origin "$renbare"
git -C "$renrepo" mv -f secrets.yaml README.md
ren_marker="$tmpdir/rename-gate-called"
rm -f "$ren_marker"
rengate="$tmpdir/rename-gate.sh"
cat > "$rengate" <<EOF
#!/bin/bash
printf 'called\n' >> "$ren_marker"
printf 'review-gate: PASS (temoin)\n'
EOF
chmod +x "$rengate"
renwrapper="$tmpdir/git-writer-rename.sh"
make_wrapper "$renwrapper" "$renrepo" "$rengate"
# Le fichier demande est autorise : seul l'ancien nom, revele par --no-renames,
# doit declencher le refus.
if "$renwrapper" --branch feat/x --message test --file README.md \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "renommage secrets.yaml -> README.md (aurait du echouer)"
elif grep -q 'index contient un fichier non valide avant la gate' "$tmpdir/err" \
     && grep -qF 'secrets.yaml' "$tmpdir/err"; then
  ok "renommage: refus avant la gate, message nommant secrets.yaml"
else
  ko "renommage: message de refus attendu absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if [ -e "$ren_marker" ]; then
  ko "renommage: la gate a ete appelee alors que l'index cachait un renommage"
else
  ok "renommage: la gate n'a pas ete appelee"
fi
if [ "$(git -C "$renrepo" rev-parse HEAD)" = "$ren_head" ]; then
  ok "renommage: aucun commit"
else
  ko "renommage: un commit a eu lieu"
fi
if git -C "$renbare" rev-parse --verify -q refs/heads/feat/x >/dev/null; then
  ko "renommage: une branche a ete poussee"
else
  ok "renommage: aucun push"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "git-writer: dry-run, branches, fichiers, PATH hostile, recu lie et recu seul bornes"
