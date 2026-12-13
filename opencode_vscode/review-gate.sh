#!/usr/bin/env bash
# Review gate: relit un diff avec l'agent `reviewer` (parametrable) et bloque si
# le verdict est BLOCK (ou si la revue est indisponible). Un reçu lié au hash du
# diff est écrit dans .review-gate/ et committé ; le job CI `Review gate` vérifie
# le diff de la PR (merge-base -> head), pas chaque commit. Les six reglages
# d'ADR-0038 (agent, marqueur de verdict, prompt, risques, repertoire du recu,
# non-indexation) sont inertes quand ils ne sont pas poses.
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

# Six reglages (ADR-0038), un seul contrat : variable NON POSEE = defaut, qui
# reproduit exactement le comportement d'avant (agent `reviewer`, marqueur
# `REVIEW_GATE`, prompt en dur, liste de risques jointe, recu dans
# `.review-gate`, recu indexe) ; variable POSEE VIDE, ou valeur invalide, =
# echec ferme avant tout appel au modele. Valeurs acceptees : marqueur
# `[A-Z][A-Z0-9_]*`, agent `[A-Za-z0-9][A-Za-z0-9._-]*`, `NO_STAGE` limite a
# `0` ou `1`, repertoire relatif sans `..`, prompt et risques lisibles
# (risques accepte aussi `none`).
if [ -z "${REVIEW_GATE_AGENT+x}" ]; then
  AGENT="reviewer"
elif [ -z "$REVIEW_GATE_AGENT" ]; then
  echo "review-gate: REVIEW_GATE_AGENT vide : ne pas poser la variable, ou nommer un agent — commit bloque" >&2
  exit 1
else
  AGENT="$REVIEW_GATE_AGENT"
