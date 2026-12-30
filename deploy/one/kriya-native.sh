#!/bin/sh
# D13 · Kriya Native Manager (Linux + macOS): Kriya One runs straight on this computer, no VM.
# Manages native Node.js Kriya One instances under ~/Kriya/<name>/:
#   - Linux: systemd --user service units (kriya-one-<name>.service)
#   - macOS: launchd LaunchAgent plists (~/Library/LaunchAgents/in.getkriya.one.<name>.plist)
# Falls back cleanly to PID + log file management when systemd/launchd GUI domain is unavailable.
#
# Usage:
#   sh deploy/one/kriya-native.sh <install|start|stop|restart|status|logs|uninstall|unit|plist|check|https|funnel|sandbox-*> [options]
#   Options: --name NAME --port PORT --bind ADDR --data DIR --app-root DIR --share SPEC --memory SIZE --tasks-max N --unguarded --no-agents --no-systemd --no-launchd --follow
set -eu

OS_NAME=${KRIYA_NATIVE_OS:-$(uname -s)}
if [ "$OS_NAME" = Darwin ]; then
  PATH="${PATH}:/opt/homebrew/bin:/usr/local/bin"
fi
if [ -n "${HOME:-}" ]; then
  PATH="${KRIYA_DIR:-$HOME/Kriya}/bin:${PATH}:$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.claude/local"
fi
export PATH

say() { printf '\033[1m%s\033[0m\n' "$*"; }
note() { printf '%s\n' "$*"; }
warn() { printf 'kriya-native: %s\n' "$*" >&2; }
die() { printf 'kriya-native: %s\n' "$*" >&2; exit 1; }

