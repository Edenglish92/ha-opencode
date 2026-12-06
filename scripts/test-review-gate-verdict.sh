#!/usr/bin/env bash
# Test hermétique du parseur de verdict de opencode_vscode/review-gate.sh :
#   (a) rapport « REVIEW_GATE: PASS »              -> rc 0, reçu écrit (verdict PASS) ;
#   (b) constat `**bloquant**` + « REVIEW_GATE: BLOCK » -> rc 1, message BLOCK ;
#   (c) « REVIEW_GATE: BLOCK » sans « bloquant »    -> rc 1, message « BLOCK sans constat bloquant » ;
#   (d) faux opencode qui expire (timeout court)    -> rc 1, message « revue expiree ».
#
# Et des assertions statiques sur `opencode_vscode/review-gate.sh` : phrase de
# périmètre, phrase de suffisance, « Maximum 8 constats » et le timeout par
# défaut 1800 (aligné sur le wrapper git-writer).
#
# Sans réseau et sans vrai opencode : dépôt git temporaire (branche feat/x, un
# commit, origin/main sur ce commit, un fichier modifié et stagé) et un faux
# `opencode` en tête de PATH qui répond un unique objet JSON par ligne, comme
# `--format json`.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
gate="$(pwd)/opencode_vscode/review-gate.sh"
[ -f "$gate" ] || { echo "gate introuvable : $gate" >&2; exit 1; }

# Assertions statiques sur le prompt de la gate : périmètre, suffisance, plafond
# de constats et timeout par défaut aligné sur le wrapper (git-writer.sh).
# `grep` lit le fichier (ou une here-string), jamais `printf | grep -q` : sous
# `pipefail` un producteur tué par SIGPIPE transforme une correspondance en
# échec (SC2337).
static_fail() { echo "ECHEC (statique): $*" >&2; exit 1; }
grep -Fq "Un constat exige une ligne du diff et un chemin d'exécution concret. Ne signale pas une hypothèse non atteignable et ne parcours pas les fichiers non modifiés." "$gate" \
  || static_fail "phrase de périmètre absente du prompt"
grep -Fq "Après une lecture complète du diff, si aucun constat ne remplit ces conditions, termine par PASS : ne cherche pas un défaut pour en trouver un." "$gate" \
  || static_fail "phrase de suffisance absente du prompt"
grep -Fq 'Maximum 8 constats' "$gate" \
  || static_fail "plafond « Maximum 8 constats » absent"
grep -Fq 'REVIEW_GATE_TIMEOUT:-1800' "$gate" \
  || static_fail "timeout par défaut 1800 absent"
echo "OK  (statique) prompt : périmètre, suffisance, 8 constats, timeout 1800"

mkdir -p /tmp/opencode
tmpdir="$(mktemp -d /tmp/opencode/review-gate-verdict.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

repo="$tmpdir/repo"
origin="$tmpdir/origin.git"
git init -q --bare "$origin"
git init -q "$repo"
cd "$repo"
git symbolic-ref HEAD refs/heads/main
printf 'base\n' > file.txt
git add file.txt
git commit -q -m "base"
git remote add origin "$origin"
git push -q origin main
git fetch -q origin
git switch -q -c feat/x
# Diff non vide : fichier suivi, modifié et stagé.
printf 'base\nchange\n' > file.txt
git add file.txt
[ -n "$(git diff --cached --name-only)" ] || { echo "diff index vide" >&2; exit 1; }

# Faux opencode : ignore tout sauf le dernier argument (le prompt), qu'il relit
# pour vérifier que la règle de verdict y figure, puis imprime un seul objet
# JSON par ligne comme `--format json`.
bindir="$tmpdir/bin"
mkdir -p "$bindir"
cat > "$bindir/opencode" <<'FAKE'
#!/usr/bin/env bash
for last; do :; done
case "${FAKE_MODE:-report}" in
  timeout) sleep 30; exit 0 ;;
