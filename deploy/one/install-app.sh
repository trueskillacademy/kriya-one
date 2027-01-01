#!/bin/sh
# Kriya One app installer for macOS (NAT-INST1): puts the desktop app (Kriya One.app) in /Applications, fresh or over
# a running one, in one line (from 0.5.1 the app's Update button runs this same script, NAT-UPG3):
#   curl -fsSL https://getkriya.in/install-app.sh | bash
#   curl -fsSL https://getkriya.in/install-app.sh | bash -s -- --version 0.5.0
#   (.sh blocked at work? curl -fsSL https://getkriya.in/kriya-mac.txt -o kriya-mac.txt && bash kriya-mac.txt)
# It downloads the release's app (.zip, else .dmg) for this Mac over HTTPS from the pinned release hosts only (no
# redirect to any other host), checks its SHA-256 against the release's SHA256SUMS, checks the app inside (bundle id,
# version, build), signs it ad hoc and clears the quarantine flag (so it opens with no Gatekeeper warning), waits for a
# reply in progress, swaps it in (the old copy is kept until the new one answers), restarts Kriya's server and window
# from it, and puts the old copy back if the new one does not come up healthy. Your ~/Kriya data, settings, sign-ins
# and Keychain are never touched. Safe to run again: an installed copy of the same build is left as it is.
# Options:
#   --version X.Y.Z   that release instead of the newest      --force      reinstall the same version
#   --no-open         don't open the app at the end            --name NAME  the Kriya instance (default: assistant)
#   --data DIR        Kriya data folder (default: ~/Kriya)    --from-app   run by Kriya's own Update button (it waits
#   --progress FILE   progress as JSON lines (for the app)                  for a reply however long it takes)
#   --rollback        back to the version before the last update: its app (kept as .Kriya One.app.previous) AND the
#                     light backup of your data taken just before that update (NAT-UPDBACKUP1)
# Before every update of an installed instance, a light backup of its important pieces (memory, skills, settings,
# automations, approvals, chat and session state, tool configs; not canvas history, workspaces or caches) goes to
# ~/Kriya/<name>/update-backups (the last 3 kept; server/updatebackup.mjs). KRIYA_UPDATE_BACKUP=0 skips it.
# Env: KRIYA_CHANNEL (the release channel: the folder with latest.json and SHA256SUMS), KRIYA_RELEASE_BASE (where
# releases/download/v<X.Y.Z> are), KRIYA_APPLICATIONS (default /Applications).
# Intel Macs (x86_64) get Kriya-One-<v>-x64-unsigned.*, which needs macOS 12+; Apple silicon gets the arm64 app.
set -eu

CHANNEL="${KRIYA_CHANNEL:-https://github.com/trueskillacademy/kriya-one/releases/latest/download}"
RELEASE_BASE="${KRIYA_RELEASE_BASE:-https://github.com/trueskillacademy/kriya-one/releases/download}"
# HTTPS only, from these hosts only (GitHub Releases serve their files from its two download hosts), plus the
# channel's own host when KRIYA_CHANNEL names another. Plain http only to this computer (a local test channel).
PINNED="github.com objects.githubusercontent.com release-assets.githubusercontent.com getkriya.in kriya-ai.web.app"
NAME=assistant KDIR="${KRIYA_DIR:-$HOME/Kriya}" VERSION="" FORCE="" NO_OPEN="" FROM_APP="" PROGRESS="" ROLLBACK=""
while [ $# -gt 0 ]; do
  case "$1" in --*=*) _o="$1"; shift; set -- "${_o%%=*}" "${_o#*=}" "$@" ;; esac
  case "$1" in
    --version) VERSION="${2:?--version X.Y.Z}"; shift 2 ;;
    --name) NAME="${2:?--name NAME}"; shift 2 ;;
    --data) KDIR="${2:?--data DIR}"; shift 2 ;;
    --progress) PROGRESS="${2:?--progress FILE}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --no-open) NO_OPEN=1; shift ;;
    --from-app) FROM_APP=1; shift ;;
    --rollback) ROLLBACK=1; shift ;;
    -h|--help) sed -n '2,25p' "$0" 2>/dev/null || true; exit 0 ;;
    *) printf 'kriya-one install-app: unknown option: %s\n' "$1" >&2; exit 2 ;;
  esac
done