self_path() {
  _s=$0
  case "$_s" in */*) ;; *) [ -f "$_s" ] || _s=$(command -v -- "$_s" 2>/dev/null || printf '%s' "$0") ;; esac
  printf '%s/%s\n' "$(CDPATH='' cd -- "$(dirname -- "$_s")" && pwd -P)" "$(basename -- "$_s")"
}
self_name() {
  _n=$(basename -- "$0" 2>/dev/null || printf 'kriya-native.sh')
  case "$_n" in ''|sh|bash|dash|-*) _n=kriya-native.sh ;; esac
  printf '%s\n' "$_n"
}

usage() {
  printf 'Kriya Native launcher for Linux & macOS (runs straight on this computer).\n'
  printf 'Usage: sh %s <command> [options]\n' "$(self_name)"
  cat <<'EOF'

Commands:
  install      Create ~/Kriya/<name>/, write kriya-one.env & systemd unit (Linux) / launchd plist (macOS), and start Kriya One
  start        Start a native Kriya One instance
  open         Wait for /healthz and open Kriya One: the Kriya One desktop app when installed, else a standalone
               browser app window (Chrome/Chromium/Brave/Edge --app=)
  stop         Stop a native Kriya One instance cleanly (and end its tmux sessions)
  restart      Restart a native Kriya One instance
  status       Show instance status, /healthz, PID, and idle RSS
  logs         Show recent logs (--follow to stream)
  unit         Print the generated Linux systemd --user unit (kriya-one-<name>.service)
  plist        Print the generated macOS launchd LaunchAgent plist (in.getkriya.one.<name>.plist)
  recover      Put back the previous version if an update was cut off mid-swap (start does this by itself)
  prepare      Install what this version needs before the old one is stopped (install.sh runs it during an update)
  check        Check Node >= 22.6 (24+ recommended), tmux, jq, and OS native guard (Linux bwrap/AppArmor or macOS Seatbelt)
  uninstall    Stop and remove the systemd unit / launchd plist (keeps data in ~/Kriya/<name> unless --purge)
  https on|off HTTPS for other devices as chosen in Settings → Remote access & network (Tailscale serve; Caddy for a local CA or own domain)
  funnel on|off  Webhooks through Tailscale Funnel (only /kriya-<name>/hooks goes public)
  sandbox-status   Linux: why Kriya's sandbox (bubblewrap) works or not (the AppArmor userns switch, the profile, the probe)
  sandbox-setup    Linux: check it, and when Ubuntu 24.04+ blocks it, explain and offer the one-time fix (asks first)
  sandbox-enable   Linux, as root (sudo): install Kriya's own bwrap copy + an AppArmor profile allowing only it
  sandbox-disable  Linux, as root (sudo): remove that profile and copy
  import-services FILE  Bring the services of an old services.json (or registry.json) into this Kriya One: what a move
               to 0.5 needs (its services live in .one/registry.json); while Kriya runs at once, else at its next start

Options:
  --name NAME        Instance name (default: assistant)
  --port PORT        Panel port (default: 8810; canvas on PORT+100)
  --bind ADDR        Bind address (default: 127.0.0.1)
  --data DIR         Base data directory (default: ~/Kriya or $KRIYA_DIR)
  --app-root DIR     Path to Kriya One checkout/bundle (default: auto-detected from script location)
  --share SPEC       Shared folder PATH[:NAME][:ro] (repeatable)
  --memory SIZE      Optional Linux systemd MemoryMax (e.g. 4G, 50%)
  --tasks-max N      Linux worker scope TasksMax (default: 4096)
  --unguarded        Explicitly opt into unguarded workers if OS sandbox is unavailable
  --no-agents        Start panel/canvas server only (no agent sessions)
  --no-systemd       Manage via PID/log file instead of systemd --user (Linux)
  --no-launchd       Manage via PID/log file instead of launchd LaunchAgent (macOS)
  --no-open          With install: do not open the app window automatically
  --follow, -f       Follow logs
  --purge            With uninstall: also remove ~/Kriya/<name>

(Works under any name, e.g. copied as kriya-native without .sh if policy blocks *.sh.)
EOF
}

check_name() {
  printf '%s\n' "$1" | grep -Eq '^[a-z0-9][a-z0-9-]{0,30}$' || die "invalid --name '$1' (a-z, 0-9, -, up to 31 chars)"
}

check_port() {
  printf '%s\n' "$1" | grep -Eq '^[0-9]{4,5}$' && [ "$1" -ge 1024 ] && [ "$1" -le 65000 ] || die "invalid --port '$1' (1024-65000)"
}

expand_home() {
  # shellcheck disable=SC2088 # matching literal leading "~/" prefix before expanding
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "${1#~/}" ;;
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$(pwd)" "$1" ;;
  esac
}

NODE_DIST_URL="${KRIYA_NODE_DIST_URL:-https://nodejs.org/dist}"

# NAT-MACX64: Node.js 24's darwin-x64 build needs macOS 13.5 (its Mach-O minos); an Intel Mac below 13.5 (macOS 12
# Monterey on a 2017 MacBook Air) gets Node.js 22 LTS instead, the same build the Intel Mac app bundles (built for
# macOS 11.0). The server runs on Node >= 22.6.
NODE_LTS22=22.24.0
old_intel_mac() {
  [ "$OS_NAME" = Darwin ] || return 1
  case "${KRIYA_NATIVE_ARCH:-$(uname -m)}" in x86_64|amd64) ;; *) return 1 ;; esac
  _mv="${KRIYA_MACOS_VERSION:-$(sw_vers -productVersion 2>/dev/null || true)}"
  _mj=${_mv%%.*}
  _mr=${_mv#*.}
  [ "$_mr" != "$_mv" ] || _mr=0
  _mn=${_mr%%.*}
  case "$_mj" in ''|*[!0-9]*) return 1 ;; esac
  case "$_mn" in ''|*[!0-9]*) _mn=0 ;; esac
  [ "$_mj" -lt 13 ] || { [ "$_mj" -eq 13 ] && [ "$_mn" -lt 5 ]; }
}
if old_intel_mac; then NODE_DEFAULT=$NODE_LTS22 NODE_MIN_MAJOR=22; else NODE_DEFAULT=24.24.0 NODE_MIN_MAJOR=24; fi
NODE_VERSION="${KRIYA_NODE_VERSION:-$NODE_DEFAULT}"
# Pinned SHA-256s (as scripts/package-macos-native.sh pins the bundle's): the download must match the pin AND
# nodejs.org's SHASUMS256.txt. Archives without a pin are checked against SHASUMS256.txt only.
node_pin() {
  case "$1" in
    node-v22.24.0-darwin-x64.tar.gz) echo c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741 ;;
    *) echo '' ;;
  esac
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
  else
    die "need sha256sum, shasum, or openssl to verify Node.js SHA-256"
  fi
}

download_file_once() {
  _url="$1"
  _dest="$2"
  case "$_url" in
    file://*)
      cp "${_url#file://}" "$_dest"
      ;;
    *)
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$_url" -o "$_dest"
      elif command -v wget >/dev/null 2>&1; then
        wget -qO "$_dest" "$_url"
      else
        die "need curl or wget to download $_url"
      fi
      ;;
  esac
}

download_file() {
  if download_file_once "$1" "$2"; then return 0; fi
  case "$1" in file://*) return 1 ;; esac
  warn "download failed for $1; trying once more..."
  download_file_once "$1" "$2"
}

prepend_path_dir() {
  _dir="$1"
  [ -n "$_dir" ] && [ -d "$_dir" ] || return 0
  case ":$PATH:" in
    *":$_dir:"*) ;;
    *) PATH="$_dir:$PATH"; export PATH ;;
  esac
}

node_major_of() {
  _nv=$("$1" -v 2>/dev/null || true)
  _nv=${_nv#v}
  _nmaj=${_nv%%.*}
  case "$_nmaj" in ''|*[!0-9]*) printf '0\n' ;; *) printf '%s\n' "$_nmaj" ;; esac
}

# Prefer bundled app node ($APP_ROOT/../node/bin/node) or private $KDIR/engine/node/bin/node without downloading.
prefer_local_node() {
  if [ -n "${KRIYA_NODE_BIN:-}" ] && [ -x "$KRIYA_NODE_BIN" ]; then
    prepend_path_dir "$(CDPATH='' cd -- "$(dirname -- "$KRIYA_NODE_BIN")" && pwd -P)"
    return 0
  fi
  if [ -n "$APP_ROOT" ] && [ -x "$APP_ROOT/../node/bin/node" ]; then
    prepend_path_dir "$(CDPATH='' cd -- "$APP_ROOT/../node/bin" && pwd -P)"
    return 0
  fi
  if [ -x "$KDIR/engine/node/bin/node" ]; then
    _eng_maj=$(node_major_of "$KDIR/engine/node/bin/node")
    if [ "$_eng_maj" -ge "$NODE_MIN_MAJOR" ]; then
      prepend_path_dir "$KDIR/engine/node/bin"
      return 0
    fi
  fi
  return 1
}

# Ensure a standalone Node.js 24 binary is on PATH (zero Homebrew, zero apt, zero sudo); Node.js 22 LTS on an Intel
# Mac below macOS 13.5 (NODE_MIN_MAJOR 22, see old_intel_mac):
#   1. Explicit KRIYA_NODE_BIN (supports caller-forced Node 22.6..22.17)
#   2. Bundled $APP_ROOT/../node/bin/node (inside Kriya One.app)
#   3. Private $KDIR/engine/node/bin/node (>= NODE_MIN_MAJOR)
#   4. Existing system node (>= NODE_MIN_MAJOR)
#   5. Auto-download & SHA-256-verify official standalone Node.js tarball (NODE_VERSION) into $KDIR/engine/node/
ensure_node() {
  if prefer_local_node; then
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    _sys_maj=$(node_major_of "$(command -v node)")
    if [ "$_sys_maj" -ge "$NODE_MIN_MAJOR" ]; then
      return 0
    fi
    if [ "${KRIYA_NO_NODE_DOWNLOAD:-0}" = 1 ]; then
      return 0
    fi
  elif [ "${KRIYA_NO_NODE_DOWNLOAD:-0}" = 1 ]; then
    die "Node.js >= $NODE_MIN_MAJOR is required (auto-download disabled via KRIYA_NO_NODE_DOWNLOAD=1)"
  fi

  case "$OS_NAME" in
    Darwin) _os_tag=darwin ;;
    Linux) _os_tag=linux ;;
    *) die "unsupported OS '$OS_NAME' for standalone Node.js download" ;;
  esac
  _arch_raw=${KRIYA_NATIVE_ARCH:-$(uname -m)}
  case "$_arch_raw" in
    arm64|aarch64) _arch_tag=arm64 ;;
    x86_64|amd64) _arch_tag=x64 ;;
    *) die "unsupported architecture '$_arch_raw' for standalone Node.js download" ;;
  esac

  _ver=${NODE_VERSION#v}
  _tgz="node-v${_ver}-${_os_tag}-${_arch_tag}.tar.gz"
  _base="${NODE_DIST_URL%/}/v${_ver}"
  _engine_dir="$KDIR/engine"
  _node_dest="$_engine_dir/node"
  ensure_kdir
  mkdir -p "$_engine_dir"
  _tmp_dir=$(mktemp -d "$_engine_dir/.node-dl.XXXXXX")
  _sums="$_tmp_dir/SHASUMS256.txt"
  _archive="$_tmp_dir/$_tgz"

  warn "downloading standalone Node.js v${_ver} (${_os_tag}-${_arch_tag}) into $_node_dest..."
  if ! download_file "$_base/SHASUMS256.txt" "$_sums" || ! download_file "$_base/$_tgz" "$_archive"; then
    rm -rf "$_tmp_dir"
    die "failed to download Node.js v${_ver} from $_base/$_tgz after retrying: check your internet connection and run this again. Nothing was changed."
  fi

  _expected=$(awk -v f="$_tgz" '$2 == f || $2 == ("./" f) { print tolower($1); exit }' "$_sums")
  if [ -z "$_expected" ]; then
    rm -rf "$_tmp_dir"
    die "could not find $_tgz in SHASUMS256.txt"
  fi
  _actual=$(sha256_file "$_archive")
  if [ "$_actual" != "$_expected" ]; then
    rm -rf "$_tmp_dir"
    die "SHA-256 mismatch for $_tgz: expected $_expected, got $_actual"
  fi
  _pinned=$(node_pin "$_tgz")
  if [ -n "$_pinned" ] && [ "$_actual" != "$_pinned" ]; then
    rm -rf "$_tmp_dir"
    die "SHA-256 of $_tgz is not Kriya's pinned one: expected $_pinned, got $_actual"
  fi
  warn "verified Node.js SHA-256: $_actual${_pinned:+ (pinned)}"

  _inner="node-v${_ver}-${_os_tag}-${_arch_tag}"
  mkdir -p "$_tmp_dir/stage/bin"
  if ! tar -xzf "$_archive" -C "$_tmp_dir" "$_inner/bin/node"; then
    rm -rf "$_tmp_dir"
    die "failed to extract $_inner/bin/node from $_tgz"
  fi
  cp "$_tmp_dir/$_inner/bin/node" "$_tmp_dir/stage/bin/node"
  chmod 0755 "$_tmp_dir/stage/bin/node"
  if tar -xzf "$_archive" -C "$_tmp_dir" "$_inner/lib/node_modules/npm" >/dev/null 2>&1; then
    mkdir -p "$_tmp_dir/stage/lib/node_modules"
    cp -R -P "$_tmp_dir/$_inner/lib/node_modules/npm" "$_tmp_dir/stage/lib/node_modules/npm"
    for _cli in npm-cli.js npx-cli.js; do
      [ ! -f "$_tmp_dir/stage/lib/node_modules/npm/bin/$_cli" ] || chmod 0755 "$_tmp_dir/stage/lib/node_modules/npm/bin/$_cli"
    done
  fi
  for _nb in npm npx; do
    if tar -xzf "$_archive" -C "$_tmp_dir" "$_inner/bin/$_nb" >/dev/null 2>&1; then
      cp -P "$_tmp_dir/$_inner/bin/$_nb" "$_tmp_dir/stage/bin/$_nb"
      [ -L "$_tmp_dir/stage/bin/$_nb" ] || chmod 0755 "$_tmp_dir/stage/bin/$_nb"
    fi
  done
  if tar -xzf "$_archive" -C "$_tmp_dir" "$_inner/LICENSE" >/dev/null 2>&1; then
    cp "$_tmp_dir/$_inner/LICENSE" "$_tmp_dir/stage/LICENSE"
  fi

  rm -rf "$_node_dest"
  mv "$_tmp_dir/stage" "$_node_dest"
  rm -rf "$_tmp_dir"
  prepend_path_dir "$_node_dest/bin"
  warn "installed standalone Node.js v${_ver} at $_node_dest/bin/node (zero system dependencies)"
}

# Node 22.6..22.17 (and 23.0..23.5) need --experimental-strip-types to execute .ts directly (default in 22.18+ / 23.6+ / 24+).
ensure_node_strip_types() {
  command -v node >/dev/null 2>&1 || return 0
  _nv=$(node -v 2>/dev/null || true)
  _nv=${_nv#v}
  _nmaj=${_nv%%.*}
  _nrest=${_nv#*.}
  _nmin=${_nrest%%.*}
  case "$_nmaj" in ''|*[!0-9]*) return 0 ;; esac
  case "$_nmin" in ''|*[!0-9]*) return 0 ;; esac
  if [ "$_nmaj" -lt 22 ] || { [ "$_nmaj" -eq 22 ] && [ "$_nmin" -lt 6 ]; }; then
    die "Node.js >= 22.6 is required (24+ recommended; found v$_nv)"
  fi
  _need_strip=0
  if [ "$_nmaj" -eq 22 ] && [ "$_nmin" -ge 6 ] && [ "$_nmin" -le 17 ]; then
    _need_strip=1
  elif [ "$_nmaj" -eq 23 ] && [ "$_nmin" -lt 6 ]; then
    _need_strip=1
  fi
  if [ "$_need_strip" = 1 ]; then
    case " ${NODE_OPTIONS:-} " in
      *" --experimental-strip-types "*) ;;
      *) NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--experimental-strip-types" ;;
    esac
    case " ${NODE_OPTIONS:-} " in
      *" --no-warnings "*) ;;
      *) NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--no-warnings" ;;
    esac
    export NODE_OPTIONS
  fi
}

default_app_root() {
  _self_dir=$(dirname -- "$(self_path)")
  _cand=$(CDPATH='' cd -- "$_self_dir/../.." 2>/dev/null && pwd -P || true)
  # Run from <app>.prev (an update cut off between its two renames left only the backup): the app root is <app>.
  case "$_cand" in
    *.prev) if [ -f "$_cand/server/main.ts" ] && [ ! -f "${_cand%.prev}/server/main.ts" ]; then _cand=${_cand%.prev}; fi ;;
  esac
  if [ -n "$_cand" ] && { [ -f "$_cand/server/main.ts" ] || [ -f "$_cand.prev/server/main.ts" ]; }; then
    printf '%s\n' "$_cand"
  else
    printf '%s\n' "${KRIYA_APP_ROOT:-}"
  fi
}

# NAT-FV1 F4 (specs/nativeUpdater.qnt AlwaysBootable): the self-updater moves APP_ROOT to APP_ROOT.prev, then the new
# build to APP_ROOT. A crash between the two leaves no server/main.ts to run, so no server can roll anything back:
# the launcher puts APP_ROOT.prev back before Node starts. The server then marks the update interrupted
# (server/nativeupdater.ts recoverInterruptedSwap). Nothing to do (0) when APP_ROOT has its app.
restore_interrupted_update() {
  [ -n "$APP_ROOT" ] || return 0
  [ ! -f "$APP_ROOT/server/main.ts" ] || return 0
  [ -f "$APP_ROOT.prev/server/main.ts" ] || return 0
  if [ -e "$APP_ROOT" ]; then
    mv -f "$APP_ROOT" "$APP_ROOT.failed-$(date +%s)" || die "cannot move the incomplete $APP_ROOT aside"
  fi
  mv "$APP_ROOT.prev" "$APP_ROOT" || die "cannot put the previous version back from $APP_ROOT.prev"
  warn "an update was cut off mid-swap: the previous version was put back in $APP_ROOT"
  # update-pending.json says so (the server would find it out at its boot too: .prev gone while pending).
  _upf="${INSTDIR:-}/update-pending.json"
  if [ -n "${INSTDIR:-}" ] && [ -f "$_upf" ] && command -v node >/dev/null 2>&1; then
    # shellcheck disable=SC2016 # the JavaScript is single-quoted on purpose
    node -e 'const fs = require("fs"); const f = process.argv[1]; const s = JSON.parse(fs.readFileSync(f, "utf8"));
if (s.status === "pending") { s.status = "interrupted"; s.interruptedAt = new Date().toISOString();
  s.reason = `update ${s.toVersion} was cut off mid-swap; the launcher put ${s.fromVersion} back`;
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 }); fs.renameSync(`${f}.tmp`, f); }' "$_upf" || true
  fi
}

cmd_recover() {
  restore_interrupted_update
  if [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/server/main.ts" ]; then
    note "app: $APP_ROOT"
  else
    die "no Kriya One app in ${APP_ROOT:-(unknown: pass --app-root DIR)} nor in its .prev backup"
  fi
}

systemd_user_ok() {
  [ "$OS_NAME" = Linux ] || return 1
  [ "${NO_SYSTEMD:-0}" != 1 ] || return 1
  command -v systemctl >/dev/null 2>&1 || return 1
  systemctl --user show-environment >/dev/null 2>&1
}

launchd_domain() { printf 'gui/%s\n' "$(id -u)"; }
plist_label() { printf 'in.getkriya.one.%s\n' "$NAME"; }
plist_file() { printf '%s/%s.plist\n' "${KRIYA_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}" "$(plist_label)"; }

launchd_ok() {
  [ "$OS_NAME" = Darwin ] || return 1
  [ "${NO_LAUNCHD:-0}" != 1 ] || return 1
  [ "${NO_SYSTEMD:-0}" != 1 ] || return 1
  command -v launchctl >/dev/null 2>&1 || return 1
  launchctl print "$(launchd_domain)" >/dev/null 2>&1
}

unit_name() { printf 'kriya-one-%s.service\n' "$NAME"; }
unit_file() { printf '%s/systemd/user/%s\n' "${XDG_CONFIG_HOME:-$HOME/.config}" "$(unit_name)"; }
pid_file() { printf '%s/kriya-native.pid\n' "$INSTDIR"; }
log_file() { printf '%s/logs/server.log\n' "$INSTDIR"; }
err_log_file() { printf '%s/logs/server.err.log\n' "$INSTDIR"; }

env_quote() {
  _val="$1"
  case "$_val" in
    ""|*[[:space:]\$\"\\\'\#\|\;\&\(\)]*)
      printf "'%s'" "$(printf '%s' "$_val" | sed "s/'/'\\\\''/g")"
      ;;
    *)
      printf '%s' "$_val"
      ;;
  esac
}

env_unquote() {
  _val="$1"
  case "$_val" in
    \'*\')
      _val=${_val#\'}
      _val=${_val%\'}
      printf '%s' "$_val" | sed "s/'\\\\''/'/g"
      ;;
    \"*\")
      _val=${_val#\"}
      _val=${_val%\"}
      printf '%s' "$_val"
      ;;
    *)
      printf '%s' "$_val"
      ;;
  esac
}

# 0.5.0: Kriya One 0.4 (the image-based install) keeps the same ~/Kriya/<name>/kriya-one.env (KRIYA_ONE_IMAGE, no
# KRIYA_RUNTIME=native) and port. This script never rewrites, starts, stops or removes such an instance.
refuse_old_instance() {
  [ -f "$ENVFILE" ] && grep -q '^KRIYA_ONE_IMAGE=' "$ENVFILE" && ! grep -q '^KRIYA_RUNTIME=native' "$ENVFILE" || return 0
  die "$INSTDIR belongs to Kriya One 0.4 (the image-based install, port $(sed -n 's/^KRIYA_ONE_PORT=//p' "$ENVFILE" | head -1)); this won't change or reuse it.
  To keep both: use another name (--name kriya).
  To move over: remove it (kriya-one uninstall; its files stay), move $INSTDIR aside (e.g. to $INSTDIR-0.4; your
  memory files stay in its data/master/memory), run this again, then sign in again."
}

load_native_env() {
  [ -f "$ENVFILE" ] || return 1
  while IFS= read -r _line; do
    case "$_line" in ""|\#*) continue ;; esac
    _k=${_line%%=*}
    _v=$(env_unquote "${_line#*=}")
    case "$_k" in
      KRIYA_APP_ROOT) [ -n "$APP_ROOT_SET" ] || APP_ROOT="$_v" ;;
      KRIYA_ONE_PORT) [ -n "$PORT_SET" ] || PORT="$_v" ;;
      KRIYA_ONE_BIND) [ -n "$BIND_SET" ] || BIND="$_v" ;;
      KRIYA_NATIVE_MEMORY_MAX) [ -n "$MEMORY_SET" ] || MEMORY="$_v" ;;
      KRIYA_NATIVE_TASKS_MAX) [ -n "$TASKS_SET" ] || TASKS_MAX="$_v" ;;
      KRIYA_ONE_SHARES) [ -n "$SHARES_SET" ] || SHARES="$_v" ;;
      KRIYA_NATIVE_GUARD) [ "$_v" != unguarded ] || UNGUARDED=1 ;;
      UPA_NO_AGENTS) [ "$_v" != 1 ] || NO_AGENTS=1 ;;
    esac
  done <"$ENVFILE"
  return 0
}

ensure_kdir() {
  if [ ! -d "$KDIR" ]; then
    mkdir -p "$KDIR"
    : >"$KDIR/.kriya-created"
  fi
}

save_native_env() {
  ensure_kdir
  mkdir -p "$INSTDIR" "$INSTDIR/agent/.one" "$INSTDIR/agent/state" "$INSTDIR/shared" "$INSTDIR/logs"
  chmod 700 "$INSTDIR/agent/.one" "$INSTDIR/agent/state"
  (
    umask 077
    {
      echo "# Kriya One Native \"$NAME\" — generated by kriya-native.sh on $(date '+%Y-%m-%d %H:%M')"
      echo "KRIYA_RUNTIME=native"
      echo "KRIYA_MODE=one"
      echo "KRIYA_APP_ROOT=$(env_quote "$APP_ROOT")"
      echo "KRIYA_ONE_NAME=$(env_quote "$NAME")"
      echo "KRIYA_ONE_PORT=$PORT"
      echo "KRIYA_ONE_CANVAS_PORT=$((PORT + 100))"
      echo "KRIYA_ONE_BIND=$(env_quote "$BIND")"
      echo "KRIYA_ONE_NETWORK=host"
      echo "KRIYA_DIR=$(env_quote "$KDIR")"
      echo "KRIYA_AGENT_ROOT=$(env_quote "$INSTDIR/agent")"
      echo "UPA_HOME=$(env_quote "$INSTDIR/agent")"
      echo "KRIYA_SHARED_ROOT=$(env_quote "$INSTDIR/shared")"
      echo "UPA_SHARED_DIR=$(env_quote "$INSTDIR/shared")"
      echo "UPA_NODE_MODULES=$(env_quote "$APP_ROOT/node_modules")"
      echo "UPA_FILE_ROOTS=$(env_quote "$INSTDIR/shared")"
      echo "UPA_HOST=$(env_quote "$BIND")"
      echo "UPA_PORT=$PORT"
      echo "UPA_CANVAS_PORT=$((PORT + 100))"
      echo "UPA_TMUX_SOCKET=$(env_quote "kriya-one-$NAME")"
      [ -z "$SHARES" ] || echo "KRIYA_ONE_SHARES=$(env_quote "$SHARES")"
      [ -z "$MEMORY" ] || echo "KRIYA_NATIVE_MEMORY_MAX=$(env_quote "$MEMORY")"
      [ -z "$TASKS_MAX" ] || echo "KRIYA_NATIVE_TASKS_MAX=$TASKS_MAX"
      [ "$UNGUARDED" != 1 ] || echo "KRIYA_NATIVE_GUARD=unguarded"
      [ "$NO_AGENTS" != 1 ] || echo "UPA_NO_AGENTS=1"
      # The installer's --model-url / --model: the setup's Engine step offers that local model (server/one.ts).
      [ -z "${KRIYA_ONE_MODEL_URL:-}" ] || echo "KRIYA_ONE_MODEL_URL=$(env_quote "$KRIYA_ONE_MODEL_URL")"
      [ -z "${KRIYA_ONE_MODEL:-}" ] || echo "KRIYA_ONE_MODEL=$(env_quote "$KRIYA_ONE_MODEL")"
    } >"$ENVFILE.tmp"
  )
  chmod 600 "$ENVFILE.tmp"
  mv -f "$ENVFILE.tmp" "$ENVFILE"
}

write_systemd_unit() {
  _uf=$(unit_file)
  mkdir -p "$(dirname "$_uf")"
  _node=$(command -v node)
  [ -n "$_node" ] || die "node not found on PATH"
  set -- --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --print-unit
  if [ -n "$SHARES" ]; then
    _old_ifs=$IFS
    IFS='|'
    for _s in $SHARES; do
      [ -z "$_s" ] || set -- "$@" --share "$_s"
    done
    IFS=$_old_ifs
  fi
  [ -z "$MEMORY" ] || set -- "$@" --memory "$MEMORY"
  [ -z "$TASKS_MAX" ] || set -- "$@" --tasks-max "$TASKS_MAX"
  [ "$UNGUARDED" != 1 ] || set -- "$@" --unguarded
  [ "$NO_AGENTS" != 1 ] || set -- "$@" --no-agents
  "$_node" "$APP_ROOT/scripts/native-start.mjs" "$@" >"$_uf"
  systemctl --user daemon-reload
}

write_launchd_plist() {
  _pf=$(plist_file)
  mkdir -p "$(dirname "$_pf")" "$INSTDIR/logs"
  _node=$(command -v node)
  [ -n "$_node" ] || die "node not found on PATH"
  set -- --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --print-plist
  if [ -n "$SHARES" ]; then
    _old_ifs=$IFS
    IFS='|'
    for _s in $SHARES; do
      [ -z "$_s" ] || set -- "$@" --share "$_s"
    done
    IFS=$_old_ifs
  fi
  [ "$UNGUARDED" != 1 ] || set -- "$@" --unguarded
  [ "$NO_AGENTS" != 1 ] || set -- "$@" --no-agents
  "$_node" "$APP_ROOT/scripts/native-start.mjs" "$@" >"$_pf"
}

wait_healthz() {
  _max="${1:-25}"
  _w=0
  while [ "$_w" -lt "$_max" ]; do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsS "http://$BIND:$PORT/healthz" >/dev/null 2>&1; then
        return 0
      fi
    elif node -e "fetch('http://$BIND:$PORT/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.4
    _w=$((_w + 1))
  done
  return 1
}

find_chromium_linux() {
  if [ -n "${KRIYA_APP_BROWSER:-}" ] && [ -x "$KRIYA_APP_BROWSER" ]; then
    printf '%s\n' "$KRIYA_APP_BROWSER"
    return 0
  fi
  for _bin in google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
    if command -v "$_bin" >/dev/null 2>&1; then
      command -v "$_bin"
      return 0
    fi
  done
  return 1
}

find_chromium_darwin() {
  if [ -n "${KRIYA_APP_BROWSER:-}" ] && [ -x "$KRIYA_APP_BROWSER" ]; then
    printf '%s\n' "$KRIYA_APP_BROWSER"
    return 0
  fi
  for _dir in "${KRIYA_MACOS_APP_DIR:-/Applications}" "${KRIYA_MACOS_USER_APP_DIR:-$HOME/Applications}"; do
    [ -d "$_dir" ] || continue
    for _rel in \
      "Google Chrome.app/Contents/MacOS/Google Chrome" \
      "Brave Browser.app/Contents/MacOS/Brave Browser" \
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
      "Chromium.app/Contents/MacOS/Chromium"; do
      if [ -x "$_dir/$_rel" ]; then
        printf '%s\n' "$_dir/$_rel"
        return 0
      fi
    done
  done
  return 1
}

# The Kriya One desktop shell, when there is one: KRIYA_DESKTOP_BIN, or the Kriya One.app this Kriya came in (its
# Contents/Resources/kriya) when that app carries the Electron shell. Opening it again only focuses its window.
# NAT-LNX2, Linux: the app folder this Kriya came in (/opt/kriya-one/resources/kriya → /opt/kriya-one/kriya-one), the
# AppImage an AppImage's copy came from (<data>/app/desktop-<id>/desktop-bin), else an installed desktop app
# (the .deb's /opt/kriya-one, or the AppImage install.sh --app put in ~/.local/share/kriya-one).
desktop_shell() {
  if [ -n "${KRIYA_DESKTOP_BIN:-}" ] && [ -x "$KRIYA_DESKTOP_BIN" ]; then
    printf '%s\n' "$KRIYA_DESKTOP_BIN"
    return 0
  fi
  case "${APP_ROOT:-}" in
    *.app/Contents/Resources/kriya)
      _bundle=${APP_ROOT%/Contents/Resources/kriya}
      if [ -d "$_bundle/Contents/Frameworks/Electron Framework.framework" ] && [ -x "$_bundle/Contents/MacOS/KriyaOne" ]; then
        printf '%s\n' "$_bundle"
        return 0
      fi
      ;;
    */resources/kriya)
      _lx=${APP_ROOT%/resources/kriya}/kriya-one
      if [ "$OS_NAME" = Linux ] && [ -x "$_lx" ]; then
        printf '%s\n' "$_lx"
        return 0
      fi
      ;;
  esac
  [ "$OS_NAME" = Linux ] || return 1
  if [ -n "${APP_ROOT:-}" ] && [ -f "$APP_ROOT/../desktop-bin" ]; then
    _img=$(head -n 1 "$APP_ROOT/../desktop-bin" 2>/dev/null || true)
    if [ -n "$_img" ] && [ -x "$_img" ]; then
      printf '%s\n' "$_img"
      return 0
    fi
  fi
  for _lx in "${KRIYA_LINUX_APP_DIR:-/opt/kriya-one}/kriya-one" "${XDG_DATA_HOME:-$HOME/.local/share}/kriya-one/Kriya-One.AppImage"; do
    if [ -x "$_lx" ]; then
      printf '%s\n' "$_lx"
      return 0
    fi
  done
  return 1
}