esac
if ! grep -q 'REVIEW_GATE' <<<"$last"; then
  echo "faux opencode: prompt sans consigne REVIEW_GATE" >&2
  exit 3
fi
jq -cn --arg t "${FAKE_REPORT:-}" \
  '{type:"text", part:{text:$t}, sessionID:"ses_test000000000000000000"}'
FAKE
chmod +x "$bindir/opencode"
export PATH="$bindir:$PATH"

run_gate() {
  local t="${1:-1200}"
  set +e
  REVIEW_GATE_TIMEOUT="$t" \
    bash "$gate" precommit origin/main >"$tmpdir/out" 2>"$tmpdir/err"
  rc=$?
  set -e
}

reset_receipt() {
  rm -rf "$repo/.review-gate"
  git rm -r -q --cached --ignore-unmatch .review-gate >/dev/null 2>&1 || true
}

fail() { echo "ECHEC: $*" >&2; echo "--- stdout ---" >&2; cat "$tmpdir/out" >&2; echo "--- stderr ---" >&2; cat "$tmpdir/err" >&2; exit 1; }

# (a) PASS -> rc 0, reçu écrit avec verdict PASS.
reset_receipt
export FAKE_REPORT=$'Aucun défaut réel.\n\nREVIEW_GATE: PASS'
unset FAKE_MODE 2>/dev/null || true
run_gate
[ "$rc" -eq 0 ] || fail "(a) rc=$rc attendu 0"
[ -d "$repo/.review-gate" ] || fail "(a) reçu absent"
receipts="$(find "$repo/.review-gate" -name '*.json' | wc -l)"
[ "$receipts" -eq 1 ] || fail "(a) $receipts reçu(s) attendu 1"
jq -e '.verdict == "PASS" and (.session | startswith("ses_"))' "$repo"/.review-gate/*.json >/dev/null \
  || fail "(a) reçu sans verdict PASS ou sans session"
echo "OK  (a) PASS -> rc 0, reçu écrit"

# (b) BLOCK avec un constat bloquant -> rc 1, message BLOCK seul.
reset_receipt
export FAKE_REPORT=$'file.sh:10 : permission trop large, **bloquant**.\n\nREVIEW_GATE: BLOCK'
run_gate
[ "$rc" -eq 1 ] || fail "(b) rc=$rc attendu 1"
grep -q 'review-gate: BLOCK (' "$tmpdir/err" || fail "(b) message BLOCK absent"
if grep -q 'sans constat bloquant' "$tmpdir/err"; then fail "(b) message d'incoherence a tort"; fi
[ ! -e "$repo/.review-gate" ] || fail "(b) reçu écrit malgré un BLOCK"
echo "OK  (b) BLOCK avec constat bloquant -> rc 1, message BLOCK"

# (c) BLOCK sans aucun « bloquant » -> rc 1 + message d'incoherence.
reset_receipt
export FAKE_REPORT=$'file.sh:10 : remarque mineure.\n\nREVIEW_GATE: BLOCK'
run_gate
[ "$rc" -eq 1 ] || fail "(c) rc=$rc attendu 1"
grep -q 'BLOCK sans constat bloquant (regle de verdict non respectee) — commit bloque' "$tmpdir/err" \
  || fail "(c) message d'incoherence absent"
echo "OK  (c) BLOCK sans constat bloquant -> rc 1, incoherence signalee"

# (d) timeout court : le faux opencode dort, `timeout` rend 124.
reset_receipt
export FAKE_MODE=timeout
run_gate 1
[ "$rc" -eq 1 ] || fail "(d) rc=$rc attendu 1"
grep -q 'review-gate: revue expiree (timeout 1s) — commit bloque' "$tmpdir/err" \
  || fail "(d) message « revue expiree » absent"
echo "OK  (d) timeout -> rc 1, message revue expiree"

echo "review-gate verdict: tous les cas passent"
