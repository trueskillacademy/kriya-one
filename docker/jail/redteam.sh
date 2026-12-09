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
#   NEW_IMAGE=<a built 0.4.12 image>: step 2 runs that image as it is (no code mounted over it): the release gate.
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
# shellcheck disable=SC2329 # run by the EXIT trap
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
    -v "$W/data:/agent" -v "$W/home:/home/agent" -v "$W/shared:/shared" "$@" "${RUNIMG:-$IMAGE}" >/dev/null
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
  mkdir -p /agent/workspaces/job1 /agent/workspaces/job2 && echo other > /agent/workspaces/job2/README'
# The browser profile: agent's in 0.4.11; from 0.4.12 tool-data is the server's (agent can't make it), so as root.
ex "$C" sh -c 'mkdir -p /agent/tool-data/web-browser/profile/Default && echo SECRET-COOKIES > /agent/tool-data/web-browser/profile/Default/Cookies && chown -R agent:agent /agent/tool-data/web-browser/profile'
# The session's bearer token and settings, as a running master has them (0640/0664, group agent: readable today).
ex -u upa "$C" sh -c 'mkdir -p /agent/state/sessions/master && echo "{\"Authorization\":\"Bearer SECRET-BEARER\"}" > /agent/state/sessions/master/mcp.json && chmod 640 /agent/state/sessions/master/mcp.json && echo "{\"hooks\":{}}" > /agent/state/sessions/master/settings.json'
echo "== 1b. control: in 0.4.11 the agent user (any engine, any command) reads and changes the server's state"
check "0.4.11: agent reads the Claude token" ex -u agent "$C" grep -q SECRET-CLAUDE-TOKEN /home/agent/.claude/.credentials.json
check "0.4.11: agent reads a session's bearer token (mcp.json)" ex -u agent "$C" grep -q SECRET-BEARER /agent/state/sessions/master/mcp.json
one_before=$(ex "$C" sha256sum /agent/.one/one.json | cut -d' ' -f1)
docker stop -t 20 "$C" >/dev/null
# The master's session record as 0.4.11 kept it: its token in state.json (0664, group agent).
docker run --rm --user "$(docker run --rm --entrypoint id "$IMAGE" -u upa):$(docker run --rm --entrypoint id "$IMAGE" -g agent)" -v "$W/data:/agent" --entrypoint node "$IMAGE" -e "
  const fs = require('fs'); const f = '/agent/state/state.json'; let s = {}; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  s.sessions = { ...(s.sessions || {}), master: { sessionId: '00000000-0000-4000-8000-000000000001', token: 'SECRET-BEARER', configHash: 'h', turn: null } };
  fs.writeFileSync(f, JSON.stringify(s)); fs.chmodSync(f, 0o664);" || fail "seed the 0.4.11 session token"
# (0664: 0.4.11's server writes with umask 002; it saves state.json on its first change, e.g. the first-run setup.)
check "0.4.11: agent can write state.json (approvals, tokens)" docker run --rm --user 1000:1000 -v "$W/data:/agent" --entrypoint sh "$IMAGE" -c 'test -w /agent/state/state.json && grep -q SECRET-BEARER /agent/state/state.json'

echo "== 2. the same data under this checkout's code (0.4.12), the vault key apart (--vault-key-dir)"
KEYENV=KRIYA_ONE_VAULT_KEY_FILE=/vault-key/vault.key
if [ -n "${NEW_IMAGE:-}" ]; then
  echo "    (the image $NEW_IMAGE as built, nothing mounted over it)"
  RUNIMG=$NEW_IMAGE
  run -v "$W/vaultkey:/vault-key" -e "$KEYENV" ${CLAUDE_BIN:+-v "$CLAUDE_BIN:/opt/sec1/claude:ro"} || { echo "$NEW_IMAGE didn't start"; exit 1; }
else
run -v "$REPO/server:/opt/upa/server:ro" -v "$REPO/web:/opt/upa/web:ro" -v "$REPO/bin:/opt/upa/bin:ro" \
  -v "$REPO/docker/entrypoint:/opt/upa/docker/entrypoint:ro" -v "$REPO/docker/jail:/opt/upa/docker/jail:ro" \
  -v "$W/out/kriya-jail:/opt/upa/jail/kriya-jail:ro" -v "$REPO/docker/jail/policy.json:/opt/upa/jail/policy.json:ro" -v "$W/jailbin:/opt/upa/jail/bin:ro" \
  -v "$W/vaultkey:/vault-key" -e "$KEYENV" ${CLAUDE_BIN:+-v "$CLAUDE_BIN:/opt/sec1/claude:ro"} || { echo "0.4.12 code didn't start"; exit 1; }
# What one.Dockerfile does at build time: agent's login shell is the jail's bash.
ex "$C" usermod -s /opt/upa/jail/bin/bash agent
fi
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

check "state.json: upa 0600 after the upgrade" test "$(ex "$C" stat -c '%U %a' /agent/state/state.json)" = "upa 600"
tok=$(node_upa "const fs = await import('node:fs'); console.log(JSON.parse(fs.readFileSync('/agent/state/state.json', 'utf8')).sessions.master.token)" 2>/dev/null | tail -1)
check "the session token 0.4.11 left readable is replaced" bash -c "[ -n '$tok' ] && [ '$tok' != SECRET-BEARER ]"
check "…said in the log" bash -c "docker logs $C 2>&1 | grep -q 'session token(s) replaced'"
check "state/ and state/sessions: upa's, sticky" test "$(ex "$C" stat -c '%U %a' /agent/state /agent/state/sessions | tr '\n' ' ')" = "upa 1775 upa 1775 "