open_app_window() {
  _url="http://$BIND:$PORT/"
  _profile="$INSTDIR/ui-profile"
  if [ "${KRIYA_NO_OPEN:-0}" = 1 ] || [ "${NO_OPEN:-0}" = 1 ]; then
    printf 'Kriya One is running at %s\n' "$_url"
    return 0
  fi
  _shell=$(desktop_shell || true)
  # Linux without a GUI display: no window at all (below).
  if [ "$OS_NAME" = Linux ] && [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then _shell=""; fi
  if [ -n "$_shell" ] && [ "${KRIYA_OPEN_BROWSER:-app}" != "default" ]; then
    case "$_shell" in
      *.app) "${KRIYA_OPEN_BIN:-/usr/bin/open}" "$_shell" >/dev/null 2>&1 || true ;;
      *) nohup "$_shell" >/dev/null 2>&1 & ;;
    esac
    return 0
  fi
  if [ "$OS_NAME" = Darwin ]; then
    if [ "${KRIYA_OPEN_BROWSER:-app}" != "default" ]; then
      _browser=$(find_chromium_darwin || true)
      if [ -n "$_browser" ]; then
        mkdir -p "$_profile"
        nohup "$_browser" \
          "--app=$_url" \
          "--user-data-dir=$_profile" \
          --no-first-run \
          --no-default-browser-check \
          >/dev/null 2>&1 &
        return 0
      fi
    fi
    if [ -x "${KRIYA_OPEN_BIN:-/usr/bin/open}" ]; then
      "${KRIYA_OPEN_BIN:-/usr/bin/open}" "$_url" >/dev/null 2>&1 || true
    elif command -v open >/dev/null 2>&1; then
      open "$_url" >/dev/null 2>&1 || true
    else
      printf 'Kriya One is running at %s\n' "$_url"
    fi
    return 0
  fi
  # Linux: skip browser launch cleanly on headless hosts (no DISPLAY and no WAYLAND_DISPLAY).
  if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
    printf 'Kriya One is running at %s (no GUI display detected; open it in your browser)\n' "$_url"
    return 0
  fi
  if [ "${KRIYA_OPEN_BROWSER:-app}" != "default" ]; then
    _browser=$(find_chromium_linux || true)
    if [ -n "$_browser" ]; then
      mkdir -p "$_profile"
      nohup "$_browser" \
        "--app=$_url" \
        "--user-data-dir=$_profile" \
        --class=KriyaOne \
        --no-first-run \
        --no-default-browser-check \
        >/dev/null 2>&1 &
      return 0
    fi
  fi
  if command -v xdg-open >/dev/null 2>&1; then
    nohup xdg-open "$_url" >/dev/null 2>&1 &
  else
    printf 'Kriya One is running at %s\n' "$_url"
  fi
}