jstr() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }
progress() { # progress PHASE TEXT [DONE TOTAL]: the terminal line, and a JSON line for the app's Settings
  [ -z "$PROGRESS" ] || printf '{"phase":"%s","text":"%s","done":%s,"total":%s,"at":%s}\n' "$1" "$(jstr "$2")" "${3:-0}" "${4:-0}" "$(date +%s)" >>"$PROGRESS"
  [ "$1" = download ] || printf '\033[1m%s\033[0m\n' "$2"
}
die() {
  printf 'kriya-one install-app: %s\n' "$1" >&2
  [ -z "$PROGRESS" ] || printf '{"phase":"failed","text":"%s","done":0,"total":0,"at":%s}\n' "$(jstr "$1")" "$(date +%s)" >>"$PROGRESS"
  exit 1
}
printf '%s\n' "$NAME" | grep -Eq '^[a-z0-9][a-z0-9-]{0,30}$' || die "--name: a-z, 0-9 and -, up to 31 characters"
[ -z "$VERSION" ] || printf '%s\n' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || die "--version: X.Y.Z"
[ "${KRIYA_NATIVE_OS:-$(uname -s)}" = Darwin ] || die "this installs the macOS app; on Linux run: curl -fsSL https://getkriya.in/install.sh | bash (or kriya.txt if .sh is blocked)"
_m="${KRIYA_NATIVE_ARCH:-$(uname -m)}"
case "$_m" in arm64|aarch64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) die "unsupported processor: $_m" ;; esac
MACOS="${KRIYA_MACOS_VERSION:-$(sw_vers -productVersion 2>/dev/null || true)}"
# NAT-MACMIN1: the Apple-chip app's Node.js 24 needs macOS 13.5 (Info.plist LSMinimumSystemVersion): say so before downloading.
MIN_MACOS=13.5
ver_lt() { printf '%s %s\n' "$1" "$2" | awk '{ n = split($1, a, "."); m = split($2, b, "."); for (i = 1; i <= 3; i++) { x = (i <= n ? a[i] : 0) + 0; y = (i <= m ? b[i] : 0) + 0; if (x != y) exit !(x < y) } exit 1 }'; }
if [ "$ARCH" = arm64 ] && [ -n "$MACOS" ] && ver_lt "$MACOS" "$MIN_MACOS"; then
  die "Kriya One for Macs with Apple chips needs macOS $MIN_MACOS or newer; this Mac has macOS $MACOS. Update macOS (System Settings → General → Software Update), then run this again."
fi
# NAT-MACX64: the Intel Mac app (Electron 43 + Node.js 22) runs on macOS 12 and later; say so before any download.
if [ "$ARCH" = x64 ] && [ -n "$MACOS" ] && [ "${MACOS%%.*}" -lt 12 ] 2>/dev/null; then
  die "Kriya One for Intel Macs needs macOS 12 (Monterey) or newer; this Mac has macOS $MACOS. Nothing was changed."
