#!/bin/bash
# Smoke test of one agent image on any platform, with nothing from the host but Docker (no launchpad, no host
# services, no Claude login): the image's arch, the server's /healthz, the master Claude session, the binaries,
# headless Chromium through playwright-core, and every tool's MCP server. For a foreign arch
# under QEMU (e.g. linux/amd64 on the DGX) give the platform; startup is several times slower there.
#   docker/verify/smoke-image.sh [image=kriya-agent:local] [platform=linux/<docker host arch>] [port=18899]
# The agent folder is a temporary one, removed at the end with the container (KEEP=1 keeps both).
set -uo pipefail
image="${1:-kriya-agent:local}" platform="${2:-linux/$(docker version -f '{{.Server.Arch}}')}" port="${3:-18899}"
arch="${platform#linux/}"
HERE="$(cd "$(dirname "$0")" && pwd)"
name="kriya-smoke-$arch-$$"
root=$(mktemp -d "${TMPDIR:-/tmp}/kriya-smoke.XXXXXX")
fails=0
ok() { echo "PASS $*"; }
bad() { echo "FAIL $*"; fails=$((fails + 1)); }
in_agent() { docker exec -u agent "$name" bash -c "set -o pipefail; $1"; }
# Under QEMU some things fail that work natively (Go's runtime in gh segfaults; Chromium's zygote traps, so a tool
# that launches Chromium with its own flags can't render): reported, not counted. Run natively to check them.
qemu_known() { if [ -n "$emulated" ]; then echo "QEMU $* (an emulation limit; check natively)"; qemu=$((qemu + 1)); else bad "$*"; fi; }
qemu=0
# shellcheck disable=SC2329 # run by the EXIT trap below
cleanup() {
  [ "${KEEP:-0}" = 1 ] && { echo "kept: container $name, folder $root"; return; }
  docker rm -f "$name" >/dev/null 2>&1
  # The entrypoint makes root-owned folders (.provision); remove them from inside a throwaway container.
  docker run --rm --platform "$platform" --entrypoint rm -v "$root:/x" "$image" -rf /x/data /x/home >/dev/null 2>&1
  rm -rf "$root"
}
trap cleanup EXIT

[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image" 2>/dev/null)" = "$platform" ] && ok "image $image is $platform" || { bad "image $image is $platform ($(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image" 2>&1))"; exit 1; }

# Under QEMU, Claude Code's Bun runtime needs the system allocator (Malloc=1; server/safeenv.ts passes it on).
emulated=; [ "$arch" != "$(docker version -f '{{.Server.Arch}}')" ] && emulated=1 && echo "INFO $platform is emulated (QEMU): Malloc=1"
mkdir -p "$root/data" "$root/home" "$root/run"
gen() { head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40; }
jq -n --arg a "$(gen)" --arg b "$(gen)" --arg c "$(gen)" --arg d "$(gen)" \
  '{UPA_PASSWORD:$a, UPA_SSO_KEY:$b, UPA_LAUNCHPAD_TOKEN:$c, UPA_INBOUND_TOKEN:$d}' > "$root/run/secrets.json"
chmod 600 "$root/run/secrets.json"   # the agent user inside has the host uid, as with run-dev.sh
start=$(date +%s)
docker run -d --name "$name" --platform "$platform" \
  --cap-add NET_ADMIN --shm-size 1g -p "127.0.0.1:$port:7800" \
  -e UPA_AGENT_ID=smoke -e UPA_AGENT_NAME=smoke -e UPA_COOKIE_NAME=upa_auth_smoke -e UPA_TOOLS=all \
  -e UPA_HOST_PORTS= -e UPA_ALLOW_LAN=0 ${emulated:+-e Malloc=1} \
  -v "$root/data:/agent" -v "$root/home:/home/agent" -v "$root/run:/run/upa:ro" \
  "$image" >/dev/null || { bad "docker run"; exit 1; }

if timeout 600 bash -c "until curl -fsS http://127.0.0.1:$port/healthz >/dev/null 2>&1; do sleep 2; done"; then
  ok "/healthz answers after $(( $(date +%s) - start ))s: $(curl -fsS "http://127.0.0.1:$port/healthz")"
else
  bad "/healthz (logs below)"; docker logs --tail 40 "$name"
fi
echo "INFO uname -m in the container: $(in_agent 'uname -m')"

for c in 'claude --version' 'node --version' 'chromium --version' 'ffmpeg -version | head -1' 'uv --version' 'python3 --version' 'tmux -V'; do
  out=$(in_agent "$c" 2>&1) && ok "$c → $out" || bad "$c → $out"
done
out=$(in_agent 'gh --version | head -1' 2>&1) && ok "gh --version → $out" || qemu_known "gh --version → $(head -1 <<< "$out")"

# Headless Chromium through playwright-core (what the tools and server/review.ts use), at $CHROMIUM_PATH; under QEMU
# with --no-zygote (its zygote's children trap there). The helpers come from this checkout, so an image built before
# they existed is checked too.
for f in chromium-check.mjs mcp-list.mjs; do docker cp "$HERE/$f" "$name:/tmp/$f" >/dev/null && docker exec "$name" chmod a+r "/tmp/$f"; done
out=$(in_agent "cd /tmp && node /tmp/chromium-check.mjs ${emulated:+--no-zygote}" 2>&1) && ok "headless $out${emulated:+ (--no-zygote)}" || bad "Chromium headless: $out"

# The master session writes its mcp.json, then Claude starts (not logged in: no token here).
timeout 300 bash -c "until docker exec -u agent $name tmux -L upa capture-pane -p -t upa-master 2>/dev/null | grep -q '❯'; do sleep 2; done"
screen=$(in_agent 'tmux -L upa capture-pane -p -t upa-master' 2>&1)
grep -q 'Claude Code v' <<< "$screen" && ok "master Claude session started ($(grep -o 'Claude Code v[0-9.]*' <<< "$screen" | head -1))" || { bad "master Claude session"; echo "$screen" | tail -15; }

out=$(in_agent 'node /tmp/mcp-list.mjs' 2>&1) && ok "every tool's MCP server starts and lists its tools" || bad "MCP servers"
# shellcheck disable=SC2001 # indents every line of a multi-line output
sed 's/^/  /' <<< "$out"

echo
[ "$qemu" = 0 ] || echo "$qemu check(s) hit known QEMU limits (not counted)"
[ "$fails" = 0 ] && echo "smoke test passed: $image on $platform" || echo "$fails check(s) failed: $image on $platform"
exit $((fails > 0))
