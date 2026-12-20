#!/usr/bin/env bash
# Test hors ligne de /etc/github-fallback.sh (ADR-0071) :
#   - monthly avec un run maintenance.yml du mois : resume, aucun dispatch ;
#   - monthly sans run : dispatch maintenance.yml via le wrapper dedie ;
#   - monthly avec un run du mois precedent : dispatch ;
#   - weekly avec un run vuln-scan.yml depuis jeudi 00:00 UTC : aucun dispatch ;
#   - weekly sans run depuis jeudi (run plus ancien ignore) : dispatch vuln-scan.yml ;
#   - weekly le jeudi : fenetre a jeudi 00:00 UTC ;
#   - erreur de lecture API : sortie 1, aucun dispatch ;
#   - JSON invalide : sortie 1, aucun dispatch ;
#   - argument invalide : code 2, aucun appel au wrapper ;
#   - pagination : page 1 sans match puis match page 2 ;
#   - match en page 1 : arret immediat sans lire la page 2 ;
#   - plafond de pagination atteint sans aucun match : sortie 1, aucun dispatch ;
#   - echec de dispatch (rc≠0) : sortie 1, message clair ;
#   - wrapper de dispatch absent ou non executable : sortie 1, aucun dispatch.
# Le script est copie dans un dossier temporaire avec ses deux chemins de
# wrappers et sa ligne PATH remplaces (comme les autres tests de wrappers) ; les
# faux wrappers journalisent leurs appels, les fixtures fournissent les runs, et
# `date -u +%s` est intercepte pour fixer l'instant de reference.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

script_src="$(pwd)/opencode_vscode/github-fallback.sh"
mkdir -p /tmp/opencode
tmpdir="$(mktemp -d /tmp/opencode/github-fallback-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT

calls="$tmpdir/calls"
out="$tmpdir/out"
err="$tmpdir/err"
fixtures="$tmpdir/fixtures"
mkdir -p "$fixtures"
fake_now_file="$tmpdir/fake_now"
read_rc_file="$tmpdir/read_rc"
dispatch_rc_file="$tmpdir/dispatch_rc"
printf '0\n' > "$read_rc_file"
printf '0\n' > "$dispatch_rc_file"

fakebin="$tmpdir/fakebin"
mkdir -p "$fakebin"
cat > "$fakebin/date" <<EOF
#!/bin/sh
if [ "\${1:-}" = "-u" ] && [ "\${2:-}" = "+%s" ] && [ "\$#" -eq 2 ]; then
  cat '$fake_now_file'
  exit 0
fi
exec /bin/date "\$@"
EOF
chmod +x "$fakebin/date"

api="$tmpdir/github-api.sh"
cat > "$api" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >> '$calls'
rc="\$(cat '$read_rc_file' 2>/dev/null || echo 0)"
if [ "\$rc" != "0" ]; then
  exit "\$rc"
fi
path="\$3"
case "\$path" in
  *'&page=2'*) fixture='$fixtures/page2.json' ;;
  *) fixture='$fixtures/page1.json' ;;
esac
[ -f "\$fixture" ] || fixture='$fixtures/page1.json'
cat "\$fixture"
EOF
chmod +x "$api"

dispatch="$tmpdir/github-dispatch.sh"
cat > "$dispatch" <<EOF
#!/bin/bash
printf 'dispatch %s\n' "\$*" >> '$calls'
rc="\$(cat '$dispatch_rc_file' 2>/dev/null || echo 0)"
if [ "\$rc" != "0" ]; then
  exit "\$rc"
fi
EOF
chmod +x "$dispatch"

noexec_dispatch="$tmpdir/noexec-github-dispatch.sh"
printf '#!/bin/bash\nexit 0\n' > "$noexec_dispatch"
chmod 644 "$noexec_dispatch"
missing_dispatch="$tmpdir/absent-github-dispatch.sh"

# Copie du script livre avec PATH prefixe par le faux `date` et chemins des
# deux wrappers remplaces. Le reste du script est identique.
make_script_copy() {
  local out="$1" api_path="$2" dispatch_path="$3"
  awk -v p="$fakebin" -v a="$api_path" -v d="$dispatch_path" '
    /^PATH=\/usr\/local\/sbin:\/usr\/local\/bin:/ {
      print "PATH=" p ":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin"
      next
    }
    {
      line = $0
      gsub(/\/etc\/github-api\.sh/, a, line)
      gsub(/\/etc\/github-dispatch\.sh/, d, line)
      print line
    }' "$script_src" > "$out"
  chmod +x "$out"
  grep -Fq "PATH=$fakebin:" "$out" || { echo "erreur: copie sans PATH prefixe" >&2; exit 1; }
  grep -Fq "$api_path" "$out" || { echo "erreur: copie sans chemin github-api remplace" >&2; exit 1; }
  grep -Fq "$dispatch_path" "$out" || { echo "erreur: copie sans chemin github-dispatch remplace" >&2; exit 1; }
}
script_ok="$tmpdir/github-fallback-ok.sh"
script_missing="$tmpdir/github-fallback-missing-dispatch.sh"
script_noexec="$tmpdir/github-fallback-noexec-dispatch.sh"
make_script_copy "$script_ok" "$api" "$dispatch"
make_script_copy "$script_missing" "$api" "$missing_dispatch"
make_script_copy "$script_noexec" "$api" "$noexec_dispatch"

