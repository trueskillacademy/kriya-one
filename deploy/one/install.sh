#!/bin/sh
# Kriya One installer for macOS and Linux: native only, it runs straight on this computer (no VM). It reads the release
# (latest.json on GitHub Releases, the same one Kriya's self-updater reads, and its SHA256SUMS) over HTTPS from the
# pinned release hosts only (no redirect to any other host), checks the app's SHA-256 against both before anything
# changes, unpacks it into ~/Kriya/app/<version>, and hands over to deploy/one/kriya-native.sh: a new instance is
# installed (Node.js if needed, the app's dependencies, the background service, Linux: the sandbox set-up question);
# a running one waits for a reply in progress, restarts from the new app (kriya-native.sh restart, NAT-UPG2) and the
# old app comes back if the new one doesn't answer. Run it again at any time: the same version running is left as is.
#   curl -fsSL https://getkriya.in/install.sh | sh
#   curl -fsSL https://getkriya.in/install.sh | sh -s -- [options]
#   (.sh blocked at work? curl -fsSL https://getkriya.in/kriya.txt -o kriya.txt && sh kriya.txt)
# Options:
#   --name NAME        instance name (default: assistant); several can live side by side
#   --port PORT        panel port (default: the first free pair from 8810: PORT and PORT+100, the canvas)
#   --bind ADDR        address to listen on (default: 127.0.0.1)
#   --data DIR         Kriya data folder (default: ~/Kriya, or $KRIYA_DIR)
#   --share SPEC       share a folder with the assistant: PATH[:NAME][:ro] (repeatable)
#   --https MODE       other devices: tailscale (HTTPS on your tailnet), local[:HOST] (Caddy, a local CA), domain
#                      (as saved in Settings → Devices) or off
#   --model-url URL    a local model server (Ollama, llama.cpp, vLLM…) the setup offers as the engine; --model NAME
#   --version X.Y.Z    install that release instead of the newest
#   --no-open          don't open the app window at the end
#   --app / --no-app   Linux: install (or don't offer) the Kriya One desktop app, an AppImage in
#                      ~/.local/share/kriya-one with an app menu entry (asked when there is a display and a terminal)
#   --check            only check this computer (Node.js, the OS sandbox) and change nothing
#   --rollback         go back to the version before the last update: its app AND the light backup of your data taken
#                      just before that update (NAT-UPDBACKUP1; the data as it is now is moved aside, never deleted)
#   --uninstall        stop and remove the service (keeps your data; add --purge to remove it too)
#   --progress FILE    each step as a JSON line (Settings → Updates → "Update now", server/linuxupdate.mjs)
#   --resume           finish an update that was cut off after it began to change this computer, or go back
# Before every update over an installed instance, a light backup of its important pieces (memory, skills, settings,
# automations, approvals, chat and session state, tool configs; not canvas history, workspaces or caches) goes to
# ~/Kriya/<name>/update-backups (the last 3 kept): server/updatebackup.mjs.
# Env: KRIYA_UPDATE_MANIFEST_URL (another manifest; its host is allowed too), KRIYA_APP_ROOT (use this unpacked app),
#      KRIYA_UPDATE_BACKUP=0 (update without the light backup).
set -eu

REPO_URL="https://github.com/trueskillacademy/kriya-one"
say() { printf '\033[1m%s\033[0m\n' "$*"; }
# NAT-LINUXUPD1: --progress FILE: { phase, text, done, total, at } per line, as install-app.sh writes it.
jstr() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\000-\037'; }
step() { # step PHASE TEXT [DONE TOTAL]
  [ -z "${PROGRESS:-}" ] || printf '{"phase":"%s","text":"%s","done":%s,"total":%s,"at":%s}\n' "$1" "$(jstr "$2")" "${3:-0}" "${4:-0}" "$(date +%s)" >>"$PROGRESS" || true
}
die() { printf 'kriya-one install: %s\n' "$*" >&2; step "${DIE_AS:-failed}" "$*"; exit 1; }

NAME=assistant PORT="" BIND="" KDIR="${KRIYA_DIR:-$HOME/Kriya}" VERSION="" HTTPS="" ACTION=install PURGE="" NO_OPEN=""
SHARES="" MODEL_URL="" MODEL_NAME="" DESKTOP_APP="" PROGRESS="" RESUME=""
while [ $# -gt 0 ]; do
  case "$1" in --*=*) _o="$1"; shift; set -- "${_o%%=*}" "${_o#*=}" "$@" ;; esac
  case "$1" in
    --name) NAME="${2:?--name NAME}"; shift 2 ;;
    --port) PORT="${2:?--port PORT}"; shift 2 ;;
    --bind) BIND="${2:?--bind ADDR}"; shift 2 ;;
    --data) KDIR="${2:?--data DIR}"; shift 2 ;;
    --share) SHARES="${SHARES}${SHARES:+
}${2:?--share PATH[:NAME][:ro]}"; shift 2 ;;
    --https) HTTPS="${2:?--https tailscale|off}"; shift 2 ;;
    --version) VERSION="${2:?--version X.Y.Z}"; shift 2 ;;
    --model-url) MODEL_URL="${2:?--model-url URL}"; shift 2 ;;
    --model) MODEL_NAME="${2:?--model NAME}"; shift 2 ;;
    --no-open) NO_OPEN=1; shift ;;
    --check) ACTION=check; shift ;;
    --uninstall) ACTION=uninstall; shift ;;
    --rollback) ACTION=rollback; shift ;;
    --purge) PURGE=1; shift ;;
    --progress) PROGRESS="${2:?--progress FILE}"; shift 2 ;;
    --resume) RESUME=1; shift ;;
    --app) DESKTOP_APP=yes; shift ;;
    --no-app) DESKTOP_APP=no; shift ;;
    -h|--help) sed -n '2,35p' "$0" 2>/dev/null || true; exit 0 ;;
    *) die "unknown option: $1 (--help lists them)" ;;
  esac
