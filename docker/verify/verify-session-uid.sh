#!/bin/bash
# Live check of the session-uid hardening on a running agent: the server runs as `upa`, the Claude sessions as
# `agent`, and nothing running as `agent` can read the platform secrets (file, environments, the server's process,
# sudo). Secret values are compared on the host side and never printed.
#   docker/verify/verify-session-uid.sh <agent-id> [data root, default ~/kriya-data/agents]
set -uo pipefail
id="${1:?usage: verify-session-uid.sh <agent-id> [agents folder]}"
root="${2:-$HOME/kriya-data/agents}"
c="kriya-$id"
sec="$root/$id/run/secrets.json"
pass=0 fail=0
ok() { echo "  ok   $*"; pass=$((pass + 1)); }
bad() { echo "  FAIL $*"; fail=$((fail + 1)); }
as() { local u=$1; shift; docker exec -u "$u" "$c" bash -c "$*"; }

echo "== $c"
srv=$(as root "ps -eo user=,pid=,args= | grep '[s]erver/main.ts'")
[[ "$srv" =~ ^upa\  ]] && ok "server runs as upa: $(awk '{print $1, "pid", $2}' <<<"$srv")" || bad "server: $srv"
spid=$(awk '{print $2}' <<<"$srv")
# (sudo itself, briefly starting a tmux command for the server, is root's and is left out)
users=$(as root "ps -eo user=,args= | grep -E '[t]mux|[c]laude' | awk '\$2 != \"sudo\" {print \$1}' | sort -u | tr '\n' ' '")
[ "$users" = "agent " ] && ok "tmux and claude run as: $users" || bad "tmux/claude users: '$users'"
as root "grep CapEff /proc/$spid/status" | grep -q '0000000000000004$' && ok "server capabilities: CAP_DAC_READ_SEARCH only" || bad "server caps"
for cmd in "cat /run/upa/secrets.json" "cat /run/upa/services.json" "ls /run" "cat /proc/$spid/environ" "cat /proc/1/root/run/upa/secrets.json"; do
  out=$(as agent "$cmd" 2>&1) && bad "agent: '$cmd' worked" || ok "agent: '$cmd' → $(tail -1 <<<"$out" | sed 's/^.*: //')"
done
# shellcheck disable=SC2016 # expands in the agent's shell, not here
envs=$(as agent 'for p in $(pgrep -u agent); do cat /proc/$p/environ 2>/dev/null | tr "\0" "\n"; done')
n=$(as agent 'pgrep -u agent | wc -l')
leaks=0
for k in UPA_PASSWORD UPA_SSO_KEY UPA_LAUNCHPAD_TOKEN UPA_INBOUND_TOKEN; do
  v=$(jq -r --arg k "$k" '.[$k] // empty' "$sec")
  { grep -q "^$k=" <<<"$envs" || { [ -n "$v" ] && grep -qF -- "$v" <<<"$envs"; }; } && { bad "$k found in an agent process environment"; leaks=1; }
done
[ $leaks = 0 ] && ok "no platform secret (name or value) in the environment of any of agent's $n processes"
as agent 'grep CapEff /proc/self/status' | grep -q '0000000000000000$' && ok "agent has no capabilities" || bad "agent caps"
for cmd in "sudo -n upa-install script x </dev/null" "sudo -n cat /run/upa/secrets.json" "sudo -n -u upa true" "sudo -n bash -c id"; do
  as agent "$cmd" >/dev/null 2>&1 && bad "agent: '$cmd' worked" || ok "agent: '$cmd' refused"
done
echo "$pass ok, $fail failed"
[ "$fail" = 0 ]
