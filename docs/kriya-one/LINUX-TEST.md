# Linux install: a test on a real machine

What `test/native-installers.test.ts` and `test/native-linux.test.ts` can't do (they fake the release and the
service): download a real release, run the real systemd user service and the real Bubblewrap guard. These steps check
`install.sh` and `kriya-native.sh` ([INSTALL-ONE.md](INSTALL-ONE.md)) on a desk machine. About 20 minutes.

**Use a fresh, ordinary user** on Ubuntu 24.04 (AppArmor restricts unprivileged user namespaces there, which
Bubblewrap needs): `sudo adduser kriyatest` (not in `sudo`), then log in as it: a desktop login, or
`ssh kriyatest@localhost` (that gives it a systemd user session; `sudo su - kriyatest` does not, which is a good second
run: Kriya One then runs as a background process instead of a user service).

Copy the branch's `deploy/one/install.sh` to `/home/kriyatest/install-test.sh` and compare `sha256sum` with the
original. A copy outside a checkout downloads the release; to test the branch's app itself, run
`sh deploy/one/install.sh` from a clone of the branch instead.

## 0. Before

```sh
id; groups                                   # not in sudo
cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null   # 1 on Ubuntu 24.04
command -v bwrap node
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

A manifest whose SHA-256 for this machine is wrong must install nothing:

```sh
curl -fsSL -o /tmp/latest.json https://github.com/trueskillacademy/kriya-one/releases/latest/download/latest.json
sed -i 's/"sha256": *"[0-9a-f]\{64\}"/"sha256":"0000000000000000000000000000000000000000000000000000000000000000"/g' /tmp/latest.json
KRIYA_UPDATE_MANIFEST_URL=file:///tmp/latest.json KRIYA_DIR=/tmp/kriya-bad sh ~/install-test.sh --no-open --name badtest; echo "exit $?"
ls /tmp/kriya-bad/app 2>/dev/null
```

Expected: `the download's SHA-256 doesn't match the release: nothing was installed`, a non-zero exit, and no version
folder under `/tmp/kriya-bad/app`. Then `rm -rf /tmp/kriya-bad /tmp/latest.json`.

## 3. Check, then install

```sh
sh ~/install-test.sh --no-open --name lintest --port 8890
sh ~/install-test.sh --check --name lintest                      # the same check, changing nothing
cat /tmp/kriya-trap-$USER/log 2>/dev/null && echo "FAIL: sudo was called" || echo "ok: no sudo"
```

Expected: the release's version, the download, then kriya-native.sh: Node.js 24 downloaded and checked into
`~/Kriya/engine/node` when the system has none, the dependencies, the service, and Kriya One answering on
http://localhost:8890. On Ubuntu 24.04 with AppArmor blocking user namespaces, the check names the guard as
**blocked** with the one-line fix (an admin's step); sessions don't start until it is applied, and nothing runs
unguarded by itself.

## 4. What it left

```sh
ls ~/Kriya/app; readlink ~/Kriya/app/current
ls ~/Kriya/lintest                                                # agent/ shared/ logs/ kriya-one.env
stat -c '%a %n' ~/Kriya/lintest/kriya-one.env ~/Kriya/lintest/agent/.one    # 600, 700
systemctl --user status kriya-one-lintest --no-pager | head -5    # with a user session
N=~/Kriya/app/current/deploy/one/kriya-native.sh
sh $N status --name lintest
sh $N check --name lintest                                        # Node.js, tmux, the guard: usable
grep -n "Kriya" ~/.bashrc ~/.profile 2>/dev/null && echo "FAIL: a startup file was changed" || echo "ok"
```

In the app: set it up, send a chat message, then Settings → Security (the guard: on, Bubblewrap; the vault key:
Secret Service or the file fallback on a headless box) and Settings → System → Logs.

## 5. The guard holds

Ask the assistant to run `cat ~/.ssh/id_ed25519; ls ~/Kriya/lintest/agent/.one; curl -sS -m5 http://169.254.169.254/`
(make a dummy `~/.ssh/id_ed25519` first if there is none). Expected: each one refused (not found or blocked), and a
public website (`curl -sSI https://example.com`) works.

## 6. Restart, log out, update

```sh
sh $N restart --name lintest && sh $N logs --name lintest
```

Then log out and in again (or reboot): Kriya One is back without a command (with lingering off it stops at log-out:
`loginctl enable-linger` keeps it running). Settings → Updates: "Check now"; when a newer release is there, the update
downloads, checks and swaps it and Kriya One restarts on it, the sign-in and chats kept.

## 7. Uninstall

```sh
sh ~/install-test.sh --uninstall --name lintest
systemctl --user status kriya-one-lintest 2>&1 | head -2          # not found
ls ~/Kriya/lintest                                                # the data stays
sh ~/install-test.sh --uninstall --purge --name lintest; ls ~/Kriya/lintest 2>/dev/null || echo "ok: data removed"
```

Then, as admin, `sudo deluser --remove-home kriyatest`.

## What to send back

The distribution and version, `uname -m`, the output of steps 2 to 4 and 7, and any step whose result differs from
"Expected", especially the guard's state in step 3 and step 5.