cmd_open() {
  load_native_env || true
  if ! wait_healthz 5; then
    if [ -f "$ENVFILE" ] && [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ]; then
      cmd_start
    elif ! wait_healthz 75; then
      die "Kriya One is not answering at http://$BIND:$PORT/healthz"
    fi
  fi
  open_app_window
}

read_pid_rss() {
  _pid="$1"
  if [ -r "/proc/$_pid/status" ]; then
    awk '/VmRSS:/ { printf "%.1f MB", $2/1024 }' "/proc/$_pid/status" 2>/dev/null || echo "?"
  else
    ps -o rss= -p "$_pid" 2>/dev/null | awk '{ if ($1 ~ /^[0-9]+$/) printf "%.1f MB", $1/1024; else print "?" }'
  fi
}

cmd_check() {
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  prefer_local_node || true
  command -v node >/dev/null 2>&1 || die "Node.js >= 24 is required (run '$(self_name) install' to auto-download standalone Node.js 24 into $KDIR/engine/node)"
  ensure_node_strip_types
  node "$APP_ROOT/scripts/native-start.mjs" --name "$NAME" --data "$KDIR" --check
}

cmd_unit() {
  load_native_env || true
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  ensure_node
  ensure_node_strip_types
  set -- --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --print-unit
  if [ -n "$SHARES" ]; then
    _old_ifs=$IFS
    IFS='|'
    for _s in $SHARES; do
      [ -z "$_s" ] || set -- "$@" --share "$_s"
    done
    IFS=$_old_ifs
  fi
  [ -z "$MEMORY" ] || set -- "$@" --memory "$MEMORY"
  [ -z "$TASKS_MAX" ] || set -- "$@" --tasks-max "$TASKS_MAX"
  [ "$UNGUARDED" != 1 ] || set -- "$@" --unguarded
  [ "$NO_AGENTS" != 1 ] || set -- "$@" --no-agents
  node "$APP_ROOT/scripts/native-start.mjs" "$@"
}

cmd_plist() {
  load_native_env || true
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  ensure_node
  ensure_node_strip_types
  set -- --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --print-plist
  if [ -n "$SHARES" ]; then
    _old_ifs=$IFS
    IFS='|'
    for _s in $SHARES; do
      [ -z "$_s" ] || set -- "$@" --share "$_s"
    done
    IFS=$_old_ifs
  fi
  [ "$UNGUARDED" != 1 ] || set -- "$@" --unguarded
  [ "$NO_AGENTS" != 1 ] || set -- "$@" --no-agents
  node "$APP_ROOT/scripts/native-start.mjs" "$@"
}

cmd_start() {
  load_native_env || true
  restore_interrupted_update
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  ensure_node
  ensure_node_strip_types
  # Gap (b), 18 Dec: kriya-one.env naming app/current (install.sh moved it to the new app already) makes `restart` start
  # here without the install step: a new app from a release download has no node_modules yet.
  ensure_app_deps
  if [ "$OS_NAME" = Darwin ] && launchd_ok && [ -f "$(plist_file)" ]; then
    _dom=$(launchd_domain)
    _lbl=$(plist_label)
    if launchctl print "$_dom/$_lbl" >/dev/null 2>&1; then
      launchctl kickstart -k "$_dom/$_lbl"
    else
      launchctl bootstrap "$_dom" "$(plist_file)"
    fi
  elif systemd_user_ok && [ -f "$(unit_file)" ]; then
    # NAT-D1: a unit from before 0.5.1 (no start limit, no ConditionPathExists) is written again; one the .deb's
    # removal disabled is enabled again (the app is back); a start limit an earlier failure loop reached is reset.
    grep -q '^StartLimitBurst=' "$(unit_file)" 2>/dev/null || write_systemd_unit
    systemctl --user is-enabled -q "$(unit_name)" >/dev/null 2>&1 || systemctl --user enable "$(unit_name)" >/dev/null 2>&1 || true
    systemctl --user reset-failed "$(unit_name)" >/dev/null 2>&1 || true
    systemctl --user start "$(unit_name)"
  else
    _pf=$(pid_file)
    if [ -f "$_pf" ] && kill -0 "$(cat "$_pf")" 2>/dev/null; then
      note "kriya-one ($NAME) is already running (pid $(cat "$_pf"))"
      return 0
    fi
    mkdir -p "$INSTDIR/logs"
    # shellcheck disable=SC1090 # dynamic instance env file
    [ ! -f "$ENVFILE" ] || { set -a; . "$ENVFILE"; set +a; }
    set -- "$APP_ROOT/scripts/native-start.mjs" --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR"
    if [ -n "$SHARES" ]; then
      _old_ifs=$IFS
      IFS='|'
      for _s in $SHARES; do
        [ -z "$_s" ] || set -- "$@" --share "$_s"
      done
      IFS=$_old_ifs
    fi
    [ "$UNGUARDED" != 1 ] || set -- "$@" --unguarded
    [ "$NO_AGENTS" != 1 ] || set -- "$@" --no-agents
    nohup node "$@" \
      >>"$(log_file)" 2>&1 &
    printf '%s\n' "$!" >"$_pf"
  fi
  if wait_healthz; then
    say "Kriya One Native \"$NAME\" is running: http://$BIND:$PORT (canvas http://$BIND:$((PORT + 100)))"
  else
    warn "started, but http://$BIND:$PORT/healthz did not answer yet (check logs)"
    return 1
  fi
}

# NAT-UPG1: Kriya's own tmux servers (sessions, sign-in) outlive the backend, and with them their working folder: a
# full stop (Quit Kriya completely, uninstall) ends them, so an upgrade or wipe after it never meets one. Only these
# two sockets, never another tmux server of the user's. `restart` keeps them (the backend ends a stale one itself, and
# one of another tmux version: NAT-TMUXV1, server/tmux.ts reapStaleServers).
stop_tmux_servers() {
  _tmux=$(command -v tmux 2>/dev/null || true)
  [ -z "${APP_ROOT:-}" ] || [ ! -x "$APP_ROOT/vendor/tmux/bin/tmux" ] || _tmux="$APP_ROOT/vendor/tmux/bin/tmux"
  for _d in /opt/homebrew/bin /usr/local/bin /usr/bin; do
    [ -n "$_tmux" ] || { [ ! -x "$_d/tmux" ] || _tmux="$_d/tmux"; }
  done
  [ -n "$_tmux" ] || return 0
  for _sock in "kriya-one-$NAME" "kriya-signin-kriya-one-$NAME"; do
    if _err=$("$_tmux" -L "$_sock" kill-server 2>&1); then
      note "ended tmux server -L $_sock"
    else
      # NAT-TMUXV1: a server started by another tmux (the system's, before the bundled one) can't be reached by this
      # one ("server exited unexpectedly"): end it with the tmux that started it, else SIGTERM (server/tmuxforeign.ts).
      case "$_err" in
        *"exited unexpectedly"*|*"version mismatch"*)
          if [ -f "${APP_ROOT:-}/server/tmuxforeign.ts" ] && command -v node >/dev/null 2>&1; then
            (ensure_node_strip_types && node "$APP_ROOT/server/tmuxforeign.ts" end "$_sock" "$_tmux") || warn "the tmux server -L $_sock of another tmux is still running"
          fi ;;
      esac
    fi
  done
}

# NAT-TESTSAFE1: under node:test (NODE_TEST_CONTEXT, which node --test sets for a test and what it runs), never this
# computer's own Kriya: not the default name "assistant", and on macOS only with a KRIYA_LAUNCH_AGENTS_DIR of the
# test's own (a test once booted out the founder's in.getkriya.one.assistant through the real ~/Library/LaunchAgents).
refuse_real_instance_in_tests() {
  [ -n "${NODE_TEST_CONTEXT:-}" ] || return 0
  if [ "$NAME" = assistant ]; then
    die "refused under node:test: --name assistant is this computer's own Kriya (use a t2-* name)"
  fi
  if [ "$OS_NAME" = Darwin ]; then
    case "${KRIYA_LAUNCH_AGENTS_DIR:-}" in
      ''|"$HOME/Library/LaunchAgents"|"$HOME/Library/LaunchAgents/") die "refused under node:test: set KRIYA_LAUNCH_AGENTS_DIR to a test folder (not ~/Library/LaunchAgents)" ;;
    esac
  fi
}

