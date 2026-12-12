# Install Kriya One

<!-- Website copy (getkriya.in / the portal's download page). NAT-INST1. The download links and checksums on the page
     come from the release's SHA256SUMS: `node scripts/download-snippet.mjs SHA256SUMS` prints that part as HTML
     for the portal's download page (each link with its SHA-256 next to it). -->

Kriya One is free and runs on your own computer. There are two ways to install it. **Both install the very same
files**, checked against the same SHA-256 checksums.

## The quick way: one line

Open **Terminal** (macOS), **PowerShell** (Windows) or a terminal (Linux), paste one line, and press Return.

**macOS** (Apple silicon and Intel)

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

What the line does:

- it downloads Kriya One for your computer, over HTTPS, from Kriya's release only;
- it checks the download against the release's SHA-256 checksums (`SHA256SUMS`), and stops without changing
  anything if they don't match;
- macOS: it puts **Kriya One** in Applications and lets macOS open it (an ad hoc signature for this Mac, and
  the "downloaded from the internet" flag removed). Windows: it runs the installer quietly for your user (no
  administrator needed);
- it opens Kriya One.

You can run the same line again at any time. It updates Kriya One if there is a newer version and does nothing
otherwise. If Kriya One is open and in the middle of a reply, it waits for the reply to finish, then restarts
Kriya One with the new version. If the new version doesn't start, the one you had comes back by itself. Your
chats, settings, sign-ins and files are never touched.

Kriya One also updates itself: **Settings → System → Update** does the same thing as the line above.

## Or download it

| | Download | SHA-256 |
|---|---|---|
| macOS · Apple silicon | `Kriya-One-0.5.0-arm64-unsigned.dmg` | *(from SHA256SUMS)* |
| macOS · Intel | `Kriya-One-0.5.0-x64-unsigned.dmg` | *(from SHA256SUMS)* |
| Windows 10/11 · 64-bit | `KriyaOne-Setup-0.5.0-x64-unsigned.exe` | *(from SHA256SUMS)* |
| Linux | `install.sh` (above) | *(from SHA256SUMS)* |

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

## Is it safe?

Kriya One is downloaded only over HTTPS, only from Kriya's release on GitHub (`github.com/trueskillacademy/
kriya-one`) or from getkriya.in, and it is checked against the release's checksums before it is installed. It is
not yet signed by Apple or Microsoft, which is why your computer warns you the first time. A release signature
check is planned, and the installer already has a place for it.
