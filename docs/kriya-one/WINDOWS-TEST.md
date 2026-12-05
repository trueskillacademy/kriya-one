# Windows installer routes: a test on a real Windows PC

`test/oneinstall-cmd.test.ts` checks `deploy/one/install.cmd` statically on Linux. It can't run cmd.exe, WSL, UAC or
Docker Desktop, so these steps cover that on a Windows 10 (22H2) or 11 PC, for example a friend's. Allow about an hour.
Most of it is waiting for downloads and one restart.

Each step says what to **send back**. A screenshot of the whole console window works (Win+Shift+S), or copy the
text: right-click the title bar, Edit, Select All, then Enter.

## Before you start

- Use a normal (non-administrator) Windows user if the PC has one. That proves the WSL route needs no Windows admin.
  For route 3 (b) you'll need an administrator's password at the UAC prompt.
- Get the branch's files onto the PC into one folder, e.g. `C:\kriya-test\`: `deploy/one/install.cmd`, plus
  `install.sh`, `install.ps1` and a `SHA256SUMS` for them. To make `SHA256SUMS` on the machine you copy from:
  `cd deploy/one && sha256sum install.sh install.ps1 > SHA256SUMS`.
- Serve that folder as the download base, so install.cmd checks the branch's files and not the published ones:
  - with Python on the PC: `cd C:\kriya-test && python -m http.server 8000`, then in the test console
    `set KRIYA_ONE_DOWNLOAD=http://127.0.0.1:8000`;
  - or put the files on any web server you control and set `KRIYA_ONE_DOWNLOAD` to its address.
- Open **Command Prompt** (cmd.exe, not PowerShell): Start, type `cmd`, Enter. Run everything below in it.
- Record the machine. **Send back** the output of:

```bat
ver
wsl.exe --status
wsl.exe --version
where docker.exe powershell.exe curl.exe certutil.exe cscript.exe
echo %LOCALAPPDATA%
```

## Route 3: no WSL yet (run this one first, on a PC without WSL)

Check that no Linux distro is there: `wsl.exe -l -q` should print nothing or an error. If WSL is already on, skip to
route 2, and note that in what you send back.

### 3 (a): run it yourself / give it to IT

```bat
cd C:\kriya-test
set KRIYA_ONE_DOWNLOAD=http://127.0.0.1:8000
install.cmd --name wintest
```

Expected:
- It says `Kriya One needs WSL (Windows Subsystem for Linux): free, from Microsoft...`.
- It prints the path `%LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd` and the whole file between `(begin)` and `(end)`.
- It asks `a or b [a]:`. Press Enter (a).
- It ends with `Next: run ... as administrator ..., then run this installer again (no admin)`, exit code 3. Check with
  `echo %errorlevel%`.
- **No UAC prompt** appears.

**Send back**: the whole console output, and `type %LOCALAPPDATA%\Kriya\install-state.txt`.

Then act as IT:
1. In Explorer, open `%LOCALAPPDATA%\Kriya`, right-click `kriya-admin-steps.cmd`, Run as administrator.
2. It enables Virtual Machine Platform and Windows Subsystem for Linux, runs `wsl --update`, and says `Done. Restart
   Windows...`.
3. **Run it a second time** as administrator. It must say what it skips, or `WSL is ready already: nothing to do.`,
   and change nothing.

**Send back**: both runs' windows (screenshots; they close at the end, so add `pause` at the end of a copy if needed)
and `type %LOCALAPPDATA%\Kriya\kriya-admin-steps.result`.

Restart Windows, then run the same `install.cmd --name wintest` again, **without admin**:
- It now finds WSL working without a distro. It says `WSL is ready, with no Linux distro yet...` and runs
  `wsl.exe --install -d Ubuntu`.
- Ubuntu asks for a new Linux user name and password. Choose any and **don't send them**.
- Type `exit` when you get the Linux prompt.
- It then continues with route 2 (below).