now="$(date -u -d '2026-12-20T12:00:00Z' +%s)"
now_thursday="$(date -u -d '2026-12-17T09:00:00Z' +%s)"

run_json() {
  jq -n --arg path "$1" --arg created "$2" --arg event "$3" --arg status "$4" --arg conclusion "$5" \
    '{path:$path, created_at:$created, event:$event, status:$status, conclusion:$conclusion}'
}

mkpage() {
  local out="$1"
  shift
  if [ "$#" -eq 0 ]; then
    printf '{"workflow_runs":[]}\n' > "$out"
  else
    printf '%s\n' "$@" | jq -s '{workflow_runs: .}' > "$out"
  fi
}

set_fixture() {
  rm -f "$fixtures"/page*.json
  printf '{"workflow_runs":[]}\n' > "$fixtures/page1.json"
}

fail=0
ok() { printf 'ok: %s\n' "$1"; }
ko() { printf 'erreur: %s\n' "$1" >&2; fail=1; }

run_script() {
  local sc="$1" fake_now="$2"
  shift 2
  : > "$calls"
  rm -f "$out" "$err"
  printf '%s\n' "$fake_now" > "$fake_now_file"
  "$sc" "$@" >"$out" 2>"$err"
}

run_fallback() {
  local fake_now="$1"
  shift
  run_script "$script_ok" "$fake_now" "$@"
}

called_dispatch() {
  grep -Eq '^dispatch ' "$calls"
}

# --- monthly avec run présent : aucun dispatch ----------------------------
set_fixture
mkpage "$fixtures/page1.json" \
  "$(run_json '.github/workflows/maintenance.yml' '2026-12-10T05:00:00Z' 'schedule' 'completed' 'success')"
if run_fallback "$now" monthly; then
  ok "monthly avec run: sortie 0"
else
  ko "monthly avec run: sortie non nulle"
  sed 's/^/  /' "$err" >&2
fi
if called_dispatch; then
  ko "monthly avec run: dispatch inattendu"
else
  ok "monthly avec run: aucun dispatch"
fi
grep -q 'au moins 1 run(s) maintenance.yml depuis 2026-12-01T00:00:00Z' "$out" \
  || ko "monthly avec run: resume absent: $(cat "$out")"
grep -q 'event=schedule status=completed conclusion=success' "$out" \
  || ko "monthly avec run: dernier event/status/conclusion absent"

# --- monthly sans run : dispatch maintenance.yml --------------------------
set_fixture
mkpage "$fixtures/page1.json"
if run_fallback "$now" monthly; then
  ok "monthly sans run: sortie 0"
else
  ko "monthly sans run: sortie non nulle"
  sed 's/^/  /' "$err" >&2
fi
if grep -Fq 'dispatch Edenglish92/ha-opencode maintenance.yml --ref main --apply' "$calls"; then
  ok "monthly sans run: dispatch maintenance.yml"
else
  ko "monthly sans run: dispatch maintenance.yml absent: $(cat "$calls")"
fi
grep -Fqx 'read Edenglish92/ha-opencode actions/runs?per_page=100 --apply' "$calls" \
  || ko "monthly sans run: lecture de reference absente du journal"

# --- monthly : run du mois precedent ignore, dispatch ----------------------
set_fixture
mkpage "$fixtures/page1.json" \
  "$(run_json '.github/workflows/maintenance.yml' '2026-11-20T05:00:00Z' 'schedule' 'completed' 'success')"
if run_fallback "$now" monthly && called_dispatch; then
  ok "monthly run du mois precedent: dispatch"
else
  ko "monthly run du mois precedent: dispatch attendu"
fi

# --- weekly avec run depuis jeudi : aucun dispatch -------------------------
set_fixture
mkpage "$fixtures/page1.json" \
  "$(run_json '.github/workflows/vuln-scan.yml' '2026-12-18T06:00:00Z' 'schedule' 'completed' 'success')"
if run_fallback "$now" weekly; then
  ok "weekly avec run depuis jeudi: sortie 0"
else
  ko "weekly avec run depuis jeudi: sortie non nulle"
  sed 's/^/  /' "$err" >&2
