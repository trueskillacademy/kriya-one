#!/bin/sh
# Kriya One installer for macOS and Linux: native only, it runs straight on this computer (no VM). It downloads the release named by the
# native release manifest (latest.json on GitHub Releases, the same one Kriya's self-updater reads), checks its
# SHA-256, unpacks it into ~/Kriya/app/<version>, and hands over to deploy/one/kriya-native.sh, which installs Node.js
# if needed, the app's dependencies, the background service (launchd on macOS, systemd --user on Linux) and starts it.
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
#   --check            only check this computer (Node.js, the OS sandbox) and change nothing
#   --uninstall        stop and remove the service (keeps your data; add --purge to remove it too)
# Env: KRIYA_UPDATE_MANIFEST_URL (another manifest), KRIYA_APP_ROOT (use this unpacked app; nothing is downloaded).
set -eu

REPO_URL="https://github.com/trueskillacademy/kriya-one"
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'kriya-one install: %s\n' "$*" >&2; exit 1; }

NAME=assistant PORT="" BIND="" KDIR="${KRIYA_DIR:-$HOME/Kriya}" VERSION="" HTTPS="" ACTION=install PURGE="" NO_OPEN=""
SHARES="" MODEL_URL="" MODEL_NAME=""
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
    -h|--help) sed -n '2,21p' "$0" 2>/dev/null || true; exit 0 ;;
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

fetch() { # fetch URL FILE
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else die "curl or wget is needed"; fi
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
# The first port P from 8810 (to 8899) with P and P+100 free here (a new instance only: one installed keeps its own).
free_pair() {
  _p=8810
  while [ "$_p" -lt 8900 ]; do
    if ! port_busy "$_p" && ! port_busy $((_p + 100)); then echo "$_p"; return 0; fi
    _p=$((_p + 1))
  done
  return 1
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
  fetch "$MANIFEST" "$TMP/latest.json" || die "couldn't read the release manifest: $MANIFEST"
  FLAT=$(tr -d ' \n\r\t' <"$TMP/latest.json")
  REL=$(printf '%s' "$FLAT" | sed -n 's/^{"version":"\([^"]*\)".*/\1/p')
  ASSET=$(printf '%s' "$FLAT" | sed -n "s/.*\"$PLATFORM-$ARCH\":{\"url\":\"\([^\"]*\)\",\"sha256\":\"\([0-9a-f]\{64\}\)\".*/\1 \2/p")
  [ -n "$REL" ] && [ -n "$ASSET" ] || die "the release has no download for $PLATFORM-$ARCH"
  URL=${ASSET% *} WANT=${ASSET#* }
  case "$URL" in https://*) ;; *) die "refused a download that isn't https: $URL" ;; esac
  say "Kriya One $REL: downloading"
  fetch "$URL" "$TMP/app.tar.gz" || die "download failed: $URL"
  [ "$(sha256 "$TMP/app.tar.gz")" = "$WANT" ] || die "the download's SHA-256 doesn't match the release: nothing was installed"
  if tar -tzf "$TMP/app.tar.gz" | grep -Eq '^/|(^|/)\.\.(/|$)'; then die "refused an archive with unsafe paths"; fi
  tar -xzf "$TMP/app.tar.gz" -C "$TMP"
  _root=$(find "$TMP" -mindepth 3 -maxdepth 3 -name main.ts -path '*/server/main.ts' | head -1)
  [ -n "$_root" ] || die "the download is not a Kriya One app"
  APP="$KDIR/app/$REL"
  rm -rf "$APP"
  mv "$(dirname "$(dirname "$_root")")" "$APP"
  ln -sfn "$REL" "$KDIR/app/current"
fi
[ -n "$APP" ] || APP="$KDIR/app/current"
NATIVE="$APP/deploy/one/kriya-native.sh"
[ -f "$NATIVE" ] || die "no Kriya One app at $APP (install it first)"

# ---------------------------------------------------------------- hand over to kriya-native.sh
set -- --name "$NAME" --data "$KDIR" --app-root "$APP"
if [ "$ACTION" = install ] && [ -z "$PORT" ] && [ ! -f "$KDIR/$NAME/kriya-one.env" ]; then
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
