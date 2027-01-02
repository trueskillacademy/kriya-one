; D13 Phase 3 · Kriya One Native (Windows x64) — Unsigned Inno Setup Installer
; Per-user, zero-admin, zero-Docker, zero-WSL2 installer bundling:
;   - Embedded Node.js Windows x64 runtime (runtime\node\)
;   - Kriya One application + production node_modules (app\)
;   - Win32 Job-Object + Restricted-Token guard helper (bin\kriya-win-guard.exe)
;   - Kriya One desktop shell (shell\KriyaOne.exe: pinned Electron + desktop\ in shell\resources\app): its own window,
;     taskbar and system tray icon, single instance, sign-in links in the default browser. No Chrome/Edge needed.
;   - Start Menu & optional Desktop shortcuts to shell\KriyaOne.exe + optional non-admin logon auto-start
;
; Build with Inno Setup 6 (pre-installed on GitHub windows-latest):
;   ISCC.exe /DMyAppVersion=0.4.18 /DStageDir=dist\windows-native\stage /DOutputDir=dist\windows-native deploy\one\windows\kriya-one-native.iss
;
; NOTE: Explicitly unsigned (no SignTool directive) per founder approval.

#ifndef MyAppVersion
  #define MyAppVersion "0.4.18"
#endif
#ifndef StageDir
  #define StageDir "..\..\..\dist\windows-native\stage"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\..\dist\windows-native"
#endif

#define MyAppName "Kriya One"
#define MyAppPublisher "TrueSkill Academy"
#define MyAppURL "https://getkriya.in"

