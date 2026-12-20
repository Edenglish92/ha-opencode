#!/usr/bin/env bash
# Test hermétique du wrapper /etc/github-dispatch.sh (ADR-0071) :
#   - dry-run par défaut : URL et corps {"ref":"main"}, aucun appel curl ;
#   - allowlists : dépôt unique, workflows maintenance.yml/vuln-scan.yml,
#     ref main, aucun argument en trop ni --input, slash/%/.. refusés ;
#   - --apply nominal : le fichier passé à curl contient exactement
#     {"ref":"main"}, le jeton part sur stdin, jamais dans argv ni la sortie ;
#   - curl en échec (rc≠0) : corps de réponse recopié sur stderr, sortie 1 ;
#   - réponse 200 avec corps non vide : refusée, corps sur stderr, sortie 1 ;
#   - le wrapper pinne son PATH et efface BASH_ENV (shebang -p).
# Aucun appel réseau réel n'est effectué.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

wrapper="$(pwd)/opencode_vscode/github-dispatch.sh"
mkdir -p /tmp/opencode
tmpdir="$(mktemp -d /tmp/opencode/github-dispatch-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT
mkdir -p "$tmpdir/home"

# Faux curl qui journalise et échoue s'il est appelé (un dry-run ne doit produire
# aucune trace dans le marqueur).
fakebin="$tmpdir/fakebin"
marker="$tmpdir/curl-called"
mkdir -p "$fakebin"
cat > "$fakebin/curl" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> '$marker'
exit 99
EOF
chmod +x "$fakebin/curl"

# Faux git + faux curl du cas nominal --apply. Le faux curl copie le fichier
# passé à --data-binary @<fichier> pour que le test vérifie son contenu exact.
applybin="$tmpdir/applybin"
failbin="$tmpdir/failbin"
badbin="$tmpdir/badbin"
curl_argv="$tmpdir/curl-argv"
curl_stdin="$tmpdir/curl-stdin"
curl_body="$tmpdir/curl-body"
fail_body="$tmpdir/fail-body"
bad_body="$tmpdir/bad-body"
mkdir -p "$applybin" "$failbin" "$badbin"
cat > "$applybin/git" <<'EOF'
#!/bin/sh
case "$*" in
  "credential fill")
    printf 'username=x\npassword=fake-token-0123456789\n'
    ;;
  *) exit 97 ;;
esac
EOF
cat > "$applybin/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" > '$curl_argv'
cat > '$curl_stdin'
prev=""
for a in "\$@"; do
  if [ "\$prev" = "--data-binary" ]; then
    case "\$a" in
      @*) cp "\${a#@}" '$curl_body' ;;
    esac
  fi
  prev="\$a"
done
exit 0
EOF
printf '%s' '{"message":"HTTP 403: Forbidden"}' > "$fail_body"
cat > "$failbin/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" > '$curl_argv'
cat > '$curl_stdin'
cat '$fail_body'
exit 22
EOF
printf '%s' '{"message":"unexpected body"}' > "$bad_body"
cat > "$badbin/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" > '$curl_argv'
cat > '$curl_stdin'
cat '$bad_body'
exit 0
EOF
chmod +x "$applybin/git" "$applybin/curl" "$failbin/curl" "$badbin/curl"

# Le wrapper livré pinne son PATH : pour les cas fonctionnels, on teste une
# copie dont seule la ligne PATH est préfixée par les faux outils, et HOME est
# fixé sur le répertoire temporaire (store vide, jamais /data/home).
make_path_wrapper() {
  local out="$1" prefix="$2" home="$3"
  awk -v p="$prefix" -v h="$home" '
    /^PATH=\/usr\/local\/sbin:\/usr\/local\/bin:/ {
      print "PATH=" p ":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin"
      next
    }
    $0 == "HOME=/data/home" { print "HOME=" h; next }
    { print }' "$wrapper" > "$out"
  chmod +x "$out"
  grep -Fq "PATH=$prefix:" "$out" || { echo "erreur: copie du wrapper sans PATH prefixe" >&2; exit 1; }
  grep -Fq "HOME=$home" "$out" || { echo "erreur: copie du wrapper sans HOME temporaire" >&2; exit 1; }
}
dry_wrapper="$tmpdir/dry-wrapper.sh"
ok_wrapper="$tmpdir/ok-wrapper.sh"
fail_wrapper="$tmpdir/fail-wrapper.sh"
bad_wrapper="$tmpdir/bad-wrapper.sh"
make_path_wrapper "$dry_wrapper" "$fakebin" "$tmpdir/home"
make_path_wrapper "$ok_wrapper" "$applybin" "$tmpdir/home"
make_path_wrapper "$fail_wrapper" "$failbin:$applybin" "$tmpdir/home"
make_path_wrapper "$bad_wrapper" "$badbin:$applybin" "$tmpdir/home"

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

