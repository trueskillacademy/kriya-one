#!/bin/sh
# O1 · Lightweight Native Menu-Bar / Tray Helper for macOS & Linux (0 Electron bloat)
# Provides Open Kriya, Restart, View Logs, Status, Quit, and SwiftBar/xbar menu output
# using zero Electron / zero heavy runtime dependencies.
#
# Usage:
#   sh scripts/native-tray/kriya-menubar.sh [status|open|restart|logs|quit|swiftbar|menu|help] [--name NAME] [--port PORT] [--bind ADDR] [--data DIR]
set -eu

SELF_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
APP_ROOT="${KRIYA_APP_ROOT:-$(CDPATH='' cd -- "$SELF_DIR/../.." && pwd -P)}"
CMD="status"
NAME="${KRIYA_ONE_NAME:-assistant}"
PORT="${KRIYA_ONE_PORT:-8810}"
BIND="${KRIYA_ONE_BIND:-127.0.0.1}"
KDIR="${KRIYA_DIR:-$HOME/Kriya}"
PORT_SET=""
BIND_SET=""

usage() {
  cat <<'EOF'
Kriya One Native Menu-Bar Helper (0 Electron bloat).
Usage: sh scripts/native-tray/kriya-menubar.sh [command] [options]

Commands:
  status     Print concise status line (running/stopped, URL)
  swiftbar   Emit SwiftBar/xbar menu-bar plugin format (Open Kriya, Restart, View Logs, Quit)
  open       Open Kriya One UI window
  restart    Restart Kriya One native instance
  logs       Open or display server.log
  quit       Stop Kriya One native instance
  menu       Show native macOS AppleScript quick-action menu (macOS only)
  help       Show this help

Options:
  --name NAME   Instance name (default: assistant)
  --port PORT   Panel port (default: 8810)
  --bind ADDR   Bind address (default: 127.0.0.1)
  --data DIR    Base data directory (default: ~/Kriya)
EOF
}

if [ $# -gt 0 ]; then
  case "$1" in
    status|swiftbar|open|restart|logs|quit|menu|help|-h|--help)
      CMD="$1"
      shift
      ;;
  esac
fi

while [ $# -gt 0 ]; do
  case "$1" in
    --name) [ $# -ge 2 ] || { printf 'kriya-menubar: --name needs a value\n' >&2; exit 2; }; NAME="$2"; shift 2 ;;
    --port) [ $# -ge 2 ] || { printf 'kriya-menubar: --port needs a value\n' >&2; exit 2; }; PORT="$2"; PORT_SET=1; shift 2 ;;
    --bind) [ $# -ge 2 ] || { printf 'kriya-menubar: --bind needs a value\n' >&2; exit 2; }; BIND="$2"; BIND_SET=1; shift 2 ;;
    --data) [ $# -ge 2 ] || { printf 'kriya-menubar: --data needs a value\n' >&2; exit 2; }; KDIR="$2"; shift 2 ;;
    -h|--help) CMD="help"; shift ;;
    *) printf 'kriya-menubar: unknown option "%s"\n' "$1" >&2; exit 2 ;;
  esac
done

case "$CMD" in
  help|-h|--help) usage; exit 0 ;;
esac

INSTDIR="$KDIR/$NAME"
ENVFILE="$INSTDIR/kriya-one.env"
LOGFILE="$INSTDIR/logs/server.log"
MANAGER="$APP_ROOT/deploy/one/kriya-native.sh"

if [ -f "$ENVFILE" ]; then
  while IFS= read -r _line; do
    case "$_line" in ""|\#*) continue ;; esac
    _k=${_line%%=*}
    _v=${_line#*=}
    case "$_v" in
      \'*\') _v=${_v#\'}; _v=${_v%\'} ;;
      \"*\") _v=${_v#\"}; _v=${_v%\"} ;;
    esac
    case "$_k" in
      KRIYA_ONE_PORT) [ -n "$PORT_SET" ] || PORT="$_v" ;;
      KRIYA_ONE_BIND) [ -n "$BIND_SET" ] || BIND="$_v" ;;
    esac
  done <"$ENVFILE"
fi

URL="http://$BIND:$PORT/"

is_healthy() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "http://$BIND:$PORT/healthz" >/dev/null 2>&1
  elif command -v node >/dev/null 2>&1; then
    node -e "fetch('http://$BIND:$PORT/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1
  else
    return 1
  fi
}

run_manager() {
  sh "$MANAGER" "$1" --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --app-root "$APP_ROOT"
}

case "$CMD" in
  status)
    if is_healthy; then
      printf 'Kriya One (%s): running at %s\n' "$NAME" "$URL"
    else
      printf 'Kriya One (%s): stopped (%s)\n' "$NAME" "$URL"
    fi
    ;;
  swiftbar)
    if is_healthy; then
      printf 'Kriya ●\n'
      printf -- '---\n'
      printf 'Status: Running (%s · :%s)\n' "$NAME" "$PORT"
    else
      printf 'Kriya ○\n'
      printf -- '---\n'
      printf 'Status: Stopped (%s · :%s)\n' "$NAME" "$PORT"
    fi
    printf 'Open Kriya | bash="%s" param1="open" param2="--name" param3="%s" terminal=false\n' "$SELF_DIR/kriya-menubar.sh" "$NAME"
    printf 'Restart | bash="%s" param1="restart" param2="--name" param3="%s" terminal=false refresh=true\n' "$SELF_DIR/kriya-menubar.sh" "$NAME"
    printf 'View Logs | bash="%s" param1="logs" param2="--name" param3="%s" terminal=false\n' "$SELF_DIR/kriya-menubar.sh" "$NAME"
    printf -- '---\n'
    printf 'Quit | bash="%s" param1="quit" param2="--name" param3="%s" terminal=false refresh=true\n' "$SELF_DIR/kriya-menubar.sh" "$NAME"
    ;;
  open)
    run_manager open
    ;;
  restart)
    run_manager restart
    ;;
  logs)
    if [ "$(uname -s)" = Darwin ] && command -v open >/dev/null 2>&1 && [ -f "$LOGFILE" ]; then
      open -a Console "$LOGFILE" >/dev/null 2>&1 || open "$LOGFILE"
    elif [ -f "$LOGFILE" ]; then
      tail -n 100 "$LOGFILE"
    else
      printf 'kriya-menubar: no log file yet at %s\n' "$LOGFILE"
    fi
    ;;
  quit)
    run_manager stop
    ;;
  menu)
    if [ "$(uname -s)" != Darwin ] || ! command -v osascript >/dev/null 2>&1; then
      printf 'kriya-menubar: native menu dialog requires macOS osascript (use open|restart|logs|status|quit)\n' >&2
      exit 1
    fi
    _pick=$(osascript -e 'choose from list {"Open Kriya", "Restart", "View Logs", "Quit"} with title "Kriya One" with prompt "Choose an action:"' 2>/dev/null || true)
    case "$_pick" in
      "Open Kriya") run_manager open ;;
      "Restart") run_manager restart ;;
      "View Logs") [ -f "$LOGFILE" ] && open "$LOGFILE" ;;
      "Quit") run_manager stop ;;
    esac
    ;;
esac
