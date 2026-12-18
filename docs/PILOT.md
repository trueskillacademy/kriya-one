# Kriya One — Pilot Install Sheet

Kriya One is free and runs on your own computer: your chats, files, settings, and sign-ins stay on your machine. Every download below comes over HTTPS from [getkriya.in](https://getkriya.in) (or Kriya's GitHub release) and is checked against `SHA256SUMS` before anything is installed.

---

## 1. Which file for which computer

Use the one-line command in section 2 (it picks the right file for you automatically), or download the matching file from [getkriya.in/download](https://getkriya.in/download/):

| Your computer | How to check | Release file (replace `<version>`, e.g. `0.5.6`) |
| --- | --- | --- |
| **Mac — Apple silicon** (M1 / M2 / M3 / M4; macOS 13.5+) | Apple menu → **About This Mac** → Chip says **Apple M…** | `Kriya-One-<version>-arm64-unsigned.dmg` |
| **Mac — Intel** (macOS 12+) | Apple menu → **About This Mac** → Processor says **Intel** | `Kriya-One-<version>-x64-unsigned.dmg` |
| **Windows 10 / 11** (64-bit) | Settings → System → About → **64-bit operating system** | `KriyaOne-Setup-<version>-x64-unsigned.exe` |
| **Linux — x86-64** (Intel / AMD PC) | `uname -m` prints `x86_64` | `install.sh` (or `Kriya-One-<version>-linux-x64.AppImage` / `kriya-one_<version>_amd64.deb`) |
| **Linux — ARM64** | `uname -m` prints `aarch64` | `install.sh` (or `Kriya-One-<version>-linux-arm64.AppImage` / `kriya-one_<version>_arm64.deb`) |

No administrator rights are needed on macOS or Windows. On Ubuntu 24.04+, the Linux installer asks once for your password to allow Kriya's sandbox.

---

## 2. The one-line command (recommended)

Open **Terminal** (macOS / Linux) or **PowerShell** (Windows), paste the line for your computer, and press Return.

**macOS** (Apple silicon or Intel — puts **Kriya One** in Applications and opens it):

```sh
curl -fsSL https://getkriya.in/install-app.sh | bash
```

**Windows 10 / 11** (PowerShell — installs for your user and opens Kriya One):

```powershell
irm https://getkriya.in/install-app.ps1 | iex
```

Or in **Command Prompt**:

```bat
curl.exe -fsSL https://getkriya.in/install-app.ps1 -o "%TEMP%\install-kriya.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\install-kriya.ps1"
```

**Linux** (installs the background service and offers the desktop app on a desktop):

```sh
curl -fsSL https://getkriya.in/install.sh | sh
```

You can run the same line again any time to update. Your chats, settings, and sign-ins are never touched.

---

## 3. Blocked at work? (`.sh` or `.ps1` not allowed)

If your company network or laptop policy blocks downloading `.sh` / `.ps1` files (or URLs containing `install`), use the byte-identical `.txt` copy instead (also listed in [getkriya.in/SHA256SUMS](https://getkriya.in/SHA256SUMS)):

**macOS:**

```sh
curl -fsSL https://getkriya.in/kriya-mac.txt -o kriya-mac.txt && bash kriya-mac.txt
```

*(No `.sh` anywhere: `curl -fsSL https://getkriya.in/kriya-mac.txt | bash`)*

**Windows (PowerShell):**

```powershell
irm https://getkriya.in/kriya-win-app.txt | iex
```

**Linux:**

```sh
curl -fsSL https://getkriya.in/kriya.txt -o kriya.txt && sh kriya.txt
```

*(No `.sh` anywhere: `curl -fsSL https://getkriya.in/kriya.txt | sh`)*

**If policy also blocks running `kriya-native.sh` / `kriya-native.ps1` by extension:** copy the script to a name without its extension (for example `kriya-native`) and run it:

- macOS / Linux: `sh /path/to/kriya-native status`
- Windows PowerShell: `& ([scriptblock]::Create((Get-Content -Raw C:\path\to\kriya-native))) status`

**If you downloaded the `.dmg` or `.exe` directly:** pilot builds are not signed by Apple or Microsoft yet, so your computer warns once on first open:

- **macOS:** open **System Settings → Privacy & Security**, scroll to *"Kriya One" was blocked*, and click **Open Anyway**.
- **Windows:** in SmartScreen, click **More info** → **Run anyway**.

---

## 4. First-run steps

1. **Open Kriya One.** It opens automatically after the one-line install. (On Linux without the desktop app, open `http://127.0.0.1:8810` in your browser.)
2. **Choose "Run Kriya on this computer."** This starts your local assistant on this machine.
3. **Pick your AI engine and sign in.** Choose the AI tool you already use (Claude Code, Codex, Antigravity, OpenCode, or a local model) and complete its sign-in when prompted.
4. **Send a quick test message.** Ask Kriya to do one small task (for example, summarize a file or write a short note on the canvas) to confirm chat and tools work.
5. **Check version and updates (optional).** Open **Settings → System → Updates** to confirm your version matches the release.

---

## 5. What to send back

After your first session, send a short note to your pilot contact with:

- **Computer and OS:** e.g. *MacBook Air M2, macOS 15.2*, *Windows 11 24H2*, or *Ubuntu 24.04 x64*.
- **Install path used:** one-line command, `.txt` alternative, or direct `.dmg` / `.exe` / `.deb` / AppImage — and whether any OS or company-policy warning appeared.
- **What worked and what felt rough:** install time, sign-in, first chat reply, canvas, voice, or anything confusing.
- **If anything failed:** the exact error message (or screenshot) and the last ~50 lines of your log (**Settings → System → Logs**, or `~/Kriya/assistant/logs/` on macOS/Linux, `%USERPROFILE%\Kriya\assistant\logs\` on Windows). Please glance over logs first so you don't share personal secrets.
