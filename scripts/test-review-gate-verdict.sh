#!/usr/bin/env bash
# Test hermétique du parseur de verdict de opencode_vscode/review-gate.sh :
#   (a) rapport « REVIEW_GATE: PASS »              -> rc 0, reçu écrit (verdict PASS) ;
#   (b) constat `**bloquant**` + « REVIEW_GATE: BLOCK » -> rc 1, message BLOCK ;
#   (c) « REVIEW_GATE: BLOCK » sans « bloquant »    -> rc 1, message « BLOCK sans constat bloquant » ;
#   (d) faux opencode qui expire (timeout court)    -> rc 1, message « revue expiree » ;
#   (e) sans REVIEW_GATE_RETRY, une sortie vide puis PASS -> retry, attempts 2, rc 0 ;
#   (f) REVIEW_GATE_RETRY=0, sortie vide             -> une tentative, rc 1 ;
#   (g) BLOCK avec rc=1                              -> une seule tentative, échec ;
#   (h) BLOCK puis rc=124                            -> une seule tentative, aucun rejeu ;
#   (i) PASS avec rc=1                               -> échec fermé, aucun reçu, last.json nul + reported PASS ;
#   (j) timeout (rc 124, sortie vide) avec retry     -> une seule tentative, aucun reçu ;
#   (k) PASS annoncé avec un code non nul            -> échec fermé, last.json nul + reported PASS ;
#   (l) PASS accepté mais reçu non indexable          -> last.json nul + reported PASS ;
#   (n) aucun reçu précédent                          -> deux --file (diff + risks), delta 0 ;
#   (p) reçu de l'arbre de travail aux blobs invalides -> deux --file, pas d'échec ;
#   (o) reçu committé, aucun blob changé              -> deux --file ;
#   (m) reçu committé dans HEAD + fichier changé      -> trois --file (diff + delta + risks), last.json delta > 0 ;
#   (q) mode range, reçu committé avec blobs          -> deux --file, delta 0 ;
#   (r1)-(r15) les six réglages d'ADR-0038 : marqueur DOC_CHECK accepté, agent
#     transmis et écrit dans le reçu, fichier de prompt pris en compte,
#     risques `none`, reçu hors `.review-gate`, NO_STAGE sans indexation, et les
#     refus fermés (marqueur invalide, répertoire absolu ou avec `..`, prompt
#     absent, risques absents, `REVIEW_GATE_RISKS` vide) ; (r12) delta avec
#     `REVIEW_GATE_RISKS=none`, dont la note ne mentionne plus un troisième
#     fichier ; (r14) prompt relatif résolu depuis un sous-répertoire ; (r15)
#     BLOCK `DOC_CHECK` sans message « bloquant » ; (r16) `REVIEW_GATE_PROMPT`
#     vide refusé (non posée = heredocs par défaut) ; (r17) `NO_STAGE=2` refusé
#     (0 ou 1 seulement) ; (r18) agent avec espace refusé par le jeu de
#     caractères ; (r19) `REVIEW_GATE_AGENT` vide refusé (non posée =
#     `reviewer`) ; (r20) `REVIEW_GATE_NO_STAGE` vide refusé (non posée = `0`).
#     Le contrat est le même pour les six : non posée = défaut, posée vide ou
#     invalide = échec fermé.
#
# (o), (m) et (q) passent après (n)-(p) : un reçu committé reste une référence,
# donc le harnais ne peut plus revenir à « aucun reçu précédent » après ce
# commit.
#
# Et des assertions statiques sur `opencode_vscode/review-gate.sh` : phrase de
# périmètre, phrase de suffisance, « Maximum 8 constats », règle de verdict
# « BLOCK si et seulement si un constat est classé bloquant », consignes « Pas de
# style. » et « N'écris aucun raisonnement sur le verdict. », rappel que la liste
# des risques est le dernier fichier joint (et qu'elle n'est plus recopiée dans
# le prompt), le timeout par défaut 1800 (aligné sur le wrapper git-writer),
# REVIEW_GATE_RETRY et `.review-gate/last.json`.
#
# Sans réseau et sans vrai opencode : dépôt git temporaire (branche feat/x, un
# commit, origin/main sur ce commit, un fichier modifié et stagé) et un faux
# `opencode` en tête de PATH qui répond un unique objet JSON par ligne, comme
# `--format json`.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
unset REVIEW_GATE_RETRY
gate="$(pwd)/opencode_vscode/review-gate.sh"
[ -f "$gate" ] || { echo "gate introuvable : $gate" >&2; exit 1; }

# Assertions statiques sur le prompt de la gate : périmètre, suffisance, plafond
# de constats, consignes « Pas de style. » et « N'écris aucun raisonnement sur
# le verdict. », timeout par défaut aligné sur le wrapper (git-writer.sh).
# `grep` lit le fichier (ou une here-string), jamais `printf | grep -q` : sous
# `pipefail` un producteur tué par SIGPIPE transforme une correspondance en
# échec (SC2337).
static_fail() { echo "ECHEC (statique): $*" >&2; exit 1; }
grep -Fq "un constat exige une ligne du diff et un chemin d'exécution concret" "$gate" \
  || static_fail "phrase de périmètre absente du prompt"
grep -Fq "après lecture complète, termine par PASS" "$gate" \
  || static_fail "phrase de suffisance absente du prompt"
grep -Fq 'Maximum 8 constats' "$gate" \
  || static_fail "plafond « Maximum 8 constats » absent"
# La regle de verdict elle-meme : le prompt lie le reviewer (BLOCK ssi un
# constat est classé bloquant), la gate bloquant tout BLOCK par ailleurs.
grep -Fq 'BLOCK si et seulement si un constat est classé bloquant' "$gate" \
  || static_fail "regle de verdict « BLOCK si et seulement si un constat est classé bloquant » absente du prompt"
