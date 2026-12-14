# Install Kriya One

<!-- Website copy (getkriya.in / the portal's download page). NAT-INST1. The download links and checksums on the page
     come from the release's SHA256SUMS: `node scripts/download-snippet.mjs SHA256SUMS` prints that part as HTML
     for the portal's download page (each link with its SHA-256 next to it). -->

Kriya One is free and runs on your own computer. There are two ways to install it. **Both install the very same
files**, checked against the same SHA-256 checksums.

## The quick way: one line

Open **Terminal** (macOS), **PowerShell** (Windows) or a terminal (Linux), paste one line, and press Return.

**macOS** (Apple silicon: macOS 13.5 or newer; Intel: macOS 12 or newer)

```sh
curl -fsSL https://getkriya.in/install-app.sh | bash
```

**Windows** 10 and 11 (in PowerShell)

```powershell
irm https://getkriya.in/install-app.ps1 | iex
```

Or in Command Prompt:

```bat
curl.exe -fsSL https://getkriya.in/install-app.ps1 -o "%TEMP%\install-kriya.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\install-kriya.ps1"
```

**Linux** (the server; open it in your browser)

```sh
curl -fsSL https://getkriya.in/install.sh | sh
```

On Ubuntu 24.04 and later the Linux installer also asks, once, to set up Kriya's sandbox (it needs your password
for that one step); see [Linux: Ubuntu 24.04 and later](#linux-ubuntu-2404-and-later-kriyas-sandbox-and-apparmor).

What the line does:

- it downloads Kriya One for your computer, over HTTPS, from Kriya's release only;
- it checks the download against the release's SHA-256 checksums (`SHA256SUMS`), and stops without changing
  anything if they don't match;
- macOS: it puts **Kriya One** in Applications and lets macOS open it (an ad hoc signature for this Mac, and
  the "downloaded from the internet" flag removed). Windows: it runs the installer quietly for your user (no
  administrator needed). Linux: it unpacks Kriya One into `~/Kriya/app/<version>` and runs it as a background
  service for your user (no administrator needed, except the one-time sandbox step on Ubuntu 24.04 and later);
- it opens Kriya One.

You can run the same line again at any time. It updates Kriya One if there is a newer version and does nothing
otherwise. If Kriya One is open and in the middle of a reply, it waits for the reply to finish, then restarts
Kriya One with the new version. If the new version doesn't start, the one you had comes back by itself. Your
chats, settings, sign-ins and files are never touched.

Kriya One also updates itself: **Settings → System → Update** does the same thing as the line above.

### Kriya One 0.4 (the Docker version) is still on this computer

Kriya One 0.4 and 0.5 both keep their settings in `~/Kriya/assistant/kriya-one.env` and use port 8810, so 0.5
won't change, start or reuse a 0.4 install: the installers and the app stop and say so, and nothing is changed.
There is no automatic move from 0.4 yet. To move over:

1. remove 0.4: `kriya-one uninstall` (its files stay);
2. move its folder aside: `mv ~/Kriya/assistant ~/Kriya/assistant-0.4` (your memory files are in its
   `data/master/memory`);
3. run the line above again, then sign in to your AI accounts again.

To keep both, install 0.5 under another name on Linux: `curl -fsSL https://getkriya.in/install.sh | sh -s -- --name kriya`.

## Or download it

| | Download | SHA-256 |
|---|---|---|
| macOS · Apple silicon | `Kriya-One-0.5.0-arm64-unsigned.dmg` | *(from SHA256SUMS)* |
| Intel Mac (macOS 12+) | `Kriya-One-<version>-x64-unsigned.dmg` | *(from SHA256SUMS)* |
| Windows 10/11 · 64-bit | `KriyaOne-Setup-0.5.0-x64-unsigned.exe` | *(from SHA256SUMS)* |
| Linux | `install.sh` (above) | *(from SHA256SUMS)* |
| Linux desktop app · x86-64 / ARM64 | `Kriya-One-<version>-linux-<x64\|arm64>.AppImage` or `kriya-one_<version>_<amd64\|arm64>.deb` | *(from SHA256SUMS)* |

### Linux: the desktop app (AppImage or .deb)

The same app as on Mac and Windows: its own window, Kriya One in your app menu, and at first start the choice
between **Run Kriya on this computer** and **Connect to a Kriya server**. On this computer it runs Kriya in the
background as a systemd user service, so your assistant starts when you log in, also with the window closed.

- **One line:** `install.sh` offers the app when you run it on a desktop (`--app` installs it without asking,
  `--no-app` never asks). It goes to `~/.local/share/kriya-one/Kriya-One.AppImage`, no administrator needed.
- **AppImage:** `chmod +x Kriya-One-*.AppImage`, then open it. It adds itself to your app menu.
- **Debian / Ubuntu:** `sudo apt install ./kriya-one_*.deb` (into `/opt/kriya-one`; on Ubuntu 24.04 and later it
  also does the one-time sandbox step below). Remove it with `sudo apt remove kriya-one`.

On Ubuntu 24.04 and later an AppImage can't use Chromium's own sandbox for its window (the same AppArmor rule as
below); it then starts with `--no-sandbox` for the window only and says so in its log. Your assistant's own sandbox
is the one below, and is never skipped. The .deb ships a profile for its window, so it keeps both.

Kriya One isn't signed by Apple or Microsoft yet, so the first time you open it your computer warns you. This is
expected. Here is how to get past it once.

### macOS: "Kriya One can't be opened" / "Kriya One was blocked"

1. Open the `.dmg` and drag **Kriya One** to **Applications**.
2. Open Kriya One from Applications. macOS says it can't check it, and blocks it. Click **Done** (or **OK**).
3. Open **System Settings → Privacy & Security**. Scroll down to **"Kriya One" was blocked to protect your Mac**
   and click **Open Anyway**.
4. Confirm with your password or Touch ID, then click **Open Anyway** once more.
5. Kriya One opens. From now on it opens normally.

Or, in Terminal:

```sh
xattr -dr com.apple.quarantine "/Applications/Kriya One.app"
```

<!-- TODO(real-device capture): screenshots of the macOS dialogs ("Kriya One" Not Opened, Privacy & Security →
     Open Anyway, the password prompt) on a real Mac (macOS 15). Not produced here: they can only be captured
     truthfully on a Mac. -->

### Windows: "Windows protected your PC"

1. Open the downloaded `KriyaOne-Setup-0.5.0-x64-unsigned.exe`.
2. SmartScreen says **Windows protected your PC**. Click **More info**.
3. Click **Run anyway**. The installer starts; it installs for your user only.

Or, before opening it: right-click the `.exe` → **Properties** → tick **Unblock** (at the bottom of the General
tab) → **OK**.

<!-- TODO(real-device capture): screenshots of SmartScreen ("Windows protected your PC", More info → Run anyway) and
     of Properties → Unblock on a real Windows 11 PC. Not produced here: they can only be captured truthfully on
     Windows. -->

### Check a download yourself (optional)

Every release has a `SHA256SUMS` file. The checksums in the table above come from it.

- macOS: `shasum -a 256 ~/Downloads/Kriya-One-*.dmg`
- Windows (PowerShell): `Get-FileHash $HOME\Downloads\KriyaOne-Setup-*.exe`
- Linux: `sha256sum install.sh`

The result must be the same as the checksum next to your download.

## Linux: Ubuntu 24.04 and later (Kriya's sandbox and AppArmor)

<!-- NAT-LNX1 section. -->

Kriya runs every AI assistant (Claude Code, Codex, Antigravity, OpenCode, the open-source ones) and every command
they run inside a sandbox: on Linux that is **bubblewrap** (`bwrap`) with a seccomp filter. Kriya never runs an
assistant without it.

Ubuntu 24.04 and later set `kernel.apparmor_restrict_unprivileged_userns = 1`. That stops programs without an
AppArmor profile from creating the user namespace bubblewrap needs, so bubblewrap fails with:

```
bwrap: setting up uid map: Permission denied
bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted
```

and on a default Ubuntu desktop Kriya can't chat until this is allowed for Kriya.

### The fix (one time, needs your password once)

```sh
sudo sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-enable
```

With the desktop app's `.deb`, installing the package already does this (it runs as root anyway); the command is
for the one-line install and the AppImage. (Kriya's setup page and **Settings → Safety Shield → Command fence** show this command with the exact path of your
install, and a **Check again** button.) It:

1. copies the system's `/usr/bin/bwrap` to **`/usr/local/libexec/kriya-one/bwrap`**, owned by root (only the
   system's own root-owned bwrap is ever copied, never one from your PATH);
2. writes **`/etc/apparmor.d/kriya-bwrap`**, which allows user namespaces for that one path only:

   ```
   abi <abi/4.0>,
   include <tunables/global>

   profile kriya-bwrap /usr/local/libexec/kriya-one/bwrap flags=(unconfined) {
     userns,

     include if exists <local/kriya-bwrap>
   }
   ```

3. checks it with `apparmor_parser -Q` and loads it with `apparmor_parser -r`, then tries bubblewrap as you.

Running it again is safe: unchanged files are left as they are and the profile is loaded again. Then press
**Check again** in Kriya (or restart Kriya One). The installer (`install.sh`, `kriya-native.sh install`) explains
this and asks before running `sudo`; it never does it silently. `KRIYA_SANDBOX_ENABLE=yes|no` answers that question
for unattended installs.

### Why a copy, and not a profile for /usr/bin/bwrap

Ubuntu's own answer (`bwrap-userns-restrict`) puts a profile on the system `/usr/bin/bwrap`. That loosens bwrap for
**every** program that uses it. Kriya's profile attaches only to Kriya's own copy, so the rest of the computer keeps
the restriction. The copy is root-owned in a root-owned folder: the profile attaches by path, so nobody but root can
put something else there (Kriya ignores the copy if it is not root-owned).

The trade-off: the copy does not update when `apt` updates bubblewrap. Run `sandbox-enable` again after a bubblewrap
update to refresh it. bubblewrap is LGPL-2.0-or-later; Kriya does not ship it, the copy is made on your computer
from your distribution's package.

### Check it on a default Ubuntu desktop

`scripts/verify-lnx1-ubuntu.sh` (in the source, or `~/Kriya/app/current/scripts/`) runs the whole check as you: the
restriction, the command Kriya prints, `sandbox-enable` (it asks for your password), Kriya's copy and profile, a real
sandbox start as you, and that the system's bwrap stays restricted. `--disable-after` also checks the way back;
`--no-sudo` only looks. It prints PASS/FAIL lines and writes a log next to where you run it.

### Check, and remove

```sh
sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-status          # the switch, the bwrap in use, the profile, a real test
sudo sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-disable    # unload and remove the profile and the copy
```

Uninstalling the last Kriya One instance offers `sandbox-disable` (and asks first); with other instances on the
computer the profile is kept for them.

### Meanwhile

Setup, Settings, signing in to your AI accounts, voice set-up and your files all work. Chats and workers start as
soon as the sandbox works. `KRIYA_NATIVE_GUARD=unguarded` (or `kriya-native.sh install --unguarded`) runs them
without the sandbox instead; that is your explicit choice and Settings says so.

## Is it safe?

Kriya One is downloaded only over HTTPS, only from Kriya's release on GitHub (`github.com/trueskillacademy/
kriya-one`) or from getkriya.in, and it is checked against the release's checksums before it is installed. It is
not yet signed by Apple or Microsoft, which is why your computer warns you the first time. A release signature
check is planned, and the installer already has a place for it.