fi
if ! [[ "$AGENT" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
  echo "review-gate: agent invalide ('$AGENT') : attendu [A-Za-z0-9][A-Za-z0-9._-]* — commit bloque" >&2
  exit 1
fi
# Le marqueur sert a la fois dans la consigne de fin de prompt et dans le `sed`
# qui lit le verdict. Restreint a `[A-Z][A-Z0-9_]*`, il ne peut porter aucun
# metacaractere d'expression reguliere : l'echappement dans le `sed` est donc
# inutile, mais la valeur reste validee pour que rien d'autre ne passe.
if [ -z "${REVIEW_GATE_VERDICT+x}" ]; then
  VERDICT_MARKER="REVIEW_GATE"
elif [ -z "$REVIEW_GATE_VERDICT" ]; then
  echo "review-gate: REVIEW_GATE_VERDICT vide : ne pas poser la variable, ou donner un marqueur — commit bloque" >&2
  exit 1
else
  VERDICT_MARKER="$REVIEW_GATE_VERDICT"
fi
if ! [[ "$VERDICT_MARKER" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
  echo "review-gate: marqueur de verdict invalide ('$VERDICT_MARKER') — commit bloque" >&2
  exit 1
fi
# Repertoire du recu : relatif au depot, sans `..`. Tous les usages derives
# (chemin du recu, exclusions de diff, balayage du recu precedent, last.json,
# test de reutilisation, mkdir, git add) passent par cette valeur.
if [ -z "${REVIEW_GATE_RECEIPT_DIR+x}" ]; then
  RECEIPT_DIR=".review-gate"
elif [ -z "$REVIEW_GATE_RECEIPT_DIR" ]; then
  echo "review-gate: REVIEW_GATE_RECEIPT_DIR vide : ne pas poser la variable, ou donner un chemin relatif — commit bloque" >&2
  exit 1
else
  RECEIPT_DIR="$REVIEW_GATE_RECEIPT_DIR"
fi
case "$RECEIPT_DIR" in
  ''|/*)
    echo "review-gate: repertoire de recu invalide ('$RECEIPT_DIR') : chemin relatif attendu — commit bloque" >&2
    exit 1
    ;;
esac
case "/$RECEIPT_DIR/" in
  */../*)
    echo "review-gate: repertoire de recu invalide ('$RECEIPT_DIR') : '..' interdit — commit bloque" >&2
    exit 1
    ;;
esac
# `0` (defaut) : recu indexe ; `1` : la gate n'indexe jamais son recu (utile
# quand il vit sous `.git/`). Toute autre valeur, y compris la chaine vide, est
# refusee.
if [ -z "${REVIEW_GATE_NO_STAGE+x}" ]; then
  NO_STAGE="0"
elif [ -z "$REVIEW_GATE_NO_STAGE" ]; then
  echo "review-gate: REVIEW_GATE_NO_STAGE vide : ne pas poser la variable, ou donner 0 ou 1 — commit bloque" >&2
  exit 1
else
  NO_STAGE="$REVIEW_GATE_NO_STAGE"
fi
case "$NO_STAGE" in
  0|1) ;;
  *)
    echo "review-gate: REVIEW_GATE_NO_STAGE invalide ('$NO_STAGE') : 0 ou 1 attendu — commit bloque" >&2
    exit 1
    ;;
esac

# Liste des risques : defaut = fichier livre a cote de la gate ; `none` = aucun
# fichier joint et aucune exigence de presence ; la chaine vide est refusee avec
# un message dedie ; toute autre valeur doit etre un fichier lisible. Le chemin
# est resolu une seule fois en absolu, AVANT le `cd` : un chemin relatif ne doit
# pas designer deux fichiers differents selon le repertoire courant.
if [ -z "${REVIEW_GATE_RISKS+x}" ]; then
  RISKS="$GATE_DIR/review-gate-risks.txt"
  RISKS_LABEL="$RISKS"
elif [ "$REVIEW_GATE_RISKS" = "none" ]; then
  RISKS=""
  RISKS_LABEL="none"
elif [ -z "$REVIEW_GATE_RISKS" ]; then
  echo "review-gate: REVIEW_GATE_RISKS vide : utiliser 'none' ou un fichier lisible — commit bloque" >&2
  exit 1
else
  RISKS="$REVIEW_GATE_RISKS"
  RISKS_LABEL="$RISKS"
fi
if [ -n "$RISKS" ]; then
  if [ ! -r "$RISKS" ]; then
    echo "review-gate: fichier de risques absent ou illisible ($RISKS_LABEL) — commit bloque" >&2
    exit 1
  fi
  RISKS="$(realpath -e -- "$RISKS" 2>/dev/null)" || {
    echo "review-gate: fichier de risques non resolu ($RISKS_LABEL) — commit bloque" >&2
    exit 1
  }
fi

# Fichier de prompt : variable NON POSEE = heredocs par defaut ; POSEE VIDE =
# echec ferme (comme REVIEW_GATE_RISKS) ; sinon fichier lisible, resolu une
# seule fois en absolu avant le `cd`. La note de delta et la queue de verdict
# restent generees par la gate, pour que la regle mecanique de verdict n'ait
# qu'une source.
if [ -z "${REVIEW_GATE_PROMPT+x}" ]; then
  PROMPT_FILE=""
elif [ -z "$REVIEW_GATE_PROMPT" ]; then
  echo "review-gate: REVIEW_GATE_PROMPT vide : ne pas poser la variable, ou donner un fichier lisible — commit bloque" >&2
  exit 1
elif [ ! -r "$REVIEW_GATE_PROMPT" ]; then
  echo "review-gate: fichier de prompt absent ou illisible ($REVIEW_GATE_PROMPT) — commit bloque" >&2
  exit 1
else
  PROMPT_FILE="$(realpath -e -- "$REVIEW_GATE_PROMPT" 2>/dev/null)" || {
    echo "review-gate: fichier de prompt non resolu ($REVIEW_GATE_PROMPT) — commit bloque" >&2
    exit 1
  }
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
git diff "${GIT_DIFF[@]}" "${DIFF[@]}" -- . ":(exclude)${RECEIPT_DIR}" >"$tmp" 2>"$err"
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
receipt="$RECEIPT_DIR/$hash.json"

# Carte chemin -> blob de l'index, pour le mode delta : le recu la porte et le
# recu precedent sert de reference. Un chemin supprime vaut "" ; si la carte ne
# peut pas etre calculee, elle vaut {} et le delta est desactive — la gate ne
# doit jamais echouer pour autant.
blobs='{}'
tmp_delta=""
delta_list=""
delta_count=0
prev_blobs='{}'

# Le mode delta ne s'active qu'en `precommit`. En `range`, le diff relu est
# BASE...HEAD alors que `git diff --cached` compare l'index a HEAD : le second
# fichier porterait du contenu non commite, etranger au range, et le prompt
# restreindrait les constats a ce delta. `range` garde donc le comportement
# 0.11.6 : un seul `--file` de diff, la liste des risques s'y ajoutant toujours
# en dernier, delta 0 dans last.json, carte blobs vide au recu.
if [ "$MODE" = "precommit" ]; then
  names_list="$(mktemp /tmp/review-gate-names.XXXXXX)" || names_list=""
  if [ -n "$names_list" ] && git diff "${DIFF[@]}" --name-only -z -- . ":(exclude)${RECEIPT_DIR}" >"$names_list" 2>/dev/null; then
    # Un objet JSON par chemin, construit par `jq --arg` : le nom du fichier ne
    # passe jamais par une concatenation de chaines. Le flux NUL tolere les noms
    # qui contiennent un espace ou un retour a la ligne.
    blobs="$(
      while IFS= read -r -d '' p; do
        b="$(git rev-parse --verify --quiet ":$p" 2>/dev/null)" || b=""
        jq -cn --arg k "$p" --arg v "$b" '{($k): $v}'
      done <"$names_list" | jq -s 'add // {}'
    )" || blobs='{}'
  fi
  [ -n "$names_list" ] && rm -f "$names_list"
  if ! jq -e 'type == "object"' >/dev/null 2>&1 <<<"$blobs"; then
    blobs='{}'
  fi

  # Delta : la reference ne peut venir que de HEAD. Un recu non commite vit dans
  # l'arbre de travail, ou le `coder` a `edit` : il pourrait y deposer un faux
  # recu dont la carte blobs ecarte un chemin du delta. Seuls les recus suivis
  # dans HEAD comptent — leur contenu est lu dans HEAD, pas dans l'arbre de
  # travail — et le `created_at` le plus recent l'emporte (comparaison de
  # chaines ISO), a condition que `.blobs` soit un objet. Sans recu precedent,
  # sans chemin change ou avec un delta vide, l'appel a opencode ne joint que le
  # diff et la liste des risques ; le delta n'ajoute qu'un `--file`.
  prev_receipt=""
  prev_created=""
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    [ "$f" = "$receipt" ] && continue
    [ "$f" = "$RECEIPT_DIR/last.json" ] && continue
    case "$f" in "$RECEIPT_DIR"/*.json) ;; *) continue ;; esac
    content="$(git show "HEAD:$f" 2>/dev/null)" || continue
    jq -e '.blobs | type == "object"' >/dev/null 2>&1 <<<"$content" || continue
    created="$(jq -r '.created_at // ""' <<<"$content" 2>/dev/null)" || created=""
    if [ -z "$prev_receipt" ] || [[ "$created" > "$prev_created" ]]; then
      prev_receipt="$f"
      prev_created="$created"
      prev_blobs="$(jq -c '.blobs' <<<"$content" 2>/dev/null)" || prev_blobs='{}'
    fi
  done < <(git ls-tree -r --name-only HEAD -- "$RECEIPT_DIR/" 2>/dev/null)

  if [ -n "$prev_receipt" ]; then
    tmp_delta="$(mktemp /tmp/review-gate-delta.XXXXXX)" || tmp_delta=""
    delta_list="$(mktemp /tmp/review-gate-delta-list.XXXXXX)" || delta_list=""
    if [ -n "$tmp_delta" ] && [ -n "$delta_list" ]; then
      # Les chemins dont le blob a change (ou qui n'existaient pas), separes par
      # NUL pour qu'aucun nom ne puisse casser la liste.
      jq -jn --argjson old "$prev_blobs" --argjson new "$blobs" \
        '($new | keys_unsorted) as $ks | $ks[] | select(($old[.] // null) != $new[.]) | ., "\u0000"' \
        >"$delta_list" 2>/dev/null || true
      # Les chemins sont relus en tableau : ni concaténation ni redécoupage, un nom
      # avec espace ou retour a la ligne reste un seul pathspec.
      delta_paths=()
      while IFS= read -r -d '' p; do delta_paths+=("$p"); done <"$delta_list"
      delta_count="${#delta_paths[@]}"
      if [ "$delta_count" -gt 0 ]; then
        if ! git diff "${GIT_DIFF[@]}" --cached -- "${delta_paths[@]}" >"$tmp_delta" 2>/dev/null || [ ! -s "$tmp_delta" ]; then
          delta_count=0
        fi
      fi
    fi
    [ -n "$delta_list" ] && rm -f "$delta_list"
  fi
fi

# Statut local du dernier run, pour que l'orchestrateur suive un run sans lire
# le stdout. `attempts` vaut 0 quand un recu existant a ete reutilise ;
# `reported` porte le verdict annonce par le modele quand la gate l'a refuse.
# Le fichier est ignore par git (`.gitignore`) et n'est jamais committe.
write_last() {
  local v="$1" s="$2" n="$3" r="${4:-}" d="${5:-0}"
  case "$d" in ''|*[!0-9]*) d=0 ;; esac
  mkdir -p "$RECEIPT_DIR" 2>/dev/null || return 0
  jq -n --arg verdict "$v" --arg hash "$hash" --arg session "$s" \
    --arg reported "$r" \
    --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson attempts "$n" \
    --argjson delta "$d" \
    '{verdict: (if $verdict == "" then null else $verdict end),
      hash: $hash,
      session: (if $session == "" then null else $session end),
      at: $date,
      attempts: $attempts,
      delta: $delta,
      reported: (if $reported == "" then null else $reported end)}' > "$RECEIPT_DIR/last.json" 2>/dev/null || true
}

# REVIEW_GATE_NO_REUSE=1 : le wrapper git-writer refuse de reutiliser un recu
# existant. Un coder peut calculer le hash du diff indexe et pre-ecrire un faux
# PASS ; seul un recu produit par la gate de CE run doit compter.
if [ "${REVIEW_GATE_NO_REUSE:-0}" != "1" ] && [ -f "$receipt" ] && jq -e --arg h "$hash" '.verdict == "PASS" and .hash == $h and ((.session | type) == "string") and (.session | startswith("ses_"))' "$receipt" >/dev/null 2>&1; then
  echo "review-gate: PASS (recu existant) — $receipt"
  reuse_session="$(jq -r '.session // empty' "$receipt" 2>/dev/null)"
  rm -f "$tmp" "$err" "$tmp_delta"
  if [ "$MODE" = "precommit" ] && [ "$NO_STAGE" != "1" ]; then
    if ! git add "$receipt"; then
      write_last "" "$reuse_session" 0 PASS 0
      echo "review-gate: indexation du recu impossible — commit bloque" >&2
      exit 1
    fi
  fi
  write_last PASS "$reuse_session" 0 "" 0
  printf '%s: PASS\n' "$VERDICT_MARKER"
  exit 0
fi

# Prompt court : une seule passe, gravites definies, regle de verdict mecanique.
# Le plafond et les gravites viennent de l'agent `reviewer` ; le rappel ici les
# rend opposables sans redecrire chaque mecanisme (les ADR portent le detail).
# La liste des risques acceptes n'est plus recopiee dans le prompt : elle est
# jointe en `--file`, toujours en dernier — le prompt reste donc court et la
# liste garde sa source unique (review-gate-risks.txt).
#
# Le corps vient soit des heredocs ci-dessous (defaut), soit d'un fichier pose
# par REVIEW_GATE_PROMPT : la note de delta et la queue de verdict, elles,
# restent generees ici dans les deux cas.
if [ -n "$PROMPT_FILE" ]; then
  prompt_head="$(cat -- "$PROMPT_FILE")" || {
    echo "review-gate: lecture du prompt impossible ($PROMPT_FILE) — commit bloque" >&2
    exit 1
  }
else
  read -r -d '' prompt_head <<'PROMPT'
Relis le diff joint. Défauts : logique, cas limite, permission trop large ou incohérente, contradiction avec le code ou la doc, version incohérente. Par constat : `fichier:ligne`, gravité, pourquoi. Pas de style. Maximum 8 constats. Ne modifie rien.

Périmètre : un constat exige une ligne du diff et un chemin d'exécution concret ; sinon, après lecture complète, termine par PASS.

Fichiers joints, dans l'ordre : le diff complet, le delta s'il existe, puis la liste des risques acceptés — celle-ci est toujours le dernier fichier. Signale une régression par rapport à ces décisions, pas la décision elle-même.
PROMPT
fi
# Le marqueur du verdict est parametre : le heredoc n'est pas quote pour que
# `$VERDICT_MARKER` s'y developpe ; les accents graves sont echappes pour rester
# du texte. Le texte par defaut est identique a l'octet pres a l'ancien.
read -r -d '' prompt_tail <<PROMPT

Verdict : BLOCK si et seulement si un constat est classé bloquant, sinon PASS. N'écris aucun raisonnement sur le verdict. Termine par \`$VERDICT_MARKER: PASS\` ou \`$VERDICT_MARKER: BLOCK\`.
PROMPT
# Mode delta : un second fichier porte les seuls chemins changes depuis le recu
# precedent, la liste des risques venant apres lui. Le paragraphe passe avant la
# regle de verdict, qui doit rester la derniere instruction lue.
delta_note=""
if [ "$delta_count" -gt 0 ]; then
  # La phrase sur le troisieme fichier n'est vraie que si une liste de risques
  # est jointe : avec `REVIEW_GATE_RISKS=none`, il n'y a que deux fichiers.
  if [ -n "$RISKS" ]; then
    delta_note="Le second fichier joint est le delta de l'index depuis le dernier reçu ; le troisième, toujours en dernier, la liste des risques. Ne rends un constat que sur ce delta, sauf régression manifeste du diff complet ; nomme le fichier sur lequel tu t'appuies."
  else
    delta_note="Le second fichier joint est le delta de l'index depuis le dernier reçu ; aucun fichier de risques n'est joint. Ne rends un constat que sur ce delta, sauf régression manifeste du diff complet ; nomme le fichier sur lequel tu t'appuies."
  fi
fi
prompt="$prompt_head
${delta_note:+$delta_note
}$prompt_tail"

out="$(mktemp /tmp/review-gate-out.XXXXXX)" || exit 1
out_err="$(mktemp /tmp/review-gate-out-err.XXXXXX)" || exit 1

files=(--file "$tmp")
if [ "$delta_count" -gt 0 ]; then
  files+=(--file "$tmp_delta")
fi
# La liste des risques acceptes vient toujours en dernier des fichiers joints ;
# `REVIEW_GATE_RISKS=none` n'en joint aucun.
if [ -n "$RISKS" ]; then
  files+=(--file "$RISKS")
fi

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
  timeout "${REVIEW_GATE_TIMEOUT:-1800}" opencode run --agent "$AGENT" --archived --format json \
    --title "[review-gate] $hash" "${files[@]}" "$prompt" \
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
  verdict="$(printf '%s\n' "$last_line" | sed -nE 's/^[[:space:]]*'"$VERDICT_MARKER"':?[[:space:]]+(PASS|BLOCK)[[:space:]]*$/\1/p')"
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
  write_last BLOCK "$session" "$attempts" "" "$delta_count"
  # Le constat « bloquant » est le vocabulaire du prompt d'origine (`reviewer`).
  # Un autre agent a son propre vocabulaire : ne pas lui imposer cette regle.
  if [ "$VERDICT_MARKER" = "REVIEW_GATE" ] && ! grep -qi 'bloquant' <<<"$text"; then
    echo "review-gate: BLOCK sans constat bloquant (regle de verdict non respectee) — commit bloque" >&2
  fi
  echo "review-gate: BLOCK ($LABEL, code $rc, tentatives $attempts)" >&2
  printf '%s\n' "$text" | tail -50 >&2
  if [ -s "$out_err" ]; then tail -10 "$out_err" >&2; fi
  rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
  exit 1
fi

# Un PASS n'est un verdict valide qu'avec un code de sortie nul et un JSON
# valide. Sinon la sortie n'est pas fiable : echec ferme, aucun recu.
if [ "$verdict" = "PASS" ]; then
  if [ "$rc" -ne 0 ] || [ "$json_ok" = "0" ]; then
    write_last "" "$session" "$attempts" PASS "$delta_count"
    echo "review-gate: verdict PASS refuse (code $rc, json_ok $json_ok, tentatives $attempts) — revue indisponible, commit bloque" >&2
    printf '%s\n' "$text" | tail -30 >&2
    if [ -s "$out_err" ]; then tail -10 "$out_err" >&2; fi
    rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
    exit 1
  fi
else
  # Aucun verdict apres la derniere tentative : echec ferme.
  write_last "" "$session" "$attempts" "" "$delta_count"
  if [ "$rc" -eq 124 ]; then
    echo "review-gate: revue expiree (timeout ${REVIEW_GATE_TIMEOUT:-1800}s) — commit bloque (tentatives $attempts)" >&2
  else
    echo "review-gate: revue indisponible ou verdict absent (code $rc, tentatives $attempts) — commit bloque" >&2
    printf '%s\n' "$text" | tail -30 >&2
    if [ -s "$out_err" ]; then tail -10 "$out_err" >&2; fi
  fi
  rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
  exit 1
fi

if [ -z "$session" ]; then
  write_last "" "" "$attempts" PASS "$delta_count"
  echo "review-gate: verdict PASS sans identifiant de session — commit bloque" >&2
  rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
  exit 1
fi

if ! mkdir -p "$RECEIPT_DIR"; then
  echo "review-gate: repertoire $RECEIPT_DIR impossible — commit bloque" >&2
  rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
  exit 1
fi

if ! jq -n \
  --arg hash "$hash" \
  --arg session "$session" \
  --arg agent "$AGENT" \
  --arg text "$text" \
  --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson blobs "$blobs" \
  '{verdict:"PASS", hash:$hash, session:$session, agent:$agent, created_at:$date, findings:$text, blobs:$blobs}' \
  > "$receipt"; then
  write_last "" "$session" "$attempts" PASS "$delta_count"
  echo "review-gate: ecriture du recu impossible — commit bloque" >&2
  rm -f "$receipt" "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
  exit 1
fi

if ! jq -e --arg h "$hash" '.verdict == "PASS" and .hash == $h and ((.session | type) == "string") and (.session | startswith("ses_"))' "$receipt" >/dev/null 2>&1; then
  write_last "" "$session" "$attempts" PASS "$delta_count"
  echo "review-gate: recu invalide — commit bloque" >&2
  rm -f "$receipt" "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
  exit 1
fi

if [ "$MODE" = "precommit" ] && [ "$NO_STAGE" != "1" ]; then
  if ! git add "$receipt"; then
    write_last "" "$session" "$attempts" PASS "$delta_count"
    echo "review-gate: indexation du recu impossible — commit bloque" >&2
    rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
    exit 1
  fi
fi

write_last PASS "$session" "$attempts" "" "$delta_count"
echo "review-gate: PASS ($LABEL) — $receipt"
printf '%s: PASS\n' "$VERDICT_MARKER"
rm -f "$tmp" "$err" "$out" "$out_err" "$tmp_delta"
exit 0