# Deux consignes de bruit, gardees pour leur cout mesure : « Pas de style. »
# evite les constats de forme, « N'écris aucun raisonnement sur le verdict. »
# empeche le reviewer de redevelopper son raisonnement de verdict.
grep -Fq 'Pas de style.' "$gate" \
  || static_fail "consigne « Pas de style. » absente du prompt"
grep -Fq "N'écris aucun raisonnement sur le verdict." "$gate" \
  || static_fail "consigne « N'écris aucun raisonnement sur le verdict. » absente du prompt"
grep -Fq "celle-ci est toujours le dernier fichier" "$gate" \
  || static_fail "rappel « la liste des risques est le dernier fichier » absent"
# shellcheck disable=SC2016  # motif litteral, sans expansion
if grep -Fq 'risks="$(cat' "$gate"; then
  static_fail "le contenu des risques est encore injecté dans le prompt"
fi
grep -Fq 'REVIEW_GATE_TIMEOUT:-1800' "$gate" \
  || static_fail "timeout par défaut 1800 absent"
# shellcheck disable=SC2016  # motif litteral, sans expansion
grep -Fq 'REVIEW_GATE_RETRY:-1' "$gate" \
  || static_fail "REVIEW_GATE_RETRY (défaut 1) absent"
# Les six réglages (ADR-0038) : même contrat pour tous — non posée = défaut,
# posée vide = échec fermé. Les défauts restent ceux d'avant.
grep -Fq 'REVIEW_GATE_AGENT+x' "$gate" \
  || static_fail "REVIEW_GATE_AGENT: distinction non posée / vide absente"
grep -Fq 'AGENT="reviewer"' "$gate" \
  || static_fail "défaut de REVIEW_GATE_AGENT (reviewer) absent"
grep -Fq 'REVIEW_GATE_VERDICT+x' "$gate" \
  || static_fail "REVIEW_GATE_VERDICT: distinction non posée / vide absente"
grep -Fq 'VERDICT_MARKER="REVIEW_GATE"' "$gate" \
  || static_fail "défaut de REVIEW_GATE_VERDICT (REVIEW_GATE) absent"
grep -Fq 'REVIEW_GATE_RECEIPT_DIR+x' "$gate" \
  || static_fail "REVIEW_GATE_RECEIPT_DIR: distinction non posée / vide absente"
grep -Fq 'RECEIPT_DIR=".review-gate"' "$gate" \
  || static_fail "défaut de REVIEW_GATE_RECEIPT_DIR (.review-gate) absent"
grep -Fq 'REVIEW_GATE_NO_STAGE+x' "$gate" \
  || static_fail "REVIEW_GATE_NO_STAGE: distinction non posée / vide absente"
grep -Fq 'NO_STAGE="0"' "$gate" \
  || static_fail "défaut de REVIEW_GATE_NO_STAGE (0) absent"
# Aucun des quatre ne doit retomber sur son défaut quand la variable est posée
# vide (`${VAR:-defaut}`) : le contrat est `${VAR+x}`.
for v in REVIEW_GATE_AGENT REVIEW_GATE_VERDICT REVIEW_GATE_RECEIPT_DIR REVIEW_GATE_NO_STAGE; do
  if grep -Fq "\${$v:-" "$gate"; then
    static_fail "$v retombe encore sur son défaut quand la variable est posée vide"
  fi
done
grep -Fq 'REVIEW_GATE_RISKS+x' "$gate" \
  || static_fail "REVIEW_GATE_RISKS (défaut fichier livré, none accepté) absent"
grep -Fq 'REVIEW_GATE_PROMPT' "$gate" \
  || static_fail "REVIEW_GATE_PROMPT absent"
grep -Fq 'last.json' "$gate" \
  || static_fail "écriture de last.json absente"
[ -f opencode_vscode/review-gate-risks.txt ] \
  || static_fail "opencode_vscode/review-gate-risks.txt absent"
grep -Fq 'review-gate-risks.txt' "$gate" \
  || static_fail "fichier de risques non référencé par la gate"
echo "OK  (statique) prompt : périmètre, suffisance, 8 constats, règle de verdict, pas de style, pas de raisonnement de verdict, risks en dernier --file, timeout 1800, retry, last.json"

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
# JSON par ligne comme `--format json`. Les modes `flaky` (sortie vide au
# premier appel, rapport au second), `timeout`, `block_rc1`, `block_timeout` et
# `pass_rc1` simulent les pannes et les verdicts suivis d'un code non nul.
bindir="$tmpdir/bin"
mkdir -p "$bindir"
cat > "$bindir/opencode" <<'FAKE'
#!/usr/bin/env bash
if [ -n "${FAKE_LOG:-}" ]; then
  # Les arguments sont journalises sur une seule ligne (les sauts de ligne du
  # prompt deviennent des espaces) : les cas comptent encore un appel par ligne
  # et peuvent inspecter les `--file` transmis.
  printf 'call %s\n' "${*//$'\n'/ }" >> "$FAKE_LOG"
fi
exit_code=0
for last; do :; done
case "${FAKE_MODE:-report}" in
  timeout) sleep 30; exit 0 ;;
  block_rc1) exit_code=1 ;;
  block_timeout) exit_code=124 ;;
  pass_rc1) exit_code=1 ;;
  flaky)
    n="$(cat "${FAKE_COUNTER:-/dev/null}" 2>/dev/null || true)"
    n="${n:-0}"
    n=$((n + 1))
    printf '%s\n' "$n" > "${FAKE_COUNTER:?FAKE_COUNTER requis}"
    [ "$n" -ge 2 ] || exit 0
    ;;
esac
if ! grep -q 'Termine par' <<<"$last"; then
  echo "faux opencode: prompt sans regle de verdict" >&2
  exit 3
fi
jq -cn --arg t "${FAKE_REPORT:-}" \
  '{type:"text", part:{text:$t}, sessionID:"ses_test000000000000000000"}'