cmd_stop() {
  load_native_env || true
  # --no-launchd: this instance runs without launchd, so no launchctl at all (NAT-TESTSAFE1)
  if [ "$OS_NAME" = Darwin ] && [ "${NO_LAUNCHD:-0}" != 1 ] && [ -f "$(plist_file)" ] && command -v launchctl >/dev/null 2>&1; then
    launchctl bootout "$(launchd_domain)/$(plist_label)" >/dev/null 2>&1 || true
    note "stopped $(plist_label)"
  elif systemd_user_ok && [ -f "$(unit_file)" ]; then
    systemctl --user stop "$(unit_name)" >/dev/null 2>&1 || true
    note "stopped $(unit_name)"
  fi
  _pf=$(pid_file)
  if [ -f "$_pf" ]; then
    _pid=$(cat "$_pf" 2>/dev/null || true)
    if [ -n "$_pid" ] && kill -0 "$_pid" 2>/dev/null; then
      kill "$_pid" 2>/dev/null || true
      _i=0
      while kill -0 "$_pid" 2>/dev/null && [ "$_i" -lt 20 ]; do
        sleep 0.2
        _i=$((_i + 1))
      done
      kill -9 "$_pid" 2>/dev/null || true
      note "stopped native process $_pid"
    fi
    rm -f "$_pf"
  fi
  stop_self_restarted
  [ "${1:-}" = --keep-sessions ] || stop_tmux_servers
}

# NAT-ORPHAN1: without a service manager, "Restart Kriya" and a self-restart start a NEW server detached from the PID
# above. The server writes $INSTDIR/kriya-server.pid at boot (the process restarting it writes the helper's or the new
# child's PID at once), so it is stopped too; rounds, as a helper may start its server meanwhile. Only a Kriya server
# (or its relaunch helper: a command line with server/main.ts) is ever signalled.
is_kriya_server_pid() {
  _args=$(ps -p "$1" -o args= 2>/dev/null) || return 1
  case "$_args" in *server/main.ts*) return 0 ;; esac
  return 1
}
stop_self_restarted() {
  _spf="$INSTDIR/kriya-server.pid"
  _r=0
  while [ -f "$_spf" ] && [ "$_r" -lt 5 ]; do
    _r=$((_r + 1))
    _spid=$(tr -cd '0-9' <"$_spf" 2>/dev/null || true)
    if [ -z "$_spid" ] || ! kill -0 "$_spid" 2>/dev/null || ! is_kriya_server_pid "$_spid"; then
      rm -f "$_spf"
      break
    fi
    kill "$_spid" 2>/dev/null || true
    _i=0
    while kill -0 "$_spid" 2>/dev/null && [ "$_i" -lt 40 ]; do
      sleep 0.2
      _i=$((_i + 1))
    done
    kill -9 "$_spid" 2>/dev/null || true
    note "stopped the server Kriya restarted by itself (pid $_spid)"
    # A relaunch helper ended before its server started writes nothing more; one that already started it did.
    sleep 1
    [ "$(tr -cd '0-9' <"$_spf" 2>/dev/null || true)" != "$_spid" ] || rm -f "$_spf"
  done
  rm -f "$_spf"
}

