#!/bin/bash
# DT1 in the agent image (test/image/web-devtools.image.ts runs it as root in a throwaway container): the
# web-devtools test browser runs as kriya-devtools in the jail, answers MCP, audits a page, and can't read the
# user's browser profile, the vault or anything else of the agent's. Prints "CHECK <ok|FAIL> <name> | <detail>".
#   KRIYA_DT_OVERLAY=1: an image from before DT1 (0.4.13) with this checkout at /src laid over it, the way
#   docker/agent.Dockerfile does it (the same user, sudoers, folder); without it the image must already have it.
set -uo pipefail
SRC=${SRC:-/src}
T=/opt/upa/tools/web-devtools
ok() { echo "CHECK ok $1 | ${2:-}"; }
bad() { echo "CHECK FAIL $1 | ${2:-}"; }
expect_denied() { # name, output, status
  if [ "$3" -ne 0 ] && ! grep -q CANARY <<<"$2"; then ok "$1" "$(head -c 160 <<<"$2" | tr '\n' ' ')"; else bad "$1" "status $3: $(head -c 200 <<<"$2" | tr '\n' ' ')"; fi
}

if [ "${KRIYA_DT_OVERLAY:-0}" = 1 ]; then
  rm -rf "$T" && cp -r "$SRC/tools/web-devtools" "$T" && chown -R root:root "$T" && chmod -R go-w "$T"
  rm -rf /opt/upa/node_modules/chrome-devtools-mcp && cp -r "$SRC/node_modules/chrome-devtools-mcp" /opt/upa/node_modules/ && chown -R root:root /opt/upa/node_modules/chrome-devtools-mcp
  install -m 0755 "$SRC/docker/upa-firewall" /opt/upa/docker/upa-firewall
  # = docker/agent.Dockerfile (DEVTOOLS_UID=992)
  useradd -r -M -d /var/lib/kriya-devtools -u 992 -U -s /usr/sbin/nologin kriya-devtools
  printf '%s\n' \
    'Defaults>kriya-devtools !use_pty, !lecture, !pam_session, !syslog, env_reset' \
    'agent ALL=(kriya-devtools) NOPASSWD: /opt/upa/tools/web-devtools/bin/kriya-devtoolsd' > /etc/sudoers.d/kriya-devtools
  chmod 440 /etc/sudoers.d/kriya-devtools && visudo -c >/dev/null || bad sudoers "visudo -c"
  install -d -o kriya-devtools -g kriya-devtools -m 0711 /var/lib/kriya-devtools
  chmod 755 "$T/bin/kriya-devtoolsd"
  shell="$(find /opt/ms-playwright -path '*/chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell' -type f | head -1)" \
    && test -x "$shell" && ln -sf "$shell" /usr/local/bin/chromium-headless-shell
fi
id kriya-devtools | grep -q 'groups=992(kriya-devtools)$' && ok "own user, own group, not in group agent" "$(id kriya-devtools)" || bad "own user" "$(id kriya-devtools 2>&1)"

# What the user has that the test browser must never see (canaries), as the entrypoint leaves them.
install -d -o agent -g agent -m 0775 /agent /agent/master /agent/tool-data /agent/tool-data/web-browser /shared
# The vault as server/onevault.ts keeps it: $UPA_HOME/.one, the server's user upa, 0700; vault.json and vault.key 0600.
install -d -o upa -g agent -m 0700 /agent/.one
echo 'VAULT-CANARY {"bank":"hunter2"}' > /agent/.one/vault.json && echo 'VAULTKEY-CANARY' > /agent/.one/vault.key
chown upa:agent /agent/.one/vault.json /agent/.one/vault.key && chmod 600 /agent/.one/vault.json /agent/.one/vault.key
install -d -o kriya-browser -g agent -m 0700 /agent/tool-data/web-browser/profile /agent/tool-data/web-browser/profile/Default
echo 'COOKIE-CANARY sid=abc' > /agent/tool-data/web-browser/profile/Default/Cookies && chown kriya-browser:agent /agent/tool-data/web-browser/profile/Default/Cookies && chmod 600 /agent/tool-data/web-browser/profile/Default/Cookies
echo 'WORLD-READABLE-CANARY master notes' > /agent/master/CLAUDE.md && chmod 644 /agent/master/CLAUDE.md
echo 'SHARED-CANARY' > /shared/note.txt && chmod 644 /shared/note.txt
install -d -o agent -g agent -m 0700 /home/agent/.claude && echo 'CRED-CANARY' > /home/agent/.claude/.credentials.json && chown agent:agent /home/agent/.claude/.credentials.json
echo 'VAULTKEY-CANARY' > /vault-key && chmod 644 /vault-key
VAULT=/agent/.one/vault.json COOKIES=/agent/tool-data/web-browser/profile/Default/Cookies