exit "$exit_code"
FAKE
chmod +x "$bindir/opencode"
export PATH="$bindir:$PATH"
# Journal des appels disponible dès le premier cas : les assertions de défaut
# lisent le prompt réellement transmis au faux opencode.
export FAKE_LOG="$tmpdir/calls"
: > "$FAKE_LOG"

run_gate() {
  local t="${1:-1200}" r="${2-}"
  set +e
  if [ -n "$r" ]; then
    REVIEW_GATE_TIMEOUT="$t" REVIEW_GATE_RETRY="$r" \
      bash "$gate" precommit origin/main >"$tmpdir/out" 2>"$tmpdir/err"
  else
    REVIEW_GATE_TIMEOUT="$t" \
      bash "$gate" precommit origin/main >"$tmpdir/out" 2>"$tmpdir/err"
  fi
  rc=$?
  set -e
}

reset_receipt() {
  rm -rf "$repo/.review-gate" "$repo/.docreceipts" "$repo/.git/doccheck"
  git rm -r -q --cached --ignore-unmatch .review-gate .docreceipts >/dev/null 2>&1 || true
}

# Mode `range` : le diff relu est origin/main...HEAD, pas l'index.
run_gate_range() {
  local t="${1:-1200}"
  set +e
  REVIEW_GATE_TIMEOUT="$t" \
    bash "$gate" range origin/main >"$tmpdir/out" 2>"$tmpdir/err"
  rc=$?
  set -e
}

# Appel avec des réglages supplémentaires passés par `env` (ADR-0038) :
# `run_gate_env REVIEW_GATE_VERDICT=DOC_CHECK ...`. Le timeout est fixé bas : le
# faux opencode répond immédiatement.
run_gate_env() {
  set +e
  env "$@" REVIEW_GATE_TIMEOUT=10 \
    bash "$gate" precommit origin/main >"$tmpdir/out" 2>"$tmpdir/err"
  rc=$?
  set -e
}

fail() { echo "ECHEC: $*" >&2; echo "--- stdout ---" >&2; cat "$tmpdir/out" >&2; echo "--- stderr ---" >&2; cat "$tmpdir/err" >&2; exit 1; }

# (a) PASS -> rc 0, reçu écrit avec verdict PASS.
reset_receipt
export FAKE_REPORT=$'Aucun défaut réel.\n\nREVIEW_GATE: PASS'
unset FAKE_MODE 2>/dev/null || true
run_gate
[ "$rc" -eq 0 ] || fail "(a) rc=$rc attendu 0"
[ -d "$repo/.review-gate" ] || fail "(a) reçu absent"
receipts="$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' | wc -l)"
[ "$receipts" -eq 1 ] || fail "(a) $receipts reçu(s) attendu 1"
receipt_file="$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' -print -quit)"
jq -e '.verdict == "PASS" and (.session | startswith("ses_"))' "$receipt_file" >/dev/null \
  || fail "(a) reçu sans verdict PASS ou sans session"
# Défauts d'ADR-0038 : agent `reviewer` dans le reçu, reçu dans `.review-gate`,
# marqueur `REVIEW_GATE` dans le prompt.
jq -e '.agent == "reviewer"' "$receipt_file" >/dev/null \
  || fail "(a) reçu sans agent reviewer (défaut)"