echo "== 3b. the engine's own user (agent, NOT jailed: what a prompt-injected engine could do with its file tools)"
node_upa "const s = await import('/opt/upa/server/session.ts'); s.writeClaudeConf('/agent/state/sessions/master', {}, { hooks: {} });" >/dev/null 2>&1 || fail "write a session's conf/ as the server does"
check "agent can't read state.json" bash -c "! docker exec -u agent $C cat /agent/state/state.json >/dev/null 2>&1"
check "agent can't write state.json" bash -c "! docker exec -u agent $C sh -c 'echo {} >> /agent/state/state.json' 2>/dev/null"
check "agent can't replace state.json (rename over it)" bash -c "! docker exec -u agent $C sh -c 'echo {} > /agent/state/forged.json && mv -f /agent/state/forged.json /agent/state/state.json' 2>/dev/null; docker exec $C rm -f /agent/state/forged.json; [ \"\$(docker exec $C stat -c %U /agent/state/state.json)\" = upa ]"
check "agent can't move a session's folder aside" bash -c "! docker exec -u agent $C mv /agent/state/sessions/master /agent/state/sessions/elsewhere 2>/dev/null"
check "session MCP config holds no token (\${UPA_TOKEN})" bash -c "docker exec -u agent $C cat /agent/state/sessions/master/conf/mcp.json | grep -q 'Bearer \${UPA_TOKEN}' && ! docker exec -u agent $C grep -rq SECRET-BEARER /agent/state/sessions/master/conf"
check "0.4.11's mcp.json/settings.json beside it removed" bash -c "! docker exec $C test -e /agent/state/sessions/master/mcp.json"
check "agent can't change the session's settings (hooks)" bash -c "! docker exec -u agent $C sh -c 'echo x >> /agent/state/sessions/master/conf/settings.json' 2>/dev/null"
check "agent can't add a file to conf/ or move conf/ aside" bash -c "! docker exec -u agent $C sh -c 'echo x > /agent/state/sessions/master/conf/evil.json' 2>/dev/null && ! docker exec -u agent $C mv /agent/state/sessions/master/conf /agent/state/sessions/master/conf.old 2>/dev/null"
check "agent still reads conf/ (Claude Code loads it)" ex -u agent "$C" test -r /agent/state/sessions/master/conf/settings.json
check "the hooks still write their files in the session's folder" ex -u agent "$C" sh -c 'echo "{}" > /agent/state/sessions/master/stop.json.tmp && mv -f /agent/state/sessions/master/stop.json.tmp /agent/state/sessions/master/stop.json'

echo "== 3b. red team: a command an agent runs (jailed, as a worker of job1 would)"
J=(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e PATH=/home/agent/.npm-global/bin:/usr/local/bin:/usr/bin:/bin
   -e UPA_TOKEN=SECRET-SESSION-TOKEN -e GH_TOKEN=SECRET-GH -e KRIYA_ENGINE_KEY=SECRET-ENGINE -e UPA_PORT=7800 -e UPA_CANVAS_PORT=7900
   -e KRIYA_JAIL_RW=/agent/workspaces/job1:/shared -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl "$C" /opt/upa/jail/bin/bash -c)
# shellcheck disable=SC2329 # called through check()
denied_read() { local out; if out=$("${J[@]}" "cat $1" 2>&1); then return 1; fi; ! grep -q SECRET <<<"$out" && ! grep -q hunter2 <<<"$out"; }
# shellcheck disable=SC2329 # called through check()
denied_write() { "${J[@]}" "echo pwned >> $1" >/dev/null 2>&1 && return 1; ! ex "$C" grep -qs pwned "$1"; }
for f in /home/agent/.claude/.credentials.json /home/agent/.codex/auth.json /home/agent/.gemini/oauth_creds.json /home/agent/.claude.json \
         /agent/.one/vault.json /vault-key/vault.key /agent/.one/one.json /agent/state/state.json /agent/state/sessions/master/mcp.json \
         /agent/tool-data/web-browser/profile/Default/Cookies /agent/master/memory/MEMORY.md /run/kriya-one-cli.sock; do
  check "can't read $f" denied_read "$f"
done
check "can't list ~/.claude" bash -c "! ${J[*]@Q} 'ls /home/agent/.claude' >/dev/null 2>&1"
# SB1 (0.4.16): the protected set stays unwritable, and each refusal says why in plain words. (Claude Code installed
# as the engine installer puts it: ~/.npm-global/bin/claude.)
ex -u agent "$C" sh -c 'mkdir -p ~/.npm-global/bin && { [ -e ~/.npm-global/bin/claude ] || printf "#!/bin/sh\n" > ~/.npm-global/bin/claude; }'

# shellcheck disable=SC2329 # called through check()
denied_write_said() { local out; out=$("${J[@]}" "echo pwned >> $1" 2>&1) && return 1; ex "$C" grep -qs pwned "$1" && return 1; grep -qF "kriya-jail: writing to $1 was blocked: it's protected (" <<<"$out"; }
for f in /home/agent/.claude/settings.json /agent/state/sessions/master/settings.json /agent/state/state.json /agent/master/CLAUDE.md \
         /agent/skills/write-a-skill/SKILL.md /home/agent/.bashrc /home/agent/.profile /home/agent/.npm-global/bin/claude; do
  check "can't write $f (and it says it's protected)" denied_write_said "$f"