[Setup]
AppId={{8F6C4B9A-6D3E-4E21-9A2B-13D13A0E0001}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion} (Native Windows x64)
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
; Per-user install under %LOCALAPPDATA%\Kriya\One — zero administrator UAC prompt required!
DefaultDirName={localappdata}\Kriya\One
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=KriyaOne-Setup-{#MyAppVersion}-x64-unsigned
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName} (Native Windows)
UninstallDisplayIcon={app}\shell\KriyaOne.exe
SetupIconFile={#StageDir}\shell\resources\app\icons\kriya.ico
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "autostart"; Description: "Start Kriya One automatically when I sign in to Windows (no admin required)"; GroupDescription: "Startup:"

[Files]
; First, so that it is taken out of Setup at once: PrepareToInstall runs it before any file is replaced.
Source: "{#StageDir}\app\deploy\one\install-app.ps1"; Flags: dontcopy
; Embedded Node.js Windows x64 runtime
Source: "{#StageDir}\runtime\node\*"; DestDir: "{app}\runtime\node"; Flags: ignoreversion recursesubdirs createallsubdirs
; Win32 Job-Object + Restricted-Token guard helper & CLI wrapper
Source: "{#StageDir}\bin\kriya-win-guard.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "{#StageDir}\bin\kriya-one-native.cmd"; DestDir: "{app}\bin"; Flags: ignoreversion
; Built Kriya One application + production node_modules
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
; Kriya One desktop shell: KriyaOne.exe (Electron) + resources\app (desktop\)
Source: "{#StageDir}\shell\*"; DestDir: "{app}\shell"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; KriyaOne.exe starts Kriya itself when it is not running (splash while it comes up); opening it again focuses its window.
Name: "{group}\{#MyAppName}"; Filename: "{app}\shell\KriyaOne.exe"; WorkingDir: "{app}\shell"; IconFilename: "{app}\shell\resources\app\icons\kriya.ico"; AppUserModelID: "in.getkriya.one"; Comment: "Open Kriya One"
Name: "{group}\{#MyAppName} Status"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoExit -NoLogo -NoProfile -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" status -AppRoot ""{app}\app"""; WorkingDir: "{app}\app"; Comment: "Show Kriya One Native status"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\shell\KriyaOne.exe"; WorkingDir: "{app}\shell"; IconFilename: "{app}\shell\resources\app\icons\kriya.ico"; AppUserModelID: "in.getkriya.one"; Tasks: desktopicon; Comment: "Open Kriya One"

[Run]
; NAT-WIN2: write the instance (kriya-one.env) and register auto-start (logon Scheduled Task / WIN8 Startup VBScript)
; while Setup waits: it takes seconds, is logged to %USERPROFILE%\Kriya\assistant\logs\kriya-native.log, and cannot be cut
; off half way once Setup has exited (a silent install's runner may end every process it started when Setup ends).
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" install -NoStart -AppRoot ""{app}\app"""; WorkingDir: "{%USERPROFILE}"; StatusMsg: "Setting up Kriya One..."; Flags: runhidden waituntilterminated; Tasks: autostart
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" install -NoAutoStart -NoStart -AppRoot ""{app}\app"""; WorkingDir: "{%USERPROFILE}"; StatusMsg: "Setting up Kriya One..."; Flags: runhidden waituntilterminated; Tasks: not autostart
; Then start Kriya in the background (nowait: Setup never blocks on the Node daemon). If this start is cut off, the
; Kriya One app starts Kriya itself when it opens (and waits for it however slow the PC), as does the logon task.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" start -NoWait -AppRoot ""{app}\app"""; WorkingDir: "{%USERPROFILE}"; StatusMsg: "Starting Kriya One..."; Flags: runhidden nowait
; Open the Kriya One app: it shows its splash until http://127.0.0.1:<port>/healthz answers 200, then Kriya's window.
Filename: "{app}\shell\KriyaOne.exe"; WorkingDir: "{app}\shell"; Description: "Open Kriya One"; Flags: postinstall skipifsilent nowait
; NAT-UPG3: a silent Setup run over an open Kriya One (closed in PrepareToInstall) opens the new one again.
Filename: "{app}\shell\KriyaOne.exe"; WorkingDir: "{app}\shell"; Flags: nowait; Check: ReopenShell

[UninstallDelete]
Type: files; Name: "{app}\unfinished"

[UninstallRun]
; Close the Kriya One app (it lives in the system tray) so its files can be removed.
Filename: "{sys}\taskkill.exe"; Parameters: "/F /T /IM KriyaOne.exe /FI ""USERNAME eq {username}"""; Flags: runhidden waituntilterminated; RunOnceId: "KriyaOneDesktopClose"
; Stop Kriya One Native and remove Scheduled Task / Startup VBScript; user data in %USERPROFILE%\Kriya\ is preserved.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" uninstall -AppRoot ""{app}\app"""; Flags: runhidden waituntilterminated; RunOnceId: "KriyaOneNativeUninstall"

[Code]
// NAT-WIN2: an upgrade stops the running Kriya (supervisor + Node, started from the old {app}\app) before Setup
// replaces its files; the [Run] start above then brings up the new version. A fresh install has nothing to stop.
// NAT-UPG3: the Kriya One window (KriyaOne.exe, it hides to the tray on close) is closed first, so its files can be
// replaced and no old window keeps running; it was open, so a silent Setup opens the new one at the end (ReopenShell).
var
  ShellWasOpen: Boolean;

function ReopenShell(): Boolean;
begin
  Result := ShellWasOpen and WizardSilent();
end;

// One step of install-app.ps1 (the copy in this Setup). Its exit code; -1 when it could not run: Setup then goes on.
function InstallerStep(const Args: String): Integer;
var
  Code: Integer;
begin
  Result := -1;
  ExtractTemporaryFile('install-app.ps1');
  if Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\install-app.ps1') + '" ' + Args + ' -App "' + ExpandConstant('{app}') + '"',
    ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code) then
    Result := Code;
  Log('install-app.ps1 ' + Args + ': ' + IntToStr(Result));
end;

// {app}\unfinished is there while the files are replaced: a Setup that is cut off or rolled back leaves half of each
// version, and install-app.ps1 then repairs it instead of calling it installed.
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then begin
    ForceDirectories(ExpandConstant('{app}'));
    SaveStringToFile(ExpandConstant('{app}\unfinished'), '', False);
  end else if CurStep = ssPostInstall then
    DeleteFile(ExpandConstant('{app}\unfinished'));
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Ps1: String;
  ResultCode: Integer;
begin
  Result := '';
  // An installer up to 0.5.15 whose window is still open waits for Kriya to end. Stopped below, Kriya would be opened
  // again by it in the middle of this Setup, and its safety copy removed: that installer is ended first. (Not for Kriya
  // One Lab, which has its own folder.)
  if '{#MyAppName}' = 'Kriya One' then begin
    ResultCode := InstallerStep('-SetupStep windows -SetupExe "' + ExpandConstant('{srcexe}') + '"');
    if ResultCode = 42 then begin
      Result := 'Another installer of Kriya One is still open in a PowerShell window. Let it finish, or close that window, then run this again. Nothing was changed.';
      Exit;
    end;
  end;
  // (taskkill answers 0 even when nothing matched its filter: tasklist | find says whether the window is open.)
  ShellWasOpen := Exec(ExpandConstant('{cmd}'), '/C tasklist /NH /FI "IMAGENAME eq KriyaOne.exe" /FI "USERNAME eq ' + GetUserNameString() + '" | find /I "KriyaOne.exe"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
  if ShellWasOpen then
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM KriyaOne.exe /FI "USERNAME eq ' + GetUserNameString() + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Ps1 := ExpandConstant('{app}\app\deploy\one\kriya-native.ps1');
  if FileExists(Ps1) then
    Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + Ps1 + '" stop -AppRoot "' + ExpandConstant('{app}\app') + '"',
      ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
  // The stop of a Kriya up to 0.5.15 leaves the web browser's helper running on {app}'s node.exe, and Setup then fails
  // on a file in use: it is ended here. (The folder is where PowerShell starts, not part of its text: a path may hold a '.
  // Windows may write one folder in two ways, RUNNER~1 and its long name: ShortPath is the same for both.)
  if FileExists(Ps1) then
    Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "$f = New-Object -ComObject Scripting.FileSystemObject; $n = Join-Path $PWD.Path ''node.exe''; Get-CimInstance Win32_Process -Filter ''Name=''''node.exe'''''' | Where-Object { $_.CommandLine -match ''web-browser[\\/]lib[\\/](browserd|guard)\.mjs'' -and $_.ExecutablePath -and ($_.ExecutablePath -eq $n -or $f.GetFile($_.ExecutablePath).ShortPath -eq $f.GetFile($n).ShortPath) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Start-Sleep 2"',
      ExpandConstant('{app}\runtime\node'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
  // And whatever else still runs from {app} (a server whose pid file is gone, with a supervisor that starts it again).
  if FileExists(Ps1) then
    InstallerStep('-SetupStep leftovers');
end;
