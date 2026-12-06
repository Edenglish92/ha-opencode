#!/usr/bin/env bash
# Review gate: relit un diff avec l'agent `reviewer` et bloque si le verdict est
# BLOCK (ou si la revue est indisponible). Un reçu lié au hash du diff est écrit
# dans .review-gate/ et committé ; le job CI `Review gate` vérifie le diff de la
# PR (merge-base -> head), pas chaque commit.
#
# Usage :
#   bash scripts/review-gate.sh precommit          # diff branche vs merge-base (hook)
#   bash scripts/review-gate.sh range origin/main  # diff commite vs base (manuel)
#
# Le hash exclut .review-gate/ pour que le reçu puisse être ajouté au commit.
#
# Portee du hash : le hook hache le diff de l'INDEX, la CI hache l'arbre du
# COMMIT ; les deux coincident pour un commit complet. Un commit partiel
# (`git commit -- <chemins>`) fait hacher a la CI un sous-ensemble : le recu ne
# correspond plus. Preferer un commit complet, ou lancer
# `bash scripts/review-gate.sh range <base>` apres le commit, puis amender avec
# le recu.
set -uo pipefail
umask 077

# Le wrapper git-writer execute /etc/review-gate.sh : le fichier de risques est
# livre a cote du script (COPY dans l'image), pas dans le depot. Le chemin est
# resolu AVANT tout `cd` : un lancement par chemin relatif depuis un autre
# repertoire ne doit pas faire pointer RISKS a cote du depot.
GATE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)" || {
  echo "review-gate: repertoire de la gate introuvable — commit bloque" >&2
  exit 1
}
RISKS="$GATE_DIR/review-gate-risks.txt"
if [ ! -r "$RISKS" ]; then
  echo "review-gate: fichier de risques absent ou illisible ($RISKS) — commit bloque" >&2
  exit 1
fi

REPO="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "review-gate: hors d'un depot git" >&2
  exit 1
}
cd "$REPO" || exit 1

