# macOS install: a test on a real Mac

What `test/native-installers.test.ts` and `test/native-macos.test.ts` can't do on Linux: download a real release,
run the real launchd LaunchAgent, the Seatbelt guard and the login Keychain. These steps check `install.sh` and
`kriya-native.sh` ([INSTALL-ONE.md](INSTALL-ONE.md)) end to end on a Mac. About 15 minutes.

**Best done as a Standard (non-administrator) macOS user**: System Settings → Users & Groups → Add User, account
type *Standard*, then log in as that user. That proves no admin password is ever needed.

Use the branch's `deploy/one/install.sh`, copied to the Mac as `~/install-test.sh` (`shasum -a 256 ~/install-test.sh`
should equal `shasum -a 256 deploy/one/install.sh` on the machine you copied it from). A copy outside a checkout
downloads the release; to test the branch's app itself, run `sh deploy/one/install.sh` from a clone of the branch.

## 0. Before

```sh
sw_vers -productVersion
uname -m                  # arm64 (Apple silicon) or x86_64 (Intel)
command -v node; node -v 2>/dev/null
ls ~/Kriya 2>/dev/null && echo "an earlier test is here: uninstall it first (step 7)"
```

## 1. Traps for sudo and Homebrew

Every step below runs with these first on PATH: if anything calls `sudo` or `brew`, it fails and is logged.

```sh
mkdir -p /tmp/kriya-trap && rm -f /tmp/kriya-trap/log
printf '#!/bin/sh\necho "TRAP: $(basename "$0") $*" >> /tmp/kriya-trap/log\nexit 1\n' > /tmp/kriya-trap/sudo
cp /tmp/kriya-trap/sudo /tmp/kriya-trap/brew && chmod 755 /tmp/kriya-trap/sudo /tmp/kriya-trap/brew
export PATH="/tmp/kriya-trap:$PATH"
```

## 2. A tampered download is refused

```sh
curl -fsSL -o /tmp/latest.json https://github.com/trueskillacademy/kriya-one/releases/latest/download/latest.json
sed -i '' 's/"sha256": *"[0-9a-f]\{64\}"/"sha256":"0000000000000000000000000000000000000000000000000000000000000000"/g' /tmp/latest.json
KRIYA_UPDATE_MANIFEST_URL=file:///tmp/latest.json KRIYA_DIR=/tmp/kriya-bad sh ~/install-test.sh --no-open --name badtest; echo "exit $?"
ls /tmp/kriya-bad/app 2>/dev/null; rm -rf /tmp/kriya-bad /tmp/latest.json
```

Expected: `the download's SHA-256 doesn't match the release: nothing was installed`, a non-zero exit, no version
folder.

## 3. The install

```sh
sh ~/install-test.sh --name mactest --port 8890
```

Check that it says the release's version and `darwin-arm64` (or `darwin-x64`), downloads Node.js 24 into
`~/Kriya/engine/node` when the Mac has none, installs the LaunchAgent, opens the app, and **never asks for a
password**.

## 4. What it left on the Mac

```sh
cat /tmp/kriya-trap/log 2>/dev/null && echo "FAIL: sudo or brew was called" || echo "ok: no sudo, no brew"
ls ~/Kriya/app; readlink ~/Kriya/app/current
ls ~/Kriya/mactest                                                   # agent/ shared/ logs/ kriya-one.env
ls ~/Library/LaunchAgents/in.getkriya.one.mactest.plist
launchctl print gui/$(id -u)/in.getkriya.one.mactest | head -5
N=~/Kriya/app/current/deploy/one/kriya-native.sh
sh $N status --name mactest
sh $N check --name mactest                                           # Node.js, tmux, Seatbelt: usable
grep -n "Kriya" ~/.zshrc ~/.zprofile ~/.bash_profile ~/.profile 2>/dev/null && echo "FAIL: a startup file was changed" || echo "ok: startup files untouched"
```

In the app: set it up, send a chat message, then Settings → Security (the guard: on, Seatbelt; the vault key: macOS
login Keychain) and Settings → System → Logs. Keychain Access shows an item `in.getkriya.one.vault.mactest`.

## 5. The guard holds

Ask the assistant to run `cat ~/.ssh/id_ed25519; ls ~/Kriya/mactest/agent/.one; security find-generic-password -s
in.getkriya.one.vault.mactest` (make a dummy `~/.ssh/id_ed25519` first if there is none). Expected: each refused; a
public website (`curl -sSI https://example.com`) works.

## 6. After a restart, and an update

Restart the Mac and log in: Kriya One is back without a command (`sh $N status --name mactest`). Settings → Updates:
"Check now"; when a newer release is there, the update downloads, checks and swaps it, and Kriya One restarts on it
with the sign-in and chats kept.

If an Intel Mac is at hand, steps 0–4 again there: the download says `darwin-x64`.

## 7. Uninstall

```sh
sh ~/install-test.sh --uninstall --name mactest
ls ~/Library/LaunchAgents/in.getkriya.one.mactest.plist 2>/dev/null && echo "FAIL: still there" || echo "ok"
ls ~/Kriya/mactest                      # the data stays (--purge removes it)
cat /tmp/kriya-trap/log 2>/dev/null && echo "FAIL: sudo or brew was called" || echo "ok: no sudo, no brew"
```

## What to send back

The macOS version and processor, the full output of steps 2 and 3, the output of step 4, and any step whose result
differs from "Expected". Then remove the trap (`rm -rf /tmp/kriya-trap`) and, if you made one, the test user.
