# Linux installer: the requirements, rootless Docker, and the admin steps — a test on a real machine

What `test/oneinstall.test.ts` can't do (it fakes `/proc`, `/etc`, sudo and the Docker binaries): run the real
rootless Docker, the real AppArmor and the real sudo. These steps check `install.sh`'s Linux path
([INSTALL-ONE.md → Linux: rootless Docker, and the admin steps](INSTALL-ONE.md#linux-rootless-docker-and-the-admin-steps))
on a desk machine. About 20–30 minutes.

**Use a fresh, ordinary user** on Ubuntu 24.04 (AppArmor restricts user namespaces there, so every admin step is
exercised): `sudo adduser kriyatest` (without adding it to `sudo` or `docker`), then log in as it: a desktop login, or
`ssh kriyatest@localhost` (that gives it a systemd user session; `sudo su - kriyatest` does not, which is a good second
run: the engine then runs in the background instead of as a user service). You will need your own admin account in a
second terminal for step 4.

Copy the branch's `deploy/one/install.sh` to `/home/kriyatest/install-test.sh` and compare
`sha256sum` with the original.

## 0. Before

```sh
id; groups                                   # not in docker, not in sudo
docker info >/dev/null 2>&1 && echo "a Docker answers: it will be used as it is" || echo "ok: no usable Docker"
command -v newuidmap newgidmap; grep "^$(id -un):" /etc/subuid /etc/subgid
cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null   # 1 on Ubuntu 24.04
systemctl --user show-environment >/dev/null 2>&1 && echo "user session: yes" || echo "user session: no"
ls ~/Kriya 2>/dev/null
```

## 1. A sudo trap

```sh
mkdir -p /tmp/kriya-trap-$USER && rm -f /tmp/kriya-trap-$USER/log
printf '#!/bin/sh\necho "TRAP: sudo $*" >> /tmp/kriya-trap-%s/log\nexit 1\n' "$USER" > /tmp/kriya-trap-$USER/sudo
chmod 755 /tmp/kriya-trap-$USER/sudo
export PATH="/tmp/kriya-trap-$USER:$PATH"
```

## 2. A tampered download is refused

```sh
V=$(sed -n 's/^DOCKER_LINUX_VERSION=//p' ~/install-test.sh); A=$(uname -m)
mkdir -p /tmp/kriya-badmirror/$A && echo tampered > /tmp/kriya-badmirror/$A/docker-$V.tgz
KRIYA_ONE_ENGINE_DIR=/tmp/kriya-engine-bad KRIYA_ONE_DOCKER_LINUX_URL=file:///tmp/kriya-badmirror \
  sh ~/install-test.sh --yes --no-open --no-shortcut --name badtest; echo "exit $?"
```

Expected on a machine that already has every requirement: `docker-<v>.tgz doesn't match its pinned checksum …:
refused, nothing installed`. On Ubuntu 24.04 without the admin steps it stops earlier, at the admin steps (exit 3),
which is also fine: run this step again after step 4. Then `rm -rf /tmp/kriya-engine-bad /tmp/kriya-badmirror`.

## 3. (a), not interactive: it stops with the script

```sh
sh ~/install-test.sh --yes --no-open --name lintest --port 8890; echo "exit $?"
cat /tmp/kriya-trap-$USER/log 2>/dev/null && echo "FAIL: sudo was called" || echo "ok: no sudo"
cat ~/Kriya/setup-as-admin.sh
```

Expected: the requirements list (Container engine: missing…; newuidmap, newgidmap (uidmap): missing or here;
subordinate IDs: missing for kriyatest; user namespaces: blocked by AppArmor; Admin steps: N), then the path and
`sudo sh /home/kriyatest/Kriya/setup-as-admin.sh`, **exit 3**, and nothing in `~/Kriya/engine`. The script: a header,
`set -eu`, a root check, one numbered comment per step and only guarded commands (`… || …`), for `kriyatest` only.

## 4. (a), interactive: run it yourself, the installer waits

```sh
sh ~/install-test.sh --no-open --name lintest --port 8890
```

Answer `a`. In **another terminal, as your admin user**: read the script, then
`sudo sh /home/kriyatest/Kriya/setup-as-admin.sh`, and once more (the second run must change nothing:
`sudo cat /etc/subuid /etc/subgid; ls -l /etc/apparmor.d/kriya-one-rootlesskit`). Back in the installer press Enter.

Expected: "The admin steps are done: the rest runs as you, without sudo", then "No Docker here that works for you, so
Kriya One is setting up its own: rootless Docker … (runs as you, no sudo)…", the two downloads, the engine starting,
then the usual install; the page opens on http://localhost:8890. The trap log stays empty.

## 5. What it left

```sh
cat /tmp/kriya-trap-$USER/log 2>/dev/null && echo "FAIL: sudo was called" || echo "ok: no sudo"
ls ~/Kriya/engine ~/Kriya/engine/bin; cat ~/Kriya/engine/VERSIONS
systemctl --user status kriya-one-docker --no-pager | head -5    # with a user session
( . ~/Kriya/engine/env.sh && docker info --format '{{.SecurityOptions}} {{.CgroupVersion}}' && docker ps )   # name=rootless
grep -n "Kriya/engine" ~/.bashrc ~/.profile 2>/dev/null && echo "FAIL: a startup file was changed" || echo "ok"
ps -o user= -C dockerd                                               # kriyatest, not root
kriya-one status --name lintest
```

## 6. After a restart (or a log-out), kriya-one starts it

```sh
systemctl --user stop kriya-one-docker 2>/dev/null || kill "$(cat ~/Kriya/engine/run/dockerd.pid)"
kriya-one status --json --name lintest     # "docker":false … "Kriya One's engine (rootless Docker, in …) isn't running. …"
kriya-one start --name lintest             # starts the engine, then Kriya One
kriya-one logs --name lintest --tail 20
sh ~/install-test.sh --upgrade --name lintest --yes --no-open      # no downloads, no admin steps
```

Also once for real: reboot, log in as kriyatest, click the Kriya One shortcut (or `kriya-one start --name lintest`).

## 7. (b) --with-sudo, on a second fresh user

Make `kriyatest2` **in the sudo group** this time (it needs to run sudo itself), log in as it, no trap:

```sh
sh ~/install-test.sh --yes --no-open --with-sudo --name lintest2 --port 8990
```

Expected: the list, then "These are the commands it runs with sudo (…/setup-as-admin.sh):" with the whole script
**before** sudo asks for the password; then the script's own "Kriya One: the admin steps are done…", and the install
goes on without another sudo (`sudo -l` timestamps aside, check `journalctl _COMM=sudo --since "-10min"` as admin:
exactly one `COMMAND=/usr/bin/sh /home/kriyatest2/Kriya/setup-as-admin.sh`).

## 8. Uninstall

```sh
kriya-one uninstall --name lintest     # in a terminal: "Also remove Kriya One's container engine …? (y/n) [n]": y
ls ~/Kriya/engine 2>/dev/null && echo "engine still there" || echo "ok: engine removed"
systemctl --user status kriya-one-docker 2>&1 | head -2   # not found
```

The admin steps stay (they are the machine's, not Kriya One's): as admin, to undo them, remove
`/etc/apparmor.d/kriya-one-rootlesskit` (`sudo apparmor_parser -R` it first), the user's lines in `/etc/subuid` and
`/etc/subgid`, and `/etc/sysctl.d/90-kriya-one.conf` if it was made; then `sudo deluser --remove-home kriyatest`.

## What to send back

The distribution and version, `uname -m`, the output of steps 3 (with the script), 4, 5 and 7, and any step whose
result differs from "Expected". Note especially whether `docker run --memory` limits are enforced
(`docker info` warnings) and whether Kriya One's firewall (NET_ADMIN in the container) works on the rootless engine.
