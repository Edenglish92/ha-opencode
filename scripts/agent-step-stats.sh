#!/usr/bin/env bash
# Mesure de Q-14 : combien d'etapes chaque agent consomme reellement, et a
# quelle frequence il touche le plafond de son fichier d'agent.
#
# Usage : bash scripts/agent-step-stats.sh [--days N]   (defaut : 7)
#
# LECTURE SEULE : le script interroge l'API locale d'opencode en `get`, ecrit
# uniquement sous /tmp, et ne modifie aucun agent, aucune session, aucun recu.
#
# Source des etapes. Le signal mesure par le harnais d'evaluation est l'evenement
# `step_finish` du flux `--format json` (`select(.type == "step_finish")`). Ce
# flux n'est pas rejouable apres coup : le journal durable
# (`/api/experimental/session/<id>/log`) ne rend, sur l'instance du 2026-12-13,
# qu'une ligne `log.synced`, et les messages stockes
# (`/api/session/<id>/message`) n'exposent aucun element `step_finish`.
#
# Ce que la source stocke est un message `assistant` par etape : mesure du
# 2026-12-13 sur une session a deux appels d'outil, deux evenements
# `step_finish` portant `part.messageID` = les deux identifiants de message
# `assistant` rendus par `/api/session/<id>/message`. Une etape = un message
# `assistant` ; le compte est donc identique, lu la ou l'information persiste.
#
# Attribution. Chaque message `assistant` porte un champ `agent`
# (`/api/session/<id>/message`, verifie sur 9 108 messages : aucun vide). C'est
# cette valeur qui attribue l'etape. Le champ `agent` de la SESSION, lui, n'est
# pas fiable (nul sur les sessions de premier niveau du 2026-12-13) : il n'est
# pas utilise.
#
# Fenetre. Les sessions sont listees par `/api/session` (archivees comprises :
# le filtre `archived` est omis, ce qui les inclut), retenues quand
# `time.updated` tombe dans la fenetre ; seules les etapes dont `time.created`
# tombe dans la fenetre sont comptees. `--days` est transmis a la source dans la
# requete de preflight `session/stats?from=...&to=...`, qui decide aussi du cas
# « aucune session dans la fenetre » (code 2).
#
# Plafonds. Lus dans opencode_vscode/config/*-agent.json (champ `steps`), jamais
# recopies. Un agent vu dans les donnees sans fichier de plafond (ex. `plan`,
# `build`) sort avec `-` ; un agent avec un champ `steps` et zero session sort en
# tirets ; un agent sans `steps` et sans session n'apparait pas.
#
# Codes de sortie : 0 donnees produites ; 2 aucune session dans la fenetre ;
# 1 dependance absente (opencode, jq), argument invalide, source illisible ou
# attribution absente. Dans ce dernier cas le script echoue : il n'invente pas
# d'agent.
set -euo pipefail
umask 077

DAYS=7
# Taille de page : 200 est le maximum accepte par /api/session/<id>/message
# (`limit` superieur rend `InvalidRequestError`). Garde-fou anti-boucle sur un
# curseur qui se repeterait.
PAGE=200
MAX_PAGES=64
# Une lecture par session coute un demarrage du client `opencode` (~2 s sur le
# Pi du 2026-12-13, 699 sessions dans une fenetre de 7 jours) : les sessions
# sont lues en parallele borne, chaque lecture etant une execution du script en
# mode interne `--collect`.
JOBS=8

usage() {
  cat <<'USAGE'
Usage : bash scripts/agent-step-stats.sh [--days N]

  --days N   fenetre en jours, entier >= 1 (defaut : 7)

Source : API locale d'opencode, en lecture seule.
Sortie : agent | sessions | etapes max | mediane | plafond | sessions au plafond
Codes  : 0 donnees ; 2 aucune session dans la fenetre ;
         1 dependance absente, argument invalide ou source illisible.
USAGE
}

if ! command -v opencode >/dev/null 2>&1; then
  echo "erreur: opencode introuvable dans PATH" >&2
  exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "erreur: jq introuvable dans PATH" >&2
  exit 1
fi

api() {
  local url="$1" out="$2"
  if ! opencode api get "$url" > "$out" 2> "$tmp/api.$$.err"; then
    echo "erreur: lecture impossible ($url): $(head -c 300 "$tmp/api.$$.err")" >&2
    exit 1
  fi
  if ! jq -e '.data' "$out" >/dev/null 2>&1; then
    echo "erreur: reponse inattendue pour $url: $(head -c 300 "$out")" >&2
    exit 1
  fi
}