fi
case "$KDIR" in /*) ;; *) KDIR="$HOME/${KDIR#\~/}" ;; esac
APPS="${KRIYA_APPLICATIONS:-/Applications}"
[ -w "$APPS" ] || [ -n "${KRIYA_APPLICATIONS:-}" ] || { APPS="$HOME/Applications"; mkdir -p "$APPS"; }
TARGET="$APPS/Kriya One.app" PREV="$APPS/.Kriya One.app.prev" FAILED="$APPS/.Kriya One.app.failed"
# NAT-UPDBACKUP1: the app before the last good update, kept for "Roll back" (Settings → Updates, --rollback).
PREVIOUS="$APPS/.Kriya One.app.previous"
CACHE="${KRIYA_UPDATE_CACHE:-$HOME/Library/Caches/Kriya One/updates}"
INST="$KDIR/$NAME" POLL="${KRIYA_POLL_S:-2}"

# ---------------------------------------------------------------- pinned HTTPS downloads
MIRROR_HOST="kriya-ai.web.app"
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
    https://*) case " $PINNED $(host_of "$CHANNEL") $(host_of "$RELEASE_BASE") " in *" $_h "*) return 0 ;; esac ;;
    http://*) case "$_h" in 127.0.0.1|localhost) return 0 ;; esac ;;
  esac
  return 1
}
# resolve_one URL: follow redirects one at a time, each checked against the pinned hosts; prints "URL TOTAL_BYTES".
resolve_one() {
  _u=$1 _n=0 RESOLVE_ERR=""
  while :; do
    url_ok "$_u" || { RESOLVE_ERR="refused $_u: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere"; return 1; }
    _r=$(curl -sS --connect-timeout 20 ${KRIYA_MAX_TIME_S:+--max-time "$KRIYA_MAX_TIME_S"} -o "$TMP/probe" -D "$TMP/headers" --max-redirs 0 -r 0-0 -w '%{http_code} %{redirect_url}' "$_u") || { RESOLVE_ERR="couldn't reach $_u"; return 1; }
    case "${_r%% *}" in
      301|302|303|307|308) _n=$((_n + 1)); [ "$_n" -le 5 ] || { RESOLVE_ERR="too many redirects from $1"; return 1; }; _u=${_r#* } ;;
      200|206)
        _ct=$(sed -n 's/^[Cc]ontent-[Tt]ype: *//p' "$TMP/headers" | tail -1 | tr -d '\r')
        if is_html_block "$TMP/probe" "$_ct"; then RESOLVE_ERR="refused $_u: got an HTML page instead of a Kriya file (blocked by a firewall?)"; return 1; fi
        printf '%s %s\n' "$_u" "$(sed -n 's#^[Cc]ontent-[Rr]ange: *bytes [0-9]*-[0-9]*/\([0-9]*\).*#\1#p' "$TMP/headers" | tr -d '\r')"
        return 0 ;;
      *) RESOLVE_ERR="HTTP ${_r%% *} from $_u"; return 1 ;;
    esac
  done
}
resolve() {
  _target=$1
  if [ -f "$TMP/used-mirror" ] && _m=$(mirror_url "$_target"); then _target=$_m; fi
  resolve_one "$_target" && return 0
  if [ ! -f "$TMP/used-mirror" ] && _m=$(mirror_url "$_target"); then
    : >"$TMP/used-mirror"
    printf 'kriya-one install-app: getkriya.in could not be reached; trying %s instead.\n' "$MIRROR_HOST" >&2
    resolve_one "$_m" && return 0
  fi
  die "$RESOLVE_ERR"
}
fetch() { # fetch URL FILE: a small file (latest.json, SHA256SUMS); retries once on failure
  _f=$(resolve "$1")
  if ! curl -fsS --max-redirs 0 -D "$TMP/headers" -o "$2" "${_f% *}"; then
    printf 'kriya-one install-app: download failed for %s; trying once more...\n' "$1" >&2
    curl -fsS --max-redirs 0 -D "$TMP/headers" -o "$2" "${_f% *}" ||
      die "download failed after retrying ($1): check your internet connection and run this again. Nothing was changed."
  fi
  _ct=$(sed -n 's/^[Cc]ontent-[Tt]ype: *//p' "$TMP/headers" | tail -1 | tr -d '\r')
  if is_html_block "$2" "$_ct"; then rm -f "$2"; die "refused ${_f% *}: got an HTML page instead of a Kriya file (blocked by a firewall?)"; fi
}
sha256() { if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'; else sha256sum "$1" | awk '{print $1}'; fi; }
# The signature check: none yet (no release signing key). Integrity rests on HTTPS from the pinned hosts and the
# release's SHA256SUMS. When a key exists, verify an ed25519 signature of SHA256SUMS here (or the app's Developer ID
# with codesign/spctl) and fail closed.
verify_signature() { :; }

plist_get() { # plist_get FILE KEY (PlistBuddy says "File Doesn't Exist, Will Create" on stdout: a first install has no app yet)
  [ -f "$1" ] || return 0
  if [ -x /usr/libexec/PlistBuddy ]; then /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null || true
  else sed -n "/<key>$2<\/key>/{n;s/.*<string>\(.*\)<\/string>.*/\1/p;}" "$1" 2>/dev/null | head -1; fi
}
build_of() { [ ! -f "$1/Contents/Resources/kriya/BUILD_ID" ] || tr -d ' \r\n' <"$1/Contents/Resources/kriya/BUILD_ID" 2>/dev/null || true; }

# ---------------------------------------------------------------- what runs now: Kriya's server and its window
PORT=$(sed -n 's/^KRIYA_ONE_PORT=["'\'']*\([0-9]*\).*/\1/p' "$INST/kriya-one.env" 2>/dev/null | head -1)
# 0.5.0: Kriya One 0.4 (the image-based install) owns this instance (its kriya-one.env and port): never swap over it.
if grep -q '^KRIYA_ONE_IMAGE=' "$INST/kriya-one.env" 2>/dev/null && ! grep -q '^KRIYA_RUNTIME=native' "$INST/kriya-one.env"; then
  die "$INST belongs to Kriya One 0.4 (the image-based install, port ${PORT:-8810}); this app won't change or reuse it. To move over: remove it (kriya-one uninstall; its files stay), move $INST aside (e.g. to $INST-0.4; your memory files stay in its data/master/memory), run this again, then sign in again. Nothing was changed."
fi
HZ="http://127.0.0.1:${PORT:-8810}/healthz"
# A named instance (or one in its own data folder) with no kriya-one.env is not installed yet: whatever answers on the
# default port is another Kriya, never waited for, restarted or reported as this one.
[ -f "$INST/kriya-one.env" ] || { [ "$NAME" = assistant ] && [ "$KDIR" = "$HOME/Kriya" ]; } || HZ=""
healthz() { [ -n "$HZ" ] || return 0; curl -fsS -m 3 "$HZ" 2>/dev/null || true; }
field() { printf '%s' "$2" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" | head -1; }
# shellcheck disable=SC2016 # the sed pattern escapes regex characters: no expansion wanted
shell_pids() { pgrep -f "$(printf '%s' "$TARGET/Contents/MacOS/" | sed 's/[].[*^$()+?{|\\]/\\&/g')" 2>/dev/null || true; }
alive() { for _p in $1; do kill -0 "$_p" 2>/dev/null && return 0; done; return 1; }
open_app() { open "$TARGET" >/dev/null 2>&1 || open -n "$TARGET" >/dev/null 2>&1 || true; }
restart_server() { KRIYA_NO_OPEN=1 KRIYA_ONE_NAME="$NAME" KRIYA_DIR="$KDIR" /bin/sh "$TARGET/Contents/Resources/kriya-launcher" --restart >>"$CACHE/install-app.log" 2>&1 || true; }
journal() { # the outcome, for the app's Settings (it shows a rollback); only for an instance that exists
  [ -d "$INST" ] || return 0
  mkdir -p "$INST/update"
  printf '{"status":"%s","from":"%s","to":"%s","build":"%s","reason":"%s","at":"%s"}\n' "$1" "$OLD_VER" "$V" "$NEW_BUILD" "$(jstr "${2:-}")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$INST/update/last.json"
}
# NAT-UPDBACKUP1: Node.js for the light backup (an app's own, else the one on the PATH) and its CLI in an app bundle.
node_for() { for _n in "$1/Contents/Resources/node/bin/node" "$KDIR/engine/node/bin/node"; do [ ! -x "$_n" ] || { echo "$_n"; return 0; }; done; command -v node 2>/dev/null; }
backup_cli_of() { [ -f "$1/Contents/Resources/kriya/server/updatebackup.mjs" ] && echo "$1/Contents/Resources/kriya/server/updatebackup.mjs"; }
# Stop Kriya's server before its data is put back: its LaunchAgent booted out (the launcher's --restart bootstraps it
# again from the app then in place); one started without launchd, by its PID file.
stop_server() {
  command -v launchctl >/dev/null 2>&1 && launchctl bootout "gui/$(id -u)/in.getkriya.one.$NAME" >/dev/null 2>&1 || true
  for _f in "$INST/kriya-native.pid" "$INST/kriya-server.pid"; do
    _p=$( { tr -cd '0-9' <"$_f"; } 2>/dev/null || true)
    [ -z "$_p" ] || ! ps -p "$_p" -o args= 2>/dev/null | grep -Eq 'server/main\.ts|native-start\.mjs' || kill "$_p" 2>/dev/null || true
  done
  _w=0; while [ -n "$(healthz)" ] && [ "$_w" -lt 20 ]; do sleep 0.5; _w=$((_w + 1)); done
}
# A reply in progress is never cut short: wait until the assistant is idle twice in a row. From Terminal, at most
# 10 minutes (then it goes ahead and says so); from the app's Update button, as long as it takes.
wait_turn() {
  _t0=$(date +%s) _idle=0
  while :; do
    _h=$(healthz)
    [ -n "$_h" ] || return 0
    if [ "$(field master "$_h")" = working ]; then
      _idle=0 _s=$(($(date +%s) - _t0))
      if [ -z "$FROM_APP" ] && [ "$_s" -ge "${KRIYA_TURN_WAIT_S:-600}" ]; then progress turn "The assistant is still replying after $((_s / 60)) min: updating now"; return 0; fi
      progress turn "Waiting for the assistant to finish its reply · $((_s / 60)):$(printf '%02d' $((_s % 60)))"
    else
      _idle=$((_idle + 1))
      [ "$_idle" -lt 2 ] || return 0
    fi
    sleep "$POLL"
  done
}

wait_build() { # wait_build BUILD: until /healthz answers as that build, at most KRIYA_HEALTH_TIMEOUT_S
  _t0=$(date +%s)
  while [ $(($(date +%s) - _t0)) -lt "${KRIYA_HEALTH_TIMEOUT_S:-180}" ]; do
    [ "$(field build "$(healthz)")" != "$1" ] || return 0
    sleep "$POLL"
  done
  return 1
}
# ---------------------------------------------------------------- --rollback: the previous app and its light backup
if [ -n "$ROLLBACK" ]; then
  mkdir -p "$CACHE" && chmod 700 "$CACHE"
  [ -d "$PREVIOUS" ] && [ -n "$(build_of "$PREVIOUS")" ] || die "no previous version of Kriya One is kept in $APPS (it is kept after an update from 0.5.7 on): nothing was changed"
  _node=$(node_for "$TARGET") || die "Node.js is needed to roll back (the light backup): nothing was changed"
  _cli=$(backup_cli_of "$TARGET") || _cli=$(backup_cli_of "$PREVIOUS") || die "this version has no light backup support: nothing was changed"
  B_ID=$("$_node" "$_cli" latest --inst "$INST" --field id) || die "no light backup from an update in $INST/update-backups: nothing was changed"
  B_FROM=$("$_node" "$_cli" latest --inst "$INST" --field fromVersion)
  OLD_VER=$(plist_get "$TARGET/Contents/Info.plist" CFBundleShortVersionString) V=$(plist_get "$PREVIOUS/Contents/Info.plist" CFBundleShortVersionString)
  OLD_BUILD=$(build_of "$TARGET") NEW_BUILD=$(build_of "$PREVIOUS")
  [ "$B_FROM" = "$V" ] || die "the light backup $B_ID is from Kriya One $B_FROM, but the kept app is $V: nothing was changed"
  progress rollback "Rolling back from Kriya One $OLD_VER to $V: its app, and your data as it was before the update ($B_ID)"
  WAS_UP=""
  [ -z "$(healthz)" ] || { WAS_UP=1; wait_turn; }
  OLD_PIDS=$(shell_pids)
  for _p in $OLD_PIDS; do kill -TERM "$_p" 2>/dev/null || true; done
  stop_server
  "$_node" "$_cli" restore --inst "$INST" --id "$B_ID" >>"$CACHE/install-app.log" 2>&1 || { [ -z "$WAS_UP" ] || restart_server; [ -z "$OLD_PIDS" ] || open_app; die "the light backup $B_ID could not be put back (see $CACHE/install-app.log): Kriya One $OLD_VER keeps running, nothing else was changed"; }
  rm -rf "$FAILED"
  mv "$TARGET" "$FAILED" && mv "$PREVIOUS" "$TARGET" || die "couldn't put Kriya One $V back from $PREVIOUS"
  rm -rf "$FAILED"
  [ -z "$WAS_UP" ] || restart_server
  [ -z "$OLD_PIDS" ] && [ -n "$NO_OPEN" ] || open_app
  journal rolled_back "rolled back by request to $V, with the light backup $B_ID"
  if [ -n "$WAS_UP" ] && ! wait_build "$NEW_BUILD"; then die "Kriya One $V is back with your data of $B_ID, but its server did not answer within ${KRIYA_HEALTH_TIMEOUT_S:-180} s. Logs: $INST/logs"; fi
  progress "done" "Rolled back: Kriya One $V is back, with your data as it was before the update ($B_ID). What the newer version changed is in $INST/update-backups/$B_ID."
  exit 0
fi

# ---------------------------------------------------------------- 1. the release
mkdir -p "$CACHE" && chmod 700 "$CACHE"
TMP=$(mktemp -d "$CACHE/.run.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM
rm -rf "$APPS"/.kriya-one-staged.* 2>/dev/null || true
# A .prev left over: an earlier update was cut short (power loss, Ctrl-C) after the swap, before its new version answered.
# Only a checked version is kept: the previous one goes back first (and its server, if it runs), then this run starts over.
if [ -d "$PREV" ]; then
  if [ ! -e "$TARGET" ]; then progress recover "Putting back the app an interrupted update moved aside"; mv "$PREV" "$TARGET"
  else
    progress recover "An earlier update stopped before the new version was checked: putting the previous version back first"
    rm -rf "$FAILED"; mv "$TARGET" "$FAILED" && mv "$PREV" "$TARGET" || die "couldn't put the previous version back from $PREV"
    rm -rf "$FAILED"
    [ -z "$(healthz)" ] || restart_server
  fi
fi
progress check "Kriya One: reading the release"
if [ -n "$VERSION" ]; then V=$VERSION BASE="$RELEASE_BASE/v$VERSION"; else
  fetch "$CHANNEL/latest.json" "$TMP/latest.json"
  V=$(tr -d '\n\r' <"$TMP/latest.json" | sed -n 's/^[^"]*{[[:space:]]*"version"[[:space:]]*:[[:space:]]*"v\{0,1\}\([^"]*\)".*/\1/p')
  printf '%s\n' "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || die "the release channel has no valid version: $CHANNEL/latest.json"
  BASE=$CHANNEL
fi
OLD_VER=$(plist_get "$TARGET/Contents/Info.plist" CFBundleShortVersionString)
OLD_BUILD=$(build_of "$TARGET")
fetch "$BASE/SHA256SUMS" "$TMP/SHA256SUMS"
FILE="" WANT=""
for _f in "Kriya-One-$V-$ARCH-unsigned.zip" "Kriya-One-$V-$ARCH-unsigned.dmg" "Kriya-One-$V-$ARCH-unsigned.app.tar.gz"; do
  WANT=$(awk -v f="$_f" '($2 == f || $2 == "*" f) && $1 ~ /^[0-9a-f]+$/ && length($1) == 64 { print $1; exit }' "$TMP/SHA256SUMS")
  [ -z "$WANT" ] || { FILE=$_f; break; }
done
if [ -z "$FILE" ] && [ "$ARCH" = x64 ]; then
  die "the release $V has no Intel Mac app (Kriya-One-$V-x64-unsigned.zip) in its SHA256SUMS yet: nothing was changed. Run this again later, or pick a version that has one: --version X.Y.Z"
fi
[ -n "$FILE" ] || die "the release $V has no Mac app for $ARCH in its SHA256SUMS (the release changed meanwhile? run this again)"
if [ -z "$FORCE" ] && [ "$OLD_VER" = "$V" ] && [ -n "$OLD_BUILD" ] && [ -z "$FROM_APP" ]; then
  progress "done" "Kriya One $V is already installed in $APPS"
  [ -n "$NO_OPEN" ] || open_app
  exit 0
fi

# ---------------------------------------------------------------- 2. download (resumable) and check
_r=$(resolve "$BASE/$FILE")
URL=${_r% *} TOTAL=${_r#* }
PART="$CACHE/$FILE.part"
progress download "Kriya One $V: downloading $FILE" "$( [ -f "$PART" ] && wc -c <"$PART" | tr -d ' ' || echo 0)" "${TOTAL:-0}"
printf '\033[1mKriya One %s: downloading %s\033[0m\n' "$V" "$FILE"
curl -fsS --max-redirs 0 -C - -o "$PART" "$URL" &
_cp=$!
while kill -0 "$_cp" 2>/dev/null; do
  # 2>/dev/null first: the shell opens <"$PART" left to right, and curl may not have created it yet.
  _d=$(wc -c 2>/dev/null <"$PART" | tr -d ' ' || echo 0)
  progress download "Kriya One $V: downloading" "${_d:-0}" "${TOTAL:-0}"
  [ ! -t 1 ] || printf '\r  %s of %s MB ' "$((${_d:-0} / 1048576))" "$((${TOTAL:-0} / 1048576))"
  sleep 1
done
if ! wait "$_cp"; then
  printf 'kriya-one install-app: download failed; trying once more...\n' >&2
  progress download "Kriya One $V: download failed; trying once more" 0 "${TOTAL:-0}"
  rm -f "$PART"
  curl -fsS --max-redirs 0 -D "$TMP/headers" -o "$PART" "$URL" || {
    rm -f "$PART"
    die "download failed after retrying ($URL): check your internet connection and run this again. Nothing was changed."
  }
  _ct=$(sed -n 's/^[Cc]ontent-[Tt]ype: *//p' "$TMP/headers" | tail -1 | tr -d '\r')
  if is_html_block "$PART" "$_ct"; then rm -f "$PART"; die "refused $URL: got an HTML page instead of a Kriya file (blocked by a firewall?)"; fi
fi
[ ! -t 1 ] || printf '\n'
progress verify "Checking the download (SHA-256 from the release's SHA256SUMS)"
[ "$(sha256 "$PART")" = "$WANT" ] || { rm -f "$PART"; die "the download's SHA-256 doesn't match the release's SHA256SUMS: nothing was installed"; }
PKG="$TMP/$FILE"
mv "$PART" "$PKG"
verify_signature "$PKG" "$TMP/SHA256SUMS"

# ---------------------------------------------------------------- 3. unpack next to the target and check the app
STAGE="$APPS/.kriya-one-staged.$$"
mkdir -p "$STAGE"
trap 'rm -rf "$TMP" "$STAGE"' EXIT INT TERM
case "$FILE" in
  *.zip)
    if unzip -Z1 "$PKG" 2>/dev/null | grep -Eq '^/|(^|/)\.\.(/|$)'; then die "refused an archive with unsafe paths"; fi
    ditto -x -k "$PKG" "$STAGE" ;;
  *.dmg)
    _mnt="$TMP/mnt" && mkdir -p "$_mnt"
    hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$_mnt" "$PKG" >/dev/null || die "couldn't open $FILE"
    ditto "$_mnt/Kriya One.app" "$STAGE/Kriya One.app" || { hdiutil detach "$_mnt" -quiet || true; die "couldn't copy the app out of $FILE"; }
    hdiutil detach "$_mnt" -quiet || true ;;
  *)
    if tar -tzf "$PKG" | grep -Eq '^/|(^|/)\.\.(/|$)'; then die "refused an archive with unsafe paths"; fi
    tar -xzf "$PKG" -C "$STAGE" ;;
esac
NEW="$STAGE/Kriya One.app"
[ -d "$NEW" ] || die "the download has no Kriya One.app"
[ "$(plist_get "$NEW/Contents/Info.plist" CFBundleIdentifier)" = in.getkriya.one ] || die "the download is not Kriya One (bundle id)"
[ "$(plist_get "$NEW/Contents/Info.plist" CFBundleShortVersionString)" = "$V" ] || die "the download is not Kriya One $V (its Info.plist says another version)"
NEW_BUILD=$(build_of "$NEW")
[ -n "$NEW_BUILD" ] || die "the download has no build id (Contents/Resources/kriya/BUILD_ID)"
[ -x "$NEW/Contents/MacOS/$(plist_get "$NEW/Contents/Info.plist" CFBundleExecutable)" ] || die "the download's app has no program"
[ -z "$(find "$NEW" -type l -lname '/*' 2>/dev/null | head -1)" ] || die "refused an app with a link outside itself"
# The bytes are the release's (checked above): seal exactly them with an ad hoc signature, and clear the quarantine
# flag so Gatekeeper does not stop them. Nothing unchecked is ever signed or cleared.
progress trust "Signing the app on this Mac (ad hoc) and clearing its quarantine flag"
xattr -dr com.apple.quarantine "$NEW" 2>/dev/null || true
codesign --force --deep -s - "$NEW" >/dev/null 2>&1 || die "ad hoc signing failed"
codesign --verify --deep --strict "$NEW" >/dev/null 2>&1 || die "the signed app does not verify"

# ---------------------------------------------------------------- 4. wait for a reply, swap, restart
WAS_UP=""
[ -z "$(healthz)" ] || WAS_UP=1
OLD_PIDS=$(shell_pids)
[ -z "$WAS_UP" ] || wait_turn
# NAT-UPDBACKUP1: the light backup of an installed instance's important pieces, before anything is swapped.
B_ID=""
if [ -f "$INST/kriya-one.env" ] && [ -d "$TARGET" ] && [ "${KRIYA_UPDATE_BACKUP:-1}" != 0 ]; then
  _cli=$(backup_cli_of "$NEW") || _cli=$(backup_cli_of "$TARGET") || _cli=""
  if [ -n "$_cli" ]; then
    _node=$(node_for "$TARGET") || _node=$(node_for "$NEW") || die "no Node.js for the light backup before the update: nothing was changed (KRIYA_UPDATE_BACKUP=0 updates without it)"
    progress backup "Saving a light backup of your data (memory, skills, settings, chats) before the update"
    "$_node" "$_cli" create --inst "$INST" --from-version "${OLD_VER:-unknown}" --to-version "$V" --from-app "$PREVIOUS" --reason "app update" >>"$CACHE/install-app.log" 2>&1 ||
      die "the light backup of your data before the update failed (see $CACHE/install-app.log): nothing was changed"
    B_ID=$("$_node" "$_cli" latest --inst "$INST" --field id 2>/dev/null || true)
  fi
fi
progress install "Installing Kriya One $V in $APPS${OLD_VER:+ (over $OLD_VER)}"
rm -rf "$PREV" "$FAILED"
[ ! -e "$TARGET" ] || mv "$TARGET" "$PREV" || die "couldn't move the old app aside (is $APPS writable?)"
if ! mv "$NEW" "$TARGET"; then [ ! -d "$PREV" ] || mv "$PREV" "$TARGET"; die "couldn't move the new app into $APPS: the old one is back"; fi
journal swapped
[ -z "$WAS_UP" ] || { progress restart "Restarting Kriya's server from the new app"; restart_server; }
if [ -n "$OLD_PIDS" ]; then
  # The running window sees its app replaced and relaunches from the new one (NAT-UPG3, 0.5.1); one from before that is
  # asked to quit (SIGTERM: Electron quits cleanly), then the new app is opened.
  progress restart "Restarting the Kriya One window"
  open_app
  _w=0
  while alive "$OLD_PIDS" && [ "$_w" -lt "${KRIYA_RELAUNCH_WAIT_S:-30}" ]; do sleep 1; _w=$((_w + 1)); done
  if alive "$OLD_PIDS"; then
    for _p in $OLD_PIDS; do kill -TERM "$_p" 2>/dev/null || true; done
    _w=0
    while alive "$OLD_PIDS" && [ "$_w" -lt 10 ]; do sleep 1; _w=$((_w + 1)); done
    open_app
  fi
elif [ -z "$NO_OPEN" ]; then open_app; fi

# ---------------------------------------------------------------- 5. healthy, or back to the old one
rollback() {
  progress rollback "Kriya One $V didn't start ($1): putting $OLD_VER back"
  for _p in $(shell_pids); do kill -TERM "$_p" 2>/dev/null || true; done
  sleep 1
  # NAT-UPDBACKUP1: a migration the new version began is undone too (its server stopped first).
  _data="your data was not touched"
  if [ -n "$B_ID" ]; then
    stop_server
    _cli=$(backup_cli_of "$TARGET") || _cli=$(backup_cli_of "$PREV") || _cli=/nonexistent
    if "$_node" "$_cli" restore --inst "$INST" --id "$B_ID" >>"$CACHE/install-app.log" 2>&1; then _data="your data is as it was before the update (light backup $B_ID)"; else _data="the light backup $B_ID could not be put back (see $CACHE/install-app.log)"; fi
  fi
  mv "$TARGET" "$FAILED" && mv "$PREV" "$TARGET"
  [ -z "$WAS_UP" ] || { restart_server; wait_build "$OLD_BUILD" || progress rollback "The previous version's server is still starting: see $INST/logs"; }
  [ -z "$OLD_PIDS" ] || open_app
  journal rolled_back "$1"
  die "Kriya One $V didn't start ($1). The previous version ($OLD_VER) is back; $_data."
}
if [ -n "$WAS_UP" ] || [ -f "$INST/kriya-one.env" ]; then
  progress health "Waiting for Kriya One $V to answer"
  if ! wait_build "$NEW_BUILD"; then
    _why="its server did not answer as build $NEW_BUILD within ${KRIYA_HEALTH_TIMEOUT_S:-180} s"
    if [ -d "$PREV" ]; then rollback "$_why"; fi
    die "Kriya One $V is installed, but $_why. Logs: $INST/logs"
  fi
fi
# NAT-UPDBACKUP1: the old app is kept (one copy) for "Roll back to <previous version>".
rm -rf "$FAILED" "$CACHE"/*.part
# (only with a light backup to go with it: a rollback needs both)
if [ -n "$B_ID" ] && [ -d "$PREV" ]; then rm -rf "$PREVIOUS"; mv "$PREV" "$PREVIOUS" || rm -rf "$PREV"; else rm -rf "$PREV"; fi
journal ok
progress "done" "Kriya One $V is installed${WAS_UP:+ and running}.${B_ID:+ A light backup of your data from before the update is in $INST/update-backups/$B_ID (to go back: Settings → Updates, or --rollback).}"
