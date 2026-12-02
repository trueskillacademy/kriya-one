#!/usr/bin/env bash
# Stop the standalone agent server started by run.sh. Agent sessions (tmux -L upa) keep running.
#   ./stop.sh --all   also ends the master and every worker session.
here="$(cd "$(dirname "$0")" && pwd)"
PATTERN="node [^ ]*${here//./\\.}/server/main\.ts"
pkill -f "$PATTERN" && echo "stopped" || echo "not running"
if [[ "${1:-}" == "--all" ]]; then
  tmux -L "${UPA_TMUX_SOCKET:-upa}" kill-server 2>/dev/null && echo "sessions ended" || echo "no sessions running"
fi
