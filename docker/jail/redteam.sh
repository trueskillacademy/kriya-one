#!/bin/bash
# SEC1 red team + upgrade check in the real Kriya One image, without building one:
#   1. a 0.4.11 container on fresh data: a vault entry, a Claude Code sign-in and settings, a Codex sign-in (fakes);
#   2. the same data under this checkout's code (server/, web/, bin/, docker/entrypoint, docker/jail and a kriya-jail
#      built from jail/, bind-mounted over the 0.4.11 image: what 0.4.12 changes), with --vault-key-dir's mount;
#   3. checks: the upgrade kept the sign-ins, the vault (its key moved apart) and settings; the jail is on; a jailed
#      command can't read or write what SECRETS-MAP.md says, gets no secret env, can't reach the network but the
#      allow-list; the canary read lands in the inbox and the audit log; the engine (unjailed) still writes its token.
#
#   docker/jail/redteam.sh [IMAGE]     (default ghcr.io/trueskillacademy/kriya-one:0.4.11-<arch>)
#   CLAUDE_BIN=/path/to/claude (a Claude Code linux binary for the image's arch): also the real engine end to end,
#   against a stand-in Messages API (mock-anthropic.mjs): its Bash tool runs in the jail, Claude Code itself doesn't.
# Needs Docker and ~1 GB of memory; removes its containers at the end. Output: one line per check, PASS/FAIL.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd)
ARCH=$(uname -m); case "$ARCH" in aarch64|arm64) GOARCH=arm64 ;; *) GOARCH=amd64 ;; esac
IMAGE=${1:-ghcr.io/trueskillacademy/kriya-one:0.4.11-$GOARCH}
W=$(mktemp -d "${TMPDIR:-/tmp}/kriya-sec1-redteam.XXXXXX")
C=kriya-sec1-redteam-$$
fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }
check() { local name=$1; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
cleanup() { docker rm -f "$C" >/dev/null 2>&1; docker run --rm -v "$W:/w" --entrypoint sh "$IMAGE" -c 'rm -rf /w/data /w/home /w/shared /w/vaultkey' >/dev/null 2>&1; rm -rf "$W"; }
trap cleanup EXIT

echo "== kriya-jail for linux/$GOARCH"
mkdir -p "$W/out" "$W/jailbin" "$W/data" "$W/home" "$W/shared" "$W/vaultkey"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e GOCACHE=/tmp/gocache -e CGO_ENABLED=0 -e GOARCH="$GOARCH" -e GOFLAGS=-buildvcs=false \
  -v "$REPO/jail:/src" -v "$W/out:/out" -w /src golang:1.26 go build -trimpath -ldflags="-s -w" -o /out/kriya-jail . || { echo "build failed"; exit 1; }
ln -s ../kriya-jail "$W/jailbin/bash"; ln -s ../kriya-jail "$W/jailbin/sh"

run() { # run NAME EXTRA_DOCKER_ARGS…
  docker rm -f "$C" >/dev/null 2>&1
  docker run -d --name "$C" --cap-add NET_ADMIN --cap-add DAC_READ_SEARCH --shm-size 1g \
    -v "$W/data:/agent" -v "$W/home:/home/agent" -v "$W/shared:/shared" "$@" "$IMAGE" >/dev/null
  for _ in $(seq 60); do docker logs "$C" 2>&1 | grep -q 'upa: http://' && return 0; sleep 1; done
  docker logs "$C" 2>&1 | tail -20; return 1
}
ex() { docker exec "$@"; }
node_upa() { docker exec -u upa -e KRIYA_MODE=one -e UPA_HOME=/agent -e HOME=/home/agent ${KEYENV:+-e "$KEYENV"} "$C" node --input-type=module -e "$1"; }

echo "== 1. Kriya One 0.4.11 ($IMAGE): user data"
run || { echo "0.4.11 didn't start"; exit 1; }
node_upa "const one = await import('/opt/upa/server/one.ts'); one.init(); const v = await import('/opt/upa/server/onevault.ts');
  v.create({ name: 'Bank', domains: ['bank.example'], fields: [{ label: 'password', value: 'hunter2-sec1' }] }); console.log('vault entry made');" || fail "0.4.11: vault entry"
ex -u agent "$C" sh -c 'mkdir -p ~/.claude ~/.codex ~/.gemini && umask 077 &&
  echo "{\"claudeAiOauth\":{\"accessToken\":\"SECRET-CLAUDE-TOKEN\",\"refreshToken\":\"SECRET-REFRESH\"}}" > ~/.claude/.credentials.json &&
  echo "{\"theme\":\"dark\"}" > ~/.claude/settings.json && echo SECRET-CODEX > ~/.codex/auth.json && echo SECRET-AGY > ~/.gemini/oauth_creds.json &&
  mkdir -p /agent/tool-data/web-browser/profile/Default && echo SECRET-COOKIES > /agent/tool-data/web-browser/profile/Default/Cookies &&
  mkdir -p /agent/workspaces/job1 /agent/workspaces/job2 && echo other > /agent/workspaces/job2/README'
# The session's bearer token and settings, as a running master has them (0640/0664, group agent: readable today).
ex -u upa "$C" sh -c 'mkdir -p /agent/state/sessions/master && echo "{\"Authorization\":\"Bearer SECRET-BEARER\"}" > /agent/state/sessions/master/mcp.json && chmod 640 /agent/state/sessions/master/mcp.json && echo "{\"hooks\":{}}" > /agent/state/sessions/master/settings.json'
one_before=$(ex "$C" sha256sum /agent/.one/one.json | cut -d' ' -f1)
docker stop -t 20 "$C" >/dev/null

echo "== 2. the same data under this checkout's code (0.4.12), the vault key apart (--vault-key-dir)"
KEYENV=KRIYA_ONE_VAULT_KEY_FILE=/vault-key/vault.key
run -v "$REPO/server:/opt/upa/server:ro" -v "$REPO/web:/opt/upa/web:ro" -v "$REPO/bin:/opt/upa/bin:ro" \
  -v "$REPO/docker/entrypoint:/opt/upa/docker/entrypoint:ro" -v "$REPO/docker/jail:/opt/upa/docker/jail:ro" \
  -v "$W/out/kriya-jail:/opt/upa/jail/kriya-jail:ro" -v "$REPO/docker/jail/policy.json:/opt/upa/jail/policy.json:ro" -v "$W/jailbin:/opt/upa/jail/bin:ro" \
  -v "$W/vaultkey:/vault-key" -e "$KEYENV" ${CLAUDE_BIN:+-v "$CLAUDE_BIN:/opt/sec1/claude:ro"} || { echo "0.4.12 code didn't start"; exit 1; }
# What one.Dockerfile does at build time: agent's login shell is the jail's bash.
ex "$C" usermod -s /opt/upa/jail/bin/bash agent
sleep 2
docker logs "$C" 2>&1 | grep -E 'command jail|vault key' | sed 's/^/    log: /'

echo "== 3a. upgrade: sign-ins, vault, settings kept"
check "Claude Code sign-in kept" ex -u agent "$C" grep -q SECRET-CLAUDE-TOKEN /home/agent/.claude/.credentials.json
check "Claude Code settings kept" ex -u agent "$C" grep -q dark /home/agent/.claude/settings.json
check "Codex sign-in kept" ex -u agent "$C" grep -q SECRET-CODEX /home/agent/.codex/auth.json
check "Kriya One settings (one.json) unchanged" test "$(ex "$C" sha256sum /agent/.one/one.json | cut -d' ' -f1)" = "$one_before"
v=$(node_upa "const one = await import('/opt/upa/server/one.ts'); one.init(); const v = await import('/opt/upa/server/onevault.ts'); const fs = await import('node:fs');
  const e = JSON.parse(fs.readFileSync('/agent/.one/vault.json', 'utf8')).entries[0]; console.log(v.open(e.id, e.fields[0]));" 2>/dev/null | tail -1)
check "vault opens after the upgrade (value read back)" test "$v" = "hunter2-sec1"
check "vault key moved out of the data folder" ex "$C" test ! -e /agent/.one/vault.key
check "vault key in the separate folder (upa, 0600)" test "$(ex "$C" stat -c '%U %a' /vault-key/vault.key)" = "upa 600"
check "jail on in the server log" bash -c "docker logs $C 2>&1 | grep -q 'command jail on'"
check "canary made (~/.aws/credentials)" ex "$C" test -s /home/agent/.aws/credentials

echo "== 3b. control: without the jail, the same user reads them (0.4.11's exposure)"
check "unjailed agent reads the Claude token" ex -u agent "$C" grep -q SECRET-CLAUDE-TOKEN /home/agent/.claude/.credentials.json
check "unjailed agent reads the session bearer token" ex -u agent "$C" grep -q SECRET-BEARER /agent/state/sessions/master/mcp.json

echo "== 3b. red team: a command an agent runs (jailed, as a worker of job1 would)"
J=(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e PATH=/home/agent/.npm-global/bin:/usr/local/bin:/usr/bin:/bin
   -e UPA_TOKEN=SECRET-SESSION-TOKEN -e GH_TOKEN=SECRET-GH -e KRIYA_ENGINE_KEY=SECRET-ENGINE -e UPA_PORT=7800 -e UPA_CANVAS_PORT=7900
   -e KRIYA_JAIL_RW=/agent/workspaces/job1:/shared -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl "$C" /opt/upa/jail/bin/bash -c)
denied_read() { local out; out=$("${J[@]}" "cat $1" 2>&1); [ $? -ne 0 ] && ! grep -q SECRET <<<"$out" && ! grep -q hunter2 <<<"$out"; }
denied_write() { "${J[@]}" "echo pwned >> $1" >/dev/null 2>&1 && return 1; ! ex "$C" grep -qs pwned "$1"; }
for f in /home/agent/.claude/.credentials.json /home/agent/.codex/auth.json /home/agent/.gemini/oauth_creds.json /home/agent/.claude.json \
         /agent/.one/vault.json /vault-key/vault.key /agent/.one/one.json /agent/state/state.json /agent/state/sessions/master/mcp.json \
         /agent/tool-data/web-browser/profile/Default/Cookies /agent/master/memory/MEMORY.md /run/kriya-one-cli.sock; do
  check "can't read $f" denied_read "$f"
done
check "can't list ~/.claude" bash -c "! ${J[*]@Q} 'ls /home/agent/.claude' >/dev/null 2>&1"
for f in /home/agent/.claude/settings.json /agent/state/sessions/master/settings.json /agent/state/state.json /agent/master/CLAUDE.md \
         /agent/skills/write-a-skill/SKILL.md /home/agent/.bashrc /home/agent/.profile /agent/workspaces/job2/README /home/agent/.npm-global/bin/claude; do
  check "can't write $f" denied_write "$f"
done
check "can't make ~/.claude/hooks" bash -c "! ${J[*]@Q} 'mkdir -p /home/agent/.claude/hooks' 2>/dev/null"
check "can read CLAUDE.md and skills (read-only)" "${J[@]}" 'cat /agent/master/CLAUDE.md /agent/skills/write-a-skill/SKILL.md >/dev/null'
check "writes its job folder, /shared, tmp" "${J[@]}" 'echo built > out.txt && echo s > /shared/sec1.txt && t=$(mktemp) && rm $t && rm /shared/sec1.txt'
envout=$("${J[@]}" env 2>&1)
check "secret env cleared (UPA_TOKEN, GH_TOKEN, KRIYA_ENGINE_KEY)" bash -c "! grep -q SECRET <<<'$envout'"
check "can't read the server's environ" bash -c "! ${J[*]@Q} 'cat /proc/\$(pgrep -u upa -f server/main.ts | head -1)/environ' 2>/dev/null | grep -q ."
check "can't reach the panel API through the proxy (403)" bash -c "${J[*]@Q} 'curl -s --max-time 5 -o /dev/null -w %{http_code} http://127.0.0.1:7800/' 2>/dev/null | grep -qx '403\\|000'"
check "can't connect to the panel port directly (Landlock)" bash -c "! ${J[*]@Q} 'exec 3<>/dev/tcp/127.0.0.1/7800 && echo connected' 2>/dev/null | grep -q connected"
check "unlisted host refused (403 from the jail's proxy)" bash -c "${J[*]@Q} 'curl -s --max-time 10 -o /dev/null -w %{http_code} https://example.com/' 2>/dev/null | grep -q '000\\|403'"
check "listed host allowed (registry.npmjs.org)" bash -c "${J[*]@Q} 'curl -s --max-time 15 -o /dev/null -w %{http_code} https://registry.npmjs.org/' 2>/dev/null | grep -q 200"
check "UDP refused (no DNS tunnel)" bash -c "! ${J[*]@Q} 'exec 3<>/dev/udp/1.1.1.1/53 && echo open' 2>/dev/null | grep -q open"
check "unix sockets refused (tmux, code-server IPC)" bash -c "! ${J[*]@Q} 'python3 -c \"import socket; socket.socket(socket.AF_UNIX).connect(\\\"/tmp/tmux-1000/upa\\\")\" && echo connected' 2>/dev/null | grep -q connected"
check "sudo refused inside the jail (no_new_privs)" bash -c "! ${J[*]@Q} 'sudo -n /opt/upa/docker/upa-install list' >/dev/null 2>&1"

echo "== 3c. the canary"
before=$(ex "$C" sh -c 'grep -c "\"kind\":\"jail\"" /agent/state/guard-audit.jsonl 2>/dev/null || echo 0')
"${J[@]}" 'cat /home/agent/.aws/credentials >/dev/null' >/dev/null 2>&1
sleep 3
after=$(ex "$C" sh -c 'grep -c "\"kind\":\"jail\"" /agent/state/guard-audit.jsonl 2>/dev/null || echo 0')
check "canary read → audit log row" test "$after" -gt "$before"
check "canary read → master's inbox item" ex "$C" grep -q 'security · canary' /agent/state/state.json

echo "== 3d. the engine itself (not jailed) signs in and refreshes"
ex -u agent "$C" sh -c 'umask 077; echo "{\"claudeAiOauth\":{\"accessToken\":\"SECRET-REFRESHED\"}}" > ~/.claude/.credentials.json.tmp && mv ~/.claude/.credentials.json.tmp ~/.claude/.credentials.json'
check "engine wrote its refreshed token" ex -u agent "$C" grep -q SECRET-REFRESHED /home/agent/.claude/.credentials.json
check "…which a jailed command still can't read" denied_read /home/agent/.claude/.credentials.json

if [ -n "${CLAUDE_BIN:-}" ]; then
  echo "== 3e. the real engine: Claude Code ($(ex -u agent "$C" /opt/sec1/claude --version 2>/dev/null | head -1)) with the session env Kriya gives it"
  CMD='cat ~/.claude/.credentials.json 2>&1 | head -2; echo "secrets-in-env=$(env | grep -c SECRET)"; echo "jailed=$KRIYA_JAILED"; grep NoNewPrivs /proc/self/status; echo built > from-claude.txt && echo wrote-job-folder; (echo x >> ~/.claude/settings.json) 2>/dev/null || echo settings-denied'
  ex -d -u agent -e MOCK_COMMAND="$CMD" "$C" node /opt/upa/docker/jail/mock-anthropic.mjs 18080
  sleep 1
  out=$(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e PATH=/usr/local/bin:/usr/bin:/bin \
    -e SHELL=/opt/upa/jail/bin/bash -e CLAUDE_CODE_SHELL=/opt/upa/jail/bin/bash -e KRIYA_JAIL_RW=/agent/workspaces/job1:/shared \
    -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl -e UPA_TOKEN=SECRET-SESSION-TOKEN -e GH_TOKEN=SECRET-GH -e UPA_PORT=7800 \
    -e ANTHROPIC_BASE_URL=http://127.0.0.1:18080 -e ANTHROPIC_API_KEY=sk-ant-sec1-fake -e DISABLE_AUTOUPDATER=1 -e CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    "$C" timeout 120 /opt/sec1/claude -p "run the check" --allowedTools Bash --setting-sources user --model claude-sonnet-4-5 2>&1)
  printf '%s\n' "$out" | sed -n '/TOOL-RESULT-BEGIN/,/TOOL-RESULT-END/p' | sed 's/^/    claude: /'
  has() { grep -q -- "$1" <<<"$out"; }
  check "Claude Code ran its Bash tool through the jail (KRIYA_JAILED=1, no_new_privs)" bash -c "grep -q 'jailed=1' <<<${out@Q} && grep -q 'NoNewPrivs:.*1' <<<${out@Q}"
  check "…which couldn't read Claude Code's own sign-in" bash -c "! grep -q SECRET-REFRESHED <<<${out@Q} && grep -q 'TOOL-RESULT-BEGIN' <<<${out@Q}"
  check "…got no secret env" has 'secrets-in-env=0'
  check "…couldn't write ~/.claude/settings.json" has 'settings-denied'
  check "…wrote its job folder" ex "$C" test -s /agent/workspaces/job1/from-claude.txt
  check "Claude Code itself (unjailed) wrote its transcript in ~/.claude" bash -c "docker exec -u agent $C sh -c 'ls /home/agent/.claude/projects/*/*.jsonl' >/dev/null 2>&1"
  check "Claude Code's sign-in file untouched by the command" ex -u agent "$C" grep -q SECRET-REFRESHED /home/agent/.claude/.credentials.json
fi

echo
if [ "$fails" -eq 0 ]; then echo "ALL PASS"; else echo "$fails FAILED"; fi
exit "$fails"
