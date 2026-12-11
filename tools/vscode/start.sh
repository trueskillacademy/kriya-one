#!/bin/bash
# VS Code in the browser for the canvas (server/vscode.ts, docs/kriya-one/vscode.md): code-server on 127.0.0.1:$PORT,
# reached only through the server's proxy under the canvas origin (no password of its own: the panel's sign-in and the
# frame's canvas token are the gate). Started by the server on first open, as the session user; stopped when idle.
#   KRIYA_CODE_SERVER_DIR  the code-server release (default /opt/code-server: docker/one.Dockerfile), run with this
#                          image's Node 24 (its own bundled node is left out of the image)
#   KRIYA_VSCODE_DATA      its settings, state and extensions (default ~/.local/share/code-server: the home volume)
set -euo pipefail
# S10: with KRIYA_TOOL_TOKEN (the Kriya server always sets it) code-server goes on a private unix socket behind
# start.mjs's token-checking front door on $PORT; never `--auth none` on a loopback port any local program can reach.
if [ -n "${KRIYA_TOOL_TOKEN:-}" ]; then exec node "$(dirname "$0")/start.mjs"; fi
root="${KRIYA_CODE_SERVER_DIR:-/opt/code-server}"
data="${KRIYA_VSCODE_DATA:-$HOME/.local/share/code-server}"
mkdir -p "$data/User" "$data/extensions"
# The first start's settings: the theme follows the panel (light / dark), no telemetry, no update checks, no AI chat.
[ -e "$data/User/settings.json" ] || cp "$(dirname "$0")/settings.json" "$data/User/settings.json"
# Workspace trust on and no automatic tasks, on every start (red team 0.4.11 M2; an older install's file had trust off).
# With the command jail on, the server sets KRIYA_VSCODE_JAIL_SHELL: every terminal profile becomes the jailed shell (JAIL2).
node "$(dirname "$0")/enforce-settings.mjs" "$data/User/settings.json"
# Every setting is on this command line: an empty config file, so code-server writes none (with a password) of its own.
[ -e "$data/config.yaml" ] || : > "$data/config.yaml"
# Extensions from Open VSX only, never Microsoft's marketplace.
export EXTENSIONS_GALLERY='{"serviceUrl":"https://open-vsx.org/vscode/gallery","itemUrl":"https://open-vsx.org/vscode/item","resourceUrlTemplate":"https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}"}'
exec node "$root" --bind-addr "127.0.0.1:$PORT" --auth none --config "$data/config.yaml" \
  --user-data-dir "$data" --extensions-dir "$data/extensions" \
  --disable-telemetry --disable-update-check --disable-getting-started-override --disable-proxy