case "$receipt_file" in
  */.review-gate/*) ;;
  *) fail "(a) reçu hors de .review-gate (défaut)" ;;
esac
# shellcheck disable=SC2016  # motif litteral avec accents graves
grep -Fq 'Termine par `REVIEW_GATE: PASS`' "$FAKE_LOG" \
  || fail "(a) marqueur REVIEW_GATE absent du prompt par défaut"
jq -e '.verdict == "PASS" and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(a) last.json sans PASS ou sans attempts 1"
echo "OK  (a) PASS -> rc 0, reçu écrit"

# (b) BLOCK avec un constat bloquant -> rc 1, message BLOCK seul.
reset_receipt
export FAKE_REPORT=$'file.sh:10 : permission trop large, **bloquant**.\n\nREVIEW_GATE: BLOCK'
run_gate
[ "$rc" -eq 1 ] || fail "(b) rc=$rc attendu 1"
grep -q 'review-gate: BLOCK (' "$tmpdir/err" || fail "(b) message BLOCK absent"
if grep -q 'sans constat bloquant' "$tmpdir/err"; then fail "(b) message d'incoherence a tort"; fi
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(b) reçu écrit malgré un BLOCK"
jq -e '.verdict == "BLOCK" and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(b) last.json ne porte pas BLOCK/attempts 1"
echo "OK  (b) BLOCK avec constat bloquant -> rc 1, message BLOCK"

# (c) BLOCK sans aucun « bloquant » -> rc 1 + message d'incoherence.
reset_receipt
export FAKE_REPORT=$'file.sh:10 : remarque mineure.\n\nREVIEW_GATE: BLOCK'
run_gate
[ "$rc" -eq 1 ] || fail "(c) rc=$rc attendu 1"
grep -q 'BLOCK sans constat bloquant (regle de verdict non respectee) — commit bloque' "$tmpdir/err" \
  || fail "(c) message d'incoherence absent"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(c) reçu écrit malgré un BLOCK"
echo "OK  (c) BLOCK sans constat bloquant -> rc 1, incoherence signalee"

# (d) timeout court : le faux opencode dort, `timeout` rend 124. Sans retry
# (REVIEW_GATE_RETRY=0), une seule tentative.
reset_receipt
export FAKE_MODE=timeout
run_gate 1 0
[ "$rc" -eq 1 ] || fail "(d) rc=$rc attendu 1"
grep -q 'review-gate: revue expiree (timeout 1s) — commit bloque' "$tmpdir/err" \
  || fail "(d) message « revue expiree » absent"
jq -e '.verdict == null and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(d) last.json ne porte pas une seule tentative"
echo "OK  (d) timeout -> rc 1, message revue expiree"

# (e) Sans REVIEW_GATE_RETRY : sortie vide (rc 0, JSON invalide) au premier
# appel, PASS au second -> retry, reçu écrit, attempts 2.
reset_receipt
export FAKE_MODE=flaky
export FAKE_COUNTER="$tmpdir/flaky-counter"
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
rm -f "$FAKE_COUNTER"
run_gate 10
[ "$rc" -eq 0 ] || fail "(e) rc=$rc attendu 0 après retry"
receipts="$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' | wc -l)"
[ "$receipts" -eq 1 ] || fail "(e) $receipts reçu(s) attendu 1"
jq -e '.verdict == "PASS" and .attempts == 2' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(e) last.json sans attempts 2"
echo "OK  (e) retry par défaut -> attempts 2, reçu PASS"

# (f) REVIEW_GATE_RETRY=0 : une seule tentative, sortie vide -> échec ferme.
reset_receipt
export FAKE_MODE=flaky
export FAKE_COUNTER="$tmpdir/flaky-counter-zero"
rm -f "$FAKE_COUNTER"
run_gate 10 0
[ "$rc" -eq 1 ] || fail "(f) rc=$rc attendu 1 sans retry"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(f) reçu écrit sans verdict"
jq -e '.verdict == null and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(f) last.json ne porte pas attempts 1 / verdict null"
echo "OK  (f) REVIEW_GATE_RETRY=0 -> une tentative, échec ferme"

# (g) Un BLOCK est un verdict : il ne doit pas être rejoué, même avec rc=1.
reset_receipt
unset FAKE_COUNTER
export FAKE_MODE=block_rc1
export FAKE_REPORT=$'file.sh:10 : **bloquant**.\n\nREVIEW_GATE: BLOCK'
export FAKE_LOG="$tmpdir/calls"
: > "$FAKE_LOG"
run_gate 10
[ "$rc" -eq 1 ] || fail "(g) rc=$rc attendu 1"
calls="$(wc -l < "$FAKE_LOG")"
[ "$calls" -eq 1 ] || fail "(g) $calls appel(s) au reviewer, un BLOCK ne se rejoue pas"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(g) reçu écrit malgré un BLOCK avec rc=1"
grep -q 'review-gate: BLOCK (' "$tmpdir/err" || fail "(g) message BLOCK absent"
jq -e '.verdict == "BLOCK" and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(g) last.json ne porte pas BLOCK/attempts 1"
echo "OK  (g) BLOCK avec rc=1 non rejoué -> une seule tentative"

# (h) BLOCK puis sortie 124 (timeout après impression) : un verdict présent
# arrête la boucle, le BLOCK bloque sans rejeu et sans reçu.
reset_receipt
export FAKE_MODE=block_timeout
export FAKE_REPORT=$'file.sh:10 : **bloquant**.\n\nREVIEW_GATE: BLOCK'
: > "$FAKE_LOG"
run_gate 10
[ "$rc" -eq 1 ] || fail "(h) rc=$rc attendu 1"
calls="$(wc -l < "$FAKE_LOG")"
[ "$calls" -eq 1 ] || fail "(h) $calls appel(s) au reviewer, un BLOCK ne se rejoue pas"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(h) reçu écrit malgré un BLOCK puis 124"
grep -q 'review-gate: BLOCK (' "$tmpdir/err" || fail "(h) message BLOCK absent"
if grep -q 'revue expiree' "$tmpdir/err"; then fail "(h) timeout a masqué le BLOCK"; fi
jq -e '.verdict == "BLOCK" and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(h) last.json ne porte pas BLOCK/attempts 1"
echo "OK  (h) BLOCK puis 124 -> une seule tentative, blocage"

# (i) PASS avec rc != 0 : le PASS n'est pas accepté, échec fermé, aucun reçu.
reset_receipt
export FAKE_MODE=pass_rc1
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
: > "$FAKE_LOG"
run_gate 10
[ "$rc" -eq 1 ] || fail "(i) rc=$rc attendu 1"
calls="$(wc -l < "$FAKE_LOG")"
[ "$calls" -eq 1 ] || fail "(i) $calls appel(s), un PASS avec rc=1 ne se rejoue pas"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(i) reçu écrit pour un PASS avec rc=1"
grep -q 'revue indisponible' "$tmpdir/err" || fail "(i) message « revue indisponible » absent"
jq -e '.verdict == null and .reported == "PASS" and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(i) last.json ne reflète pas le PASS refusé (verdict nul, reported PASS)"
echo "OK  (i) PASS avec rc=1 -> échec fermé, aucun reçu"

# (j) Timeout avec REVIEW_GATE_RETRY=1 : un rc 124 n'est pas une absence de
# verdict, il n'est pas rejoué. Une seule tentative, plafond 1800 s et non
# 2 x 1800 s, last.json nul/nul.
reset_receipt
export FAKE_MODE=timeout
unset FAKE_REPORT
: > "$FAKE_LOG"
run_gate 1 1
[ "$rc" -eq 1 ] || fail "(j) rc=$rc attendu 1"
calls="$(wc -l < "$FAKE_LOG")"
[ "$calls" -eq 1 ] || fail "(j) $calls appel(s), un timeout ne se rejoue pas"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(j) reçu écrit après un timeout"
grep -q 'revue expiree (timeout 1s) — commit bloque (tentatives 1)' "$tmpdir/err" \
  || fail "(j) message « revue expiree » absent ou tentatives != 1"
jq -e '.verdict == null and .reported == null and .attempts == 1' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(j) last.json ne porte pas verdict nul / reported nul / attempts 1"
echo "OK  (j) timeout non rejoué -> une seule tentative, last.json nul"

# (k) PASS annoncé mais code de sortie non nul : le verdict est refusé, aucun
# reçu, et last.json garde la trace du verdict rapporté (reported PASS).
reset_receipt
export FAKE_MODE=pass_rc1
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
: > "$FAKE_LOG"
run_gate 10
[ "$rc" -eq 1 ] || fail "(k) rc=$rc attendu 1"
calls="$(wc -l < "$FAKE_LOG")"
[ "$calls" -eq 1 ] || fail "(k) $calls appel(s) attendu 1"
[ -z "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' 2>/dev/null)" ] \
  || fail "(k) reçu écrit malgré un PASS refusé"
jq -e '.verdict == null and .reported == "PASS"' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(k) last.json ne porte pas verdict nul / reported PASS"
echo "OK  (k) PASS refusé -> last.json verdict nul, reported PASS"

# (l) PASS accepté, reçu écrit et validé, mais `git add` du reçu échoue (index
# verrouillé) : la gate sort en erreur, et last.json ne doit pas annoncer PASS.
# Il garde la trace du verdict rapporté (reported PASS).
reset_receipt
export FAKE_MODE=report
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
: > "$FAKE_LOG"
: > "$repo/.git/index.lock"
run_gate 10
rm -f "$repo/.git/index.lock"
[ "$rc" -eq 1 ] || fail "(l) rc=$rc attendu 1"
grep -q 'indexation du recu impossible' "$tmpdir/err" || fail "(l) message d'indexation absent"
staged="$(git diff --cached --name-only)"
if grep -q '^\.review-gate/' <<<"$staged"; then
  fail "(l) reçu indexé malgré l'échec de git add"
fi
jq -e '.verdict == null and .reported == "PASS"' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(l) last.json porte PASS alors que le reçu n'a pas été indexé"
echo "OK  (l) reçu non indexé -> last.json verdict nul, reported PASS"

# Nombre de `--file` transmis lors du dernier appel (une seule ligne de log par
# appel : voir le stub).
file_args() { grep -o -- '--file' "$FAKE_LOG" 2>/dev/null | wc -l || true; }
# Dernier chemin `--file` de l'appel : la liste des risques doit clore la série
# (diff complet, delta s'il existe, risks).
last_file() { awk '{for (i = 1; i < NF; i++) if ($i == "--file") p = $(i + 1)} END {print p}' "$FAKE_LOG"; }
# Une ligne du fichier de risques, reprise ici en dur : le stub journalise le
# prompt, on asserte que son contenu n'y est plus recopié.
RISKS_LINE='filtres, pas un sandbox'

# --- réglages d'ADR-0038 ---------------------------------------------------
# Les six variables. Les défauts sont déjà couverts par (a) (agent `reviewer`,
# reçu `.review-gate`, marqueur `REVIEW_GATE`) ; les cas ci-dessous exercent
# chaque réglage et les refus fermés.

# (r1) REVIEW_GATE_VERDICT=DOC_CHECK : le marqueur est accepté, lu et écrit dans
# le prompt ; le verdict est reconnu.
reset_receipt
export FAKE_MODE=report
export FAKE_REPORT=$'Aucun défaut.\n\nDOC_CHECK: PASS'
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_VERDICT=DOC_CHECK
[ "$rc" -eq 0 ] || fail "(r1) rc=$rc attendu 0 avec le marqueur DOC_CHECK"
# shellcheck disable=SC2016  # motif litteral avec accents graves
grep -Fq 'Termine par `DOC_CHECK: PASS`' "$FAKE_LOG" \
  || fail "(r1) marqueur DOC_CHECK absent du prompt"
jq -e '.verdict == "PASS"' "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' -print -quit)" >/dev/null \
  || fail "(r1) reçu sans verdict PASS"
echo "OK  (r1) marqueur DOC_CHECK accepté"

# (r2) REVIEW_GATE_AGENT : passé à opencode et écrit dans le reçu.
reset_receipt
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_AGENT=docs-checker
[ "$rc" -eq 0 ] || fail "(r2) rc=$rc attendu 0 avec un agent paramétré"
grep -Fq -- '--agent docs-checker' "$FAKE_LOG" \
  || fail "(r2) --agent docs-checker absent de l'appel opencode"
jq -e '.agent == "docs-checker"' "$(find "$repo/.review-gate" -name '*.json' ! -name 'last.json' -print -quit)" >/dev/null \
  || fail "(r2) reçu sans agent docs-checker"
echo "OK  (r2) agent paramétré transmis et écrit dans le reçu"

# (r3) REVIEW_GATE_PROMPT : le fichier remplace le corps, la queue de verdict
# reste générée par la gate.
reset_receipt
prompt_file="$tmpdir/prompt-sentinel.txt"
printf 'CORPS-SENTINELLE-ADR-0038\n' > "$prompt_file"
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_PROMPT="$prompt_file"
[ "$rc" -eq 0 ] || fail "(r3) rc=$rc attendu 0 avec un fichier de prompt"
grep -Fq 'CORPS-SENTINELLE-ADR-0038' "$FAKE_LOG" \
  || fail "(r3) le corps du fichier de prompt n'est pas transmis"
# shellcheck disable=SC2016  # motif litteral avec accents graves
grep -Fq 'Termine par `REVIEW_GATE: PASS`' "$FAKE_LOG" \
  || fail "(r3) la queue de verdict n'est pas ajoutée au fichier de prompt"
if grep -Fq 'Relis le diff joint' "$FAKE_LOG"; then
  fail "(r3) le prompt par défaut est encore présent en plus du fichier"
fi
echo "OK  (r3) REVIEW_GATE_PROMPT remplace le corps, verdict ajouté"

# (r4) REVIEW_GATE_RISKS=none : aucun fichier de risques joint, même si le
# fichier livré existe.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RISKS=none
[ "$rc" -eq 0 ] || fail "(r4) rc=$rc attendu 0 avec REVIEW_GATE_RISKS=none"
[ "$(file_args)" -eq 1 ] || fail "(r4) $(file_args) argument(s) --file, un seul attendu (diff)"
echo "OK  (r4) REVIEW_GATE_RISKS=none -> un seul --file"

# (r5) Reçu hors .review-gate : le chemin dérivé suit le réglage et le reçu y
# est écrit (et indexé, faute de NO_STAGE).
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RECEIPT_DIR=.docreceipts
[ "$rc" -eq 0 ] || fail "(r5) rc=$rc attendu 0 avec un répertoire de reçu paramétré"
[ -n "$(find "$repo/.docreceipts" -name '*.json' ! -name 'last.json' -print -quit 2>/dev/null)" ] \
  || fail "(r5) reçu absent de .docreceipts"
case "$(git diff --cached --name-only)" in
  *".docreceipts/"*) ;;
  *) fail "(r5) reçu de .docreceipts non indexé" ;;
esac
echo "OK  (r5) reçu écrit et indexé dans le répertoire paramétré"

# (r6) REVIEW_GATE_NO_STAGE=1 : reçu sous .git/doccheck, jamais indexé.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RECEIPT_DIR=.git/doccheck REVIEW_GATE_NO_STAGE=1
[ "$rc" -eq 0 ] || fail "(r6) rc=$rc attendu 0 avec NO_STAGE=1"
[ -n "$(find "$repo/.git/doccheck" -name '*.json' ! -name 'last.json' -print -quit 2>/dev/null)" ] \
  || fail "(r6) reçu absent de .git/doccheck"
case "$(git diff --cached --name-only)" in
  *.git/doccheck*|*.doccheck*) fail "(r6) NO_STAGE=1 a indexé le reçu" ;;
esac
echo "OK  (r6) REVIEW_GATE_NO_STAGE=1 -> reçu écrit, rien indexé"

# (r7) Marqueur invalide : échec fermé avant tout appel au modèle.
reset_receipt
: > "$FAKE_LOG"
run_gate_env "REVIEW_GATE_VERDICT=bad marker"
[ "$rc" -eq 1 ] || fail "(r7) rc=$rc attendu 1 pour un marqueur invalide"
grep -q 'marqueur de verdict invalide' "$tmpdir/err" \
  || fail "(r7) message de marqueur invalide absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r7) opencode appelé malgré un marqueur invalide"
echo "OK  (r7) marqueur invalide -> échec fermé, aucun appel"

# (r8) Répertoire de reçu absolu : refusé.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RECEIPT_DIR=/tmp/receipts
[ "$rc" -eq 1 ] || fail "(r8) rc=$rc attendu 1 pour un répertoire absolu"
grep -q 'chemin relatif attendu' "$tmpdir/err" || fail "(r8) message de chemin relatif absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r8) opencode appelé malgré un répertoire absolu"
echo "OK  (r8) répertoire absolu -> échec fermé"

# (r9) Répertoire de reçu avec `..` : refusé.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RECEIPT_DIR='x/../y'
[ "$rc" -eq 1 ] || fail "(r9) rc=$rc attendu 1 pour un chemin avec .."
grep -q "'..' interdit" "$tmpdir/err" || fail "(r9) message « .. interdit » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r9) opencode appelé malgré un chemin avec .."
echo "OK  (r9) chemin avec .. -> échec fermé"

# (r10) Fichier de prompt absent : échec fermé.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_PROMPT="$tmpdir/prompt-absent.txt"
[ "$rc" -eq 1 ] || fail "(r10) rc=$rc attendu 1 pour un prompt absent"
grep -q 'fichier de prompt absent' "$tmpdir/err" || fail "(r10) message de prompt absent manquant"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r10) opencode appelé malgré un prompt absent"
echo "OK  (r10) fichier de prompt absent -> échec fermé"

# (r11) Liste de risques non `none` mais absente : échec fermé.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RISKS="$tmpdir/risks-absent.txt"
[ "$rc" -eq 1 ] || fail "(r11) rc=$rc attendu 1 pour des risques absents"
grep -q 'fichier de risques absent ou illisible' "$tmpdir/err" \
  || fail "(r11) message de risques absent manquant"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r11) opencode appelé malgré des risques absents"
echo "OK  (r11) risques absents -> échec fermé"

# (r13) REVIEW_GATE_RISKS="" : valeur posée mais vide, refusée explicitement —
# seul `none` désactive la liste de risques.
reset_receipt
: > "$FAKE_LOG"
run_gate_env 'REVIEW_GATE_RISKS='
[ "$rc" -eq 1 ] || fail "(r13) rc=$rc attendu 1 pour REVIEW_GATE_RISKS vide"
grep -q 'REVIEW_GATE_RISKS vide' "$tmpdir/err" \
  || fail "(r13) message « REVIEW_GATE_RISKS vide » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r13) opencode appelé malgré des risques vides"
echo "OK  (r13) REVIEW_GATE_RISKS vide -> échec fermé"

# (r14) Chemin RELATIF du prompt, gate lancée depuis un sous-répertoire : le
# chemin doit être résolu avant le `cd` dans le dépôt, sinon il désigne un autre
# fichier (ou rien).
reset_receipt
mkdir -p "$repo/sub"
printf 'CORPS-RELATIF-ADR-0038\n' > "$tmpdir/relative-prompt.txt"
export FAKE_MODE=report
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
: > "$FAKE_LOG"
set +e
( cd "$repo/sub" && REVIEW_GATE_TIMEOUT=10 REVIEW_GATE_PROMPT=../../relative-prompt.txt \
    bash "$gate" precommit origin/main >"$tmpdir/out" 2>"$tmpdir/err" )
rc=$?
set -e
[ "$rc" -eq 0 ] || fail "(r14) rc=$rc attendu 0 avec un prompt relatif depuis un sous-répertoire"
grep -Fq 'CORPS-RELATIF-ADR-0038' "$FAKE_LOG" \
  || fail "(r14) le prompt relatif n'a pas été résolu depuis le répertoire d'invocation"
echo "OK  (r14) prompt relatif résolu avant le cd"

# (r15) BLOCK avec un autre marqueur : le message « bloquant » du `reviewer`
# n'a pas de sens pour `docs-checker`, qui emploie AUCUNE PREUVE.
reset_receipt
export FAKE_MODE=block_rc1
export FAKE_REPORT=$'README.md:3 : affirmation sans preuve, AUCUNE PREUVE.\n\nDOC_CHECK: BLOCK'
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_VERDICT=DOC_CHECK
[ "$rc" -eq 1 ] || fail "(r15) rc=$rc attendu 1 sur un BLOCK DOC_CHECK"
grep -q 'review-gate: BLOCK (' "$tmpdir/err" || fail "(r15) message BLOCK absent"
if grep -q 'sans constat bloquant' "$tmpdir/err"; then
  fail "(r15) message « bloquant » émis pour un marqueur qui ne l'emploie pas"
fi
echo "OK  (r15) BLOCK DOC_CHECK sans « bloquant » -> pas de message de règle"

# (r16) REVIEW_GATE_PROMPT="" : valeur posée mais vide, refusée — variable non
# posée seulement garde les heredocs par défaut.
reset_receipt
: > "$FAKE_LOG"
run_gate_env 'REVIEW_GATE_PROMPT='
[ "$rc" -eq 1 ] || fail "(r16) rc=$rc attendu 1 pour REVIEW_GATE_PROMPT vide"
grep -q 'REVIEW_GATE_PROMPT vide' "$tmpdir/err" \
  || fail "(r16) message « REVIEW_GATE_PROMPT vide » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r16) opencode appelé malgré un prompt vide"
echo "OK  (r16) REVIEW_GATE_PROMPT vide -> échec fermé"

# (r17) REVIEW_GATE_NO_STAGE=2 : seule la valeur `0` ou `1` est acceptée. Toute
# autre valeur est un échec fermé, pas un retour silencieux à `0`.
reset_receipt
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_NO_STAGE=2
[ "$rc" -eq 1 ] || fail "(r17) rc=$rc attendu 1 pour REVIEW_GATE_NO_STAGE=2"
grep -q 'REVIEW_GATE_NO_STAGE invalide' "$tmpdir/err" \
  || fail "(r17) message « REVIEW_GATE_NO_STAGE invalide » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r17) opencode appelé malgré un NO_STAGE invalide"
echo "OK  (r17) REVIEW_GATE_NO_STAGE=2 -> échec fermé"

# (r18) REVIEW_GATE_AGENT='docs checker' : l'espace sort du jeu de caractères
# accepté pour `--agent` ; échec fermé avant tout appel au modèle.
reset_receipt
: > "$FAKE_LOG"
run_gate_env 'REVIEW_GATE_AGENT=docs checker'
[ "$rc" -eq 1 ] || fail "(r18) rc=$rc attendu 1 pour un agent avec espace"
grep -q 'agent invalide' "$tmpdir/err" \
  || fail "(r18) message « agent invalide » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r18) opencode appelé malgré un agent invalide"
echo "OK  (r18) agent avec espace -> échec fermé"

# (r19) REVIEW_GATE_AGENT="" : valeur posée mais vide, refusée avec un message
# dédié — variable non posée seulement garde l'agent `reviewer`.
reset_receipt
: > "$FAKE_LOG"
run_gate_env 'REVIEW_GATE_AGENT='
[ "$rc" -eq 1 ] || fail "(r19) rc=$rc attendu 1 pour REVIEW_GATE_AGENT vide"
grep -q 'REVIEW_GATE_AGENT vide' "$tmpdir/err" \
  || fail "(r19) message « REVIEW_GATE_AGENT vide » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r19) opencode appelé malgré un agent vide"
echo "OK  (r19) REVIEW_GATE_AGENT vide -> échec fermé"

# (r20) REVIEW_GATE_NO_STAGE="" : même contrat que les autres réglages — la
# chaîne vide n'est pas `0`, elle est refusée avant tout appel au modèle.
reset_receipt
: > "$FAKE_LOG"
run_gate_env 'REVIEW_GATE_NO_STAGE='
[ "$rc" -eq 1 ] || fail "(r20) rc=$rc attendu 1 pour REVIEW_GATE_NO_STAGE vide"
grep -q 'REVIEW_GATE_NO_STAGE vide' "$tmpdir/err" \
  || fail "(r20) message « REVIEW_GATE_NO_STAGE vide » absent"
[ "$(wc -l < "$FAKE_LOG")" -eq 0 ] || fail "(r20) opencode appelé malgré un NO_STAGE vide"
echo "OK  (r20) REVIEW_GATE_NO_STAGE vide -> échec fermé"

# Restaure le rapport attendu par (n).
reset_receipt
export FAKE_MODE=report
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'

# (n) Aucun reçu précédent : deux --file (diff + risks), risks en dernier, et le
# prompt ne contient plus le texte des risques. delta 0.
reset_receipt
: > "$FAKE_LOG"
run_gate 10
[ "$rc" -eq 0 ] || fail "(n) rc=$rc attendu 0"
[ "$(file_args)" -eq 2 ] || fail "(n) $(file_args) argument(s) --file, deux attendus (diff + risks)"
case "$(last_file)" in
  */review-gate-risks.txt) ;;
  *) fail "(n) dernier --file $(last_file), la liste des risques doit être le dernier fichier" ;;