# Lecture d'une session, executee dans un enfant (mode interne `--collect`). Le
# resultat est un fichier de couples (session, agent, etapes) par session, ce qui
# evite tout acces concurrent a un fichier partage.
collect() {
  local sid="$1" cut="$2" msgs="$ASS_TMP/msgs.$1.jsonl"
  local cursor="" pages=0 url n_page oldest out="$ASS_TMP/pairs/$1.jsonl"
  : > "$msgs"
  while :; do
    if [ -z "$cursor" ]; then
      url="/api/session/$sid/message?type=assistant&limit=$PAGE"
    else
      url="/api/session/$sid/message?type=assistant&limit=$PAGE&cursor=$cursor"
    fi
    api "$url" "$ASS_TMP/page.$sid.json"
    jq -c --argjson cut "$cut" \
      '.data[] | select((.time.created // 0) >= $cut)' \
      "$ASS_TMP/page.$sid.json" >> "$msgs"
    n_page="$(jq '.data | length' "$ASS_TMP/page.$sid.json")"
    oldest="$(jq '([.data[].time.created // 0] | min) // 0' "$ASS_TMP/page.$sid.json")"
    cursor="$(jq -r '.cursor.next // empty' "$ASS_TMP/page.$sid.json")"
    pages=$((pages + 1))
    # Ordre decroissant : une page courte, ou dont la plus ancienne etape sort
    # de la fenetre, termine la lecture de cette session.
    [ "$n_page" -lt "$PAGE" ] && break
    [ "$oldest" -lt "$cut" ] && break
    [ -n "$cursor" ] || break
    if [ "$pages" -ge "$MAX_PAGES" ]; then
      echo "erreur: pagination des messages sans fin pour $sid (> $MAX_PAGES pages)" >&2
      exit 1
    fi
  done
  [ -s "$msgs" ] || return 0
  if jq -e 'select((.agent // "") == "")' "$msgs" >/dev/null 2>&1; then
    echo "erreur: des etapes de la session $sid n'ont pas de champ 'agent' : la source ne porte pas l'attribution, refus d'inventer" >&2
    exit 1
  fi
  jq -s --arg sid "$sid" \
    'group_by(.agent)[] | {session: $sid, agent: .[0].agent, steps: length}' \
    "$msgs" > "$out"
}

# Mode interne : `--collect <session> <cut>` avec ASS_TMP exporte par le parent.
# Aucun trap de nettoyage ici : le repertoire de travail appartient au parent.
if [ "${1:-}" = "--collect" ]; then
  [ "$#" -eq 3 ] || { echo "erreur: usage interne --collect <session> <cut>" >&2; exit 1; }
  [ -n "${ASS_TMP:-}" ] && [ -d "$ASS_TMP" ] || {
    echo "erreur: ASS_TMP absent pour --collect" >&2
    exit 1
  }
  tmp="$ASS_TMP"
  collect "$2" "$3"
  exit 0
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --days)
      [ "$#" -ge 2 ] || { echo "erreur: --days attend une valeur" >&2; exit 1; }
      DAYS="$2"
      shift 2
      ;;
    --days=*)
      DAYS="${1#*=}"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "erreur: argument inconnu: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "$DAYS" in
  '' | *[!0-9]*) echo "erreur: --days attend un entier positif (recu '$DAYS')" >&2; exit 1 ;;
esac
[ "$DAYS" -ge 1 ] || { echo "erreur: --days doit valoir au moins 1" >&2; exit 1; }

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cfg="$root/opencode_vscode/config"
tmp="$(mktemp -d /tmp/agent-step-stats.XXXXXX)" || {
  echo "erreur: mktemp a echoue" >&2
  exit 1
}
trap 'rm -rf "$tmp"' EXIT

