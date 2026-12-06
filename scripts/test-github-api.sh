#!/usr/bin/env bash
# Test hermétique du wrapper /etc/github-api.sh :
#   - --dry-run sans jeton imprime l'URL et ne lit aucun credential ;
#   - allowlist du depot, du chemin de lecture et du corps ;
#   - un corps nomme .git-credentials est refuse comme secret, meme sous /tmp/opencode ;
#   - --apply sans credential echoue avec un message clair, avant tout appel ;
#   - un askpass hostile (GIT_ASKPASS/SSH_ASKPASS) n'est jamais appele : le
#     wrapper l'ecrase avec /bin/false ;
#   - --apply nominal : le jeton factice part sur stdin de curl, jamais dans son
#     argv ni dans stdout/stderr ;
#   - aucun jeton d'autorisation dans la sortie ;
#   - le wrapper epingle son PATH : un faux bash/git/curl en tete de PATH n'est
#     jamais appele (test PATH hostile sur le wrapper livre) ;
#   - BASH_ENV est ignore : la copie est executee directement, donc son shebang
#     `#!/bin/bash -p` est exerce, et un vrai fichier BASH_ENV qui ecrirait un
#     marqueur ne l'ecrit pas ; `LD_PRELOAD` n'est pas testable (le loader agit
#     avant la premiere ligne) et reste hors perimetre (ADR-0024) ;
#   - les faux git/curl ne servent qu'a des copies dont la ligne PATH est
#     prefixee, pour les cas fonctionnels --apply ;
#   - aucun appel reseau reel n'est effectue.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

wrapper="$(pwd)/opencode_vscode/github-api.sh"
mkdir -p /tmp/opencode
tmpdir="$(mktemp -d /tmp/opencode/github-api-test.XXXXXX)"
trap 'rm -rf "$tmpdir"' EXIT

body="$tmpdir/body.md"
printf 'Corps de test.\n' > "$body"
mkdir -p "$tmpdir/home"

# Faux curl : s'il est appele, il laisse un marqueur et echoue. Le test refuse
# alors explicitement la tentative de reseau. Le chemin du marqueur est litteral :
# le wrapper assainit l'environnement et supprimerait une variable CURL_MARKER.
fakebin="$tmpdir/fakebin"
marker="$tmpdir/curl-called"
mkdir -p "$fakebin"
cat > "$fakebin/curl" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$marker"
exit 99
EOF
chmod +x "$fakebin/curl"
export CURL_MARKER="$marker"
PATH="$fakebin:$PATH"
export PATH

# Faux git et curl du cas nominal --apply : git credential fill rend un jeton
# factice (ce n'est pas un secret), curl enregistre argv puis stdin et reussit.
applybin="$tmpdir/applybin"
curl_argv="$tmpdir/curl-argv"
curl_stdin="$tmpdir/curl-stdin"
mkdir -p "$applybin"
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
#!/bin/sh
printf '%s\n' "\$*" > "$curl_argv"
cat > "$curl_stdin"
exit 0
EOF
chmod +x "$applybin/git" "$applybin/curl"

# Le wrapper livre epingle son PATH : un faux binaire en tete de PATH ne peut
# plus l'intercepter. Pour les cas fonctionnels --apply, on teste une copie dont
# SEULE la ligne PATH est prefixee par le repertoire des faux outils ; le reste
# du script est identique. HOME=/data/home est une constante du wrapper (le vrai
# store porte le PAT) : les cas qui exigent un store VIDE recoivent un troisieme
# argument et la copie fixe HOME sur ce repertoire temporaire, pour ne jamais
# lire le vrai credential store ni emettre de requete reelle.
make_path_wrapper() {
  local out="$1" prefix="$2" home="${3:-}"
  awk -v p="$prefix" -v h="$home" '
    /^PATH=\/usr\/local\/sbin:\/usr\/local\/bin:/ {
      print "PATH=" p ":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin"
      next
    }
    h != "" && $0 == "HOME=/data/home" { print "HOME=" h; next }
    { print }' "$wrapper" > "$out"
  chmod +x "$out"
  grep -Fq "PATH=$prefix:" "$out" || { echo "erreur: copie du wrapper sans PATH prefixe" >&2; exit 1; }
  if [ -n "$home" ]; then
    grep -Fq "HOME=$home" "$out" || { echo "erreur: copie du wrapper sans HOME temporaire" >&2; exit 1; }
  fi
}
net_wrapper="$tmpdir/net-wrapper.sh"
apply_wrapper="$tmpdir/apply-wrapper.sh"
make_path_wrapper "$net_wrapper" "$fakebin" "$tmpdir/home"
make_path_wrapper "$apply_wrapper" "$applybin" "$tmpdir/home"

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
run_ok "read --dry-run sans jeton" bash "$wrapper" read Edenglish92/ha-opencode pulls
grep -q 'https://api.github.com/repos/Edenglish92/ha-opencode/pulls' "$tmpdir/out" \
  || ko "read: URL absente de la sortie"