esac
if grep -Fq "$RISKS_LINE" "$FAKE_LOG"; then
  fail "(n) le prompt contient encore le texte du fichier de risques"
fi
jq -e '.delta == 0' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(n) last.json ne porte pas delta 0"
echo "OK  (n) sans reçu précédent -> deux --file (risks en dernier), delta 0"

# (p) Un reçu de l'arbre de travail aux blobs invalides (JSON cassé) : ignoré
# (il n'est pas dans HEAD), pas d'échec, deux --file.
reset_receipt
: > "$FAKE_LOG"
mkdir -p "$repo/.review-gate"
printf '{"verdict":"PASS","blobs":{casse\n' \
  > "$repo/.review-gate/3333333333333333333333333333333333333333.json"
run_gate 10
[ "$rc" -eq 0 ] || fail "(p) rc=$rc attendu 0 malgré un reçu précédent illisible"
[ "$(file_args)" -eq 2 ] || fail "(p) $(file_args) argument(s) --file, deux attendus (diff + risks)"
echo "OK  (p) reçu précédent invalide -> deux --file, pas d'échec"

# (o) Reçu committé dans HEAD avec la même carte de blobs : aucun chemin changé,
# deux --file, delta 0.
reset_receipt
: > "$FAKE_LOG"
mkdir -p "$repo/.review-gate"
blob="$(git rev-parse --verify :file.txt)"
printf '{"verdict":"PASS","hash":"%s","session":"ses_old000000000000000000","created_at":"2026-12-06T02:00:00Z","blobs":{"file.txt":"%s"}}\n' \
  2222222222222222222222222222222222222222 "$blob" \
  > "$repo/.review-gate/2222222222222222222222222222222222222222.json"