done
printf '%s\n' "$NAME" | grep -Eq '^[a-z0-9][a-z0-9-]{0,30}$' || die "--name: a-z, 0-9 and -, up to 31 characters"
[ -z "$PORT" ] || printf '%s\n' "$PORT" | grep -Eq '^[0-9]{4,5}$' || die "--port: a number from 1024 to 65000"
[ -z "$MODEL_URL" ] || printf '%s\n' "$MODEL_URL" | grep -Eq '^https?://[^[:space:]]+$' || die "--model-url: an http(s) address"
[ -z "$VERSION" ] || printf '%s\n' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || die "--version: X.Y.Z"
case "$HTTPS" in ''|tailscale|local|local:?*|domain|off) ;; *) die "--https: tailscale, local, local:HOST, domain or off" ;; esac
case "${KRIYA_NATIVE_OS:-$(uname -s)}" in
  Darwin) PLATFORM=darwin ;;
  Linux) PLATFORM=linux ;;
  *) die "this installer is for macOS and Linux; on Windows run: irm https://getkriya.in/install.ps1 | iex (or kriya-win.txt if .ps1 is blocked)" ;;
esac
case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) die "unsupported processor: $(uname -m)" ;; esac
case "$KDIR" in "~"*) KDIR="$HOME${KDIR#\~}" ;; /*) ;; *) KDIR="$(pwd)/$KDIR" ;; esac

# HTTPS only, from these hosts only (GitHub Releases serve their files from its two download hosts), plus the
# manifest's own host when KRIYA_UPDATE_MANIFEST_URL names another. Plain http only to this computer (a test channel).
PINNED="github.com objects.githubusercontent.com release-assets.githubusercontent.com getkriya.in kriya-ai.web.app"
MIRROR_HOST="kriya-ai.web.app" USED_MIRROR=""
host_of() { printf '%s' "$1" | sed -n 's#^[A-Za-z][A-Za-z0-9+.-]*://\([^/:?#@]*\).*#\1#p' | tr '[:upper:]' '[:lower:]'; }
mirror_url() { case "$1" in https://getkriya.in/*|https://getkriya.in) printf 'https://%s%s\n' "$MIRROR_HOST" "${1#https://getkriya.in}" ;; *) return 1 ;; esac; }
is_html_block() {
  case "$(printf '%s' "${2:-}" | tr '[:upper:]' '[:lower:]')" in text/html*) return 0 ;; esac
  # Bytes, not letters (LC_ALL=C): a package is no text, and the Mac's tr stops at it with "Illegal byte sequence".
  head -c 512 "$1" 2>/dev/null | LC_ALL=C tr -d '\000' | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C grep -Eq '^[[:space:]]*(<!doctype[[:space:]]+html|<html([[:space:]>]|$))'
}
url_ok() {
  _h=$(host_of "$1")
  [ -n "$_h" ] || return 1
  case "$1" in
    https://*) case " $PINNED $(host_of "${KRIYA_UPDATE_MANIFEST_URL:-}") " in *" $_h "*) return 0 ;; esac ;;
    http://*) case "$_h" in 127.0.0.1|localhost) return 0 ;; esac ;;
  esac
  return 1
}
# get URL FILE: one request; a connection that stalls or is cut off is tried again (3 times), never waited for forever.
get() {
  _try=1 FETCH_ERR=""
  while :; do
    _rc=0
    _r=$(curl -sS --retry 3 --connect-timeout 20 ${KRIYA_MAX_TIME_S:+--max-time "$KRIYA_MAX_TIME_S"} --speed-limit 1024 --speed-time "${KRIYA_STALL_S:-60}" -o "$2" --max-redirs 0 -w '%{http_code}|%{redirect_url}|%{content_type}' "$1") || _rc=$?
    case "$_rc" in
      0) return 0 ;;
      18|52|55|56) [ "$_try" -lt 3 ] || { FETCH_ERR="the connection was lost while downloading $1: nothing was changed"; return 1; } ;;
      28) FETCH_ERR="the connection was lost while downloading $1: nothing was changed"; return 1 ;;
      *) FETCH_ERR="couldn't reach $1"; return 1 ;;
    esac
    _try=$((_try + 1))
    sleep "${KRIYA_POLL_S:-2}"
  done
}
fetch_one() { # fetch_one URL FILE: each redirect followed by hand, and only to an allowed host
  _u=$1 _n=0 FETCH_ERR=""
  while :; do
    url_ok "$_u" || { FETCH_ERR="refused $_u: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere"; return 1; }
    get "$_u" "$2" || return 1
    case "$_r" in *"|"*) _code=${_r%%|*} _rest=${_r#*|} _loc=${_rest%%|*} _ct=${_rest#*|} ;; *) _code=${_r%% *} _loc=${_r#* } _ct="" ;; esac
    case "$_code" in
      301|302|303|307|308) _n=$((_n + 1)); [ "$_n" -le 5 ] || { FETCH_ERR="too many redirects from $1"; return 1; }; _u=$_loc ;;
      200) if is_html_block "$2" "$_ct"; then rm -f "$2"; FETCH_ERR="refused $_u: got an HTML page instead of a Kriya file (blocked by a firewall?)"; return 1; fi; return 0 ;;
      *) FETCH_ERR="HTTP $_code from $_u"; return 1 ;;
    esac
  done
}
fetch() { # fetch URL FILE: tries getkriya.in, and if unreachable/blocked falls back once to kriya-ai.web.app
  command -v curl >/dev/null 2>&1 || die "curl is needed"
  _target=$1
  if [ -n "$USED_MIRROR" ] && _m=$(mirror_url "$_target"); then _target=$_m; fi
  fetch_one "$_target" "$2" && return 0
  if [ -z "$USED_MIRROR" ] && _m=$(mirror_url "$_target"); then
    USED_MIRROR=1; say "getkriya.in could not be reached; trying $MIRROR_HOST instead."
    fetch_one "$_m" "$2" && return 0
  fi
  die "$FETCH_ERR"
}
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else die "sha256sum or shasum is needed to check the download"; fi
}
port_busy() {
  { command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q "[:.]$1 "; } ||
    { command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
}
# The ports other instances here saved (kriya-one.env), running or not: a stopped one would clash when it starts.
saved_ports() { for _e in "$KDIR"/*/kriya-one.env; do [ -f "$_e" ] && sed -n 's/^KRIYA_ONE_\(CANVAS_\)\{0,1\}PORT=["'\'']*\([0-9]*\).*/\2/p' "$_e"; done 2>/dev/null | tr '\n' ' '; }
# The first port P from 8810 (to 8899) with P and P+100 free here (a new instance only: one installed keeps its own).
free_pair() {
  _p=8810 _taken=" $(saved_ports) "
  while [ "$_p" -lt 8900 ]; do
    case "$_taken" in *" $_p "*|*" $((_p + 100)) "*) ;; *) if ! port_busy "$_p" && ! port_busy $((_p + 100)); then echo "$_p"; return 0; fi ;; esac
    _p=$((_p + 1))
  done
  return 1
}
envval() { sed -n "s/^$1=[\"']*\([^\"']*\).*/\1/p" "$ENVF" 2>/dev/null | head -1; }
healthz() { curl -fsS -m 3 "http://127.0.0.1:$OLD_PORT/healthz" 2>/dev/null || true; }
field() { printf '%s' "$2" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" | head -1; }
real_dir() { (CDPATH='' cd -- "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"; }
# The version an app folder is (its VERSION file, else package.json).
app_version() { tr -d ' \r\n' <"$1/VERSION" 2>/dev/null || sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1/package.json" 2>/dev/null | head -1; }
# Node.js for the light backup: the instance's own (KRIYA_NODE_BIN, ~/Kriya/engine/node), else the one on the PATH.
node_bin() {
  for _n in "${KRIYA_NODE_BIN:-}" "$KDIR/engine/node/bin/node"; do [ -z "$_n" ] || [ ! -x "$_n" ] || { echo "$_n"; return 0; }; done
  command -v node 2>/dev/null
}
# light_backup FROM_VERSION TO_VERSION FROM_APP: before an update; stops the update when it fails (nothing changed yet).
light_backup() {
  [ "${KRIYA_UPDATE_BACKUP:-1}" != 0 ] || { say "KRIYA_UPDATE_BACKUP=0: updating without the light backup of your data"; return 0; }
  _nb=$(node_bin) || die "no Node.js for the light backup before the update: nothing was changed (KRIYA_UPDATE_BACKUP=0 updates without it)"
  _cli=""
  for _a in "$APP" "$3"; do [ -n "$_cli" ] || [ ! -f "$_a/server/updatebackup.mjs" ] || _cli="$_a/server/updatebackup.mjs"; done
  if [ -z "$_cli" ]; then say "This version has no light backup (server/updatebackup.mjs): updating without it"; return 0; fi
  "$_nb" "$_cli" create --inst "$KDIR/$NAME" --from-version "${1:-unknown}" --to-version "$2" --from-app "$3" --reason "install.sh update" ||
    die "the light backup of your data before the update failed (see above): nothing was changed (KRIYA_UPDATE_BACKUP=0 updates without it)"
  B_ID=$("$_nb" "$_cli" latest --inst "$KDIR/$NAME" --field id 2>/dev/null || true)
}

# ---------------------------------------------------------------- this instance: new, ours, or Kriya One 0.4's
ENVF="$KDIR/$NAME/kriya-one.env" OLD_APP="" OLD_PORT="" RUNNING=""
if [ -f "$ENVF" ] && grep -q '^KRIYA_ONE_IMAGE=' "$ENVF" && ! grep -q '^KRIYA_RUNTIME=native' "$ENVF"; then
  [ "$ACTION" = check ] || die "$KDIR/$NAME belongs to Kriya One 0.4 (the image-based install, port $(envval KRIYA_ONE_PORT)), and this one won't change or reuse it.
  To keep both: run this again with another name, e.g.  sh -s -- --name kriya
  To move over: remove it (kriya-one uninstall; its files stay), move its folder aside (mv \"$KDIR/$NAME\"
  \"$KDIR/$NAME-0.4\"; your memory files stay in its data/master/memory), run this again, then sign in again."
elif [ -f "$ENVF" ]; then
  OLD_APP=$(envval KRIYA_APP_ROOT) OLD_PORT=$(envval KRIYA_ONE_PORT)
  [ -z "$OLD_PORT" ] || [ -z "$(healthz)" ] || RUNNING=1
fi

# ---------------------------------------------------------------- NAT-LNX2: the Linux desktop app (AppImage)
# When the release's SHA256SUMS lists Kriya-One-<version>-linux-<arch>.AppImage: --app installs it, --no-app never
# asks, else asked on a terminal with a display; one installed earlier is kept up to date. It goes to
# ~/.local/share/kriya-one with an app menu entry (no sudo; the app adds its icon at first start). The .deb is the
# alternative for Debian/Ubuntu.
APPIMG="${XDG_DATA_HOME:-$HOME/.local/share}/kriya-one/Kriya-One.AppImage"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
want_desktop_app() {
  [ "$PLATFORM" = linux ] && [ "$ACTION" = install ] && [ -f "${TMP:-}/SHA256SUMS" ] && [ "$DESKTOP_APP" != no ] || return 1
  [ "$DESKTOP_APP" != yes ] && [ ! -f "$APPIMG" ] || return 0
  [ ! -x "${KRIYA_LINUX_APP_DIR:-/opt/kriya-one}/kriya-one" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 1
  _ans=n
  if { [ -r /dev/tty ] && : </dev/tty; } 2>/dev/null; then
    printf 'Also install the Kriya One desktop app (its own window, in your app menu)? [Y/n] ' >/dev/tty
    read -r _ans </dev/tty || _ans=n
  fi
  case "$_ans" in ''|y|Y|yes|Yes) return 0 ;; esac
  say "The Kriya One desktop app (its own window, in your app menu), later: run this again with  sh -s -- --app"
  return 1
}
install_desktop_app() {
  _f="Kriya-One-$REL-linux-$ARCH.AppImage"
  _want=$(awk -v f="$_f" '($2 == f || $2 == "*" f) && length($1) == 64 { print $1; exit }' "$TMP/SHA256SUMS")
  [ -n "$_want" ] || { say "Kriya One $REL has no desktop app for linux-$ARCH: the background service and the browser only."; return 0; }
  if [ ! -f "$APPIMG" ] || [ "$(sha256 "$APPIMG")" != "$_want" ]; then
    say "Kriya One $REL: downloading the desktop app ($_f)"
    fetch "${URL%/*}/$_f" "$TMP/app.AppImage" # next to the app download: this version's, even if latest moves
    [ "$(sha256 "$TMP/app.AppImage")" = "$_want" ] || die "the desktop app's SHA-256 doesn't match the release's SHA256SUMS: it was not installed"
    mkdir -p "${APPIMG%/*}" "$APPS" && chmod 0755 "$TMP/app.AppImage" && mv -f "$TMP/app.AppImage" "$APPIMG"
  fi
  # The entry the app writes itself (desktop/lib.mjs appImageDesktopEntry); a person's own entry is kept.
  if ! [ -f "$APPS/kriya-one.desktop" ] || grep -q '^X-Kriya-AppImage=1' "$APPS/kriya-one.desktop"; then
    printf '[Desktop Entry]\nType=Application\nName=Kriya One\nGenericName=AI assistant\nExec="%s" %%U\nIcon=kriya-one\nTerminal=false\nCategories=Utility;\nStartupWMClass=kriya-one\nX-AppImage-Version=%s\nX-Kriya-AppImage=1\n' "$APPIMG" "$REL" >"$APPS/kriya-one.desktop"
  fi
  say "Checked (SHA-256): the Kriya One desktop app $REL is in your app menu. It opens its own window; your assistant keeps running in the background."
}
# ---------------------------------------------------------------- the swap's facts (NAT-LINUXUPD1)
# From the moment an update over a running instance changes something until it is finished or undone, what it needs to
# finish or go back is in <instance>/update/swap (one KEY=value a line). An update killed in between is taken up again
# from there (--resume): the new app is started again, or, once going back had begun, the old one.
SWAPF="$KDIR/$NAME/update/swap"
fact() { sed -n "s/^$1=//p" "$SWAPF" 2>/dev/null | head -n 1; }
write_facts() { # write_facts new|back
  mkdir -p "${SWAPF%/*}"
  printf 'stage=%s\nrel=%s\napp=%s\nold_app=%s\nold_ver=%s\nbackup=%s\nport=%s\n' "$1" "$REL" "$APP" "$OLD_REAL" "$OLD_VER" "${B_ID:-}" "$OLD_PORT" >"$SWAPF.tmp"
  mv -f "$SWAPF.tmp" "$SWAPF"
}
if [ -n "$RESUME" ]; then
  # kriya-one.env itself may be missing: cut off while the light backup was being put back.
  [ "$ACTION" = install ] && [ -f "$SWAPF" ] || die "no update of \"$NAME\" was cut off: nothing to finish"
  REL=$(fact rel) KRIYA_APP_ROOT=$(fact app) OLD_REAL=$(fact old_app) OLD_VER=$(fact old_ver) B_ID=$(fact backup) OLD_PORT=$(fact port) RUNNING=1
  [ -n "$REL" ] && [ -n "$OLD_REAL" ] || die "$SWAPF can't be read: run the installer again"
fi

# ---------------------------------------------------------------- the app: this checkout, or the release download
APP="${KRIYA_APP_ROOT:-}"
_self=$(CDPATH='' cd -- "$(dirname -- "$0")" 2>/dev/null && pwd -P || true)
if [ -z "$APP" ] && [ -z "$VERSION" ] && [ -n "$_self" ] && { [ -f "$_self/kriya-native.sh" ] || [ -f "$_self/kriya-native" ]; } && [ -f "$_self/../../server/main.ts" ]; then
  APP=$(CDPATH='' cd -- "$_self/../.." && pwd -P) # run from a Kriya One checkout
fi
if [ -z "$APP" ] && [ "$ACTION" = install ]; then
  MANIFEST="${KRIYA_UPDATE_MANIFEST_URL:-$REPO_URL/releases/latest/download/latest.json}"
  [ -z "$VERSION" ] || MANIFEST="${KRIYA_UPDATE_MANIFEST_URL:-$REPO_URL/releases/download/v$VERSION/latest.json}"
  if [ ! -d "$KDIR" ]; then mkdir -p "$KDIR" && : >"$KDIR/.kriya-created"; fi
  mkdir -p "$KDIR/app"
  TMP=$(mktemp -d "$KDIR/app/.download.XXXXXX")
  trap 'rm -rf "$TMP"' EXIT INT TERM
  say "Kriya One: reading the release ($MANIFEST)"
  step check "Reading the release"
  fetch "$MANIFEST" "$TMP/latest.json"
  FLAT=$(tr -d ' \n\r\t' <"$TMP/latest.json")
  REL=$(printf '%s' "$FLAT" | sed -n 's/^{"version":"v\{0,1\}\([^"]*\)".*/\1/p')
  ASSET=$(printf '%s' "$FLAT" | sed -n "s/.*\"$PLATFORM-$ARCH\":{\"url\":\"\([^\"]*\)\",\"sha256\":\"\([0-9a-f]\{64\}\)\".*/\1 \2/p")
  [ -n "$REL" ] && [ -n "$ASSET" ] || die "the release has no download for $PLATFORM-$ARCH"
  printf '%s\n' "$REL" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || die "the release has no valid version"
  URL=${ASSET% *} WANT=${ASSET#* }
  url_ok "$URL" || die "refused $URL: Kriya downloads only over HTTPS from its release hosts"
  fetch "${MANIFEST%/*}/SHA256SUMS" "$TMP/SHA256SUMS"
  _sum=$(awk -v f="${URL##*/}" '($2 == f || $2 == "*" f) && length($1) == 64 { print $1; exit }' "$TMP/SHA256SUMS")
  [ -n "$_sum" ] || die "the release's SHA256SUMS has no line for ${URL##*/}: nothing was downloaded"
  [ "$_sum" = "$WANT" ] || die "the release's SHA256SUMS and latest.json disagree about ${URL##*/}: nothing was downloaded"
  APP="$KDIR/app/$REL"
  if [ -n "$RUNNING" ] && [ "$(field version "$(healthz)")" = "$REL" ] && [ "$(real_dir "$OLD_APP")" = "$(real_dir "$APP")" ]; then
    say "Kriya One $REL is already installed and running (http://127.0.0.1:$OLD_PORT)."
    if want_desktop_app; then install_desktop_app; fi
    step "done" "Kriya One $REL is already installed and running."
    exit 0
  fi
  if [ "$(cat "$APP/.release-sha256" 2>/dev/null)" != "$WANT" ] || [ ! -f "$APP/server/main.ts" ]; then
    say "Kriya One $REL: downloading"
    _size=$(printf '%s' "$FLAT" | sed -n "s/.*\"$PLATFORM-$ARCH\":{\"url\":\"[^\"]*\",\"sha256\":\"[0-9a-f]*\",\"size\":\([0-9]*\).*/\1/p")
    step download "Downloading Kriya One $REL" 0 "${_size:-0}"
    if [ -n "$PROGRESS" ]; then
      (while [ -d "$TMP" ] && [ ! -f "$TMP/got" ]; do
        [ ! -f "$TMP/app.tar.gz" ] || step download "Downloading Kriya One $REL" "$(wc -c <"$TMP/app.tar.gz" | tr -d ' ')" "${_size:-0}"
        sleep 1
      done) &
    fi
    fetch "$URL" "$TMP/app.tar.gz"
    : >"$TMP/got"
    [ -z "$PROGRESS" ] || wait
    step verify "Checking the download"
    [ "$(sha256 "$TMP/app.tar.gz")" = "$WANT" ] || die "the download's SHA-256 doesn't match the release's SHA256SUMS: nothing was installed"
    say "Checked: the download's SHA-256 matches the release's SHA256SUMS."
    if tar -tzf "$TMP/app.tar.gz" | grep -Eq '^/|(^|/)\.\.(/|$)'; then die "refused an archive with unsafe paths"; fi
    tar -xzf "$TMP/app.tar.gz" -C "$TMP"
    _root=$(find "$TMP" -mindepth 3 -maxdepth 3 -name main.ts -path '*/server/main.ts' | head -1)
    [ -n "$_root" ] || die "the download is not a Kriya One app"
    printf '%s\n' "$WANT" >"$(dirname "$(dirname "$_root")")/.release-sha256"
    [ ! -e "$APP" ] || mv "$APP" "$TMP/replaced"
    mv "$(dirname "$(dirname "$_root")")" "$APP"
  fi
fi
[ -n "$APP" ] || APP="$KDIR/app/current"
NATIVE="$APP/deploy/one/kriya-native.sh"
[ -f "$NATIVE" ] || NATIVE="$APP/deploy/one/kriya-native"

if want_desktop_app; then install_desktop_app; fi
[ -f "$NATIVE" ] || die "no Kriya One app at $APP (install it first)"

# ---------------------------------------------------------------- over a running instance: wait, restart, check
# A reply in progress is never cut short: idle twice in a row, at most 10 minutes (then it goes ahead and says so).
wait_turn() {
  _t0=$(date +%s) _idle=0
  while [ "$_idle" -lt 2 ]; do
    _h=$(healthz)
    [ -n "$_h" ] || return 0
    if [ "$(field master "$_h")" = working ]; then
      _idle=0 _s=$(($(date +%s) - _t0))
      if [ "$_s" -ge "${KRIYA_TURN_WAIT_S:-600}" ]; then say "The assistant is still replying after $((_s / 60)) min: updating now"; return 0; fi
      say "Waiting for the assistant to finish its reply · $((_s / 60)):$(printf '%02d' $((_s % 60)))"
      step turn "Waiting for the assistant to finish its reply"
    else _idle=$((_idle + 1)); fi
    sleep "${KRIYA_POLL_S:-2}"
  done
}
wait_version() { # until /healthz answers as version $1, at most KRIYA_HEALTH_TIMEOUT_S
  _t0=$(date +%s)
  _ok=0
  while [ $(($(date +%s) - _t0)) -lt "${KRIYA_HEALTH_TIMEOUT_S:-180}" ]; do
    # Three answers in a row: a version that answers once and then ends is not healthy.
    if [ "$(field version "$(healthz)")" = "$1" ]; then _ok=$((_ok + 1)); else _ok=0; fi
    [ "$_ok" -lt 3 ] || return 0
    sleep "${KRIYA_POLL_S:-2}"
  done
  return 1
}
# NAT-UPDBACKUP1: point app/current at an app folder (by its name when it sits in app/, else its full path).
point_current() {
  if [ "$(real_dir "$(dirname "$1")")" = "$(real_dir "$KDIR/app")" ]; then ln -sfn "$(basename "$1")" "$KDIR/app/current"; else ln -sfn "$1" "$KDIR/app/current"; fi
}
# native_of APP: its kriya-native.sh, or the extensionless copy when *.sh is blocked (NAT-SHALT1).
native_of() { if [ -f "$1/deploy/one/kriya-native.sh" ]; then printf '%s' "$1/deploy/one/kriya-native.sh"; else printf '%s' "$1/deploy/one/kriya-native"; fi; }
# NAT-RB2: the app the unit / plist runs. native_back: the older app $1 again, its light backup (kriya-one.env naming $1) back. Its restart (0.5.6's too) only starts the unit / plist, maybe still running the newer app: then install from $1.
supervisor_app() { _f="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/kriya-one-$NAME.service" _r='s#^ConditionPathExists=\(.*\)/server/main\.ts$#\1#p'
  [ "$PLATFORM" = linux ] || _f="${KRIYA_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}/in.getkriya.one.$NAME.plist" _r='s#^ *<string>\(.*\)/server/main\.ts</string>$#\1#p'
  [ ! -f "$_f" ] || sed -n "$_r" "$_f" | head -n 1; }
native_back() { _ran=$(supervisor_app); if [ -n "$_ran" ] && [ "$(real_dir "$_ran")" != "$(real_dir "$1")" ]; then sh "$(native_of "$1")" install --name "$NAME" --data "$KDIR" --app-root "$1" --no-open; else sh "$(native_of "$1")" restart --name "$NAME" --data "$KDIR" --app-root "$1"; fi; }
# restore_light ID: the light backup back into the instance (Kriya stopped first by the caller).
restore_light() {
  _nb=$(node_bin) || return 1
  for _a in "$APP" "$OLD_REAL" "${PREV_APP:-}"; do
    [ -n "$_a" ] && [ -f "$_a/server/updatebackup.mjs" ] || continue
    "$_nb" "$_a/server/updatebackup.mjs" restore --inst "$KDIR/$NAME" --id "$1"
    return $?
  done
  return 1
}

# ---------------------------------------------------------------- --rollback: the previous app and its light backup
if [ "$ACTION" = rollback ]; then
  [ -f "$ENVF" ] || die "no Kriya One instance \"$NAME\" in $KDIR (--name, --data)"
  OLD_REAL=$(real_dir "${OLD_APP:-$KDIR/app/current}") APP=$OLD_REAL
  _nb=$(node_bin) || die "Node.js is needed to roll back (the light backup)"
  _cli=""
  for _a in "$OLD_REAL" "$KDIR/app/current"; do [ -n "$_cli" ] || [ ! -f "$_a/server/updatebackup.mjs" ] || _cli="$_a/server/updatebackup.mjs"; done
  [ -n "$_cli" ] || die "this version has no light backup support: nothing to roll back with"
  B_ID=$("$_nb" "$_cli" latest --inst "$KDIR/$NAME" --field id) || die "no light backup from an update in $KDIR/$NAME/update-backups: nothing to roll back to"
  PREV_APP=$("$_nb" "$_cli" latest --inst "$KDIR/$NAME" --field fromApp) PREV_VER=$("$_nb" "$_cli" latest --inst "$KDIR/$NAME" --field fromVersion)
  [ -n "$PREV_APP" ] && [ -f "$PREV_APP/server/main.ts" ] && [ -f "$(native_of "$PREV_APP")" ] ||
    die "the app of Kriya One ${PREV_VER:-?} (${PREV_APP:-unknown}) is no longer on this computer: nothing was changed. Install it again with  --version ${PREV_VER:-X.Y.Z}, then run --rollback."
  [ "$(real_dir "$PREV_APP")" != "$OLD_REAL" ] || die "Kriya One ${PREV_VER:-?} is already the app of \"$NAME\" ($OLD_REAL): nothing to roll back"
  CUR_VER=$(field version "$(healthz)"); [ -n "$CUR_VER" ] || CUR_VER=$(app_version "$OLD_REAL")
  say "Kriya One: rolling \"$NAME\" back from ${CUR_VER:-the current version} to $PREV_VER (its app, and the light backup $B_ID of your data)"
  [ -z "$RUNNING" ] || wait_turn
  [ ! -f "$(native_of "$OLD_REAL")" ] || sh "$(native_of "$OLD_REAL")" stop --name "$NAME" --data "$KDIR" --app-root "$OLD_REAL" || true
  if ! "$_nb" "$_cli" restore --inst "$KDIR/$NAME" --id "$B_ID"; then
    [ -z "$RUNNING" ] || sh "$(native_of "$OLD_REAL")" restart --name "$NAME" --data "$KDIR" --app-root "$OLD_REAL" || true
    die "the light backup $B_ID could not be put back (see above): $CUR_VER keeps running, nothing else was changed"
  fi
  point_current "$PREV_APP"
  native_back "$PREV_APP" || true
  if [ -n "$RUNNING" ] && ! wait_version "$PREV_VER"; then
    die "Kriya One $PREV_VER is back with your data of $B_ID, but its server did not answer within ${KRIYA_HEALTH_TIMEOUT_S:-180} s. Logs: sh $(native_of "$PREV_APP") logs --name $NAME"
  fi
  say "Rolled back: Kriya One $PREV_VER is ${RUNNING:+running }again, with your data as it was before the update ($B_ID). What the newer version changed is in $KDIR/$NAME/update-backups/$B_ID."
  exit 0
fi

if [ "$ACTION" = install ] && [ -z "$RESUME" ] && [ -n "${REL:-}" ] && [ -f "$ENVF" ] && [ -n "$OLD_APP" ] && [ "$(real_dir "$OLD_APP")" != "$(real_dir "$APP")" ]; then
  # Gap (a), 18 Dec: KRIYA_APP_ROOT may be app/current itself. Its real folder, read before current moves, is the old app. NAT-RB2: or the one the unit / plist runs (after an unfixed rollback), so the backup's version and app agree.
  _ran=$(supervisor_app); [ -n "$_ran" ] && [ -f "$_ran/server/main.ts" ] || _ran=$OLD_APP; OLD_REAL=$(real_dir "$_ran")
  OLD_VER=$(field version "$(healthz)"); [ -n "$OLD_VER" ] || OLD_VER=$(app_version "$OLD_REAL")
  # Everything that needs the network happens before the old version stops: without it nothing was changed.
  if grep -q '^cmd_prepare()' "$NATIVE"; then
    step prepare "Getting Kriya One $REL ready"
    sh "$NATIVE" prepare --name "$NAME" --data "$KDIR" --app-root "$APP" ||
      die "Kriya One $REL could not be made ready (its parts come from the internet: is this computer online?): nothing was changed"
  fi
  [ -z "$RUNNING" ] || { wait_turn; WAITED=1; }
  step backup "Saving a light backup of your data"
  light_backup "$OLD_VER" "$REL" "$OLD_REAL"
fi
# go_back WHY: back to the old app (its real folder, never app/current: gap (a)) and, when there is one, the light
# backup: a migration the new version began is undone too. Then the old version must answer. Always ends the script.
go_back() {
  write_facts back
  step rollback "$1. Going back to Kriya One ${OLD_VER:-?}"
  _data="your data was not touched"
  if [ -n "${B_ID:-}" ]; then
    sh "$NATIVE" stop --name "$NAME" --data "$KDIR" --app-root "$APP" >/dev/null 2>&1 || true
    if restore_light "$B_ID"; then _data="your data is as it was before the update (light backup $B_ID)"; else _data="the light backup $B_ID could not be put back: see above"; fi
  fi
  point_current "$OLD_REAL"
  native_back "$OLD_REAL" || true
  if [ -n "$OLD_VER" ] && ! wait_version "$OLD_VER"; then
    die "$1. The previous version ($OLD_VER) was put back, but it doesn't answer yet; $_data. Logs: sh $(native_of "$OLD_REAL") logs --name $NAME"
  fi
  rm -f "$SWAPF"
  DIE_AS=rolled_back
  die "$1. The previous version (${OLD_VER:-?}) is back; $_data. Logs: sh $NATIVE logs --name $NAME"
}
if [ "$ACTION" = install ] && [ -n "$RUNNING" ] && [ -n "${REL:-}" ] && [ -f "$(native_of "${OLD_REAL:-$OLD_APP}")" ]; then
  OLD_REAL=${OLD_REAL:-$(real_dir "$OLD_APP")}
  OLD_VER=${OLD_VER:-$(field version "$(healthz)")}
  [ -n "${WAITED:-}" ] || [ -n "$RESUME" ] || wait_turn
  if [ -n "$RESUME" ] && [ "$(fact stage)" = back ]; then go_back "The update to Kriya One $REL was cut off"; fi
  say "Kriya One $REL: restarting \"$NAME\" from the new app (over ${OLD_VER:-the running one})"
  write_facts new
  step restart "Restarting with Kriya One $REL"
  ln -sfn "$REL" "$KDIR/app/current"
  sh "$NATIVE" restart --name "$NAME" --data "$KDIR" --app-root "$APP" || true
  step health "Checking that Kriya One $REL answers"
  wait_version "$REL" || go_back "Kriya One $REL didn't start (its server did not answer within ${KRIYA_HEALTH_TIMEOUT_S:-180} s)"
  rm -f "$SWAPF"
  say "Kriya One $REL is installed and running. ${B_ID:+A light backup of your data from before the update is in $KDIR/$NAME/update-backups/$B_ID (to go back: --rollback).}"
  step "done" "Kriya One $REL is installed and running."
  exit 0
fi
[ "$ACTION" != install ] || [ -z "${REL:-}" ] || ln -sfn "$REL" "$KDIR/app/current"

# ---------------------------------------------------------------- hand over to kriya-native.sh
set -- --name "$NAME" --data "$KDIR" --app-root "$APP"
if [ "$ACTION" = install ] && [ -z "$PORT" ] && [ ! -f "$ENVF" ]; then
  PORT=$(free_pair) || die "no free port pair from 8810 to 8899: pass --port"
fi
[ -z "$PORT" ] || set -- "$@" --port "$PORT"
[ -z "$BIND" ] || set -- "$@" --bind "$BIND"
_ifs=$IFS
IFS='
'
for _s in $SHARES; do set -- "$@" --share "$_s"; done
IFS=$_ifs
case "$ACTION" in
  check) exec sh "$NATIVE" check "$@" ;;
  uninstall)
    sh "$NATIVE" https off "$@" >/dev/null 2>&1 || true
    exec sh "$NATIVE" uninstall "$@" ${PURGE:+--purge} ;;
esac
[ -z "$NO_OPEN" ] || set -- "$@" --no-open
KRIYA_ONE_MODEL_URL="$MODEL_URL" KRIYA_ONE_MODEL="$MODEL_NAME" sh "$NATIVE" install "$@"
if [ -n "$HTTPS" ]; then
  KRIYA_HTTPS_MODE="$HTTPS" sh "$NATIVE" https "$([ "$HTTPS" = off ] && echo off || echo on)" --name "$NAME" --data "$KDIR" --app-root "$APP" ||
    say "HTTPS isn't on yet: see above, then turn it on in Settings → Devices → Open Kriya from other devices."
fi
say "Kriya One is installed on this computer. Manage it with: sh $NATIVE status|logs|restart|uninstall --name $NAME"