**Send back**: the output, and whether `wsl --install -d Ubuntu` asked for administrator rights (it shouldn't).

### 3 (b): continue here (on a second PC without WSL, or after `wsl --unregister Ubuntu` and turning the two features off)

```bat
install.cmd --name wintest2
```

Answer `b`. Expected:
- The same file is shown **before** the UAC prompt.
- Windows' standard UAC prompt then appears, for `cmd.exe` / `kriya-admin-steps.cmd`. Enter the administrator
  password, or click Yes.
- An administrator window runs the steps.
- Back in the first window, it either says `WSL is turned on. Windows needs a restart...` (exit 3), or continues.

Also try once with **No** at the UAC prompt: it must fall back to (a), with the path and how to run it, and exit 3.

**Send back**: a screenshot of the UAC prompt (it shows the program it elevates), and the console output for Yes and
for No.

Non-interactive: `install.cmd --name wintest3 --yes` must pick (a) without asking, show the steps and exit 3.
`install.cmd --name wintest3 --yes --with-admin` must go to the UAC prompt (after showing the steps).

## Route 2: WSL with a Linux distro, no Docker Desktop

Docker Desktop must not be running: `docker info` fails, or docker isn't installed.

```bat
install.cmd --name wintest --memory 4g
```

Expected:
- It says `Kriya One: Using Docker inside your WSL Ubuntu: free, no Windows admin needed.`.
- It downloads `install.sh`, and checks it against `SHA256SUMS`.
- It runs install.sh in Ubuntu. That installer lists what Ubuntu needs, and if something needs root inside Ubuntu,
  it shows the commands and offers to write a script or run them. Ubuntu's password is your Linux one, never a
  Windows admin.
- The setup page opens at `http://localhost:8810` in Windows' browser (WSL forwards localhost).

**Send back**: the whole output. Also the output of:
- `wsl.exe -d Ubuntu -e sh -c "ls ~/Kriya; cat ~/Kriya/setup-as-admin.sh 2>/dev/null | head -40"`
- a screenshot of the setup page.

Tamper test: edit `C:\kriya-test\install.sh` (add a blank line at the end) without changing `SHA256SUMS`, then run
`install.cmd --name wintest`. It must stop with `doesn't match its checksum in SHA256SUMS: not used` and run nothing.
Undo the edit afterwards.

## Route 1: Docker Desktop running

Only if the PC has Docker Desktop. Start it and wait until it says it's running.

```bat
install.cmd --name windd --no-open
```

Expected: `Kriya One: Docker Desktop found, using it (install.ps1 with Windows PowerShell).`, then install.ps1's
usual install. If you can, also try it without PowerShell on PATH:
`set PATH=%PATH:C:\Windows\System32\WindowsPowerShell\v1.0\;=%`. It must say `Docker Desktop found, using it through
your WSL <distro> ...` and run install.sh there.

**Send back**: the output, and `docker ps --format "{{.Names}} {{.Status}}"`.

## install.ps1 in PowerShell (0.4.12): the same admin steps (on a PC without WSL)

The pwsh tests run install.ps1 on Linux against a fake `wsl.exe` and a stand-in for the UAC prompt
(`KRIYA_ONE_TEST_ELEVATE`); this is the real-Windows part they can't do. In Windows PowerShell 5.1 (not as
administrator), with the files served as above (`$env:KRIYA_ONE_DOWNLOAD = 'http://127.0.0.1:8000'`):

1. `powershell -ExecutionPolicy Bypass -File install.ps1 -Check`. Expected: only "What Kriya One needs on this machine,
   and what is here:" with Container engine (missing: … inside WSL Ubuntu), WSL (off: turning it on is the one admin
   step), Docker Desktop (not needed) and Admin steps (1: turn on WSL …); exit 0; `%LOCALAPPDATA%\Kriya` not created.
   `--check` (install.sh's spelling) gives the same.
2. `… install.ps1 -Yes -NoOpen`. Expected: the list, then `%LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd` shown between
   "(begin)" and "(end)" (the same lines as install.cmd writes, CRLF: open it in Notepad), "Next: run … as administrator
   …", exit code 3 (`$LASTEXITCODE`). No UAC prompt.
3. `… install.ps1 -NoOpen` (a terminal): the a/b question. Answer `b`: one UAC prompt naming `cmd.exe` running that
   file. **No**: "kriya-one: not elevated (the prompt was declined?)", then the (a) text, exit 3. **Yes**: the file
   runs in its own window; then "Kriya One: WSL is turned on. Windows needs a restart: …" (exit 3), and
   `install-state.txt` has `reboot-pending=1`.
4. Before restarting, run it again: "the administrator steps ran and asked for a restart, and WSL doesn't answer yet".
   Restart, run it again (no admin): Ubuntu for your user, Docker Engine inside it, Kriya One running.
5. Under `irm … | iex` (`$env:KRIYA_ONE_WITH_ADMIN = '1'` for b): the same, and the PowerShell window stays open
   (no `exit` there).

## Clean up

```bat
rem The Kriya One instances (Docker Desktop route):
powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\Kriya\install.ps1" -Uninstall -Name windd
rem The WSL route (inside Ubuntu):
wsl.exe -d Ubuntu -e sh -lc "kriya-one uninstall --name wintest --purge --yes"
rem The installer's own files:
rmdir /s /q "%LOCALAPPDATA%\Kriya"
```

If the PC didn't have WSL before and its owner doesn't want it:
- `wsl --unregister Ubuntu` (deletes that Linux and everything in it).
- Then, as administrator, `dism /online /disable-feature /featurename:Microsoft-Windows-Subsystem-Linux` and
  `dism /online /disable-feature /featurename:VirtualMachinePlatform`, and restart.

Stop the `python -m http.server` window.

## What to send back, in short

1. The machine details (top).
2. Route 3 (a): the console output, the admin script's two runs, the rerun after the restart.
3. Route 3 (b): the UAC prompt screenshot, the Yes and No outputs, the `--yes` and `--yes --with-admin` outputs.
4. Route 2: the output, `~/Kriya` inside Ubuntu, the setup page, the tamper refusal.
5. Route 1: the output, with and without PowerShell.
6. install.ps1: the outputs of steps 1 to 5, the UAC prompt screenshot.
7. Anything that asked for a Windows administrator outside the UAC prompt of 3 (b) or IT's run in 3 (a). That would be
   a bug.
