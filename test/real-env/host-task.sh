#!/bin/sh
# REAL-ENV P0 host task for the Mac and the Linux test server (docs/testing/real-env.md). Run from the repo checkout of the
# commit under test, on the machine itself, as the person's own user (never with sudo):
#
#   Mac:          sh test/real-env/host-task.sh mac   <Lab .app.tar.gz|.dmg|.app> <release .app> [<Lab N+1> [<Lab N+2>]]
#   the Linux test server: sh test/real-env/host-task.sh linux --build
#
# Results: ~/KriyaLab/results/<machine>-p0-<UTC time>/ (REPORT.md, report.html, results.jsonl, screenshots/).
# The Lab is kept running afterwards (lived-in); "sh test/real-env/host-task.sh stop" quits it.
set -eu
cd "$(dirname "$0")/../.."
machine="${1:-}"
[ -n "$machine" ] || { sed -n '2,10p' "$0"; exit 2; }
shift
: "${REAL_ENV_TOKENS:=1}" "${REAL_ENV_BUDGET_USD:=1}"
export REAL_ENV_TOKENS REAL_ENV_BUDGET_USD
out="$HOME/KriyaLab/results/$machine-p0-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$out"
if [ -z "${CHROMIUM_PATH:-}" ]; then
  for c in "$HOME"/.cache/ms-playwright/chromium-*/chrome-*/chrome "$HOME"/Library/Caches/ms-playwright/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium; do
    [ -x "$c" ] && { CHROMIUM_PATH="$c"; export CHROMIUM_PATH; break; }
  done
fi
case "$machine" in
  mac)
    [ $# -ge 2 ] || { echo "usage: $0 mac <Lab artefact> <release .app> [<Lab N+1> [<Lab N+2>]]" >&2; exit 2; }
    set -- --lab "$1" --release "$2" ${3:+--n1 "$3"} ${4:+--n2 "$4"}
    ;;
  linux)
    if [ "${1:-}" = "--build" ]; then
      zip="${REAL_ENV_ELECTRON_ZIP:-}"
      sums="${REAL_ENV_ELECTRON_SUMS:-}"
      [ -n "$zip" ] && [ -n "$sums" ] || { echo "set REAL_ENV_ELECTRON_ZIP=<electron-v45.7.0-linux-arm64.zip> and REAL_ENV_ELECTRON_SUMS=<SHASUMS256.txt>" >&2; exit 2; }
      set -- --build-linux --electron-zip "$zip" --electron-sums "$sums"
      # the Linux test server's AppArmor blocks bubblewrap until /etc/apparmor.d/bwrap exists (root): see the report's host.native-guard line
      [ "${REAL_ENV_GUARDED_ONLY:-0}" = 1 ] || set -- "$@" --unguarded-host
    fi
    ;;
  stop)
    case "$(uname -s)" in Darwin) m=mac ;; *) m=linux ;; esac
    exec node test/real-env/run.mjs --machine "$m" --tier p0 --no-install --only __none__ --stop --out "$out"
    ;;
  *) echo "machine: mac | linux | stop" >&2; exit 2 ;;
esac
node test/real-env/run.mjs --machine "$machine" --tier p0 --out "$out" "$@" 2>&1 | tee "$out/runner.log"
echo "report: $out/REPORT.md"