# Plafonds lus dans les fichiers d'agent, jamais recopies ici.
printf '{}\n' > "$tmp/ceilings.json"
for f in "$cfg"/*-agent.json; do
  [ -f "$f" ] || continue
  name="$(basename -- "$f")"
  name="${name%-agent.json}"
  # Un agent sans champ `steps` (le `coder`, par exemple) suit le defaut du
  # runtime : il sort de la table des plafonds, il n'est pas invente a 0.
  steps="$(jq -r 'if (.steps | type) == "number" then .steps else empty end' "$f" 2>/dev/null)" || {
    echo "erreur: $f illisible (jq) — plafonds non mesurables" >&2
    exit 1
  }
  [ -n "$steps" ] || continue
  jq --arg a "$name" --argjson s "$steps" '. + {($a): $s}' \
    "$tmp/ceilings.json" > "$tmp/ceilings.tmp"
  mv "$tmp/ceilings.tmp" "$tmp/ceilings.json"
done

now="$(date +%s%3N)"
cut=$((now - DAYS * 86400000))

# Preflight : borne la fenetre cote source et tranche « aucune session ».
api "/api/experimental/session/stats?from=$cut&to=$now&tools=none" "$tmp/stats.json"
n_src="$(jq -r '(.data.sessions // 0) + (.data.subagents // 0)' "$tmp/stats.json")"
if [ "$n_src" -eq 0 ]; then
  echo "aucune session dans la fenetre de $DAYS jour(s) (from=$cut, to=$now)" >&2
  exit 2
fi

# Sessions touchees dans la fenetre. `cursor.next` est suivi jusqu'a epuisement ;
# `archived` n'est pas pose, ce qui inclut les deux etats (schema de
# /api/session : « Omit to include both »).
: > "$tmp/sessions.jsonl"
cursor=""
pages=0
while :; do
  if [ -z "$cursor" ]; then
    url="/api/session?limit=$PAGE"
  else
    url="/api/session?limit=$PAGE&cursor=$cursor"
  fi
  api "$url" "$tmp/sessions-page.json"
  jq -c --argjson cut "$cut" \
    '.data[] | select((.time.updated // 0) >= $cut)' \
    "$tmp/sessions-page.json" >> "$tmp/sessions.jsonl"
  cursor="$(jq -r '.cursor.next // empty' "$tmp/sessions-page.json")"
  pages=$((pages + 1))
  [ -n "$cursor" ] || break
  if [ "$pages" -ge "$MAX_PAGES" ]; then
    echo "erreur: pagination des sessions sans fin (> $MAX_PAGES pages)" >&2
    exit 1
  fi
done

# Etapes par session et par agent. Une session peut changer d'agent : chaque
# couple (session, agent) est une ligne, et ses etapes sont celles de cet agent
# dans cette session — c'est exactement ce que le plafond borne.
# La lecture d'une session est confiee a un enfant (mode `--collect`) : une
# lecture coute un demarrage du client `opencode`, et une fenetre de 7 jours
# contient plusieurs centaines de sessions.
mkdir -p "$tmp/pairs"
n_sessions="$(grep -c . "$tmp/sessions.jsonl" || true)"
if [ "$n_sessions" -gt 0 ]; then
  export ASS_TMP="$tmp"
  if ! jq -r '.id' "$tmp/sessions.jsonl" \
      | xargs -r -P "$JOBS" -I{} bash "$0" --collect {} "$cut"; then
    echo "erreur: la lecture des sessions a echoue (message ci-dessus)" >&2
    exit 1
  fi
fi
: > "$tmp/pairs.jsonl"
for f in "$tmp"/pairs/*.jsonl; do
  if [ -f "$f" ]; then
    cat "$f" >> "$tmp/pairs.jsonl"
  fi
done

# Tableau : union des agents du depot (plafond lu) et des agents vus dans les
# donnees (plafond `-`), trie par etapes max decroissantes, agents sans session
# en fin.
table="$(jq -rs --slurpfile c "$tmp/ceilings.json" '
  def median:
    sort as $s
    | ($s | length) as $n
    | if $n == 0 then null
      elif $n % 2 == 1 then $s[($n / 2 | floor)]
      else (($s[$n / 2 - 1] + $s[$n / 2]) / 2)
      end;
  ($c[0]) as $ceil
  | ([.[].agent] | unique) as $seen
  | (($ceil | keys) + $seen | unique) as $agents
  | [ $agents[] as $a
      | [ .[] | select(.agent == $a) ] as $rows
      | ($rows | map(.steps)) as $steps
      | { agent: $a,
          sessions: ($rows | length),
          steps_max: (if ($steps | length) > 0 then ($steps | max) else null end),
          median: ($steps | median),
          ceiling: ($ceil[$a] // null),
          at_ceiling: (if ($ceil[$a] // null) == null then null
                       else ([ $steps[] | select(. >= $ceil[$a]) ] | length)
                       end) } ]
  | sort_by((if .sessions > 0 then 0 else 1 end), -(.steps_max // 0), .agent)
  | [["agent", "sessions", "etapes max", "mediane", "plafond",
      "sessions au plafond"]]
    + [ .[] | if .sessions == 0 then [ .agent, "-", "-", "-", "-", "-" ]
             else [ .agent,
                    (.sessions | tostring),
                    (if .steps_max == null then "-" else (.steps_max | tostring) end),
                    (if .median == null then "-" else (.median | tostring) end),
                    (if .ceiling == null then "-" else (.ceiling | tostring) end),
                    (if .at_ceiling == null then "-" else (.at_ceiling | tostring) end) ]
             end ]
  | . as $rows
  | ([ range(0; 6) as $i | ([ $rows[] | .[$i] | length ] | max) ]) as $w
  | $rows[]
  | ([ range(0; 6) as $i
       | (.[$i] + (" " * ($w[$i] - (.[$i] | length)))) ] | join("  "))
  | sub(" +$"; "")
' "$tmp/pairs.jsonl")"
# `jq -s` sur un fichier vide rend `[]` : le tableau n'a alors que son en-tete,
# et aucune ligne de donnees — l'en-tete sert a montrer que la mesure a tourne.
echo "fenetre : $DAYS jour(s) — $n_sessions session(s) listee(s) dans la fenetre"
printf '%s\n' "$table"