# NAT-UPG2: restart from the app folder given (--app-root: the desktop shell's own app, after an upgrade). When
# kriya-one.env still names another app folder (an upgrade into a new one, e.g. ~/Kriya/app/<version>), the instance
# is installed again from this one first (kriya-one.env, the systemd unit or the plist, as install.sh's upgrade does),
# so the restart never brings the old build back.
real_dir() { (CDPATH='' cd -- "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"; }
# NAT-RB2: the app folder the systemd unit (the launchd plist on macOS) runs, from its server/main.ts line; nothing
# when this instance has none (the PID mode starts from --app-root itself).
supervisor_app_root() {
  if [ "$OS_NAME" = Darwin ] && launchd_ok && [ -f "$(plist_file)" ]; then
    sed -n 's#^ *<string>\(.*\)/server/main\.ts</string>$#\1#p' "$(plist_file)" | head -n 1 |
      sed -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&quot;/"/g' -e "s/&apos;/'/g" -e 's/&amp;/\&/g'
  elif systemd_user_ok && [ -f "$(unit_file)" ]; then
    # ConditionPathExists= takes the path literally (only % is doubled: scripts/native-start.mjs systemdPath)
    sed -n 's#^ConditionPathExists=\(.*\)/server/main\.ts$#\1#p' "$(unit_file)" | head -n 1 | sed 's/%%/%/g'
  fi
}
cmd_restart() {
  _saved="" _ran=""
  if [ -f "$ENVFILE" ]; then
    _saved=$(env_unquote "$(sed -n 's/^KRIYA_APP_ROOT=//p' "$ENVFILE" | head -n 1)")
  fi
  [ -z "$APP_ROOT_SET" ] || _ran=$(supervisor_app_root)
  cmd_stop --keep-sessions
  if [ -n "$APP_ROOT_SET" ] && [ -n "$_saved" ] && [ "$(real_dir "$_saved")" != "$(real_dir "$APP_ROOT")" ]; then
    note "NAT-UPG2: kriya-one.env ran $_saved; now $APP_ROOT: installing the instance from it"
    NO_OPEN=1
    cmd_install
  elif [ -n "$_ran" ] && [ "$(real_dir "$_ran")" != "$(real_dir "$APP_ROOT")" ]; then
    # NAT-RB2: a rollback puts kriya-one.env back (with the light backup) before it restarts from the older app, so
    # kriya-one.env already names it while the unit / plist still runs the newer one: write it again from this app.
    load_native_env || true
    ensure_node
    ensure_node_strip_types
    if [ "$OS_NAME" = Darwin ]; then
      note "NAT-RB2: the launchd plist ran $_ran; now $APP_ROOT: writing it again"
      write_launchd_plist
    else
      note "NAT-RB2: the systemd unit ran $_ran; now $APP_ROOT: writing it again"
      write_systemd_unit
    fi
    cmd_start
    ensure_browser
  else
    cmd_start
    ensure_browser
  fi
}

cmd_status() {
  load_native_env || true
  note "Instance: $NAME (runtime: native)"
  note "Data:     $INSTDIR"
  note "Panel:    http://$BIND:$PORT  (canvas: http://$BIND:$((PORT + 100)))"
  if [ "$OS_NAME" = Darwin ] && launchd_ok && [ -f "$(plist_file)" ]; then
    if launchctl print "$(launchd_domain)/$(plist_label)" >/dev/null 2>&1; then
      note "Launchd:  $(plist_label) (loaded)"
    else
      note "Launchd:  $(plist_label) (stopped)"
    fi
  elif systemd_user_ok && [ -f "$(unit_file)" ]; then
    _state=$(systemctl --user is-active "$(unit_name)" 2>/dev/null || true)
    note "Systemd:  $(unit_name) ($_state)"
  elif [ -f "$(pid_file)" ]; then
    _pid=$(cat "$(pid_file)")
    if kill -0 "$_pid" 2>/dev/null; then
      _rss=$(read_pid_rss "$_pid")
      note "Process:  running (pid $_pid, RSS $_rss)"
    else
      note "Process:  stopped (stale pid $_pid)"
    fi
  else
    note "Process:  stopped"
  fi
  if command -v curl >/dev/null 2>&1; then
    _hz=$(curl -fsS "http://$BIND:$PORT/healthz" 2>/dev/null || true)
    [ -z "$_hz" ] || note "Health:   $_hz"
  fi
}

cmd_logs() {
  if [ "$OS_NAME" = Linux ] && systemd_user_ok && [ -f "$(unit_file)" ]; then
    if [ "$FOLLOW" = 1 ]; then
      exec journalctl --user -u "$(unit_name)" -f -n 100
    else
      journalctl --user -u "$(unit_name)" -n 100 --no-pager
    fi
  elif [ -f "$(log_file)" ]; then
    if [ "$FOLLOW" = 1 ]; then
      exec tail -f -n 100 "$(log_file)"
    else
      tail -n 100 "$(log_file)"
      if [ -s "$(err_log_file)" ]; then
        note "--- stderr ($(err_log_file)) ---"
        tail -n 50 "$(err_log_file)"
      fi
    fi
  elif [ -f "$(err_log_file)" ]; then
    if [ "$FOLLOW" = 1 ]; then
      exec tail -f -n 100 "$(err_log_file)"
    else
      tail -n 100 "$(err_log_file)"
    fi
  else
    note "no logs found for $NAME"
  fi
}

cmd_install() {
  load_native_env || true
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  ensure_node
  ensure_node_strip_types
  ensure_app_deps
  # NAT-NOTMUX1: the app's own tmux (the Mac and Linux apps bundle it), before any on the PATH.
  [ -z "$APP_ROOT" ] || prepend_path_dir "$APP_ROOT/vendor/tmux/bin"
  # X11 & X8: tmux and jq are strictly optional in Kriya Native (built-in DirectSessionHost + pure-Node hooks).
  command -v tmux >/dev/null 2>&1 || note "tmux not found on PATH (optional — using built-in Node session host)"
  command -v jq >/dev/null 2>&1 || note "jq not found on PATH (optional — using built-in Node hooks)"
  save_native_env
  # NAT-LNX1: Ubuntu 24.04+ blocks the sandbox every engine runs in: explain it and offer the one-time fix (asked).
  if [ "$OS_NAME" = Linux ] && [ "$UNGUARDED" != 1 ]; then cmd_sandbox_setup || true; fi
  if [ "$OS_NAME" = Darwin ]; then
    if launchd_ok; then
      write_launchd_plist
      note "installed launchd LaunchAgent: $(plist_file)"
    else
      note "launchd GUI domain unavailable; using PID/log management under $INSTDIR"
    fi
  elif systemd_user_ok; then
    write_systemd_unit
    systemctl --user enable "$(unit_name)" >/dev/null 2>&1 || true
    note "installed systemd user unit: $(unit_file)"
  else
    note "systemd --user unavailable; using PID/log management under $INSTDIR"
  fi
  cmd_start
  ensure_browser
  if [ "$OS_NAME" = Linux ] && [ "$NO_AGENTS" != 1 ] && [ "$NO_OPEN" != 1 ] && [ "${KRIYA_NO_OPEN:-0}" != 1 ]; then
    if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
      open_app_window
    fi
  fi
}

# NAT-LINUXUPD1: what this app needs from the network (Node.js, its dependencies), before an update stops the old one.
cmd_prepare() {
  load_native_env || true
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/scripts/native-start.mjs" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  ensure_node
  ensure_node_strip_types
  ensure_app_deps
}

# NAT-BROWSER1: the assistant's web browser needs a Chromium-based browser: the Chrome, Chromium, Edge or Brave this
# computer has, else Kriya's own Chromium, downloaded once (playwright-core, with the Node Kriya runs on) with a
# progress line. Never stops the install or the upgrade: Setup then shows "Browser: not installed — why — Retry".
# KRIYA_NO_BROWSER_INSTALL=1: skip it (the first browser_open installs it then).
ensure_browser() {
  [ "${KRIYA_NO_BROWSER_INSTALL:-0}" != 1 ] || return 0
  [ "$NO_AGENTS" != 1 ] || return 0
  [ -f "$APP_ROOT/tools/web-browser/bin/ensure-browser.mjs" ] || return 0
  node "$APP_ROOT/tools/web-browser/bin/ensure-browser.mjs" --home "$INSTDIR/agent" || warn "the browser check did not finish (Setup can retry)"
}

# The app's runtime dependencies (an app unpacked by deploy/one/install.sh has none yet): npm ci, production only.
ensure_app_deps() {
  [ ! -d "$APP_ROOT/node_modules" ] || [ -f "$APP_ROOT/.npm-ci-unfinished" ] || return 0
  [ -f "$APP_ROOT/package-lock.json" ] || return 0
  say "Installing Kriya One's dependencies (npm ci)…"
  # Marked while it runs: one that was cut off leaves half a node_modules, and is done again.
  : >"$APP_ROOT/.npm-ci-unfinished"
  (cd "$APP_ROOT" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null) || die "npm ci failed in $APP_ROOT"
  rm -f "$APP_ROOT/.npm-ci-unfinished"
}

# ---------------------------------------------------------------- other devices: Tailscale serve / Funnel, Caddy
# What Settings → Devices → Open Kriya from other devices chose ($UPA_HOME/.one/https.json, read through
# server/onereach-cli.ts as this user) is applied here, on this computer, and what was done is reported back the same
# way. tailscale serve: the panel's HTTPS port is P+10000 and the canvas's P+10100 when free, else the first free pair
# from 18000; only entries this instance made (recorded in ~/.config/kriya-one/<name>.serve) are ever removed.
find_tailscale() {
  if [ -n "${KRIYA_TAILSCALE:-}" ]; then echo "$KRIYA_TAILSCALE"
  elif command -v tailscale >/dev/null 2>&1; then echo tailscale
  elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then echo /Applications/Tailscale.app/Contents/MacOS/Tailscale
  else echo tailscale; fi
}
reach_cli() { UPA_HOME="$INSTDIR/agent" node "$APP_ROOT/server/onereach-cli.ts" "$@"; }
js_str() { printf '"%s"' "$(printf '%s' "$1" | tr -d '\000-\037' | sed 's/[\\"]/\\&/g' | cut -c1-300)"; }
ts_host() {
  _o=$("$TS" status --self --json 2>/dev/null) || return 0
  printf '%s' "$_o" | grep -q '"BackendState": *"Running"' || return 0
  printf '%s' "$_o" | tr -d '\n' | sed -n 's/.*"Self": *{[^}]*"DNSName": *"\([^"]*\)".*/\1/p' | sed 's/\.$//'
}
ts_served() { "$TS" serve status --json 2>/dev/null | tr -d ' \n\t\r' | grep -o '[":][0-9]\{1,5\}":{' | tr -cd '0-9\n' | sort -un | tr '\n' ' '; }
port_busy() { { command -v ss >/dev/null && ss -ltn 2>/dev/null | grep -q "[:.]$1 "; } || { command -v lsof >/dev/null && lsof -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }; }
cmd_reach() { # cmd_reach https|funnel on|off
  load_native_env || true
  ensure_node
  TS=$(find_tailscale)
  _rec="${XDG_CONFIG_HOME:-$HOME/.config}/kriya-one/$NAME.serve"
  _cport=$((PORT + 100))
  if [ "$1" = funnel ]; then
    _fport="${KRIYA_FUNNEL_PORT:-10000}" _fpath="/kriya-$NAME/hooks"
    case "$_fport" in 443|8443|10000) ;; *) die "KRIYA_FUNNEL_PORT: Tailscale Funnel serves only 443, 8443 or 10000" ;; esac
    if [ "$2" = off ]; then
      "$TS" funnel --yes --https="$_fport" --set-path="$_fpath" off >/dev/null 2>&1 || true
      printf 'null' | reach_cli report funnel >/dev/null; say "Webhooks are no longer public through Funnel."; return 0
    fi
    _h=$(ts_host); [ -n "$_h" ] || die "Tailscale is not running or not signed in on this computer (tailscale up)"
    _out=$("$TS" funnel --yes --bg --https="$_fport" --set-path="$_fpath" "http://127.0.0.1:$PORT/hooks" 2>&1) || { printf '{"error":%s}' "$(js_str "$_out")" | reach_cli report funnel >/dev/null; die "tailscale funnel failed: $_out"; }
    _url="https://$_h"; [ "$_fport" = 443 ] || _url="$_url:$_fport"
    printf '{"url":%s,"port":%s}' "$(js_str "$_url$_fpath")" "$_fport" | reach_cli report funnel >/dev/null
    say "Webhooks are public at $_url$_fpath/<automation id>"; return 0
  fi
  # KRIYA_HTTPS_MODE (deploy/one/install.sh --https): save that choice first, as Settings would.
  # tailscale | local[:HOST] | off; domain keeps what Settings saved (its DNS token is entered there only).
  case "${KRIYA_HTTPS_MODE:-}" in
    ''|domain) ;;
    tailscale|off|local) reach_cli set-https "{\"mode\":\"$KRIYA_HTTPS_MODE\"}" >/dev/null || die "couldn't save the HTTPS choice" ;;
    local:*) reach_cli set-https "{\"mode\":\"local\",\"host\":$(js_str "${KRIYA_HTTPS_MODE#local:}")}" >/dev/null || die "couldn't save the HTTPS choice" ;;
    *) die "KRIYA_HTTPS_MODE: tailscale, local, local:HOST, domain or off" ;;
  esac
  _mode=$(reach_cli plan | sed -n 's/.*"https":{"mode":"\([a-z]*\)".*/\1/p')
  [ "$2" = on ] || _mode=off
  # Whatever this instance served before goes first.
  if [ -f "$_rec" ]; then
    _old=$(awk -v p="$PORT" '$1 == p { print $2; exit }' "$_rec")
    [ -z "$_old" ] || for _hp in "$_old" $((_old + 100)); do "$TS" serve --yes --https="$_hp" off >/dev/null 2>&1 || true; done
    rm -f "$_rec"
  fi
  [ ! -f "$INSTDIR/caddy.pid" ] || { kill "$(cat "$INSTDIR/caddy.pid")" 2>/dev/null || true; rm -f "$INSTDIR/caddy.pid"; }
  case "$_mode" in
    off) printf 'null' | reach_cli report tailscale >/dev/null; printf 'null' | reach_cli report caddy >/dev/null
      say "HTTPS for other devices is off: Kriya One is on http://localhost:$PORT only." ;;
    tailscale)
      _h=$(ts_host); [ -n "$_h" ] || die "Tailscale is not running or not signed in on this computer (tailscale up)"
      _taken=" $(ts_served) " _hp=$((PORT + 10000))
      while case "$_taken" in *" $_hp "*|*" $((_hp + 100)) "*) true ;; *) port_busy "$_hp" || port_busy $((_hp + 100)) ;; esac; do
        if [ "$_hp" -lt 18000 ]; then _hp=18000; else _hp=$((_hp + 1)); fi
        [ "$_hp" -le 19899 ] || die "no free HTTPS port pair for tailscale serve"
      done
      for _pair in "$_hp:$PORT" "$((_hp + 100)):$_cport"; do
        _out=$("$TS" serve --yes --bg --https="${_pair%%:*}" "http://127.0.0.1:${_pair#*:}" 2>&1) || { printf '{"error":%s}' "$(js_str "$_out")" | reach_cli report tailscale >/dev/null; die "tailscale serve failed: $_out (turn on MagicDNS and HTTPS once at https://login.tailscale.com/admin/dns)"; }
      done
      mkdir -p "$(dirname "$_rec")" && printf '%s %s\n' "$PORT" "$_hp" >"$_rec"
      printf '{"host":%s,"port":%s}' "$(js_str "$_h")" "$_hp" | reach_cli report tailscale >/dev/null
      say "Kriya One on your tailnet: https://$_h:$_hp" ;;
    local|domain)
      command -v caddy >/dev/null 2>&1 || die "Caddy is needed for this HTTPS choice: install it (https://caddyserver.com/docs/install), then run this again"
      _cf="$INSTDIR/agent/.one/https/Caddyfile"
      [ -f "$_cf" ] || die "no Caddyfile yet: save the choice in Settings → Devices → Open Kriya from other devices"
      XDG_DATA_HOME="$INSTDIR/agent/.one/https/data" XDG_CONFIG_HOME="$INSTDIR/agent/.one/https/config" KRIYA_PANEL="127.0.0.1:$PORT" KRIYA_CANVAS="127.0.0.1:$_cport" \
        nohup caddy run --config "$_cf" --adapter caddyfile --watch >>"$INSTDIR/logs/caddy.log" 2>&1 &
      echo $! >"$INSTDIR/caddy.pid"
      printf '{"ok":true,"native":true}' | reach_cli report caddy >/dev/null
      say "Caddy serves Kriya One over HTTPS (its log: $INSTDIR/logs/caddy.log)." ;;
    *) die "unknown HTTPS choice: $_mode" ;;
  esac
}

# ---------------------------------------------------------------- NAT-LNX1: Ubuntu 24.04+ and Kriya's Linux sandbox
# Ubuntu 24.04+ sets kernel.apparmor_restrict_unprivileged_userns=1, so bubblewrap can't create its user namespace
# and Kriya (which never runs an engine unguarded) can't chat. sandbox-enable (root, once, asked) puts a root-owned
# copy of the system's bwrap at $KRIYA_BWRAP and an AppArmor profile that allows only that path `userns` (Ubuntu's own
# bwrap-userns-restrict approach, scoped to Kriya: /usr/bin/bwrap and every other program stay restricted).
# server/linuxsandbox.ts detects and explains it; the profile text there and here is the same
# (test/nat-lnx1-sandbox.test.ts). KRIYA_SANDBOX_ROOT (tests): stage under that folder, parse only, no root needed.
SB_ROOT="${KRIYA_SANDBOX_ROOT:-}"
KRIYA_BWRAP=/usr/local/libexec/kriya-one/bwrap
SB_PROFILE=/etc/apparmor.d/kriya-bwrap
SB_SYSCTL=/proc/sys/kernel/apparmor_restrict_unprivileged_userns

sh_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
# NAT-LNX3 D4: a script outside a root-owned folder (the AppImage's copy in ~/Kriya/app, a source checkout) is never run
# by root as it is: root copies it to a fresh root-owned temp file, checks the copy's SHA-256 against the one shown,
# and runs the copy (server/linuxsandbox.ts VERIFIED_SUDO_SH is the same text). $1 script, $2 SHA-256, $3 action.
# shellcheck disable=SC2016 # expands in the root shell sudo starts, not here
SB_VERIFIED='f=$(mktemp) || exit 1; if cat "$1" >"$f" && echo "$2  $f" | sha256sum -c --status; then sh "$f" "$3"; r=$?; else echo "Kriya: $1 changed after Kriya showed this command, so it was not run. Copy the command from Kriya again." >&2; r=1; fi; rm -f "$f"; exit $r'
# The file and every folder above it root-owned and writable by no one else.
sb_root_chain() {
  _p=$1
  while :; do
    [ "$(stat -c %u "$_p" 2>/dev/null)" = 0 ] || return 1
    case "$(stat -c %a "$_p" 2>/dev/null)" in *[2367]? | *[2367]) return 1 ;; esac
    [ "$_p" != / ] || return 0
    _p=$(dirname "$_p")
  done
}
sb_self_sum() { sha256sum "$(self_path)" 2>/dev/null | awk '{print $1}'; }
sandbox_cmd() {
  if sb_root_chain "$(self_path)"; then
    printf 'sudo sh %s %s\n' "$(sh_quote "$(self_path)")" "$1"
  else
    printf 'sudo sh -c %s kriya %s %s %s\n' "$(sh_quote "$SB_VERIFIED")" "$(sh_quote "$(self_path)")" "$(sb_self_sum)" "$1"
  fi
}
# Run this script's ACTION as root the same way sandbox_cmd shows it.
sb_sudo() {
  if sb_root_chain "$(self_path)"; then
    sudo sh "$(self_path)" "$1"
  else
    sudo sh -c "$SB_VERIFIED" kriya "$(self_path)" "$(sb_self_sum)" "$1"
  fi
}

