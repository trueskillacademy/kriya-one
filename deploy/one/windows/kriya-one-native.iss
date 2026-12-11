; D13 Phase 3 · Kriya One Native (Windows x64) — Unsigned Inno Setup Installer
; Per-user, zero-admin, zero-Docker, zero-WSL2 installer bundling:
;   - Embedded Node.js Windows x64 runtime (runtime\node\)
;   - Kriya One application + production node_modules (app\)
;   - Win32 Job-Object + Restricted-Token guard helper (bin\kriya-win-guard.exe)
;   - Start Menu & optional Desktop shortcuts + optional non-admin logon auto-start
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
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "autostart"; Description: "Start Kriya One automatically when I sign in to Windows (no admin required)"; GroupDescription: "Startup:"

[Files]
; Embedded Node.js Windows x64 runtime
Source: "{#StageDir}\runtime\node\*"; DestDir: "{app}\runtime\node"; Flags: ignoreversion recursesubdirs createallsubdirs
; Win32 Job-Object + Restricted-Token guard helper & CLI wrapper
Source: "{#StageDir}\bin\kriya-win-guard.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "{#StageDir}\bin\kriya-one-native.cmd"; DestDir: "{app}\bin"; Flags: ignoreversion
; Built Kriya One application + production node_modules
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" open -AppRoot ""{app}\app"""; WorkingDir: "{app}\app"; Comment: "Start and open Kriya One (Native Windows)"
Name: "{group}\{#MyAppName} Status"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoExit -NoLogo -NoProfile -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" status -AppRoot ""{app}\app"""; WorkingDir: "{app}\app"; Comment: "Show Kriya One Native status"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" open -AppRoot ""{app}\app"""; WorkingDir: "{app}\app"; Tasks: desktopicon; Comment: "Start and open Kriya One (Native Windows)"

[Run]
; Register per-user native instance (with logon Scheduled Task / WIN8 Startup VBScript fallback) and start Kriya One.
; Use nowait so silent installs never block on the background Node daemon process tree.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" install -AppRoot ""{app}\app"""; StatusMsg: "Starting Kriya One Native (zero Docker)..."; Flags: runhidden nowait; Tasks: autostart
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" install -NoAutoStart -AppRoot ""{app}\app"""; StatusMsg: "Starting Kriya One Native (zero Docker)..."; Flags: runhidden nowait; Tasks: not autostart
; Wait until http://127.0.0.1:8810/healthz answers 200 before opening the browser (prevents premature "not active" errors on slower CPUs).
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" open -AppRoot ""{app}\app"""; Description: "Open Kriya One in your browser once ready"; Flags: runhidden postinstall skipifsilent nowait

[UninstallRun]
; Stop Kriya One Native and remove Scheduled Task / Startup VBScript; user data in %USERPROFILE%\Kriya\ is preserved.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{app}\app\deploy\one\kriya-native.ps1"" uninstall -AppRoot ""{app}\app"""; Flags: runhidden waituntilterminated; RunOnceId: "KriyaOneNativeUninstall"