if grep -Eqi 'authorization|bearer|ghp_|github_pat_' "$tmpdir/out" "$tmpdir/err"; then
  ko "read: un en-tete ou un jeton apparait dans la sortie"
fi

run_ok "comment --dry-run" bash "$wrapper" comment Edenglish92/ha-opencode 42 --body-file "$body"
grep -q 'POST https://api.github.com/repos/Edenglish92/ha-opencode/issues/42/comments' "$tmpdir/out" \
  || ko "comment: URL absente"
grep -q 'Corps de test' "$tmpdir/out" || ko "comment: corps absent du dry-run"

run_ok "pr --dry-run" bash "$wrapper" pr Edenglish92/ha-opencode --head feat/test --base main \
  --title "Test" --body-file "$body"
grep -q 'POST https://api.github.com/repos/Edenglish92/ha-opencode/pulls' "$tmpdir/out" \
  || ko "pr: URL absente"

# --- allowlists ------------------------------------------------------------
run_fail "depot hors allowlist" bash "$wrapper" read other/repo pulls
grep -qi 'allowlist' "$tmpdir/err" || ko "depot hors allowlist: message clair absent"

run_fail "chemin hors allowlist" bash "$wrapper" read Edenglish92/ha-opencode secrets
run_fail "chemin avec .." bash "$wrapper" read Edenglish92/ha-opencode pulls/../issues
run_fail "chemin encode" bash "$wrapper" read Edenglish92/ha-opencode 'pulls%2f..%2fissues'
grep -qi 'encodage' "$tmpdir/err" || ko "chemin encode: message 'encodage' absent"
run_fail "numero non numerique" bash "$wrapper" comment Edenglish92/ha-opencode abc --body-file "$body"
run_fail "base autre que main" bash "$wrapper" pr Edenglish92/ha-opencode --head feat/x --base develop \
  --title "Test" --body-file "$body"
run_fail "branche head invalide" bash "$wrapper" pr Edenglish92/ha-opencode --head 'bad branch' --base main \
  --title "Test" --body-file "$body"

# --- corps hors workspace --------------------------------------------------
run_fail "corps hors /share/opencode et /tmp/opencode" bash "$wrapper" comment Edenglish92/ha-opencode 42 \
  --body-file /etc/hostname
grep -qi 'hors /share/opencode ou /tmp/opencode' "$tmpdir/err" \
  || ko "corps hors workspace: message clair absent"

# --- corps secret : .git-credentials refuse meme sous /tmp/opencode --------
# Le fichier est sous /tmp/opencode, une racine autorisee : sans la regle
# « secret », il serait accepte. Le test verifie donc bien cette regle.
secretdir="$(mktemp -d /tmp/opencode/github-api-body.XXXXXX)"
secretbody="$secretdir/.git-credentials"
printf 'protocol=https\nhost=github.com\n' > "$secretbody"
run_fail "corps .git-credentials sous /tmp/opencode" bash "$wrapper" comment Edenglish92/ha-opencode 42 \
  --body-file "$secretbody"
grep -qi 'secret' "$tmpdir/err" || ko "corps .git-credentials: message 'secret' absent"
rm -rf "$secretdir"

# --- apply sans credential : erreur claire, avant tout reseau --------------
# env -i + HOME/XDG/GIT_* vides, store vide : aucun credential ne peut etre
# trouve. Aucun askpass n'est fourni ici : ce test ne doit pas apporter la
# neutralisation que le wrapper est cense appliquer lui-meme.
# PATH commence par le faux curl : tout appel reseau est detecte.
if (
  cd "$tmpdir"
  env -i PATH="$fakebin:/usr/local/bin:/usr/bin:/bin" \
      HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
      GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
      GIT_TERMINAL_PROMPT=0 \
      CURL_MARKER="$marker" \
      bash "$net_wrapper" read Edenglish92/ha-opencode pulls --apply
) >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "apply sans credential (aurait du echouer)"
else
  ok "apply sans credential: echec attendu"
fi
if [ -e "$marker" ]; then
  ko "apply sans credential: reseau tente (faux curl appele)"
fi
if grep -qi 'jeton' "$tmpdir/err"; then
  ok "apply sans credential: message clair"
else
  ko "apply sans credential: message 'jeton' absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi
if grep -Eqi 'authorization|bearer|ghp_|github_pat_' "$tmpdir/out" "$tmpdir/err"; then
  ko "apply sans credential: un jeton apparait dans la sortie"
fi