sb_profile_text() {
  cat <<EOF
# Kriya One (NAT-LNX1): lets Kriya's own copy of bubblewrap create the user namespace its sandbox needs.
# Ubuntu 24.04+ restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1).
# Only this root-owned copy is allowed; the system bwrap and every other program stay restricted.
# Remove: sudo sh <Kriya app>/deploy/one/kriya-native.sh sandbox-disable
abi <abi/4.0>,
include <tunables/global>

profile kriya-bwrap $KRIYA_BWRAP flags=(unconfined) {
  userns,

  include if exists <local/kriya-bwrap>
}
EOF
}

sb_sysctl() { tr -d ' \n' <"$SB_ROOT$SB_SYSCTL" 2>/dev/null || true; }

# Kriya's copy counts only when it and its folder are root-owned and not writable by others (the profile attaches by path).
sb_trusted() {
  [ -f "$1" ] || return 1
  for _t in "$1" "$(dirname "$1")"; do
    [ "$(stat -c %u "$_t" 2>/dev/null)" = 0 ] || return 1
    case "$(stat -c %a "$_t" 2>/dev/null)" in *[2367]? | *[2367]) return 1 ;; esac
  done
}

# The bwrap Kriya runs (server/nativeguard.ts bwrapBin): KRIYA_NATIVE_BWRAP, Kriya's own copy, then PATH.
sb_bwrap() {
  if [ -n "${KRIYA_NATIVE_BWRAP:-}" ]; then printf '%s\n' "$KRIYA_NATIVE_BWRAP"; return 0; fi
  if sb_trusted "$SB_ROOT$KRIYA_BWRAP"; then printf '%s\n' "$SB_ROOT$KRIYA_BWRAP"; return 0; fi
  command -v bwrap 2>/dev/null || true
}

# The real probe (as server/nativeguard.ts probeBwrap): 0 when bwrap starts; SB_ERR is its last line otherwise.
sb_probe() {
  SB_ERR=""
  if [ -z "$1" ] || [ ! -x "$1" ]; then SB_ERR="bwrap not found"; return 2; fi
  if _out=$("$1" --ro-bind / / true 2>&1); then return 0; fi
  SB_ERR=$(printf '%s\n' "$_out" | tail -n 1)
  return 1
}

# An AppArmor profile on disk that names this bwrap path and allows userns.
sb_profile_for() {
  for _f in "$SB_ROOT"/etc/apparmor.d/*; do
    [ -f "$_f" ] || continue
    if grep -Eq "^[[:space:]]*(profile[[:space:]]+[^[:space:]]+[[:space:]]+)?$1([[:space:]]|\{)" "$_f" 2>/dev/null &&
      grep -Eq '^[[:space:]]*(allow[[:space:]]+)?userns[[:space:]]*,' "$_f" 2>/dev/null; then
      printf '%s\n' "$_f"
      return 0
    fi
  done
  return 1
}

# Ask on the terminal (never when there is none). $1: the env answer (yes/no); $2: the question.
sb_ask() {
  _ans=$1
  if [ -z "$_ans" ] && (: </dev/tty) 2>/dev/null; then
    printf '%s [y/N] ' "$2" >/dev/tty
    read -r _ans </dev/tty || _ans=""
  fi
  case "$_ans" in y | Y | yes | YES | Yes) return 0 ;; *) return 1 ;; esac
}

cmd_sandbox_status() {
  [ "$OS_NAME" = Linux ] || { note "sandbox-status: Linux only (macOS and Windows use their own guards)"; return 0; }
  _bw=$(sb_bwrap)
  _sys=$(sb_sysctl)
  note "kernel.apparmor_restrict_unprivileged_userns = ${_sys:-(not present: no AppArmor userns restriction)}"
  note "bwrap: ${_bw:-not installed}"
  if sb_trusted "$SB_ROOT$KRIYA_BWRAP"; then note "Kriya's bwrap copy: $KRIYA_BWRAP"; else note "Kriya's bwrap copy: none"; fi
  _p=$(sb_profile_for "${_bw:-$KRIYA_BWRAP}" || true)
  note "profile: ${_p:-none}"
  if sb_probe "$_bw"; then note "probe: OK, Kriya's sandbox works"; return 0; fi
  note "probe: $SB_ERR"
  [ "$_sys" != 1 ] || note "fix: $(sandbox_cmd sandbox-enable)"
  exit 1
}

cmd_sandbox_enable() {
  [ "$OS_NAME" = Linux ] || die "sandbox-enable is for Linux"
  if [ -z "$SB_ROOT" ] && [ "$(id -u)" != 0 ]; then
    die "sandbox-enable needs root once (it writes $SB_PROFILE and $KRIYA_BWRAP). Run: $(sandbox_cmd sandbox-enable)"
  fi
  _sys=$(sb_sysctl)
  if [ "$_sys" != 1 ]; then
    say "This computer doesn't restrict user namespaces with AppArmor (kernel.apparmor_restrict_unprivileged_userns ${_sys:-is not present}${_sys:+= $_sys}): nothing to do."
    return 0
  fi
  if [ -n "$SB_ROOT" ]; then
    _src=${KRIYA_SANDBOX_BWRAP_SRC:-/usr/bin/bwrap}
    _parser=${KRIYA_APPARMOR_PARSER:-apparmor_parser}
  else
    # Only ever the system's own bwrap (root-owned), never one found on a user's PATH.
    PATH=/usr/sbin:/usr/bin:/sbin:/bin
    _src=$(command -v bwrap || true)
    _parser=apparmor_parser
    [ -n "$_src" ] || die "bubblewrap is not installed: sudo apt install bubblewrap, then run this again"
    sb_trusted "$_src" || die "$_src is not a root-owned file: not copying it"
  fi
  command -v "$_parser" >/dev/null 2>&1 || die "apparmor_parser not found (sudo apt install apparmor)"
  _dst="$SB_ROOT$KRIYA_BWRAP"
  _prof="$SB_ROOT$SB_PROFILE"
  _changed=0
  mkdir -p "$(dirname "$_dst")" "$(dirname "$_prof")"
  chmod 0755 "$(dirname "$_dst")"
  if ! cmp -s "$_src" "$_dst"; then
    cp "$_src" "$_dst.new.$$"
    chmod 0755 "$_dst.new.$$"
    [ -n "$SB_ROOT" ] || chown root:root "$_dst.new.$$"
    mv -f "$_dst.new.$$" "$_dst"
    _changed=1
    note "copied $_src to $KRIYA_BWRAP (root-owned; only this copy gets the profile)"
  fi
  sb_profile_text >"$_prof.new.$$"
  if cmp -s "$_prof.new.$$" "$_prof"; then
    rm -f "$_prof.new.$$"
  else
    "$_parser" -Q -K -T "$_prof.new.$$" || { rm -f "$_prof.new.$$"; die "apparmor_parser rejected the profile: nothing was loaded"; }
    chmod 0644 "$_prof.new.$$"
    mv -f "$_prof.new.$$" "$_prof"
    _changed=1
    note "wrote $SB_PROFILE"
  fi
  if [ -n "$SB_ROOT" ]; then
    "$_parser" -Q -K -T "$_prof"
    note "apparmor_parser -Q: the profile parses (staged under $SB_ROOT, not loaded)"
  else
    apparmor_parser -r "$_prof" || die "apparmor_parser -r $SB_PROFILE failed"
    note "loaded: apparmor_parser -r $SB_PROFILE"
  fi
  [ "$_changed" = 1 ] || note "Kriya's sandbox profile and bwrap copy were already in place."
  if [ -z "$SB_ROOT" ] && [ -n "${SUDO_USER:-}" ] && command -v runuser >/dev/null 2>&1; then
    if runuser -u "$SUDO_USER" -- "$KRIYA_BWRAP" --unshare-net --ro-bind / / true 2>/dev/null; then
      say "Kriya's sandbox works for $SUDO_USER now."
    else
      warn "the profile is loaded but bwrap still fails for $SUDO_USER: run 'sh $(sh_quote "$(self_path)") sandbox-status' as $SUDO_USER"
    fi
  fi
  say "Done. In Kriya, press Check again (setup, or Settings → Safety Shield → Command fence), or restart Kriya One."
}

cmd_sandbox_disable() {
  [ "$OS_NAME" = Linux ] || die "sandbox-disable is for Linux"
  if [ -z "$SB_ROOT" ] && [ "$(id -u)" != 0 ]; then
    die "sandbox-disable needs root once (it removes $SB_PROFILE and $KRIYA_BWRAP). Run: $(sandbox_cmd sandbox-disable)"
  fi
  _prof="$SB_ROOT$SB_PROFILE"
  _dst="$SB_ROOT$KRIYA_BWRAP"
  if [ -f "$_prof" ]; then
    if [ -z "$SB_ROOT" ]; then apparmor_parser -R "$_prof" >/dev/null 2>&1 || true; fi
    rm -f "$_prof"
    note "removed (and unloaded) $SB_PROFILE"
  fi
  if [ -e "$_dst" ]; then
    rm -f "$_dst"
    note "removed $KRIYA_BWRAP"
  fi
  rmdir "$(dirname "$_dst")" 2>/dev/null || true
  say "Kriya's sandbox profile is not installed (Kriya can't chat on this computer until it is again)."
}

# What install runs on Linux: the sandbox works → nothing; Ubuntu's restriction blocks it → why, the exact command,
# and (only when someone answers yes on the terminal, or KRIYA_SANDBOX_ENABLE=yes) sudo sandbox-enable. Never silent.
cmd_sandbox_setup() {
  [ "$OS_NAME" = Linux ] || return 0
  _bw=$(sb_bwrap)
  if [ -z "$_bw" ]; then
    note "Kriya's sandbox needs bubblewrap: sudo apt install bubblewrap (Debian/Ubuntu) or sudo dnf install bubblewrap (Fedora)"
    return 0
  fi
  if sb_probe "$_bw"; then
    note "Kriya's sandbox works on this computer."
    return 0
  fi
  if [ "$(sb_sysctl)" != 1 ]; then
    warn "Kriya's sandbox can't start here ($SB_ERR); 'sh $(sh_quote "$(self_path)") sandbox-status' says more"
    return 0
  fi
  _cmd=$(sandbox_cmd sandbox-enable)
  say "One more step: Kriya's safety sandbox is blocked on this computer"
  note "Ubuntu 24.04 and later restrict unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1),"
  note "so bubblewrap can't start: $SB_ERR"
  note "Kriya runs every AI assistant inside that sandbox and never without it, so chats can't start until it is allowed."
  note "The fix is one-time and narrow: a root-owned copy of bubblewrap at $KRIYA_BWRAP and an AppArmor"
  note "profile ($SB_PROFILE) that lets only that copy create user namespaces. The rest of this computer keeps the restriction."
  note "It needs your password once:"
  note "  $_cmd"
  if sb_ask "${KRIYA_SANDBOX_ENABLE:-}" "Run it now?"; then
    sb_sudo sandbox-enable || warn "sandbox-enable did not finish: run the command above"
  else
    note "Not changed. Run the command above when you are ready; Kriya's setup and Settings show it too."
  fi
}

# Uninstall: the profile is shared by every instance on this computer; offer to remove it with the last one.
sandbox_uninstall_offer() {
  [ "$OS_NAME" = Linux ] && [ -f "$SB_ROOT$SB_PROFILE" ] || return 0
  for _e in "$KDIR"/*/kriya-one.env; do
    [ -f "$_e" ] && [ "$_e" != "$ENVFILE" ] || continue
    note "Kriya's sandbox profile ($SB_PROFILE) is kept for your other Kriya One instances."
    return 0
  done
  _cmd=$(sandbox_cmd sandbox-disable)
  note "Kriya's sandbox profile ($SB_PROFILE) and its bubblewrap copy ($KRIYA_BWRAP) are still installed."
  note "To remove them (needs your password once): $_cmd"
  if sb_ask "${KRIYA_SANDBOX_DISABLE:-}" "Remove them now?"; then
    sb_sudo sandbox-disable || warn "sandbox-disable did not finish: run the command above"
  fi
}