MODE="${1:-precommit}"
BASE="${2:-${REVIEW_GATE_BASE:-origin/main}}"
case "$BASE" in
  origin/*)
    if ! git fetch --quiet --no-tags origin "${BASE#origin/}"; then
      if git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null; then
        echo "review-gate: fetch impossible, base locale $BASE utilisee (diff peut etre perime)" >&2
      else
        echo "review-gate: base $BASE absente — fetch impossible et aucune reference locale : commit bloque" >&2
        exit 1
      fi
    fi
    ;;
esac
case "$MODE" in
  precommit)
    mb="$(git merge-base HEAD "$BASE" 2>/dev/null)" || {
      echo "review-gate: merge-base introuvable avec $BASE — commit bloque" >&2
      exit 1
    }
    DIFF=(--cached "$mb") ; LABEL="precommit vs $BASE"
    ;;
  range)
    DIFF=("$BASE"...HEAD) ; LABEL="$BASE...HEAD"
    ;;
  *) echo "usage: $0 [precommit|range] [base]" >&2; exit 2 ;;
esac

command -v jq >/dev/null || { echo "review-gate: jq introuvable" >&2; exit 1; }
command -v opencode >/dev/null || { echo "review-gate: opencode introuvable — commit bloque" >&2; exit 1; }
command -v timeout >/dev/null || { echo "review-gate: timeout introuvable — commit bloque" >&2; exit 1; }
if command -v sha256sum >/dev/null 2>&1; then
  hash_of() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  hash_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  echo "review-gate: ni sha256sum ni shasum — commit bloque" >&2
  exit 1
fi

tmp="$(mktemp /tmp/review-gate.XXXXXX)" || exit 1
err="$(mktemp /tmp/review-gate-err.XXXXXX)" || exit 1
GIT_DIFF=(--no-color --no-ext-diff --no-textconv --no-renames --full-index --unified=3 --src-prefix=a/ --dst-prefix=b/ --diff-algorithm=myers)
git diff "${GIT_DIFF[@]}" "${DIFF[@]}" -- . ':(exclude).review-gate' >"$tmp" 2>"$err"
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "review-gate: git diff a echoue (code $rc) — commit bloque" >&2
  tail -10 "$err" >&2
  rm -f "$tmp" "$err"
  exit 1
fi
if [ ! -s "$tmp" ]; then
  echo "review-gate: diff vide — rien a relire"
  rm -f "$tmp" "$err"
  exit 0
fi

hash="$(hash_of "$tmp")"
receipt=".review-gate/$hash.json"

# Statut local du dernier run, pour que l'orchestrateur suive un run sans lire
# le stdout. `attempts` vaut 0 quand un recu existant a ete reutilise ;
# `reported` porte le verdict annonce par le modele quand la gate l'a refuse.
# Le fichier est ignore par git (`.gitignore`) et n'est jamais committe.
write_last() {
  local v="$1" s="$2" n="$3" r="${4:-}"
  mkdir -p .review-gate 2>/dev/null || return 0
  jq -n --arg verdict "$v" --arg hash "$hash" --arg session "$s" \
    --arg reported "$r" \
    --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson attempts "$n" \
    '{verdict: (if $verdict == "" then null else $verdict end),
      hash: $hash,
      session: (if $session == "" then null else $session end),
      at: $date,
      attempts: $attempts,
      reported: (if $reported == "" then null else $reported end)}' > .review-gate/last.json 2>/dev/null || true
}

# REVIEW_GATE_NO_REUSE=1 : le wrapper git-writer refuse de reutiliser un recu
# existant. Un coder peut calculer le hash du diff indexe et pre-ecrire un faux
# PASS ; seul un recu produit par la gate de CE run doit compter.
if [ "${REVIEW_GATE_NO_REUSE:-0}" != "1" ] && [ -f "$receipt" ] && jq -e --arg h "$hash" '.verdict == "PASS" and .hash == $h and ((.session | type) == "string") and (.session | startswith("ses_"))' "$receipt" >/dev/null 2>&1; then
  echo "review-gate: PASS (recu existant) — $receipt"
  reuse_session="$(jq -r '.session // empty' "$receipt" 2>/dev/null)"
  rm -f "$tmp" "$err"
  if [ "$MODE" = "precommit" ]; then
    if ! git add "$receipt"; then
      write_last "" "$reuse_session" 0 PASS
      echo "review-gate: indexation du recu impossible — commit bloque" >&2
      exit 1
    fi
  fi
  write_last PASS "$reuse_session" 0
  exit 0
fi

# Prompt court : une seule passe, gravites definies, regle de verdict mecanique.
# Le plafond et les gravites viennent de l'agent `reviewer` ; le rappel ici les
# rend opposables sans redecrire chaque mecanisme (les ADR portent le detail).
read -r -d '' prompt_head <<'PROMPT'
Relis le diff joint. Cherche les défauts réels : erreur de logique, cas limite, permission trop large ou incohérente, contradiction avec le code ou la documentation, version incohérente. Pour chaque constat : `fichier:ligne`, gravité, pourquoi ça compte. Pas de style. Maximum 8 constats. Ne modifie rien.

Périmètre et suffisance :
- Un constat exige une ligne du diff et un chemin d'exécution concret. Ne signale pas une hypothèse non atteignable et ne parcours pas les fichiers non modifiés.
- Après une lecture complète du diff, si aucun constat ne remplit ces conditions, termine par PASS : ne cherche pas un défaut pour en trouver un.

Risques déjà acceptés — signale une régression par rapport à ces décisions, pas la décision elle-même (le détail est dans les ADR) :
PROMPT
risks="$(cat "$RISKS")" || {
  echo "review-gate: lecture du fichier de risques impossible ($RISKS) — commit bloque" >&2
  exit 1
}
read -r -d '' prompt_tail <<'PROMPT'

Verdict : BLOCK si et seulement si au moins un constat est classé bloquant. Sinon PASS, quels que soient les constats à corriger et mineur. N'écris aucun raisonnement sur le verdict. Termine par une ligne commençant par REVIEW_GATE: puis un espace et PASS ou BLOCK, sans autre texte.
PROMPT
prompt="$prompt_head
$risks
$prompt_tail"

out="$(mktemp /tmp/review-gate-out.XXXXXX)" || exit 1
out_err="$(mktemp /tmp/review-gate-out-err.XXXXXX)" || exit 1

# Un verdict present arrete la boucle, quel que soit le code de sortie : un
# BLOCK ne doit jamais etre rejoue, et un PASS n'est accepte qu'avec un code de
# sortie nul et un JSON valide. Le retry ne couvre donc que l'absence de
# verdict hors timeout (sortie vide, JSON invalide, session a 0 token) : un
# rc 124 est un echec ferme immediat.
RETRY="${REVIEW_GATE_RETRY:-1}"
case "$RETRY" in ''|*[!0-9]*) RETRY=1 ;; esac
max=$((RETRY + 1))
attempts=0
rc=1
json_ok=0
verdict=""
session=""
text=""
while [ "$attempts" -lt "$max" ]; do
  attempts=$((attempts + 1))
  : > "$out"
  : > "$out_err"
  timeout "${REVIEW_GATE_TIMEOUT:-1800}" opencode run --agent reviewer --archived --format json \
    --title "[review-gate] $hash" --file "$tmp" "$prompt" \
    >"$out" 2>"$out_err"
  rc=$?
  json_ok=1
  jq -e . "$out" >/dev/null 2>&1 || json_ok=0
  if [ "$json_ok" = "1" ]; then
    text="$(jq -r 'select(.type == "text") | .part.text' "$out" 2>/dev/null | tail -n 100)"
    session="$(jq -r 'select(.sessionID) | .sessionID' "$out" 2>/dev/null | head -1)"
  else
    text=""
    session=""
  fi
  last_line="$(printf '%s\n' "$text" | awk 'NF { line=$0 } END { print line }')"
  verdict="$(printf '%s\n' "$last_line" | sed -nE 's/^[[:space:]]*REVIEW_GATE:?[[:space:]]+(PASS|BLOCK)[[:space:]]*$/\1/p')"
  if [ -n "$verdict" ]; then
    break
  fi
  # Un timeout n'est pas une absence de verdict : rejouer 1800 s ne rend pas la
  # reponse, et le plafond passerait a 2 x 1800 s. Echec ferme immediat.
  if [ "$rc" -eq 124 ]; then
    break
  fi
  if [ "$attempts" -lt "$max" ]; then
    sleep 2
  fi
done

# Un BLOCK est un verdict, pas une panne : blocage sans exception, sans recu,
# et sans rejeu, meme si le processus a rendu un code non nul apres coup.
if [ "$verdict" = "BLOCK" ]; then
  write_last BLOCK "$session" "$attempts"
  if ! grep -qi 'bloquant' <<<"$text"; then
    echo "review-gate: BLOCK sans constat bloquant (regle de verdict non respectee) — commit bloque" >&2
  fi
  echo "review-gate: BLOCK ($LABEL, code $rc, tentatives $attempts)" >&2
  printf '%s\n' "$text" | tail -50 >&2
  if [ -s "$out_err" ]; then tail -10 "$out_err" >&2; fi
  rm -f "$tmp" "$err" "$out" "$out_err"
  exit 1
fi

# Un PASS n'est un verdict valide qu'avec un code de sortie nul et un JSON
# valide. Sinon la sortie n'est pas fiable : echec ferme, aucun recu.
if [ "$verdict" = "PASS" ]; then
  if [ "$rc" -ne 0 ] || [ "$json_ok" = "0" ]; then
    write_last "" "$session" "$attempts" PASS
    echo "review-gate: verdict PASS refuse (code $rc, json_ok $json_ok, tentatives $attempts) — revue indisponible, commit bloque" >&2
    printf '%s\n' "$text" | tail -30 >&2
    if [ -s "$out_err" ]; then tail -10 "$out_err" >&2; fi
    rm -f "$tmp" "$err" "$out" "$out_err"
    exit 1
  fi
else
  # Aucun verdict apres la derniere tentative : echec ferme.
  write_last "" "$session" "$attempts"
  if [ "$rc" -eq 124 ]; then
    echo "review-gate: revue expiree (timeout ${REVIEW_GATE_TIMEOUT:-1800}s) — commit bloque (tentatives $attempts)" >&2
  else
    echo "review-gate: revue indisponible ou verdict absent (code $rc, tentatives $attempts) — commit bloque" >&2
    printf '%s\n' "$text" | tail -30 >&2
    if [ -s "$out_err" ]; then tail -10 "$out_err" >&2; fi
  fi
  rm -f "$tmp" "$err" "$out" "$out_err"
  exit 1
fi

if [ -z "$session" ]; then
  write_last "" "" "$attempts" PASS
  echo "review-gate: verdict PASS sans identifiant de session — commit bloque" >&2
  rm -f "$tmp" "$err" "$out" "$out_err"
  exit 1
fi

if ! mkdir -p .review-gate; then
  echo "review-gate: repertoire .review-gate impossible — commit bloque" >&2
  rm -f "$tmp" "$err" "$out" "$out_err"
  exit 1
fi

if ! jq -n \
  --arg hash "$hash" \
  --arg session "$session" \
  --arg text "$text" \
  --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{verdict:"PASS", hash:$hash, session:$session, agent:"reviewer", created_at:$date, findings:$text}' \
  > "$receipt"; then
  write_last "" "$session" "$attempts" PASS
  echo "review-gate: ecriture du recu impossible — commit bloque" >&2
  rm -f "$receipt" "$tmp" "$err" "$out" "$out_err"
  exit 1
fi

if ! jq -e --arg h "$hash" '.verdict == "PASS" and .hash == $h and ((.session | type) == "string") and (.session | startswith("ses_"))' "$receipt" >/dev/null 2>&1; then
  write_last "" "$session" "$attempts" PASS
  echo "review-gate: recu invalide — commit bloque" >&2
  rm -f "$receipt" "$tmp" "$err" "$out" "$out_err"
  exit 1
fi

if [ "$MODE" = "precommit" ]; then
  if ! git add "$receipt"; then
    write_last "" "$session" "$attempts" PASS
    echo "review-gate: indexation du recu impossible — commit bloque" >&2
    rm -f "$tmp" "$err" "$out" "$out_err"
    exit 1
  fi
fi

write_last PASS "$session" "$attempts"
echo "review-gate: PASS ($LABEL) — $receipt"
rm -f "$tmp" "$err" "$out" "$out_err"
exit 0