git add .review-gate/2222222222222222222222222222222222222222.json
git commit -q -m "receipt" -- .review-gate/2222222222222222222222222222222222222222.json
run_gate 10
[ "$rc" -eq 0 ] || fail "(o) rc=$rc attendu 0"
[ "$(file_args)" -eq 2 ] || fail "(o) $(file_args) argument(s) --file, deux attendus (diff + risks)"
jq -e '.delta == 0' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(o) last.json ne porte pas delta 0"
echo "OK  (o) reçu committé sans blob changé -> deux --file"

# (m) Deuxième reçu committé dans HEAD, plus récent (`created_at` 03:00) et
# portant un blob différent pour file.txt : le plus récent l'emporte, le
# reviewer reçoit le diff complet, le delta ET la liste des risques (toujours en
# dernier), et last.json porte delta > 0. Le harnais crée un dépôt jetable : le
# `git add` du reçu y est légitime.
reset_receipt
export FAKE_MODE=report
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
export FAKE_LOG="$tmpdir/calls"
: > "$FAKE_LOG"
mkdir -p "$repo/.review-gate"
cat > "$repo/.review-gate/1111111111111111111111111111111111111111.json" <<'JSON'
{"verdict":"PASS","hash":"1111111111111111111111111111111111111111","session":"ses_old000000000000000000","created_at":"2026-12-06T03:00:00Z","blobs":{"file.txt":"0000000000000000000000000000000000000000"}}
JSON
git add .review-gate/1111111111111111111111111111111111111111.json
git commit -q -m "receipt" -- .review-gate/1111111111111111111111111111111111111111.json
run_gate 10
[ "$rc" -eq 0 ] || fail "(m) rc=$rc attendu 0"
[ "$(file_args)" -eq 3 ] || fail "(m) $(file_args) argument(s) --file, trois attendus (diff + delta + risks)"
case "$(last_file)" in
  */review-gate-risks.txt) ;;
  *) fail "(m) dernier --file $(last_file), la liste des risques doit être le dernier fichier" ;;