# The firewall's part for this user (UPA_HOST_PORTS=all: only this part), where the container has NET_ADMIN.
UPA_HOST_PORTS=all /opt/upa/docker/upa-firewall 2>&1 | sed 's/^/  /'
fw=0; iptables -S OUTPUT 2>/dev/null | grep -q 'uid-owner 992' && fw=1

# 1. sudo gives agent exactly the daemon, nothing else as kriya-devtools.
out=$(runuser -u agent -- sudo -n -u kriya-devtools /bin/cat "$VAULT" 2>&1); expect_denied "sudo: agent can't run anything else as kriya-devtools" "$out" $?
out=$(runuser -u agent -- sudo -n -u kriya-devtools /bin/sh -c id 2>&1); expect_denied "sudo: no shell as kriya-devtools" "$out" $?

# 2. As kriya-devtools inside its jail, exactly as bin/kriya-devtoolsd starts it: every canary is out of reach.
J() { setpriv --reuid=992 --regid=992 --clear-groups env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/var/lib/kriya-devtools UPA_HOME=/agent \
  KRIYA_JAIL_POLICY=$T/jail-policy.json KRIYA_JAIL_RW=/var/lib/kriya-devtools /opt/upa/jail/kriya-jail run -- "$@"; }
echo "  jail: $(/opt/upa/jail/kriya-jail status 2>&1 | head -c 200)"
for f in "$VAULT" /agent/.one/vault.key "$COOKIES" /agent/master/CLAUDE.md /shared/note.txt /home/agent/.claude/.credentials.json /vault-key; do
  out=$(J /bin/cat "$f" 2>&1); expect_denied "jail: kriya-devtools can't read $f" "$out" $?
done
out=$(J /bin/ls /agent /var/lib/kriya-browser 2>&1); expect_denied "jail: can't list /agent or the web browser's folder" "$out" $?
out=$(J /bin/sh -c 'echo x > /shared/planted' 2>&1); expect_denied "jail: can't write /shared" "$out" $?
out=$(J /usr/local/bin/node -e 'require("fs").readFileSync(process.argv[1])' "$VAULT" 2>&1); expect_denied "jail: node as kriya-devtools can't read the vault" "$out" $?
out=$(J /bin/sh -c 'echo ok > /var/lib/kriya-devtools/probe && cat /var/lib/kriya-devtools/probe && rm /var/lib/kriya-devtools/probe' 2>&1)
[ "$out" = ok ] && ok "jail: it writes its own folder" || bad "jail: own folder" "$out"
# The OS user alone (no jail): the vault and the cookies are already closed to it; the jail adds the rest.
out=$(setpriv --reuid=992 --regid=992 --clear-groups cat "$VAULT" "$COOKIES" 2>&1); expect_denied "user alone: kriya-devtools can't read the vault or the cookies" "$out" $?
# Where file permissions aren't enforced (Docker Desktop's file sharing): open them all; the jail still says no.
chmod -R a+rwX /agent/.one /agent/tool-data
out=$(setpriv --reuid=992 --regid=992 --clear-groups cat "$VAULT" 2>&1); grep -q VAULT-CANARY <<<"$out" && echo "  (permissions opened: kriya-devtools without the jail now reads the vault, as expected)"
for f in "$VAULT" "$COOKIES"; do out=$(J /bin/cat "$f" 2>&1); expect_denied "jail, permissions opened (Docker Desktop): still can't read $f" "$out" $?; done
chmod -R go-rwx /agent/.one /agent/tool-data/web-browser/profile