# The web browser tool's browser runs on its own, so it outlives Kriya (an update keeps the open pages). Uninstalling ends
# it: only the one that this instance's own browserd.json names, and only while that process still is that browser.
stop_tool_browser() {
  _bj="$INSTDIR/agent/tool-data/web-browser/browserd/browserd.json"
  [ -f "$_bj" ] || return 0
  _bp=$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$_bj" | head -n 1)
  [ -n "$_bp" ] || return 0
  case "$(ps -ww -o args= -p "$_bp" 2>/dev/null)" in
    *browserd.mjs*"$INSTDIR/agent/"*) ;;
    *) return 0 ;;
  esac
  kill "$_bp" 2>/dev/null || return 0
  _i=0
  while kill -0 "$_bp" 2>/dev/null && [ "$_i" -lt 25 ]; do # it gives Chromium 3 s to close, then ends it
    sleep 0.2
    _i=$((_i + 1))
  done
  note "stopped the web browser tool's browser"
}

cmd_uninstall() {
  cmd_stop
  stop_tool_browser
  if [ "$OS_NAME" = Darwin ]; then
    _pf=$(plist_file)
    if [ -f "$_pf" ]; then
      rm -f "$_pf"
      note "removed $_pf"
    fi
  else
    _uf=$(unit_file)
    if [ -f "$_uf" ]; then
      if systemd_user_ok; then
        systemctl --user disable "$(unit_name)" >/dev/null 2>&1 || true
      fi
      rm -f "$_uf"
      if systemd_user_ok; then
        systemctl --user daemon-reload >/dev/null 2>&1 || true
      fi
      note "removed $_uf"
    fi
  fi
  sandbox_uninstall_offer
  if [ "$PURGE" = 1 ]; then
    rm -rf "$INSTDIR"
    # MACF3: if no other instance remains in $KDIR, remove $KDIR/app ONLY when every entry in it is Kriya's own
    # release directory (.release-sha256 + server/main.ts) or the `current` symlink (never anything a user placed there).
    _other_inst=""
    for _e in "$KDIR"/*/kriya-one.env; do
      [ -f "$_e" ] && _other_inst="$_e" && break
    done
    if [ -z "$_other_inst" ] && [ -d "$KDIR/app" ] && [ ! -L "$KDIR/app" ]; then
      _app_safe=1
      for _ae in "$KDIR/app"/* "$KDIR/app"/.[!.]* "$KDIR/app"/..?*; do
        [ -e "$_ae" ] || [ -L "$_ae" ] || continue
        if [ "$(basename "$_ae")" = current ] && [ -L "$_ae" ]; then
          continue
        elif [ -d "$_ae" ] && [ ! -L "$_ae" ] && [ -f "$_ae/.release-sha256" ] && [ -f "$_ae/server/main.ts" ]; then
          continue
        else
          _app_safe=0
          break
        fi
      done
      if [ "$_app_safe" = 1 ]; then
        rm -rf "$KDIR/app"
        note "removed $KDIR/app (Kriya releases only, no other instance left)"
      fi
    fi
    # MACF3: remove the parent Kriya data folder only if Kriya itself created it and nothing else remains in it.
    if [ -f "$KDIR/.kriya-created" ]; then
      _other=$(find "$KDIR" -mindepth 1 -maxdepth 1 ! -name '.kriya-created' 2>/dev/null | head -n 1 || true)
      if [ -z "$_other" ]; then
        rm -f "$KDIR/.kriya-created"
        rmdir "$KDIR" 2>/dev/null && note "removed empty $KDIR (created by Kriya)" || true
      fi
    fi
    say "Kriya One Native \"$NAME\" uninstalled and data removed ($INSTDIR)."
  else
    say "Kriya One Native \"$NAME\" uninstalled. Data preserved in $INSTDIR."
  fi
}

# ---------------------------------------------------------------- NAT-MIG2: an old services.json into the registry
# 0.5 keeps services in $INSTDIR/agent/.one/registry.json and writes services.json from it, so a services.json copied
# over from 0.4 was reset to {}. Running: the server imports it now (kriya-one services import, the CLI socket);
# stopped: it waits in .one/services-import.json, which the server imports at its next start (then removes).
cmd_import_services() {
  _from=$1
  [ -f "$_from" ] || die "no such file: $_from"
  load_native_env || true
  [ -n "$APP_ROOT" ] && [ -f "$APP_ROOT/server/onecli-run.ts" ] || die "cannot locate Kriya One app root (pass --app-root DIR)"
  ensure_node
  ensure_node_strip_types
  node -e 'const d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); if (!d || typeof d.services !== "object" || d.services === null) process.exit(3)' "$_from" 2>/dev/null ||
    die "$_from is not a services.json (no \"services\" in it)"
  if [ -S "$INSTDIR/agent/.one/cli.sock" ] && wait_healthz 3; then
    UPA_HOME="$INSTDIR/agent" node "$APP_ROOT/server/onecli-run.ts" services import "$_from"
    return
  fi
  mkdir -p "$INSTDIR/agent/.one"
  chmod 700 "$INSTDIR/agent/.one" 2>/dev/null || true
  (umask 077 && cp "$_from" "$INSTDIR/agent/.one/services-import.json.tmp" && mv -f "$INSTDIR/agent/.one/services-import.json.tmp" "$INSTDIR/agent/.one/services-import.json")
  say "Kriya One \"$NAME\" is not running: its services are imported when it starts (sh $0 start --name $NAME)."
}

main() {
  [ $# -ge 1 ] || { usage; exit 0; }
  CMD="$1"
  shift
  case "$CMD" in
    -h|--help|help) usage; exit 0 ;;
    install|start|open|stop|restart|status|logs|uninstall|unit|plist|check|recover|prepare) ;;
    sandbox-status|sandbox-setup|sandbox-enable|sandbox-disable) ;;
    https|funnel) REACH_ARG="${1:-}"; [ "$REACH_ARG" = on ] || [ "$REACH_ARG" = off ] || die "$CMD on|off"; shift ;;
    import-services) IMPORT_FROM="${1:-}"; [ -n "$IMPORT_FROM" ] && [ "${IMPORT_FROM#-}" = "$IMPORT_FROM" ] || die "import-services FILE (an old .one/services.json or .one/registry.json)"; shift ;;
    *) die "unknown command '$CMD' (run with --help)" ;;
  esac

  NAME="assistant"
  PORT="8810" PORT_SET=""
  BIND="127.0.0.1" BIND_SET=""
  KDIR="${KRIYA_DIR:-$HOME/Kriya}"
  APP_ROOT=$(default_app_root) APP_ROOT_SET=""
  SHARES="" SHARES_SET=""
  MEMORY="" MEMORY_SET=""
  TASKS_MAX="" TASKS_SET=""
  UNGUARDED=0
  NO_AGENTS=0
  # KRIYA_NO_SYSTEMD=1: an update of an instance that runs without systemd keeps it so (server/linuxupdate.mjs).
  NO_SYSTEMD="${KRIYA_NO_SYSTEMD:-0}"
  NO_LAUNCHD=0
  NO_OPEN=0
  FOLLOW=0
  PURGE=0

  while [ $# -gt 0 ]; do
    case "$1" in --*=*) _o="$1"; shift; set -- "${_o%%=*}" "${_o#*=}" "$@" ;; esac
    case "$1" in
      --name) [ $# -ge 2 ] || die "--name needs a value"; NAME="$2"; shift 2 ;;
      --port) [ $# -ge 2 ] || die "--port needs a value"; PORT="$2" PORT_SET=1; shift 2 ;;
      --bind) [ $# -ge 2 ] || die "--bind needs a value"; BIND="$2" BIND_SET=1; shift 2 ;;
      --data) [ $# -ge 2 ] || die "--data needs a value"; KDIR="$2"; shift 2 ;;
      --app-root) [ $# -ge 2 ] || die "--app-root needs a value"; APP_ROOT="$2" APP_ROOT_SET=1; shift 2 ;;
      --share) [ $# -ge 2 ] || die "--share needs a value"; SHARES="${SHARES:+$SHARES|}$2" SHARES_SET=1; shift 2 ;;
      --memory) [ $# -ge 2 ] || die "--memory needs a value"; MEMORY="$2" MEMORY_SET=1; shift 2 ;;
      --tasks-max) [ $# -ge 2 ] || die "--tasks-max needs a value"; TASKS_MAX="$2" TASKS_SET=1; shift 2 ;;
      --unguarded) UNGUARDED=1; shift ;;
      --no-agents) NO_AGENTS=1; shift ;;
      --no-systemd) NO_SYSTEMD=1; shift ;;
      --no-launchd) NO_LAUNCHD=1; shift ;;
      --no-open) NO_OPEN=1; shift ;;
      --follow|-f) FOLLOW=1; shift ;;
      --purge) PURGE=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown option '$1'" ;;
    esac
  done

  check_name "$NAME"
  check_port "$PORT"
  KDIR=$(expand_home "$KDIR")
  [ -z "$APP_ROOT" ] || APP_ROOT=$(expand_home "$APP_ROOT")
  INSTDIR="$KDIR/$NAME"
  ENVFILE="$INSTDIR/kriya-one.env"
  case "$CMD" in install|start|open|stop|restart|uninstall|unit|plist|recover|https|funnel|import-services) refuse_old_instance ;; esac
  case "$CMD" in install|start|restart|stop|uninstall) refuse_real_instance_in_tests ;; esac

  case "$CMD" in
    install) cmd_install ;;
    start) cmd_start ;;
    open) cmd_open ;;
    stop) cmd_stop ;;
    restart) cmd_restart ;;
    status) cmd_status ;;
    logs) cmd_logs ;;
    uninstall) cmd_uninstall ;;
    unit) cmd_unit ;;
    plist) cmd_plist ;;
    check) cmd_check ;;
    recover) cmd_recover ;;
    prepare) cmd_prepare ;;
    sandbox-status) cmd_sandbox_status ;;
    sandbox-setup) cmd_sandbox_setup ;;
    sandbox-enable) cmd_sandbox_enable ;;
    sandbox-disable) cmd_sandbox_disable ;;
    https|funnel) cmd_reach "$CMD" "$REACH_ARG" ;;
    import-services) cmd_import_services "$IMPORT_FROM" ;;
  esac
}

{ main "$@"; }
