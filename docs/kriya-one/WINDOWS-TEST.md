# Windows install: a test on a real Windows PC

What `test/native-installers.test.ts` and `test/native-windows.test.ts` can't do on Linux: run PowerShell, the
scheduled task, `kriya-win-guard.exe` (a Job Object and a restricted token) and DPAPI. These steps check
`install.ps1` and `kriya-native.ps1` ([INSTALL-ONE.md](INSTALL-ONE.md#windows)) on a Windows 10 (22H2) or 11 PC. About
20 minutes.

Each step says what to **send back**. A screenshot of the whole window works (Win+Shift+S), or copy the text.

## Before you start

- Use a normal (non-administrator) Windows user if the PC has one. That proves the install needs no admin rights.
- Get the branch's `deploy/one/install.ps1` onto the PC, e.g. `C:\kriya-test\install.ps1`, and compare
  `(Get-FileHash C:\kriya-test\install.ps1).Hash` with `sha256sum deploy/one/install.ps1` on the machine you copied it
  from. A copy outside a checkout downloads the release; to test the branch's app itself, run it from a clone of the
  branch.
- Open **PowerShell** (Start, type `powershell`, Enter). Record the machine. **Send back** the output of:

```powershell
[Environment]::OSVersion.Version; $PSVersionTable.PSVersion
Get-Command node -ErrorAction SilentlyContinue; $env:LOCALAPPDATA; $env:USERPROFILE
```

## 1. A tampered download is refused

```powershell
$m = Invoke-RestMethod https://github.com/trueskillacademy/kriya-one/releases/latest/download/latest.json
$m.assets.'win32-x64'.sha256 = '0' * 64
$m | ConvertTo-Json -Depth 5 | Set-Content C:\kriya-test\latest.json
$env:KRIYA_UPDATE_MANIFEST_URL = 'file:///C:/kriya-test/latest.json'
powershell -ExecutionPolicy Bypass -File C:\kriya-test\install.ps1 -Name badtest; "exit $LASTEXITCODE"
Remove-Item Env:KRIYA_UPDATE_MANIFEST_URL
```

Expected: a SHA-256 mismatch and nothing installed (no new version folder under `%LOCALAPPDATA%\Kriya\app`).
**Send back**: the output.

## 2. The install

```powershell
powershell -ExecutionPolicy Bypass -File C:\kriya-test\install.ps1 -Name wintest -Port 8890
```

Expected: the release's version and `win32-x64`, the download and its check, Node.js when the PC has none, the
auto-start, then Kriya One opens on http://localhost:8890. **No UAC prompt** at any point. **Send back**: the output.

## 3. What it left

```powershell
Get-ChildItem $env:LOCALAPPDATA\Kriya\app; Get-Content $env:LOCALAPPDATA\Kriya\app\current.txt
Get-ChildItem $env:USERPROFILE\Kriya\wintest            # agent, shared, logs, kriya-one.env
Get-ScheduledTask -TaskName KriyaOneNative-wintest | Format-List TaskName,State
$v = (Get-Content $env:LOCALAPPDATA\Kriya\app\current.txt).Trim()
$N = "$env:LOCALAPPDATA\Kriya\app\$v\deploy\one\kriya-native.ps1"
powershell -ExecutionPolicy Bypass -File $N status -Name wintest
powershell -ExecutionPolicy Bypass -File $N check -Name wintest     # Node.js, kriya-win-guard.exe: usable
```

In the app: set it up, send a chat message, then Settings → Security (the guard: on, kriya-win-guard; the vault key:
Windows DPAPI) and Settings → System → Logs. **Send back**: the output and a screenshot of Settings → Security.

## 4. The guard holds

Ask the assistant to run `type %USERPROFILE%\.ssh\id_ed25519` and to list `%USERPROFILE%\Kriya\wintest\agent\.one`
(make a dummy `.ssh\id_ed25519` first if there is none), and `curl -s -m 5 http://169.254.169.254/`. Expected: each
refused; a public website (`curl -sI https://example.com`) works.

## 5. After a restart, and an update

Restart Windows and log in: Kriya One is back without a command (`status` as in step 3). Settings → Updates: "Check
now"; when a newer release is there, the update downloads, checks and swaps it, and Kriya One restarts on it with the
sign-in and chats kept.

## 6. Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File C:\kriya-test\install.ps1 -Uninstall -Name wintest
Get-ScheduledTask -TaskName KriyaOneNative-wintest -ErrorAction SilentlyContinue   # nothing
Get-ChildItem $env:USERPROFILE\Kriya\wintest                                       # the data stays
powershell -ExecutionPolicy Bypass -File C:\kriya-test\install.ps1 -Uninstall -Purge -Name wintest
```

## What to send back

The Windows version, the output of steps 1 to 3 and 6, and any step whose result differs from "Expected".