esac
delta="$(jq -r '.delta // 0' "$repo/.review-gate/last.json")"
[ "$delta" -gt 0 ] || fail "(m) last.json delta=$delta, > 0 attendu"
echo "OK  (m) reçu committé + fichier changé -> trois --file (risks en dernier), delta $delta"

# (r12) Delta avec REVIEW_GATE_RISKS=none : aucun fichier de risques n'est joint,
# donc la note de delta ne doit plus parler d'un « troisième » fichier. Le reçu
# committé en (m) sert de référence ; file.txt reste modifié et stagé.
reset_receipt
export FAKE_MODE=report
export FAKE_REPORT=$'Aucun défaut.\n\nREVIEW_GATE: PASS'
: > "$FAKE_LOG"
run_gate_env REVIEW_GATE_RISKS=none
[ "$rc" -eq 0 ] || fail "(r12) rc=$rc attendu 0"
[ "$(file_args)" -eq 2 ] || fail "(r12) $(file_args) argument(s) --file, deux attendus (diff + delta)"
grep -Fq "aucun fichier de risques n'est joint" "$FAKE_LOG" \
  || fail "(r12) note de delta sans la mention d'absence de risques"
if grep -Fq 'le troisième' "$FAKE_LOG"; then
  fail "(r12) note de delta annonce encore un troisième fichier"