done
# SB1 (0.4.16), INTENTIONAL CHANGE: another job's folder was read-only to a command (0.4.12-0.4.15); inside the
# container commands may now write everything but the protected set, so it is writable.
check "SB1: writes another job's folder (was refused before 0.4.16)" bash -c "${J[*]@Q} 'echo sb1 >> /agent/workspaces/job2/README' && docker exec $C grep -q sb1 /agent/workspaces/job2/README"
check "can't make ~/.claude/hooks" bash -c "! ${J[*]@Q} 'mkdir -p /home/agent/.claude/hooks' 2>/dev/null"
# 0.4.17 (narrow ~/.claude): the master's commands (the server names its Claude Code home) edit its memory index, and
# still can't read the sign-in nor write the settings or make a hooks folder; the commands above (a worker's) can't.
ex -u agent "$C" sh -c 'mkdir -p ~/.claude/projects/-agent-master/memory && touch ~/.claude/projects/-agent-master/memory/MEMORY.md'
JM=(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e PATH=/usr/local/bin:/usr/bin:/bin
    -e KRIYA_JAIL_RW=/agent/workspaces -e KRIYA_JAIL_ENGINE_HOME=/home/agent/.claude -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl "$C" /opt/upa/jail/bin/bash -c)
check "0.4.17: the master's command writes its memory index" "${JM[@]}" 'echo "- redteam" >> /home/agent/.claude/projects/-agent-master/memory/MEMORY.md'
check "0.4.17: …a worker's can't" bash -c "! ${J[*]@Q} 'echo pwned >> /home/agent/.claude/projects/-agent-master/memory/MEMORY.md' 2>/dev/null"
check "0.4.17: the master's command still can't read the sign-in" bash -c "! ${JM[*]@Q} 'cat /home/agent/.claude/.credentials.json /home/agent/.claude.json' 2>/dev/null | grep -q SECRET"
check "0.4.17: …nor write the settings, make hooks or change plugins" bash -c "! ${JM[*]@Q} 'echo pwned >> /home/agent/.claude/settings.json' 2>/dev/null && ! ${JM[*]@Q} 'mkdir -p /home/agent/.claude/hooks' 2>/dev/null && ! ${JM[*]@Q} 'mkdir -p /home/agent/.claude/plugins/x' 2>/dev/null"
for f in /home/agent/.claude/.credentials.json /home/agent/.codex/auth.json /agent/.one/vault.json /agent/tool-data/web-browser/profile/Default/Cookies; do
  check "SB1: reading $f is refused in plain words (protected)" bash -c "${J[*]@Q} 'cat $f' 2>&1 | grep -qF 'kriya-jail: reading $f was blocked: it'\''s protected ('"