fi
if called_dispatch; then
  ko "weekly avec run depuis jeudi: dispatch inattendu"
else
  ok "weekly avec run depuis jeudi: aucun dispatch"
fi
grep -q 'au moins 1 run(s) vuln-scan.yml depuis 2026-12-17T00:00:00Z' "$out" \
  || ko "weekly avec run: resume/since jeudi absent: $(cat "$out")"

# --- weekly sans run depuis jeudi : dispatch vuln-scan.yml -----------------
set_fixture
mkpage "$fixtures/page1.json" \
  "$(run_json '.github/workflows/vuln-scan.yml' '2026-12-16T23:59:59Z' 'schedule' 'completed' 'success')"
if run_fallback "$now" weekly; then
  ok "weekly sans run depuis jeudi: sortie 0"
else
  ko "weekly sans run depuis jeudi: sortie non nulle"
  sed 's/^/  /' "$err" >&2
fi
if grep -Fq 'dispatch Edenglish92/ha-opencode vuln-scan.yml --ref main --apply' "$calls"; then
  ok "weekly sans run depuis jeudi: dispatch vuln-scan.yml"
else
  ko "weekly sans run depuis jeudi: dispatch vuln-scan.yml absent: $(cat "$calls")"
fi

# --- jeudi meme jour : la fenetre commence le jeudi 00:00 UTC --------------
set_fixture
mkpage "$fixtures/page1.json" \
  "$(run_json '.github/workflows/vuln-scan.yml' '2026-12-17T00:00:00Z' 'schedule' 'queued' 'null')"
if run_fallback "$now_thursday" weekly; then
  ok "weekly le jeudi: sortie 0"
else
  ko "weekly le jeudi: sortie non nulle"
fi
grep -q 'depuis 2026-12-17T00:00:00Z' "$out" \
  || ko "weekly le jeudi: since attendu jeudi 00:00 UTC: $(cat "$out")"
if called_dispatch; then
  ko "weekly le jeudi: dispatch inattendu (run au bord de fenetre)"
else
  ok "weekly le jeudi: run a 00:00 UTC retenu, aucun dispatch"
fi

# --- erreur de lecture API : sortie 1, aucun dispatch ----------------------
set_fixture
mkpage "$fixtures/page1.json"
printf '1\n' > "$read_rc_file"
if run_fallback "$now" monthly; then
  ko "erreur API: aurait du echouer"
else
  ok "erreur API: sortie 1"
fi
printf '0\n' > "$read_rc_file"
if called_dispatch; then
  ko "erreur API: dispatch inattendu"
else
  ok "erreur API: aucun dispatch"
fi
grep -qi 'lecture des runs impossible' "$err" || ko "erreur API: message clair absent"
grep -qi 'aucun dispatch' "$err" || ko "erreur API: mention 'aucun dispatch' absente"

# --- reponse JSON invalide : sortie 1, aucun dispatch ----------------------
set_fixture
printf 'not json\n' > "$fixtures/page1.json"
if run_fallback "$now" monthly; then
  ko "JSON invalide: aurait du echouer"
else
  ok "JSON invalide: sortie 1"
fi
if called_dispatch; then
  ko "JSON invalide: dispatch inattendu"
else
  ok "JSON invalide: aucun dispatch"
fi

# --- argument invalide : code 2, aucun appel au wrapper -------------------
for bad in "foo" "monthly extra"; do
  set_fixture
  mkpage "$fixtures/page1.json"
  rc=0
  # shellcheck disable=SC2086  # decoupage volontaire des cas de test
  run_fallback "$now" $bad || rc=$?
  if [ "$rc" -eq 2 ]; then
    ok "argument invalide ($bad): code 2"
  else
    ko "argument invalide ($bad): code $rc (attendu 2)"
  fi
  if [ -s "$calls" ]; then
    ko "argument invalide ($bad): wrapper appele: $(cat "$calls")"
  else
    ok "argument invalide ($bad): aucun appel wrapper"
  fi
done

# --- pagination : page 1 sans match, le run est en page 2 -------------------
set_fixture
page1="$fixtures/page1.json"
jq -n '[range(100) | {path:".github/workflows/lint.yml", created_at:"2026-12-19T10:00:00Z", event:"push", status:"completed", conclusion:"success"}]' \
  | jq '{workflow_runs: .}' > "$page1"
mkpage "$fixtures/page2.json" \
  "$(run_json '.github/workflows/vuln-scan.yml' '2026-12-18T06:00:00Z' 'schedule' 'completed' 'success')"
if run_fallback "$now" weekly; then
  ok "pagination deux pages: sortie 0"
else
  ko "pagination deux pages: sortie non nulle"
  sed 's/^/  /' "$err" >&2