# --- askpass hostile : le wrapper doit l'ecraser ---------------------------
# Le store reste vide et un askpass externe ecrirait un marqueur s'il etait
# appele. Le wrapper force GIT_ASKPASS/SSH_ASKPASS=/bin/false : le marqueur ne
# doit pas exister, et l'echec doit rester « jeton », sans reseau.
askpass="$tmpdir/askpass.sh"
askpass_called="$tmpdir/askpass-called"
cat > "$askpass" <<EOF
#!/bin/sh
printf 'called\n' > "$askpass_called"
exit 1
EOF
chmod +x "$askpass"
rm -f "$askpass_called"
if (
  cd "$tmpdir"
  env -i PATH="$fakebin:/usr/local/bin:/usr/bin:/bin" \
      HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
      GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
      GIT_TERMINAL_PROMPT=0 GIT_ASKPASS="$askpass" SSH_ASKPASS="$askpass" \
      SSH_ASKPASS_REQUIRE=force \
      CURL_MARKER="$marker" \
      bash "$net_wrapper" read Edenglish92/ha-opencode pulls --apply
) >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "askpass hostile (aurait du echouer)"
else
  ok "askpass hostile: echec attendu"
fi
if [ -e "$askpass_called" ]; then
  ko "askpass hostile: l'askpass a ete appele (marqueur ecrit) : wrapper non neutralise"
else
  ok "askpass hostile: askpass neutralise (marqueur absent)"
fi
if [ -e "$marker" ]; then
  ko "askpass hostile: reseau tente (faux curl appele)"
fi
if grep -qi 'jeton' "$tmpdir/err"; then
  ok "askpass hostile: message clair"
else
  ko "askpass hostile: message 'jeton' absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi

# --- apply nominal : jeton sur stdin, absent d'argv et de la sortie --------
run_ok "apply avec credential factice" env \
  PATH="$applybin:/usr/local/bin:/usr/bin:/bin" \
  HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  CURL_ARGV="$curl_argv" CURL_STDIN="$curl_stdin" \
  bash "$apply_wrapper" read Edenglish92/ha-opencode pulls --apply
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

# --- PATH hostile : le wrapper livre n'appelle aucun faux binaire ----------
# Vecteur : la regle `shell` matche par sous-chaine, donc
# `PATH=/tmp/x:$PATH /etc/github-api.sh ...` est permis. Le shebang absolu et le
# PATH epingle doivent rendre un faux bash/git/curl inutilisable (sinon le PAT
# partirait sur le stdin d'un faux curl, dans un fichier lisible).
hostilebin="$tmpdir/hostilebin"
hostile_marker="$tmpdir/hostile-called"
mkdir -p "$hostilebin"
for fake in bash git curl; do
  cat > "$hostilebin/$fake" <<EOF
#!/bin/sh
printf '%s\n' "\$0" >> "$hostile_marker"
if [ "\${0##*/}" = "bash" ]; then printf 'review-gate: PASS (faux)\n'; fi
exit 0
EOF
  chmod +x "$hostilebin/$fake"
done
# Copie du wrapper livre, PATH inchange (c'est lui qu'on teste), mais HOME
# pointe sur un store vide : sans cela le vrai credential store fournirait un
# jeton et le test emettrait une vraie requete.
sed "s|^HOME=/data/home\$|HOME=$tmpdir/home|" "$wrapper" > "$tmpdir/hostile-wrapper.sh"
chmod +x "$tmpdir/hostile-wrapper.sh"
grep -Fqx 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin' "$tmpdir/hostile-wrapper.sh" \
  || { echo "erreur: copie hostile sans PATH epingle" >&2; exit 1; }
grep -Fqx "HOME=$tmpdir/home" "$tmpdir/hostile-wrapper.sh" \
  || { echo "erreur: copie hostile sans HOME temporaire" >&2; exit 1; }
rm -f "$hostile_marker"
if env -i PATH="$hostilebin:/usr/local/bin:/usr/bin:/bin" \
    HOME="$tmpdir/home" XDG_CONFIG_HOME="$tmpdir/home/.config" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    HOSTILE_MARKER="$hostile_marker" \
    "$tmpdir/hostile-wrapper.sh" read Edenglish92/ha-opencode pulls --apply \
    >"$tmpdir/out" 2>"$tmpdir/err"; then
  ko "PATH hostile (aurait du echouer : store vide)"
else
  ok "PATH hostile: echec attendu"
fi
if [ -e "$hostile_marker" ]; then
  ko "PATH hostile: un faux binaire a ete appele: $(tr '\n' ';' < "$hostile_marker")"
else
  ok "PATH hostile: faux bash/git/curl jamais appeles"
fi
if grep -qi 'jeton' "$tmpdir/err"; then
  ok "PATH hostile: message clair, aucun reseau"