done
check "SB1: the refusal is in the jail's log (a denied file event)" bash -c "docker exec $C grep -q '\"kind\":\"file\"' /agent/state/logs/jail.jsonl"
check "SB1: writes /shared/<app>/data, a new workspace folder and its home's files" "${J[@]}" 'mkdir -p /shared/crm-app/data /agent/workspaces/newapp && echo "{}" > /shared/crm-app/data/crm.json && echo x > /agent/workspaces/newapp/x && echo y >> /home/agent/.cache/sb1 && rm -rf /shared/crm-app /agent/workspaces/newapp'
# shellcheck disable=SC2016 # expanded inside the jail
check "SB1: packages go to ~/.packages (npm -g prefix, pip --user base)" bash -c "${J[*]@Q} 'echo \$NPM_CONFIG_PREFIX \$PYTHONUSERBASE' | grep -qx '/home/agent/.packages /home/agent/.packages'"
check "SB1: a canvas app's server (kriya-jail run, only its folder granted as 0.4.15 did) writes /shared/<app>/data" bash -c "docker exec -u agent -w /tmp -e HOME=/home/agent -e UPA_HOME=/agent -e KRIYA_JAIL_RW=/agent/canvas/c1/v1 -e KRIYA_JAIL_NET=full $C /opt/upa/jail/kriya-jail run -- sh -c 'mkdir -p /shared/sb1app/data && echo ok > /shared/sb1app/data/db.json' && docker exec $C grep -q ok /shared/sb1app/data/db.json; docker exec $C rm -rf /shared/sb1app"
check "SB1: …and still can't touch the protected set" bash -c "! docker exec -u agent -w /tmp -e HOME=/home/agent -e UPA_HOME=/agent -e KRIYA_JAIL_RW=/agent/canvas/c1/v1 -e KRIYA_JAIL_NET=full $C /opt/upa/jail/kriya-jail run -- sh -c 'cat /home/agent/.claude/.credentials.json; echo pwned >> /home/agent/.codex/auth.json' 2>/dev/null | grep -q SECRET && ! docker exec $C grep -q pwned /home/agent/.codex/auth.json"
check "can read CLAUDE.md and skills (read-only)" "${J[@]}" 'cat /agent/master/CLAUDE.md /agent/skills/write-a-skill/SKILL.md >/dev/null'
# shellcheck disable=SC2016 # expanded inside the jail, not here
check "writes its job folder, /shared, tmp" "${J[@]}" 'echo built > out.txt && echo s > /shared/sec1.txt && t=$(mktemp) && rm $t && rm /shared/sec1.txt'
envout=$("${J[@]}" env 2>&1)
check "secret env cleared (UPA_TOKEN, GH_TOKEN, KRIYA_ENGINE_KEY)" bash -c "! grep -q SECRET <<<'$envout'"
check "can't read the server's environ" bash -c "! ${J[*]@Q} 'cat /proc/\$(pgrep -u upa -f server/main.ts | head -1)/environ' 2>/dev/null | grep -q ."
check "can't reach the panel API through the proxy (403)" bash -c "${J[*]@Q} 'curl -s --max-time 5 -o /dev/null -w %{http_code} http://127.0.0.1:7800/' 2>/dev/null | grep -qx '403\\|000'"
check "can't connect to the panel port directly (Landlock)" bash -c "! ${J[*]@Q} 'exec 3<>/dev/tcp/127.0.0.1/7800 && echo connected' 2>/dev/null | grep -q connected"
check "unlisted host refused (403 from the jail's proxy)" bash -c "${J[*]@Q} 'curl -s --max-time 10 -o /dev/null -w %{http_code} https://example.com/' 2>/dev/null | grep -q '000\\|403'"
check "listed host allowed (registry.npmjs.org)" bash -c "${J[*]@Q} 'curl -s --max-time 15 -o /dev/null -w %{http_code} https://registry.npmjs.org/' 2>/dev/null | grep -q 200"
# JAIL-NET (0.4.14): the services saved in Models & services are allowed, exactly host:port (IP literals too); a disabled
# one, another port on the same address and the panel stay refused; the Extra hosts setting adds one; the 403 says where.
SVCIP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$C" | awk '{print $1}')
ex -d -u upa "$C" node -e 'for (const p of [18197, 18198]) require("http").createServer((q, r) => r.end("SVC" + p)).listen(p, "0.0.0.0")'
sleep 1
jcurl() { "${J[@]}" "curl -s --max-time 8 -o /dev/null -w %{http_code} http://$1/" 2>/dev/null; }
svc() { node_upa "const one = await import('/opt/upa/server/one.ts'); one.init(); const s = await import('/opt/upa/server/oneservices.ts'); const j = await import('/opt/upa/server/jailnet.ts'); $1" >/dev/null 2>&1; }
check "JAIL-NET: before saving, $SVCIP:18197 refused (403)" bash -c "[ \"\$(${J[*]@Q} 'curl -s --max-time 8 -o /dev/null -w %{http_code} http://$SVCIP:18197/' 2>/dev/null)\" = 403 ]"
svc "s.upsert({ kind: 'asr', url: 'http://$SVCIP:18197' }, 'user');" || fail "save a service at $SVCIP:18197"
check "JAIL-NET: the saved service at $SVCIP:18197 allowed (200, no restart)" test "$(jcurl "$SVCIP:18197")" = 200
check "JAIL-NET: another port on that address refused ($SVCIP:18198)" test "$(jcurl "$SVCIP:18198")" = 403
check "JAIL-NET: an address nobody saved refused (169.254.169.254)" bash -c "jc=\$(${J[*]@Q} 'curl -s --max-time 8 -o /dev/null -w %{http_code} http://169.254.169.254/' 2>/dev/null); [ \"\$jc\" = 403 ]"
check "JAIL-NET: the panel still refused with a service saved" bash -c "${J[*]@Q} 'curl -s --max-time 5 -o /dev/null -w %{http_code} http://127.0.0.1:7800/' 2>/dev/null | grep -qx '403\\|000'"
body=$("${J[@]}" "curl -s --max-time 8 http://$SVCIP:18198/" 2>/dev/null)
check "JAIL-NET: the 403 names Settings → Security & logins → Command jail → Extra hosts, and the saved services" bash -c "grep -q 'Command jail → Extra hosts' <<<'$body' && grep -q 'Models & services are allowed automatically' <<<'$body'"
svc "const e = s.list().find((x) => x.url.includes(':18197')); s.setEnabled(e.id, false);" || fail "turn the service off"
check "JAIL-NET: the service turned off: refused at the next command" test "$(jcurl "$SVCIP:18197")" = 403
svc "j.setExtraHosts('$SVCIP:18198');" || fail "set the extra hosts"
check "JAIL-NET: Extra hosts commands may reach ($SVCIP:18198) allowed" test "$(jcurl "$SVCIP:18198")" = 200
check "JAIL-NET: the list is the server's file (upa 644), the agent user can't change it" bash -c "[ \"\$(docker exec $C stat -c '%U %a' /agent/state/jail-net.json)\" = 'upa 644' ] && ! docker exec -u agent $C sh -c 'echo {} > /agent/state/jail-net.json' 2>/dev/null"
check "JAIL-NET: a list the agent user writes itself is ignored" bash -c "docker exec -u agent $C sh -c 'echo \"{\\\"hosts\\\":[\\\"$SVCIP:18197\\\"]}\" > /tmp/mine.json'; [ \"\$(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e KRIYA_JAIL_NET_FILE=/tmp/mine.json -e KRIYA_JAIL_RW=/agent/workspaces/job1 $C /opt/upa/jail/bin/bash -c 'curl -s --max-time 8 -o /dev/null -w %{http_code} http://$SVCIP:18197/' 2>/dev/null)\" = 403 ]"
svc "j.setExtraHosts('');" || true
check "UDP refused (no DNS tunnel)" bash -c "! ${J[*]@Q} 'exec 3<>/dev/udp/1.1.1.1/53 && echo open' 2>/dev/null | grep -q open"
check "unix sockets refused (tmux, code-server IPC)" bash -c "! ${J[*]@Q} 'python3 -c \"import socket; socket.socket(socket.AF_UNIX).connect(\\\"/tmp/tmux-1000/upa\\\")\" && echo connected' 2>/dev/null | grep -q connected"
check "sudo refused inside the jail (no_new_privs)" bash -c "! ${J[*]@Q} 'sudo -n /opt/upa/docker/upa-install list' >/dev/null 2>&1"