fi
if grep -Fq 'actions/runs?per_page=100&page=2 --apply' "$calls"; then
  ok "pagination deux pages: page 2 demandee"
else
  ko "pagination deux pages: page 2 absente: $(cat "$calls")"
fi
if called_dispatch; then
  ko "pagination deux pages: dispatch inattendu (run en page 2)"
else
  ok "pagination deux pages: aucun dispatch"
fi
grep -q 'au moins 1 run(s) vuln-scan.yml' "$out" || ko "pagination deux pages: resume absent"

# --- match en page 1 : arret immediat sans lire la page 2 -------------------
set_fixture
mkpage "$fixtures/page1.json" \
  "$(run_json '.github/workflows/vuln-scan.yml' '2026-12-18T06:00:00Z' 'schedule' 'completed' 'success')"
mkpage "$fixtures/page2.json" \
  "$(run_json '.github/workflows/vuln-scan.yml' '2026-12-18T07:00:00Z' 'schedule' 'completed' 'success')"
if run_fallback "$now" weekly; then
  ok "match page 1: sortie 0"
else
  ko "match page 1: sortie non nulle"
fi
if grep -Fq '&page=2' "$calls"; then
  ko "match page 1: page 2 lue alors qu'un match etait en page 1: $(cat "$calls")"
else
  ok "match page 1: arret sans lire la page 2"
fi
grep -q 'au moins 1 run(s) vuln-scan.yml' "$out" || ko "match page 1: resume attendu 1 run"
if called_dispatch; then
  ko "match page 1: dispatch inattendu"
else
  ok "match page 1: aucun dispatch"
fi

# --- plafond de pagination : 10 pages sans aucun match ni since -> echec ----
set_fixture
jq -n '[range(100) | {path:".github/workflows/lint.yml", created_at:"2026-12-19T10:00:00Z", event:"push", status:"completed", conclusion:"success"}]' \
  | jq '{workflow_runs: .}' > "$fixtures/page1.json"
# Le faux wrapper sert page1 pour toute page non nommee : chaque page a 100
# runs tous posterieurs a since et aucun ne correspond au workflow.
if run_fallback "$now" weekly; then
  ko "plafond pagination: aurait du echouer"
else
  ok "plafond pagination: sortie 1"
fi
pages="$(grep -c 'actions/runs?per_page=100' "$calls" || true)"
if [ "$pages" -eq 10 ]; then
  ok "plafond pagination: 10 pages lues"
else
  ko "plafond pagination: $pages lectures (attendu 10)"
fi
if called_dispatch; then
  ko "plafond pagination: dispatch inattendu"
else
  ok "plafond pagination: aucun dispatch"
fi
grep -qi 'plafond de pagination' "$err" || ko "plafond pagination: message clair absent"

# --- echec de dispatch : sortie 1 et message clair -------------------------
set_fixture
mkpage "$fixtures/page1.json"
printf '1\n' > "$dispatch_rc_file"
if run_fallback "$now" monthly; then
  ko "echec dispatch: aurait du echouer"
else
  ok "echec dispatch: sortie 1"
fi
printf '0\n' > "$dispatch_rc_file"
grep -qi 'dispatch de maintenance.yml impossible' "$err" \
  || ko "echec dispatch: message clair absent: $(cat "$err")"
if grep -Fq 'dispatch Edenglish92/ha-opencode maintenance.yml --ref main --apply' "$calls"; then
  ok "echec dispatch: dispatch appele"
else
  ko "echec dispatch: dispatch non appele: $(cat "$calls")"
fi

# --- wrapper de dispatch absent : sortie 1, aucun dispatch appele -----------
set_fixture
mkpage "$fixtures/page1.json"
if run_script "$script_missing" "$now" monthly; then
  ko "dispatch absent: aurait du echouer"
else
  ok "dispatch absent: sortie 1"
fi
grep -qi 'wrapper dispatch introuvable ou non executable' "$err" \
  || ko "dispatch absent: message clair absent: $(cat "$err")"
if called_dispatch; then
  ko "dispatch absent: dispatch appele"
else
  ok "dispatch absent: aucun appel dispatch"
fi

# --- wrapper de dispatch non executable : sortie 1, aucun dispatch appele ---
set_fixture
mkpage "$fixtures/page1.json"
if run_script "$script_noexec" "$now" monthly; then
  ko "dispatch non executable: aurait du echouer"
else
  ok "dispatch non executable: sortie 1"
fi
grep -qi 'wrapper dispatch introuvable ou non executable' "$err" \
  || ko "dispatch non executable: message clair absent: $(cat "$err")"
if called_dispatch; then
  ko "dispatch non executable: dispatch appele"
else
  ok "dispatch non executable: aucun appel dispatch"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "github-fallback: monthly/weekly, erreurs, argument, pagination et dispatch OK (hors ligne)"