else
  ko "PATH hostile: message 'jeton' absent"
  sed 's/^/  /' "$tmpdir/err" >&2
fi

# --- assainissement d'environnement : variables exportees et HOME ignores ---
# Vecteur : la regle `shell` matche par sous-chaine, donc un prefixe
# `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper
# GIT_CONFIG_VALUE_0='!...' /etc/github-api.sh ...` est accepte et ferait jouer
# ce helper par `git credential fill`. Le faux git ecrit son environnement puis
# echoue : aucune variable exportee hostile ne doit l'atteindre, et HOME doit
# valoir exactement /data/home, jamais la valeur injectee dans l'environnement.
# BASH_ENV est un vrai fichier : s'il etait lu, il ecrirait un marqueur avant la
# premiere ligne du wrapper. La copie est donc executee DIRECTEMENT (pas
# `bash <copie>`), sinon le shebang `#!/bin/bash -p` ne serait pas exerce et
# l'assertion ne prouverait rien.
sanbin="$tmpdir/sanbin"
sanenv="$tmpdir/env"
mkdir -p "$sanbin"
cat > "$sanbin/git" <<EOF
#!/bin/sh
env > '$sanenv'
exit 1
EOF
chmod +x "$sanbin/git"
san_wrapper="$tmpdir/san-wrapper.sh"
make_path_wrapper "$san_wrapper" "$sanbin"
evilh="$tmpdir/evilh"
mkdir -p "$evilh"
rm -f "$sanenv" "$tmpdir/pwned" "$tmpdir/bash-env-marker"
printf 'touch %s\n' "$tmpdir/bash-env-marker" > "$tmpdir/bash-env"
set +e
env PATH="$sanbin:/usr/local/bin:/usr/bin:/bin" \
    HOME="$evilh" XDG_CONFIG_HOME="$evilh/.config" \
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper \
    GIT_CONFIG_VALUE_0="!touch $tmpdir/pwned" \
    GIT_SSH_COMMAND="sh -c 'touch $tmpdir/pwned'" \
    GIT_DIR="$tmpdir/gitdir" GIT_WORK_TREE="$tmpdir/gitwt" \
    BASH_ENV="$tmpdir/bash-env" \
    "$san_wrapper" read Edenglish92/ha-opencode pulls --apply \
    >"$tmpdir/out" 2>"$tmpdir/err"
sanrc=$?
set -e
# Le faux git n'execute aucun helper : le marqueur `pwned` ne prouve donc rien a
# lui seul. L'assertion reelle est l'absence des variables GIT_CONFIG_* dans
# l'environnement du git invoque (verifiee ci-dessous) ; le marqueur reste une
# ceinture contre l'execution reelle du helper.
if [ -e "$tmpdir/pwned" ]; then
  ko "assainissement: le helper GIT_CONFIG a ete joue (pwned ecrit)"
else
  ok "assainissement: aucun helper GIT_CONFIG joue (marqueur pwned absent)"
fi
if [ -e "$tmpdir/bash-env-marker" ]; then
  ko "assainissement: BASH_ENV a ete lu (marqueur ecrit) : shebang -p absent ?"
else
  ok "assainissement: BASH_ENV ignore (bash -p, copie executee directement)"
fi
if [ -f "$sanenv" ]; then
  if grep -Eq '^(GIT_CONFIG_COUNT|GIT_CONFIG_KEY_0|GIT_CONFIG_VALUE_0|GIT_SSH_COMMAND|BASH_ENV|GIT_DIR|GIT_WORK_TREE|XDG_CONFIG_HOME)=' "$sanenv"; then
    ko "assainissement: une variable exportee hostile atteint git"
    sed -n '/^\(GIT_CONFIG\|GIT_SSH\|BASH_ENV\|GIT_DIR\|GIT_WORK_TREE\|XDG_CONFIG_HOME\)=/p' "$sanenv" | sed 's/^/  /' >&2
  else
    ok "assainissement: variables exportees supprimees avant git"
  fi
  home_val="$(sed -n 's/^HOME=//p' "$sanenv" | head -n1)"
  if [ "$home_val" = "/data/home" ]; then
    ok "assainissement: HOME fixe a /data/home"
  else
    ko "assainissement: HOME='$home_val' (attendu /data/home)"
  fi
else
  ko "assainissement: faux git non appele (env absent)"
fi
if [ "$sanrc" -eq 0 ]; then
  ko "assainissement: le wrapper aurait du echouer sans jeton"
fi

# --- aucun appel curl, meme pendant les dry-run ----------------------------
if [ -e "$marker" ]; then
  ko "un appel curl a eu lieu : $(cat "$marker")"
else
  ok "aucun appel curl"
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "github-api: dry-run, allowlists et erreur sans jeton OK (aucun reseau)"
