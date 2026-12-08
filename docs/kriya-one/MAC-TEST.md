# macOS installer without Homebrew or sudo: a test on a real Mac

What `test/oneinstall.test.ts` can't do on Linux: run Colima, Lima's VM and the real docker CLI. These steps check
the `install.sh` engine setup ([INSTALL-ONE.md → macOS: Kriya One's own engine](INSTALL-ONE.md#macos-kriya-ones-own-engine-no-homebrew-no-sudo))
end to end on a Mac. They take about 20 minutes, most of it Colima's first start and the image pull.

**Best done as a Standard (non-administrator) macOS user**: System Settings → Users & Groups → Add User, account
type *Standard*, then log in as that user. That proves no admin password is ever needed. Otherwise use your own user
with every Docker stopped (step 0).

Use the branch's `deploy/one/install.sh`, copied to the Mac as `~/install-test.sh` (`shasum -a 256 ~/install-test.sh`
should equal `shasum -a 256 deploy/one/install.sh` on the machine you copied it from).

## 0. Start with no Docker

```sh
# Nothing must answer: quit Docker Desktop / OrbStack (menu bar → Quit), stop your own Colima.
docker info >/dev/null 2>&1 && echo "STOP: a Docker answers; quit it first" || echo "ok: no Docker"
command -v podman && echo "STOP: podman is on PATH (it would be used instead)"
sw_vers -productVersion   # 13 or newer for Apple's Virtualization
uname -m                  # arm64 (Apple silicon) or x86_64 (Intel)
ls -d ~/Kriya/engine 2>/dev/null && echo "STOP: an engine from an earlier test is here; remove it (step 9)"
```

## 1. Traps for sudo and Homebrew

Every step below runs with these first on PATH: if anything calls `sudo` or `brew`, it fails and is logged.

```sh
mkdir -p /tmp/kriya-trap && rm -f /tmp/kriya-trap/log
printf '#!/bin/sh\necho "TRAP: $(basename "$0") $*" >> /tmp/kriya-trap/log\nexit 1\n' > /tmp/kriya-trap/sudo
cp /tmp/kriya-trap/sudo /tmp/kriya-trap/brew && chmod 755 /tmp/kriya-trap/sudo /tmp/kriya-trap/brew
export PATH="/tmp/kriya-trap:$PATH"
```

## 2. A tampered download is refused (before the real install)

A mirror with a wrong Colima binary, into a throwaway engine folder: it must stop with "doesn't match its pinned
checksum", and install nothing.

```sh
V=$(sed -n 's/^COLIMA_VERSION=//p' ~/install-test.sh); A=$(uname -m)
mkdir -p "/tmp/kriya-badmirror/v$V" && echo tampered > "/tmp/kriya-badmirror/v$V/colima-Darwin-$A"
KRIYA_ONE_ENGINE_DIR=/tmp/kriya-engine-bad KRIYA_ONE_COLIMA_URL=file:///tmp/kriya-badmirror \
  sh ~/install-test.sh --yes --no-open --no-shortcut --name badtest; echo "exit $?"
ls /tmp/kriya-engine-bad/bin 2>/dev/null && echo "FAIL: something was installed" || echo "ok: nothing installed"
rm -rf /tmp/kriya-engine-bad /tmp/kriya-badmirror
```

Expected: `kriya-one: colima-Darwin-<arch> doesn't match its pinned checksum (sha256 …, pinned …): refused, nothing
installed`, a non-zero exit.

## 3. The install (interactive, as a user would)

```sh
sh ~/install-test.sh --name mactest --port 8890 --memory 4g --disk 30
```

Check that:

- it first prints *"What Kriya One needs on this machine, and what is here:"* (Container engine: missing: Kriya One
  installs Colima…; macOS 13+: ok; Admin password: not needed; Homebrew: not needed, not used);
- it then says *"Docker isn't installed, so Kriya One is installing Colima (a free Docker equivalent that runs as you,
  no admin password needed) into /Users/<you>/Kriya/engine…"* and "(its VM: 6 GB of memory, N CPUs, a 50 GB disk)", and
  **asks nothing** about the engine (only the usual install questions, if any, that your options didn't answer);
- it lists the three downloads (Colima, Lima, docker CLI, your processor) and "Installed in …/Kriya/engine/bin";
- `Starting Colima (vz; …)` then Colima's own log, then the usual install (image pull, the setup page opens);
- the last lines include `To use docker and colima in your own Terminal: . "/Users/<you>/Kriya/engine/env.sh"`;
- **no password prompt at any point**.

## 4. What it left on the Mac

```sh
cat /tmp/kriya-trap/log 2>/dev/null && echo "FAIL: sudo or brew was called" || echo "ok: no sudo, no brew"
ls ~/Kriya/engine ~/Kriya/engine/bin          # bin colima env.sh libexec share VERSIONS; colima docker limactl …
cat ~/Kriya/engine/VERSIONS
xattr ~/Kriya/engine/bin/colima ~/Kriya/engine/bin/limactl ~/Kriya/engine/bin/docker   # expected: no com.apple.quarantine
spctl --assess --type execute -vv ~/Kriya/engine/bin/colima 2>&1 | head -3   # for the record (not notarised)
grep -n "Kriya/engine" ~/.zshrc ~/.zprofile ~/.bash_profile ~/.profile 2>/dev/null && echo "FAIL: a startup file was changed" || echo "ok: startup files untouched"
( . ~/Kriya/engine/env.sh && colima list && docker ps --format '{{.Names}} {{.Status}}' && docker info --format '{{.OperatingSystem}} {{.NCPU}} CPUs {{.MemTotal}}' )
ls ~/.colima 2>/dev/null   # a Colima of your own (if any) is untouched: Kriya's lives in ~/Kriya/engine/colima
cat ~/Kriya/engine/colima.where   # home=~/Kriya/engine/colima owner=kriya-one socket=…/Kriya/engine/colima/default/docker.sock
( . ~/Kriya/engine/env.sh && colima status 2>&1 | grep 'docker socket' )   # the same socket as colima.where
open http://localhost:8890/
```

Expected: `colima list` shows `default Running … vz`-sized as asked (6 GiB, 50 GiB disk); `docker ps` shows
`kriya-one-mactest Up …`; the page opens.

## 5. After a restart: kriya-one and the shortcut start it

```sh
( . ~/Kriya/engine/env.sh && colima stop )
kriya-one status --json --name mactest          # "docker":false,"dockerHint":"Kriya One's engine (Colima, in …) isn't running. …"
kriya-one start --name mactest                  # "Starting Kriya One's container engine…", then "Kriya One "mactest" is running"
( . ~/Kriya/engine/env.sh && colima stop )
open ~/Applications/Kriya/"Kriya One (Mactest).app"   # the shortcut: Colima starts, then the page opens (give it ~1 min)
```

Also once for real: restart the Mac, log in, click the shortcut (or `kriya-one start --name mactest`).

## 6. The other commands use the same engine

```sh
kriya-one logs --name mactest --tail 20
kriya-one stop --name mactest && kriya-one start --name mactest
kriya-one config --name mactest --memory 6g     # asks to grow Colima's VM to 8 GB (colima stop / start), then recreates
sh ~/install-test.sh --upgrade --name mactest --yes --no-open   # no engine download; "Kriya One: using docker"
kriya-one update --name mactest --check
```

## 7. A Docker that works already is used as it is

Run this one **after step 9** (no `~/Kriya/engine`: while it exists, Kriya One prefers it, its socket being
`DOCKER_HOST` unless you set one), and only if Docker Desktop or OrbStack is on this Mac: start it, then, in a fresh
Terminal without `env.sh`, `sh ~/install-test.sh --name dd --port 8990 --yes --no-open`: it says `Kriya One: using
docker`, downloads nothing, and `~/Kriya/engine` isn't made. Afterwards `kriya-one uninstall --name dd --yes`.

## 8. Intel

If an Intel Mac (macOS 13+) is at hand, steps 0–5 again there: the downloads say `x86_64`.

## 9. Uninstall offers to remove the engine

```sh
kriya-one uninstall --name mactest     # in a terminal: "Also remove Kriya One's container engine, …/Kriya/engine …? (y/n) [n]": answer y
ls ~/Kriya/engine 2>/dev/null && echo "engine still there" || echo "ok: engine removed"
ls ~/Kriya/mactest                      # the data stays (kriya-one uninstall --purge removes it)
cat /tmp/kriya-trap/log 2>/dev/null && echo "FAIL: sudo or brew was called" || echo "ok: no sudo, no brew"
```

With `--yes` (or no terminal) the engine stays and the command prints how to remove it:
`. ~/Kriya/engine/env.sh && colima delete --force --data && rm -rf ~/Kriya/engine` (plus `~/.colima`, before
`~/Kriya/engine`, when 0.4.14 put Kriya One's VM there).

## What to send back

The macOS version and processor, the full output of steps 2 and 3, the output of step 4, and any step whose result
differs from "Expected". Then remove the trap (`rm -rf /tmp/kriya-trap`) and, if you made one, the test user.
