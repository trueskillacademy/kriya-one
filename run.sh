#!/usr/bin/env bash
# Kriya agent server (standalone, without the launchpad): the control panel on :7800 (UPA_PORT).
#   ./run.sh      foreground (Ctrl+C stops the server; agent sessions in tmux keep running and are re-attached)
# Run it from a service manager of your choice to keep it up; with tailscale serve on port + 10000 it gets HTTPS.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"   # node, claude
[ -d node_modules ] || npm install --no-audit --no-fund
# The tailnet HTTPS address (tailscale serve, port + 10000), shown when the microphone needs a secure origin.
if [ -z "${UPA_HTTPS_URL:-}" ] && command -v tailscale >/dev/null; then
  host=$(tailscale status --json 2>/dev/null | jq -r '.Self.DNSName // empty' | sed 's/\.$//')
  if [ -n "$host" ]; then export UPA_HTTPS_URL="https://$host:$(( ${UPA_PORT:-7800} + 10000 ))"; fi
fi
exec node "$PWD/server/main.ts" "$@"