# --- dry-run nominal -------------------------------------------------------
run_ok "dry-run par defaut" bash "$dry_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main
grep -Fq 'POST https://api.github.com/repos/Edenglish92/ha-opencode/actions/workflows/maintenance.yml/dispatches' "$tmpdir/out" \
  || ko "dry-run: URL absente"
grep -Fq '{"ref":"main"}' "$tmpdir/out" || ko "dry-run: corps {\"ref\":\"main\"} absent"
run_ok "dry-run explicite vuln-scan" bash "$dry_wrapper" Edenglish92/ha-opencode vuln-scan.yml --ref main --dry-run
if grep -Eqi 'authorization|bearer|ghp_|github_pat_' "$tmpdir/out" "$tmpdir/err"; then
  ko "dry-run: en-tete ou jeton dans la sortie"
fi
if [ -e "$marker" ]; then
  ko "dry-run: curl appele"
fi

# --- allowlists et refus ------------------------------------------------
run_fail "depot hors allowlist" bash "$dry_wrapper" other/repo maintenance.yml --ref main
grep -qi 'allowlist' "$tmpdir/err" || ko "depot hors allowlist: message clair absent"
run_fail "workflow hors allowlist" bash "$dry_wrapper" Edenglish92/ha-opencode other.yml --ref main
grep -qi 'hors allowlist' "$tmpdir/err" || ko "workflow hors allowlist: message clair absent"
run_fail "workflow avec slash" bash "$dry_wrapper" Edenglish92/ha-opencode foo/maintenance.yml --ref main
run_fail "workflow avec pourcent" bash "$dry_wrapper" Edenglish92/ha-opencode 'maintenance.yml%2f..' --ref main
run_fail "workflow avec .." bash "$dry_wrapper" Edenglish92/ha-opencode '..' --ref main
run_fail "workflow vide" bash "$dry_wrapper" Edenglish92/ha-opencode '' --ref main
run_fail "ref autre que main" bash "$dry_wrapper" Edenglish92/ha-opencode maintenance.yml --ref develop
grep -qi 'ref autorisee' "$tmpdir/err" || ko "ref autre que main: message clair absent"
run_fail "sans --ref" bash "$dry_wrapper" Edenglish92/ha-opencode maintenance.yml
run_fail "argument en trop" bash "$dry_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main extra
run_fail "input refuse" bash "$dry_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main --input force=true
run_fail "dry-run et apply ensemble" bash "$dry_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main --dry-run --apply
run_fail "sous-commande ancienne refusee" bash "$dry_wrapper" dispatch Edenglish92/ha-opencode maintenance.yml --ref main

# --- apply nominal : fichier de corps exact, jeton sur stdin ---------------
run_ok "apply avec credential factice" env \
  PATH="$applybin:/usr/local/bin:/usr/bin:/bin" \
  HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  bash "$ok_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main --apply
if grep -Fq 'https://api.github.com/repos/Edenglish92/ha-opencode/actions/workflows/maintenance.yml/dispatches' "$curl_argv" 2>/dev/null; then
  ok "apply: URL du dispatch dans argv de curl"
else
  ko "apply: URL du dispatch absente de curl"
fi
if [ -f "$curl_body" ] && [ "$(cat "$curl_body")" = '{"ref":"main"}' ]; then
  ok "apply: fichier passe a curl = {\"ref\":\"main\"}"
