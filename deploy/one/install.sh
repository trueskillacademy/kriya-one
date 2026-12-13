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
#   --uninstall        stop and remove the service (keeps your data; add --purge to remove it too)
# Env: KRIYA_UPDATE_MANIFEST_URL (another manifest; its host is allowed too), KRIYA_APP_ROOT (use this unpacked app).
set -eu

REPO_URL="https://github.com/trueskillacademy/kriya-one"
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'kriya-one install: %s\n' "$*" >&2; exit 1; }

NAME=assistant PORT="" BIND="" KDIR="${KRIYA_DIR:-$HOME/Kriya}" VERSION="" HTTPS="" ACTION=install PURGE="" NO_OPEN=""
SHARES="" MODEL_URL="" MODEL_NAME="" DESKTOP_APP=""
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
    --purge) PURGE=1; shift ;;
    --app) DESKTOP_APP=yes; shift ;;
    --no-app) DESKTOP_APP=no; shift ;;
    -h|--help) sed -n '2,26p' "$0" 2>/dev/null || true; exit 0 ;;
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
  *) die "this installer is for macOS and Linux; on Windows run: irm https://getkriya.in/install.ps1 | iex" ;;
esac
case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) die "unsupported processor: $(uname -m)" ;; esac
case "$KDIR" in "~"*) KDIR="$HOME${KDIR#\~}" ;; /*) ;; *) KDIR="$(pwd)/$KDIR" ;; esac

# HTTPS only, from these hosts only (GitHub Releases serve their files from its two download hosts), plus the
# manifest's own host when KRIYA_UPDATE_MANIFEST_URL names another. Plain http only to this computer (a test channel).
PINNED="github.com objects.githubusercontent.com release-assets.githubusercontent.com getkriya.in kriya-ai.web.app"
host_of() { printf '%s' "$1" | sed -n 's#^[A-Za-z][A-Za-z0-9+.-]*://\([^/:?#@]*\).*#\1#p' | tr '[:upper:]' '[:lower:]'; }
url_ok() {
  _h=$(host_of "$1")
  [ -n "$_h" ] || return 1
  case "$1" in
    https://*) case " $PINNED $(host_of "${KRIYA_UPDATE_MANIFEST_URL:-}") " in *" $_h "*) return 0 ;; esac ;;
    http://*) case "$_h" in 127.0.0.1|localhost) return 0 ;; esac ;;
  esac
  return 1
}
fetch() { # fetch URL FILE: each redirect followed by hand, and only to an allowed host
  command -v curl >/dev/null 2>&1 || die "curl is needed"
  _u=$1 _n=0
  while :; do
    url_ok "$_u" || die "refused $_u: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere"
    _r=$(curl -sS --retry 3 -o "$2" --max-redirs 0 -w '%{http_code} %{redirect_url}' "$_u") || die "couldn't reach $_u"
    case "${_r%% *}" in
      301|302|303|307|308) _n=$((_n + 1)); [ "$_n" -le 5 ] || die "too many redirects from $1"; _u=${_r#* } ;;
      200) return 0 ;;
      *) die "HTTP ${_r%% *} from $_u" ;;
    esac
  done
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
# Offered after the app download (the release's SHA256SUMS lists Kriya-One-<version>-linux-<arch>.AppImage): asked on
# a terminal with a display, --app installs it, --no-app never asks. An AppImage installed earlier is kept up to date.
# It goes to ~/.local/share/kriya-one/Kriya-One.AppImage with an app menu entry + icon (no sudo); the .deb is the
# alternative for Debian/Ubuntu (sudo apt install ./kriya-one_<version>_<arch>.deb).
APPIMG_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kriya-one"
APPIMG="$APPIMG_DIR/Kriya-One.AppImage"
want_desktop_app() {
  [ "$PLATFORM" = linux ] && [ "$ACTION" = install ] && [ -n "${REL:-}" ] && [ -f "${TMP:-}/SHA256SUMS" ] || return 1
  [ "$DESKTOP_APP" != no ] || return 1
  [ "$DESKTOP_APP" != yes ] || return 0
  [ ! -f "$APPIMG" ] || return 0 # installed before: update it
  [ ! -x "${KRIYA_LINUX_APP_DIR:-/opt/kriya-one}/kriya-one" ] || return 1 # the .deb is installed
  if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then return 1; fi
  if ! { [ -r /dev/tty ] && : </dev/tty; } 2>/dev/null; then
    say "Tip: the Kriya One desktop app (its own window, in your app menu): run this again with  sh -s -- --app"
    return 1
  fi
  printf 'Also install the Kriya One desktop app (its own window, in your app menu)? [Y/n] ' >/dev/tty
  _ans=""
  read -r _ans </dev/tty || _ans=n
  case "$_ans" in ''|y|Y|yes|Yes) return 0 ;; esac
  say "Not installing the desktop app. Later: run this again with  sh -s -- --app"
  return 1
}
desktop_entry() { # the same entry the app writes itself (desktop/lib.mjs appImageDesktopEntry)
  printf '[Desktop Entry]\nType=Application\nName=Kriya One\nGenericName=AI assistant\n'
  printf 'Comment=Your local AI assistant: chat, canvas, workers and voice\nExec="%s" %%U\nIcon=kriya-one\n' "$APPIMG"
  printf 'Terminal=false\nCategories=Utility;\nKeywords=AI;assistant;chat;Kriya;\nStartupWMClass=kriya-one\n'
  printf 'StartupNotify=true\nX-AppImage-Version=%s\nX-Kriya-AppImage=1\n' "$REL"
}
install_desktop_app() {
  _f="Kriya-One-$REL-linux-$ARCH.AppImage"
  _want=$(awk -v f="$_f" '($2 == f || $2 == "*" f) && length($1) == 64 { print $1; exit }' "$TMP/SHA256SUMS")
  if [ -z "$_want" ]; then
    [ "$DESKTOP_APP" != yes ] || say "Kriya One $REL has no desktop app for linux-$ARCH yet: only the background service and the browser."
    return 0
  fi
  if [ -f "$APPIMG" ] && [ "$(sha256 "$APPIMG")" = "$_want" ]; then
    say "The Kriya One desktop app $REL is already installed ($APPIMG)."
  else
    say "Kriya One $REL: downloading the desktop app ($_f)"
    fetch "${MANIFEST%/*}/$_f" "$TMP/app.AppImage"
    [ "$(sha256 "$TMP/app.AppImage")" = "$_want" ] || die "the desktop app's SHA-256 doesn't match the release's SHA256SUMS: it was not installed"
    mkdir -p "$APPIMG_DIR"
    chmod 0755 "$TMP/app.AppImage"
    mv -f "$TMP/app.AppImage" "$APPIMG"
    say "Checked: the desktop app's SHA-256 matches the release's SHA256SUMS."
  fi
  _apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  _icon="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps/kriya-one.png"
  if [ -f "$_apps/kriya-one.desktop" ] && ! grep -q '^X-Kriya-AppImage=1' "$_apps/kriya-one.desktop"; then
    say "Kept your own $_apps/kriya-one.desktop."
  else
    mkdir -p "$_apps"
    desktop_entry >"$_apps/kriya-one.desktop"
  fi
  # The icon from inside the AppImage (its runtime unpacks one file; no FUSE needed).
  _x=$(mktemp -d "$TMP/icon.XXXXXX")
  if (cd "$_x" && "$APPIMG" --appimage-extract kriya-one.png >/dev/null 2>&1) && [ -f "$_x/squashfs-root/kriya-one.png" ]; then
    mkdir -p "$(dirname "$_icon")"
    cp "$_x/squashfs-root/kriya-one.png" "$_icon"
  fi
  rm -rf "$_x"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$_apps" 2>/dev/null || true
  say "The Kriya One desktop app is in your app menu (Kriya One). It opens its own window; your assistant keeps running in the background."
}
# ---------------------------------------------------------------- the app: this checkout, or the release download
APP="${KRIYA_APP_ROOT:-}"
_self=$(CDPATH='' cd -- "$(dirname -- "$0")" 2>/dev/null && pwd -P || true)
if [ -z "$APP" ] && [ -z "$VERSION" ] && [ -n "$_self" ] && [ -f "$_self/kriya-native.sh" ] && [ -f "$_self/../../server/main.ts" ]; then
  APP=$(CDPATH='' cd -- "$_self/../.." && pwd -P) # run from a Kriya One checkout
fi
if [ -z "$APP" ] && [ "$ACTION" = install ]; then
  MANIFEST="${KRIYA_UPDATE_MANIFEST_URL:-$REPO_URL/releases/latest/download/latest.json}"
  [ -z "$VERSION" ] || MANIFEST="${KRIYA_UPDATE_MANIFEST_URL:-$REPO_URL/releases/download/v$VERSION/latest.json}"
  mkdir -p "$KDIR/app"
  TMP=$(mktemp -d "$KDIR/app/.download.XXXXXX")
  trap 'rm -rf "$TMP"' EXIT INT TERM
  say "Kriya One: reading the release ($MANIFEST)"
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
    exit 0
  fi
  if [ "$(cat "$APP/.release-sha256" 2>/dev/null)" != "$WANT" ] || [ ! -f "$APP/server/main.ts" ]; then
    say "Kriya One $REL: downloading"
    fetch "$URL" "$TMP/app.tar.gz"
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
    else _idle=$((_idle + 1)); fi
    sleep "${KRIYA_POLL_S:-2}"
  done
}
wait_version() { # until /healthz answers as version $1, at most KRIYA_HEALTH_TIMEOUT_S
  _t0=$(date +%s)
  while [ $(($(date +%s) - _t0)) -lt "${KRIYA_HEALTH_TIMEOUT_S:-180}" ]; do
    [ "$(field version "$(healthz)")" != "$1" ] || return 0
    sleep "${KRIYA_POLL_S:-2}"
  done
  return 1
}
if [ "$ACTION" = install ] && [ -n "$RUNNING" ] && [ -n "${REL:-}" ] && [ -f "$OLD_APP/deploy/one/kriya-native.sh" ]; then
  OLD_VER=$(field version "$(healthz)")
  wait_turn
  say "Kriya One $REL: restarting \"$NAME\" from the new app (over ${OLD_VER:-the running one})"
  ln -sfn "$REL" "$KDIR/app/current"
  sh "$NATIVE" restart --name "$NAME" --data "$KDIR" --app-root "$APP" || true
  if ! wait_version "$REL"; then
    ln -sfn "$(basename "$OLD_APP")" "$KDIR/app/current"
    sh "$OLD_APP/deploy/one/kriya-native.sh" restart --name "$NAME" --data "$KDIR" --app-root "$OLD_APP" || true
    die "Kriya One $REL didn't start (its server did not answer within ${KRIYA_HEALTH_TIMEOUT_S:-180} s). The previous version (${OLD_VER:-?}) is back; your data was not touched. Logs: sh $NATIVE logs --name $NAME"
  fi
  say "Kriya One $REL is installed and running. Your data in $KDIR was not touched."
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