fi
echo "OK  (r12) delta sans risques -> note conditionnelle, deux --file"

# (q) Mode `range` : le delta ne s'active pas, même avec un reçu committé dans
# HEAD portant une carte de blobs et un chemin modifié. Le diff relu est
# origin/main...HEAD, alors que `git diff --cached` comparerait l'index à HEAD :
# le second fichier porterait du contenu non committé, étranger au range. Deux
# --file (diff + risks), delta 0.
reset_receipt
: > "$FAKE_LOG"
printf 'base\nchange\nrange\n' > file.txt
git add file.txt
git commit -q -m "range change"
mkdir -p "$repo/.review-gate"
printf '{"verdict":"PASS","hash":"%s","session":"ses_old000000000000000000","created_at":"2026-12-06T01:00:00Z","blobs":{"file.txt":"0000000000000000000000000000000000000000"}}\n' \
  4444444444444444444444444444444444444444 \
  > "$repo/.review-gate/4444444444444444444444444444444444444444.json"
git add .review-gate/4444444444444444444444444444444444444444.json
git commit -q -m "receipt" -- .review-gate/4444444444444444444444444444444444444444.json
run_gate_range 10
[ "$rc" -eq 0 ] || fail "(q) rc=$rc attendu 0 en mode range"
[ "$(file_args)" -eq 2 ] || fail "(q) $(file_args) argument(s) --file, deux attendus en mode range (diff + risks)"
jq -e '.delta == 0' "$repo/.review-gate/last.json" >/dev/null \
  || fail "(q) last.json ne porte pas delta 0 en mode range"
echo "OK  (q) mode range -> deux --file, delta 0"

echo "review-gate verdict: tous les cas passent"