else
  ko "apply: contenu du fichier passe a curl inattendu: $(cat "$curl_body" 2>/dev/null)"
fi
if grep -Fq -- '--data-binary @' "$curl_argv" 2>/dev/null; then
  ok "apply: corps passe par fichier (--data-binary @)"
else
  ko "apply: corps non passe par fichier"
fi
if grep -Fq 'Authorization: Bearer fake-token-0123456789' "$curl_stdin" 2>/dev/null; then
  ok "apply: Authorization sur stdin de curl"
else
  ko "apply: Authorization absent du stdin de curl"
fi
if grep -Fq 'fake-token-0123456789' "$curl_argv" 2>/dev/null \
   || grep -Fq 'Authorization' "$curl_argv" 2>/dev/null; then
  ko "apply: jeton ou Authorization dans argv de curl"
else
  ok "apply: ni jeton ni Authorization dans argv de curl"
fi
if grep -Eqi 'fake-token-0123456789|authorization' "$tmpdir/out" "$tmpdir/err"; then
  ko "apply: jeton ou en-tete dans stdout/stderr"
else
  ok "apply: aucun jeton ni en-tete dans stdout/stderr"
fi
grep -Fq 'github-dispatch: maintenance.yml sur main accepte (HTTP 204)' "$tmpdir/out" \
  || ko "apply: message de succes 204 absent"

# --- curl rc!=0 : corps HTTP recopie sur stderr ---------------------------
if env PATH="$failbin:$applybin:/usr/local/bin:/usr/bin:/bin" \
    HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    bash "$fail_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main --apply \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "curl en echec (aurait du echouer)"
else
  ok "curl en echec: sortie non nulle"
fi
grep -Fq '{"message":"HTTP 403: Forbidden"}' "$tmpdir/err" \
  || ko "curl en echec: corps HTTP absent de stderr: $(cat "$tmpdir/err")"
if grep -Eqi 'fake-token-0123456789|authorization' "$tmpdir/out" "$tmpdir/err"; then
  ko "curl en echec: jeton ou en-tete dans la sortie"
else
  ok "curl en echec: aucun jeton ni en-tete dans la sortie"
fi

# --- reponse 200 avec corps non vide : refusee ----------------------------
if env PATH="$badbin:$applybin:/usr/local/bin:/usr/bin:/bin" \
    HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    bash "$bad_wrapper" Edenglish92/ha-opencode maintenance.yml --ref main --apply \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "reponse 200 non vide (aurait du echouer)"
else
  ok "reponse 200 non vide: sortie non nulle"
fi
grep -Fqi 'corps non vide' "$tmpdir/err" || ko "reponse 200 non vide: message clair absent"
grep -Fq '{"message":"unexpected body"}' "$tmpdir/err" || ko "reponse 200 non vide: corps absent de stderr"
if grep -q 'accepte (HTTP 204)' "$tmpdir/out"; then
  ko "reponse 200 non vide: message de succes emis"
else
  ok "reponse 200 non vide: aucun message de succes"
fi

# --- BASH_ENV ignore (shebang -p) et PATH livre epingle --------------------
bash_env_marker="$tmpdir/bash-env-marker"
printf 'touch %s\n' "$bash_env_marker" > "$tmpdir/bash-env"
run_ok "dry-run avec BASH_ENV hostile" env \
  BASH_ENV="$tmpdir/bash-env" \
  "$tmpdir/ok-wrapper.sh" Edenglish92/ha-opencode maintenance.yml --ref main
if [ -e "$bash_env_marker" ]; then
  ko "BASH_ENV a ete lu (marqueur ecrit) : shebang -p absent ?"
else
  ok "BASH_ENV ignore (bash -p)"
fi
if [ -e "$marker" ]; then
  ko "un appel curl a eu lieu"
else
  ok "aucun appel curl pendant les dry-run"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "github-dispatch: dry-run, allowlists, corps {\"ref\":\"main\"} et erreurs HTTP OK (aucun reseau)"