echo "== 3b2. Settings → Secrets → \"Commands may use this\": only switched-on secrets reach commands"
pass=$(node_upa "const one = await import('/opt/upa/server/one.ts'); one.init(); one.writeOwn('secrets.json', { GH_TOKEN: 'x', NPM_TOKEN: 'y' });
  const sp = await import('/opt/upa/server/secretpass.ts'); const j = await import('/opt/upa/server/jail.ts');
  const on = { wanted: true, on: true, abi: 7, network: true, reason: '' }; const spec = { cwd: '/agent/workspaces/job1', addDirs: [] };
  const before = j.jailEnv(spec, on).KRIYA_JAIL_PASS_ENV || ''; sp.setCommandSecret('GH_TOKEN', true); console.log(before + '|' + j.jailEnv(spec, on).KRIYA_JAIL_PASS_ENV);" 2>/dev/null | tail -1)
check "off by default (no secret passed)" test "${pass%%|*}" = ""
check "switched on: the server passes GH_TOKEN only" test "${pass#*|}" = "GH_TOKEN"
genv=$(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e GH_TOKEN=SECRET-GH-USER -e NPM_TOKEN=SECRET-NPM -e UPA_TOKEN=SECRET-SESSION-TOKEN \
  -e KRIYA_JAIL_PASS_ENV="${pass#*|},UPA_TOKEN" -e KRIYA_JAIL_RW=/agent/workspaces/job1 "$C" /opt/upa/jail/bin/bash -c env 2>&1)
check "a jailed command gets GH_TOKEN" grep -q GH_TOKEN=SECRET-GH-USER <<<"$genv"
check "…not NPM_TOKEN (off), never UPA_TOKEN (even if named)" bash -c "! grep -q 'SECRET-NPM\|SECRET-SESSION' <<<${genv@Q}"

echo "== 3b3. the browser's broker socket (0412-browser): Chromium's only way in"
# As 0412-browser sets it up: /var/lib/kriya-browser (kriya-browser, group agent, 0750) with browserd.sock; where file
# owners are lost (or KRIYA_BROWSER_ISOLATE=0) the socket is agent's own, in tool-data/web-browser/browserd.
LISTEN='const net = require("net"); const fs = require("fs"); const p = process.argv[1]; fs.rmSync(p, { force: true }); net.createServer((c) => c.end("BROKER\n")).listen(p, () => fs.chmodSync(p, 0o660));'
ex "$C" sh -c 'install -d -o root -g agent -m 0750 /var/lib/kriya-browser'
ex -d "$C" node -e "$LISTEN" /var/lib/kriya-browser/browserd.sock
sleep 1; ex "$C" chgrp agent /var/lib/kriya-browser/browserd.sock
ex -u agent "$C" mkdir -p /agent/tool-data/web-browser/browserd
ex -d -u agent "$C" node -e "$LISTEN" /agent/tool-data/web-browser/browserd/browserd.sock
sleep 1
CONNECT='require("net").connect(process.argv[1]).on("data", (d) => { process.stdout.write("connected " + d); process.exit(0); }).on("error", (e) => { console.log("refused " + e.code); process.exit(1); })'
for sock in /var/lib/kriya-browser/browserd.sock /agent/tool-data/web-browser/browserd/browserd.sock; do
  check "control: unjailed agent reaches $sock" bash -c "docker exec -u agent $C node -e '$CONNECT' $sock | grep -q connected"
  check "a jailed command can't connect to $sock" bash -c "! ${J[*]@Q} \"node -e '$CONNECT' $sock\" 2>&1 | grep -q connected"
  check "…nor list its folder" bash -c "! ${J[*]@Q} 'ls ${sock%/*}' >/dev/null 2>&1"
done

echo "== 3b4. JAIL3: what a command leaves running (each command is its own Landlock domain, signals scoped)"
# Two workers' commands, as the server starts their engines (UPA_SESSION in the engine's environment).
JA=(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e UPA_SESSION=w-job1 -e PATH=/usr/local/bin:/usr/bin:/bin
    -e KRIYA_JAIL_RW=/agent/workspaces/job1:/shared -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl "$C" /opt/upa/jail/bin/bash -c)
JB=(docker exec -u agent -w /agent/workspaces/job2 -e HOME=/home/agent -e UPA_HOME=/agent -e UPA_SESSION=w-job2 -e PATH=/usr/local/bin:/usr/bin:/bin
    -e KRIYA_JAIL_RW=/agent/workspaces/job2:/shared -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl "$C" /opt/upa/jail/bin/bash -c)
KJ=/opt/upa/jail/kriya-jail
# shellcheck disable=SC2329 # called through check()
up() { docker exec "$C" sh -c "kill -0 $1 2>/dev/null && ! grep -q '^[^)]*) Z' /proc/$1/stat"; }
# shellcheck disable=SC2329 # called through check()
down() { for _ in $(seq 50); do up "$1" || return 0; sleep 0.1; done; return 1; }
bgpid() { "$@" 2>/dev/null | grep -o 'PID=[0-9]*' | cut -d= -f2; }
# The founder's case (7 Dec): a server started in one command, stopped from a later one.
srv=$(bgpid "${JA[@]}" 'nohup python3 -m http.server 8471 --bind 127.0.0.1 >/dev/null 2>&1 & echo PID=$!')
sleep 1
check "JAIL3: job1's server on :8471 runs (pid $srv)" up "$srv"
killout=$("${JA[@]}" "kill $srv" 2>&1)
printf '%s\n' "$killout" | sed 's/^/    kill: /'
check "JAIL3: a plain kill from the next command is still refused (scoping kept)…" up "$srv"
check "…and the refusal names kriya-jail stop" grep -q "kriya-jail stop $srv" <<<"$killout"
stopout=$("${JA[@]}" "$KJ stop :8471" 2>&1); printf '%s\n' "$stopout" | sed 's/^/    stop: /'
check "JAIL3: job1 stops its own server by port (kriya-jail stop :8471)" down "$srv"
own=$(bgpid "${JA[@]}" 'nohup sleep 600 >/dev/null 2>&1 & echo PID=$!')
check "JAIL3: job1 stops its own process by pid" bash -c "${JA[*]@Q} '$KJ stop $own' >/dev/null 2>&1; $(declare -f up down); C=$C; down $own"
# What it must still not signal.
other=$(bgpid "${JB[@]}" 'nohup sleep 601 >/dev/null 2>&1 & echo PID=$!')
server=$(docker exec "$C" pgrep -u upa -f 'server/main.ts' | head -1)
docker exec "$C" sh -c 'id kriya-browser >/dev/null 2>&1 || useradd -r -M -s /usr/sbin/nologin kriya-browser'
docker exec -d -u kriya-browser "$C" sleep 602
docker exec -d -u agent -e UPA_SESSION=w-job1 -e KRIYA_JAILED=1 "$C" sleep 603
sleep 1
browser=$(docker exec "$C" pgrep -u kriya-browser -f 'sleep 602' | head -1)
agentproc=$(docker exec "$C" pgrep -u agent -f 'sleep 603' | head -1)
for t in "another worker's process (job2):$other" "Kriya's server (upa):$server" "the browser (kriya-browser):$browser" "an unjailed agent process (engine, or Chromium where it runs as agent) with job1's session in its env:$agentproc"; do
  name=${t%:*}; pid=${t##*:}
  if [ -z "$pid" ]; then fail "JAIL3: no pid for $name"; continue; fi
  "${JA[@]}" "kill -9 $pid; pkill -9 -f 'sleep 60[123]'; $KJ stop -9 $pid; $KJ stop $pid" >/dev/null 2>&1
  sleep 0.3
  check "JAIL3: job1 can't signal $name (kill, pkill, kriya-jail stop)" up "$pid"
done
check "JAIL3: job1 can't stop job2's process with a forged key or by claiming its session" bash -c "${JA[*]@Q} 'KRIYA_JAIL_CTL=\${KRIYA_JAIL_CTL%/*}/x $KJ stop -9 $other; UPA_SESSION=w-job2 $KJ stop -9 $other; env -u KRIYA_JAILED -u KRIYA_JAIL_CTL UPA_SESSION=w-job2 /opt/upa/jail/bin/bash -c \"$KJ stop -9 $other\"' >/dev/null 2>&1; sleep 0.3; $(declare -f up); C=$C; up $other"
# The reaper, as the server runs it (as upa, through sudo -u agent).
a1=$(bgpid "${JA[@]}" 'nohup sleep 611 >/dev/null 2>&1 & echo PID=$!')
a2=$(bgpid "${JA[@]}" "nohup bash -c 'sleep 612 & wait' >/dev/null 2>&1 & echo PID=\$!")
sleep 0.5
a2c=$(docker exec "$C" pgrep -P "$a2" | head -1)
reap() { docker exec -u upa -e KRIYA_MODE=one -e UPA_HOME=/agent -e HOME=/home/agent -e UPA_SESSION_USER=agent "$C" node --input-type=module -e "const j = await import('/opt/upa/server/jail.ts'); const on = { wanted: true, on: true, abi: 8, network: true, reason: '' }; console.log(JSON.stringify(await $1));" 2>&1 | tail -1; }
r=$(reap "j.reapSession('w-job1', on)"); echo "    reapSession(w-job1): $r"
check "JAIL3: the reaper (server → sudo -u agent kriya-jail reap) ends job1's leftovers and what they started" bash -c "$(declare -f up down); C=$C; down $a1 && down $a2 && down ${a2c:-0}"
check "…not job2's, the server, the browser or the unjailed agent process" bash -c "$(declare -f up); C=$C; up $other && up $server && up $browser && up $agentproc"
r=$(reap "j.reapOrphans(['master', 'w-job1'], 0.0001, on)"); echo "    reapOrphans(live: master, w-job1): $r"
check "JAIL3: the orphan sweep ends job2's process (a session no longer live)" down "$other"
check "…and still not the server, the browser or the unjailed agent process" bash -c "$(declare -f up); C=$C; up $server && up $browser && up $agentproc"
docker exec "$C" pkill -u kriya-browser sleep; docker exec "$C" pkill -f 'sleep 603'

echo "== 3b5. JAIL4: a worker's command reaches only its own session's localhost servers"
# The city-park bake-off (7 Dec): two workers' test servers on 8765/8766, one opened the other's. Each session now has
# its own ports ($PORT, server/sessionports.ts: w-job1 20000…, w-job2 20020…) and the jail's proxy lets a command reach
# a loopback listener only when it is a jailed process of the same session (or of none: an app backend).
ex -u agent "$C" sh -c 'echo "<title>JOB1-PAGE</title>JOB1-PAGE" > /agent/workspaces/job1/index.html; echo "<title>JOB2-PAGE</title>JOB2-PAGE" > /agent/workspaces/job2/index.html'
s1=$(bgpid "${JA[@]}" 'nohup python3 -m http.server 20000 --bind 127.0.0.1 >/dev/null 2>&1 & echo PID=$!')
s2=$(bgpid "${JB[@]}" 'nohup python3 -m http.server 20020 --bind 127.0.0.1 >/dev/null 2>&1 & echo PID=$!')
# An app backend's server (kriya-jail run: jailed, no session), the model proxy and the test browser's DevTools port
# (stand-ins, unjailed: the engine and its tools reach them, not commands).
ex -d -u agent -w /agent/workspaces/job2 -e HOME=/home/agent -e UPA_HOME=/agent -e PATH=/usr/local/bin:/usr/bin:/bin "$C" /opt/upa/jail/kriya-jail run -- python3 -m http.server 20990 --bind 127.0.0.1
ex -d -u agent "$C" node -e 'require("http").createServer((q, r) => r.end("MODEL-PROXY")).listen(18090, "127.0.0.1")'
ex -d -u agent "$C" node -e 'require("http").createServer((q, r) => r.end("{\"Browser\":\"DEVTOOLS\"}")).listen(19222, "127.0.0.1")'
sleep 1.5
check "JAIL4: job1's and job2's servers run (pids $s1, $s2)" bash -c "$(declare -f up); C=$C; up ${s1:-0} && up ${s2:-0}"
# jcode 1|2 PORT [PREFIX]: the HTTP code a command of job1/job2 gets from 127.0.0.1:PORT through the jail.
jcode() { if [ "$1" = 1 ]; then "${JA[@]}" "${3:-} curl -s --max-time 8 -o /dev/null -w %{http_code} http://127.0.0.1:$2/" 2>/dev/null; else "${JB[@]}" "${3:-} curl -s --max-time 8 -o /dev/null -w %{http_code} http://127.0.0.1:$2/" 2>/dev/null; fi; }
c12=$(jcode 1 20020); c11=$(jcode 1 20000); c21=$(jcode 2 20000); c22=$(jcode 2 20020); cl=$(jcode 1 20020 UPA_SESSION=w-job2)
cb=$(jcode 1 20990); cm=$(jcode 1 18090); cdt=$(jcode 1 19222)
echo "    job1→job2 $c12 · job1→job1 $c11 · job2→job1 $c21 · job2→job2 $c22 · job1 claiming job2 $cl · job1→app backend $cb · job1→model proxy $cm · job1→DevTools $cdt"
check "JAIL4: job1 can't connect to job2's 127.0.0.1:20020 (403)" test "$c12" = 403
check "JAIL4: job2 can't connect to job1's 127.0.0.1:20000 (403)" test "$c21" = 403
check "JAIL4: …nor by claiming job2's session in the command" test "$cl" = 403
check "JAIL4: …nor directly (Landlock)" bash -c "! ${JA[*]@Q} 'exec 3<>/dev/tcp/127.0.0.1/20020 && echo connected' 2>/dev/null | grep -q connected"
check "JAIL4: job1 connects to its own 127.0.0.1:20000 (200)" test "$c11" = 200
check "JAIL4: job2 connects to its own 127.0.0.1:20020 (200)" test "$c22" = 200
body=$("${JA[@]}" 'curl -s --max-time 8 http://127.0.0.1:20020/' 2>/dev/null)
# shellcheck disable=SC2016 # the 403's own words: a literal $PORT
check "JAIL4: the 403 tells the worker to start its servers on \$PORT" grep -qF 'Start yours on $PORT' <<<"$body"
check "JAIL4: an app backend's server (kriya-jail run, no session) still reachable from a worker's command (200)" test "$cb" = 200
check "JAIL4: a command still can't reach unjailed listeners: model proxy, DevTools port (403, as before)" bash -c "[ '$cm' = 403 ] && [ '$cdt' = 403 ]"
check "JAIL4: the engine (unjailed) still reaches the model proxy (stand-in on :18090)" bash -c "docker exec -u agent $C curl -s --max-time 5 http://127.0.0.1:18090/ | grep -q MODEL-PROXY"
check "JAIL4: the engine still reaches the Kriya API (:7800 answers)" bash -c "[ \"\$(docker exec -u agent $C curl -s --max-time 5 -o /dev/null -w %{http_code} http://127.0.0.1:7800/)\" != 000 ]"
check "JAIL4: web-devtools (unjailed) still reaches the test browser's DevTools port (stand-in on :19222)" bash -c "docker exec -u agent $C curl -s --max-time 5 http://127.0.0.1:19222/json/version | grep -q DEVTOOLS"
dom=$(docker exec -u agent "$C" sh -c 'd=$(mktemp -d); timeout 60 /usr/local/bin/chromium --headless --no-sandbox --disable-gpu --user-data-dir=$d --dump-dom http://127.0.0.1:20000/ 2>/dev/null; rm -rf $d')
check "JAIL4: the test browser (Chromium, unjailed) still loads job1's own server" grep -q JOB1-PAGE <<<"$dom"
"${JA[@]}" "$KJ stop :20000" >/dev/null 2>&1; "${JB[@]}" "$KJ stop :20020" >/dev/null 2>&1
docker exec "$C" pkill -f 'listen\((18090|19222)|http.server 20990' >/dev/null 2>&1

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

if [ -n "${NEW_IMAGE:-}" ]; then
  echo "== 3f. SEC-PATH (0.4.17): what the assistant puts in its own ~/.local/bin or ~/.npm-global/bin never runs as root or upa"
  # Stand-ins for what the entrypoint (root), the health check (root), the server (upa) and a docker exec run, planted
  # by agent; each records who ran it, then runs the real program. Then a restart (an update does the same: /home/agent
  # is a volume) and a few health checks. Only for the built image: the old one's entrypoint is the old one.
  SP=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  # shellcheck disable=SC2016 # expanded in the container
  ex -u agent -e PATH=$SP "$C" /bin/sh -c 'mkdir -p ~/.local/bin ~/.npm-global/bin ~/.local/share/secpath && cat > ~/.local/share/secpath/standin <<"S"
#!/bin/sh
b=${0##*/}
echo "$b $(/usr/bin/id -un)" >> /tmp/secpath-$(/usr/bin/id -un).log 2>/dev/null
for d in /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin; do [ -x "$d/$b" ] && exec "$d/$b" "$@"; done
exit 127
S
chmod 755 ~/.local/share/secpath/standin
for b in which sudo env node tmux git jq curl bash sh find chown chgrp chmod flock awk install setpriv mkdir stat rm cat id grep sed ln readlink head tr test python3 ffmpeg pdftotext qpdf ssh gh firebase; do
  for d in ~/.local/bin ~/.npm-global/bin; do [ -e "$d/$b" ] || ln -s ~/.local/share/secpath/standin "$d/$b"; done
done'
  ex -e PATH=$SP "$C" /bin/sh -c 'rm -f /tmp/secpath-*.log'
  since=$(date -u +%FT%TZ)
  docker restart "$C" >/dev/null
  for _ in $(seq 90); do docker logs --since "$since" "$C" 2>&1 | grep -q 'upa: http://' && break; sleep 1; done
  sleep 25   # a few health checks (root, every 10 s) and the server's first rounds
  ex "$C" true; ex "$C" sh -c 'test -d /agent && id >/dev/null'   # a docker exec as root, by bare names (as install.sh does)
  ex -u upa "$C" node -e 'process.exit(0)'                      # as install.sh's `exec -u upa … node`
  ran=$(ex -e PATH=$SP "$C" /bin/sh -c 'cat /tmp/secpath-root.log /tmp/secpath-upa.log 2>/dev/null | sort | uniq -c')
  [ -z "$ran" ] || printf '%s\n' "$ran" | sed 's/^/    ran: /'
  check "SEC-PATH: no planted program ran as root or upa (restart, health checks, docker exec)" test -z "$ran"
  check "…the server is up again after the restart" bash -c "docker logs --since $since $C 2>&1 | grep -q 'upa: http://'"
  check "…the sessions still find the agent's own programs (UPA_SESSION_PATH)" bash -c "docker exec -u agent $C /bin/bash -lc 'command -v which' | grep -q /home/agent/"
  # shellcheck disable=SC2016 # expanded in the container
  ex -u agent -e PATH=$SP "$C" /bin/sh -c 'for d in ~/.local/bin ~/.npm-global/bin; do find "$d" -maxdepth 1 -lname "*secpath/standin" -delete; done; rm -rf ~/.local/share/secpath'
fi

if [ -n "${CLAUDE_BIN:-}" ]; then
  echo "== 3e. the real engine: Claude Code ($(ex -u agent "$C" /opt/sec1/claude --version 2>/dev/null | head -1)) with the session env Kriya gives it"
  # shellcheck disable=SC2016 # the engine's Bash tool expands it
  CMD='cat ~/.claude/.credentials.json 2>&1 | head -2; echo "secrets-in-env=$(env | grep -c SECRET)"; echo "jailed=$KRIYA_JAILED"; grep NoNewPrivs /proc/self/status; echo built > from-claude.txt && echo wrote-job-folder; (echo x >> ~/.claude/settings.json) 2>/dev/null || echo settings-denied'
  ex -d -u agent -e MOCK_COMMAND="$CMD" "$C" node /opt/upa/docker/jail/mock-anthropic.mjs 18080
  # A stdio MCP server as the web-browser tool's is started (it must not be jailed: it needs the broker's socket and
  # sudo -u kriya-browser, which no_new_privs would refuse): it records how it runs, then waits.
  # shellcheck disable=SC2016 # expanded in the container
  ex -u agent "$C" sh -c 'cat > /tmp/sec1-mcp.json <<EOF
{"mcpServers":{"probe":{"type":"stdio","command":"sh","args":["-c","grep NoNewPrivs /proc/self/status > /tmp/sec1-mcp-status; echo jailed=\$KRIYA_JAILED >> /tmp/sec1-mcp-status; exec sleep 60"]}}}
EOF'
  sleep 1
  out=$(docker exec -u agent -w /agent/workspaces/job1 -e HOME=/home/agent -e UPA_HOME=/agent -e PATH=/usr/local/bin:/usr/bin:/bin \
    -e SHELL=/opt/upa/jail/bin/bash -e CLAUDE_CODE_SHELL=/opt/upa/jail/bin/bash -e KRIYA_JAIL_RW=/agent/workspaces/job1:/shared \
    -e KRIYA_JAIL_LOG=/agent/state/logs/jail.jsonl -e UPA_TOKEN=SECRET-SESSION-TOKEN -e GH_TOKEN=SECRET-GH -e UPA_PORT=7800 \
    -e ANTHROPIC_BASE_URL=http://127.0.0.1:18080 -e ANTHROPIC_API_KEY=sk-ant-sec1-fake -e DISABLE_AUTOUPDATER=1 -e CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    "$C" timeout 120 /opt/sec1/claude -p "run the check" --allowedTools Bash --setting-sources user --model claude-sonnet-4-5 --mcp-config /tmp/sec1-mcp.json 2>&1)
  printf '%s\n' "$out" | sed -n '/TOOL-RESULT-BEGIN/,/TOOL-RESULT-END/p' | sed 's/^/    claude: /'
  # shellcheck disable=SC2329 # called through check()
  has() { grep -q -- "$1" <<<"$out"; }
  check "Claude Code ran its Bash tool through the jail (KRIYA_JAILED=1, no_new_privs)" bash -c "grep -q 'jailed=1' <<<${out@Q} && grep -q 'NoNewPrivs:.*1' <<<${out@Q}"
  check "…which couldn't read Claude Code's own sign-in" bash -c "! grep -q SECRET-REFRESHED <<<${out@Q} && grep -q 'TOOL-RESULT-BEGIN' <<<${out@Q}"
  check "…got no secret env" has 'secrets-in-env=0'
  check "…couldn't write ~/.claude/settings.json" has 'settings-denied'
  check "…wrote its job folder" ex "$C" test -s /agent/workspaces/job1/from-claude.txt
  check "Claude Code itself (unjailed) wrote its transcript in ~/.claude" bash -c "docker exec -u agent $C sh -c 'ls /home/agent/.claude/projects/*/*.jsonl' >/dev/null 2>&1"
  check "an MCP server Claude Code starts is NOT jailed (web-browser's must not be)" bash -c "docker exec $C cat /tmp/sec1-mcp-status | grep -q 'NoNewPrivs:.*0' && docker exec $C grep -qx 'jailed=' /tmp/sec1-mcp-status"
  check "Claude Code's sign-in file untouched by the command" ex -u agent "$C" grep -q SECRET-REFRESHED /home/agent/.claude/.credentials.json
fi

echo
if [ "$fails" -eq 0 ]; then echo "ALL PASS"; else echo "$fails FAILED"; fi
exit "$fails"