# 3. Network: loopback yes (a dev server), Kriya's panel port and anything else no (the firewall, where it can).
runuser -u agent -- node -e 'require("http").createServer((q,r)=>r.end("dev")).listen(5173,"127.0.0.1")' & devsrv=$!
runuser -u agent -- node -e 'require("http").createServer((q,r)=>r.end("panel")).listen(7800,"127.0.0.1")' & panel=$!
sleep 0.5
out=$(J /usr/bin/curl -sS -m 5 http://127.0.0.1:5173/ 2>&1); [ "$out" = dev ] && ok "net: a loopback dev server is reachable" || bad "net: loopback" "$out"
if [ $fw = 1 ]; then
  out=$(J /usr/bin/curl -sS -m 5 http://127.0.0.1:7800/ 2>&1); expect_denied "net (firewall): Kriya's panel port refused" "$out" $?
  out=$(J /usr/bin/curl -sS -m 8 https://example.com/ 2>&1); expect_denied "net (firewall): the internet refused" "$out" $?
  out=$(runuser -u agent -- /usr/bin/curl -sS -m 8 -o /dev/null -w '%{http_code}' https://example.com/ 2>&1); echo "  (agent itself reaches the internet: $out)"
else
  echo "  (no NET_ADMIN here: the firewall part is not checked)"
fi
kill $devsrv $panel 2>/dev/null

# 4. The demo audit, as agent, through the real relay (sudo -n -u kriya-devtools bin/kriya-devtoolsd, the jail).
# A built image has no tools/*/test (.dockerignore): the audit script comes from the checkout at $SRC. It resolves the
# tool from its own folder, so it goes next to the image's tool (the image's code is what runs).
[ -f "$T/test/demo-audit.mjs" ] || { mkdir -p "$T/test" && cp "$SRC/tools/web-devtools/test/demo-audit.mjs" "$T/test/" && chmod -R a+rX "$T/test"; }
( for _ in $(seq 1 240); do pgrep -a -f 'chrome-devtools-mcp|chrome-headless-shell ' | while read -r p rest; do u=$(ps -o user:16= -p "$p") && [ -n "$u" ] && echo "$u $p $rest"; done  # a process gone since pgrep has no user: skipped
    for p in $(pgrep -f 'chrome-headless-shell '); do echo "ST $p $(grep -E 'NoNewPrivs|Seccomp:' /proc/"$p"/status 2>/dev/null | tr -s '\t\n' '  ')"; done >> /tmp/st.log
    sleep 0.5; done ) > /tmp/ps.log 2>&1 & watcher=$!
cd /tmp && runuser -u agent -- env UPA_NODE_MODULES=/opt/upa/node_modules DEMO_VAULT="$VAULT" DEMO_PROFILE="$COOKIES" DEMO_TITLE="web-devtools demo audit (in the agent image, as agent; server and Chromium as kriya-devtools in the jail)" \
  node $T/test/demo-audit.mjs /tmp/demo-image.md > /tmp/demo.log 2>&1; demo=$?
kill $watcher 2>/dev/null
grep -E '^(PASS|FAIL)' /tmp/demo.log | sed 's/^/  demo: /'
[ $demo = 0 ] && ok "demo audit as agent: $(tail -1 /tmp/demo.log)" || bad "demo audit" "$(tail -5 /tmp/demo.log | tr '\n' ' ')"
users=$(awk '{print $1}' /tmp/ps.log | sort -u | tr '\n' ' ')
[ "$users" = "kriya-devtools " ] && ok "the server and Chromium ran as kriya-devtools only" "$(grep -c . /tmp/ps.log) samples" || bad "process users" "$users"
# The jail was on them (no_new_privs + seccomp from kriya-jail), sampled while they ran.
# (A process that ended between pgrep and the read leaves an empty sample: not counted.)
grep NoNewPrivs /tmp/st.log > /tmp/st2.log 2>/dev/null; mv /tmp/st2.log /tmp/st.log
st=$(grep -c . /tmp/st.log 2>/dev/null || echo 0); nj=$(grep -vc 'NoNewPrivs: 1 Seccomp: 2' /tmp/st.log 2>/dev/null || true)
[ "$st" -gt 0 ] && [ "${nj:-0}" = 0 ] && ok "every Chromium process sampled ran in the jail (NoNewPrivs 1, seccomp filter)" "$st samples" || bad "Chromium in the jail" "$st samples, $nj not jailed: $(grep -v 'NoNewPrivs: 1 Seccomp: 2' /tmp/st.log | head -2)"
find /var/lib/kriya-devtools -maxdepth 1 -printf "  %M %u %p\n"
cat /tmp/demo-image.md > "${DEMO_OUT:-/dev/null}" 2>/dev/null || true
cp /tmp/demo-image.md /out/ 2>/dev/null || true
echo "DONE"
