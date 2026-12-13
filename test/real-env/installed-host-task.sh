#!/bin/sh
# NAT-TEST2 host task for the Mac (and the Linux test server): Kriya One as installed (test/real-env/installed.mjs,
# docs/RELEASING.md step 5d). Run from the repo checkout of the release commit, as the computer's own user:
#   sh test/real-env/installed-host-task.sh <release folder | public | build> [installed.mjs options…]
#   e.g.  sh test/real-env/installed-host-task.sh ~/Downloads/kriya-release-0.5.1 --from public
# Every install is a throwaway (its own name t2-…, port pair from 19700, scratch folder) and is uninstalled at the end;
# the computer's own Kriya One, ~/Kriya and its LaunchAgent are not touched. The report: $REAL_ENV_OUT/REPORT.md.
set -eu
cd "$(dirname "$0")/../.."
channel=${1:-public}
[ $# -eq 0 ] || shift
out=${REAL_ENV_OUT:-$HOME/KriyaLab/results/installed-$(date +%Y%m%dT%H%M%S)}
command -v node >/dev/null 2>&1 || { echo "installed-host-task: Node.js 24 is needed (the same one Kriya uses)" >&2; exit 2; }
command -v curl >/dev/null 2>&1 || { echo "installed-host-task: curl is needed" >&2; exit 2; }
[ -d node_modules/playwright-core ] || npm ci --no-audit --no-fund
mkdir -p "$out"
status=0
node test/real-env/installed.mjs --channel "$channel" --out "$out" "$@" || status=$?
echo "installed-host-task: exit $status; report: $out/REPORT.md"
exit "$status"
