#!/bin/bash
# Every try of codex-live.ts, four at a time, each in its own home. Usage: CODEX_LIVE_MODEL=<model> run.sh <an empty folder outside /tmp> [first port]
D=$(realpath -m "$1"); P=${2:-19800}; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$D"; i=0
ALL=${ONLY:-click works network python typing background patch others dead gone rules script meeting app sdk}
for s in $ALL; do
  timeout 230 node "$HERE/codex-live.ts" "$D" $((P + i)) "$s" > "$D/$s.log" 2>&1 & i=$((i + 1))
  while [ "$(jobs -rp | wc -l)" -ge 4 ]; do sleep 0.5; done
done
wait
for s in $ALL; do grep -A1 -E '^(PASS|FAIL|KNOWN)' "$D/$s.log" | grep -v '^--$' || { echo "FAIL [$s] no answer" | tee -a "$D/$s.log"; tail -6 "$D/$s.log"; }; done
if grep -q '^FAIL' "$D"/*.log; then echo; echo 'NOT PROVEN: at least one try failed. Leave Codex off.'; exit 1; fi
echo; echo "ALL PASSED with $(codex --version) on $(node -p process.platform). README.md says what to switch on."
