# Kriya One app installer for Windows (NAT-INST1): installs the desktop app, fresh or over a running one, in one line
# (no admin rights: it installs for you only, in %LOCALAPPDATA%\Kriya\One; from 0.5.1 the app's Update button runs it):
#   irm https://getkriya.in/install-app.ps1 | iex
#   (.ps1 blocked at work? irm https://getkriya.in/kriya-win-app.txt | iex)
#   curl.exe -fsSL https://getkriya.in/install-app.ps1 -o "$env:TEMP\kriya-install-app.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\kriya-install-app.ps1"
# It downloads the release's Setup over HTTPS from the pinned release hosts only (no redirect to any other host),
# checks its SHA-256 against the release's SHA256SUMS, drops its Mark-of-the-Web (Unblock-File: no SmartScreen
# prompt for the file it checked), waits for a reply in progress, keeps a copy of the installed app, runs Setup silently
# (/VERYSILENT /SUPPRESSMSGBOXES /NORESTART: it stops Kriya's server and starts the new one), opens the new app, and
# puts the old copy back if the new one does not come up healthy. Your %USERPROFILE%\Kriya data and sign-ins
# (Windows Credential Manager) are never touched. Safe to run again: the same version installed is left as it is.
# Options: -Version X.Y.Z  -Force  -NoOpen  -Name NAME  -Data DIR  -FromApp (run by Kriya's Update button: it waits for
# a reply however long it takes)  -Progress FILE (JSON lines for the app)  -Rollback (back to the version before the
# last update: its app, kept as {app}.previous, AND the light backup of your data taken just before that update).
# NAT-UPDBACKUP1: before every update of an installed instance, a light backup of its important pieces (memory, skills,
# settings, automations, approvals, chat and session state, tool configs; not canvas history, workspaces or caches) goes
# to %USERPROFILE%\Kriya\<name>\update-backups (the last 3 kept; app\server\updatebackup.mjs). Env: KRIYA_CHANNEL (the
# folder with latest.json and SHA256SUMS), KRIYA_RELEASE_BASE, KRIYA_VERSION (with irm | iex), KRIYA_UPDATE_BACKUP=0.
# -SetupStep, -App, -SetupExe: only for Setup, which carries this script (windows\kriya-one-native.iss, PrepareToInstall).
[CmdletBinding()]
param([string]$Version = $env:KRIYA_VERSION, [string]$Name = 'assistant', [string]$Data = '', [string]$Progress = '', [switch]$Force, [switch]$NoOpen, [switch]$FromApp, [switch]$Rollback, [ValidateSet('', 'windows', 'leftovers')][string]$SetupStep = '', [string]$App = '', [string]$SetupExe = '')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$Channel = if ($env:KRIYA_CHANNEL) { $env:KRIYA_CHANNEL.TrimEnd('/') } else { 'https://github.com/trueskillacademy/kriya-one/releases/latest/download' }
$ReleaseBase = if ($env:KRIYA_RELEASE_BASE) { $env:KRIYA_RELEASE_BASE.TrimEnd('/') } else { 'https://github.com/trueskillacademy/kriya-one/releases/download' }
# HTTPS only, from these hosts only (GitHub Releases serve their files from its two download hosts), plus the channel's
# own host when KRIYA_CHANNEL names another. Plain http only to this computer (a local test channel).
$Pinned = @('github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'getkriya.in', 'kriya-ai.web.app')
$OnWindows = ($env:KRIYA_NATIVE_OS -eq 'Windows') -or ((-not $env:KRIYA_NATIVE_OS) -and (($PSVersionTable.PSVersion.Major -lt 6) -or $IsWindows))
$RealWindows = ($PSVersionTable.PSVersion.Major -lt 6) -or $IsWindows
function Esc([string]$t) { ($t -replace '\\', '\\' -replace '"', '\"') -replace "[`r`n]", ' ' }
function Step([string]$phase, [string]$text, [long]$done = 0, [long]$total = 0) {
  if ($Progress) { Add-Content -LiteralPath $Progress -Value ('{{"phase":"{0}","text":"{1}","done":{2},"total":{3},"at":{4}}}' -f $phase, (Esc $text), $done, $total, [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) -Encoding UTF8 }
  if ($phase -ne 'download') { Write-Host $text -ForegroundColor Cyan }
}
function Die([string]$t) { Step 'failed' $t; throw [System.Exception]::new("kriya-one install-app: $t") }
# SHA-256 of a file. (Not Get-FileHash: Windows PowerShell 5.1 started from PowerShell 7 may not find it.) No sum: an error, which ends this script.
function Get-Sum([string]$f) {
  $in = [IO.File]::Open((Resolve-Path -LiteralPath $f).ProviderPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
  try { $sha = [Security.Cryptography.SHA256]::Create(); ([BitConverter]::ToString($sha.ComputeHash($in)) -replace '-', '').ToLowerInvariant() } finally { $in.Dispose() }
}
if (-not $OnWindows) { Die 'this installs the Windows app; on macOS run: curl -fsSL https://getkriya.in/install-app.sh | bash (or kriya-mac.txt if .sh is blocked)' }
if ($Name -notmatch '^[a-z0-9][a-z0-9-]{0,30}$') { Die '-Name: a-z, 0-9 and -, up to 31 characters' }
if ($Version -and $Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { Die '-Version: X.Y.Z' }
$Curl = if (Get-Command curl.exe -ErrorAction SilentlyContinue) { 'curl.exe' } else { 'curl' }
$Local = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData/Local' }
$KDir = if ($Data) { $Data } elseif ($env:KRIYA_DIR) { $env:KRIYA_DIR } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) 'Kriya' }
$Inst = Join-Path $KDir $Name
$Cache = if ($env:KRIYA_UPDATE_CACHE) { $env:KRIYA_UPDATE_CACHE } else { Join-Path $Local 'Kriya/updates' }
$Poll = if ($env:KRIYA_POLL_S) { [double]$env:KRIYA_POLL_S } else { 2 }
$HealthTimeout = if ($env:KRIYA_HEALTH_TIMEOUT_S) { [int]$env:KRIYA_HEALTH_TIMEOUT_S } else { 180 }
# Where Setup installed Kriya One ({app}): its uninstall entry, else the default.
$AppDir = if ($App) { $App } else { $env:KRIYA_APP_DIR }
if (-not $AppDir -and $RealWindows) {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{8F6C4B9A-6D3E-4E21-9A2B-13D13A0E0001}_is1'
  $reg = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
  if ($reg -and $reg.PSObject.Properties['InstallLocation']) { $AppDir = $reg.InstallLocation }
}
if (-not $AppDir) { $AppDir = Join-Path $Local 'Kriya/One' }
$AppDir = $AppDir.TrimEnd('\', '/')

# ---------------------------------------------------------------- pinned HTTPS downloads (curl.exe: in Windows 10 1803+)
$MirrorHost = 'kriya-ai.web.app'
$script:UsedMirror = $false
function HostOf([string]$u) { try { ([Uri]$u).Host.ToLowerInvariant() } catch { '' } }
function MirrorUrl([string]$u) {
  if ($u -match '^https://getkriya\.in(/.*)?$') { return "https://$MirrorHost$($Matches[1])" }
  return ''
}
function Test-HtmlBlock([string]$file, [string]$ct) {
  if ($ct -match '(?i)^text/html') { return $true }
  if (-not (Test-Path -LiteralPath $file)) { return $false }
  try {
    $fs = [IO.File]::OpenRead($file)
    try { $b = New-Object byte[] 512; $n = $fs.Read($b, 0, 512) } finally { $fs.Dispose() }
    return ([Text.Encoding]::UTF8.GetString($b, 0, $n) -match '(?i)^\s*(<!doctype\s+html|<html(\s|>|$))')
  } catch { return $false }
}
function UrlOk([string]$u) {
  $h = HostOf $u
  if (-not $h) { return $false }
  if ($u -like 'https://*') { return ($Pinned + (HostOf $Channel) + (HostOf $ReleaseBase)) -contains $h }
  if ($u -like 'http://*') { return @('127.0.0.1', 'localhost') -contains $h }
  return $false
}
# Follow redirects one at a time, each checked against the pinned hosts: @(final URL, total bytes).
function Resolve-UrlOnce([string]$u) {
  $hdr = Join-Path $Tmp 'headers'
  $probe = Join-Path $Tmp 'probe'
  for ($n = 0; $n -le 5; $n++) {
    if (-not (UrlOk $u)) { throw "refused ${u}: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere" }
    $r = & $Curl -sS --connect-timeout 20 -o $probe -D $hdr --max-redirs 0 -r 0-0 -w '%{http_code} %{redirect_url}' $u
    if ($LASTEXITCODE -ne 0) { throw "couldn't reach $u" }
    $code, $loc = "$r" -split ' ', 2
    if (@('301', '302', '303', '307', '308') -contains $code) { $u = $loc; continue }
    if (@('200', '206') -notcontains $code) { throw "HTTP $code from $u" }
    $total = 0; $ct = ''
    foreach ($l in (Get-Content -LiteralPath $hdr)) {
      if ($l -match '^content-range:\s*bytes \d+-\d+/(\d+)') { $total = [long]$Matches[1] }
      if ($l -match '^content-type:\s*(.+)$') { $ct = $Matches[1].Trim() }
    }
    if (Test-HtmlBlock $probe $ct) { throw "refused ${u}: got an HTML page instead of a Kriya file (blocked by a firewall?)" }
    return @($u, $total)
  }
  throw "too many redirects from $u"
}
function Resolve-Url([string]$u) {
  $m = MirrorUrl $u
  $target = if ($script:UsedMirror -and $m) { $m } else { $u }
  try { return Resolve-UrlOnce $target } catch {
    $err = $_.Exception.Message
    if ($m -and -not $script:UsedMirror) {
      $script:UsedMirror = $true
      Write-Host "getkriya.in could not be reached; trying $MirrorHost instead." -ForegroundColor Yellow
      try { return Resolve-UrlOnce $m } catch { $err = $_.Exception.Message }
    }
    Die $err
  }
}
function Fetch([string]$u, [string]$out) {
  $final = (Resolve-Url $u)[0]
  $hdr = Join-Path $Tmp 'headers'
  & $Curl -fsS --max-redirs 0 -D $hdr -o $out $final
  if ($LASTEXITCODE -ne 0) { Die "download failed: $u" }
  $ct = ''
  foreach ($l in (Get-Content -LiteralPath $hdr -ErrorAction SilentlyContinue)) { if ($l -match '^content-type:\s*(.+)$') { $ct = $Matches[1].Trim() } }
  if (Test-HtmlBlock $out $ct) { Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue; Die "refused ${final}: got an HTML page instead of a Kriya file (blocked by a firewall?)" }
}
# The signature check: none yet (no release signing key). Integrity rests on HTTPS from the pinned hosts and the
# release's SHA256SUMS. When a key exists: verify an ed25519 signature of SHA256SUMS here, or the Setup's Authenticode
# signature (Get-AuthenticodeSignature: Status Valid and the expected signer), and fail closed.
function Test-ReleaseSignature([string]$file, [string]$sums) { }

# ---------------------------------------------------------------- what runs now: Kriya's server and its window
$EnvFile = Join-Path $Inst 'kriya-one.env'
# The port of this Kriya: 8810, or what Setup chose when another program had that one.
function Read-Port {
  if (Test-Path -LiteralPath $EnvFile) { foreach ($l in (Get-Content -LiteralPath $EnvFile)) { if ($l -match '^KRIYA_ONE_PORT=["'']?(\d+)') { return [int]$Matches[1] } } }
  return 8810
}
$Port = Read-Port
# 0.5.0: Kriya One 0.4 (the image-based install) owns this instance (its kriya-one.env and port): never install over it.
if ((Test-Path -LiteralPath $EnvFile) -and (Select-String -LiteralPath $EnvFile -Pattern '^KRIYA_ONE_IMAGE=' -Quiet) -and -not (Select-String -LiteralPath $EnvFile -Pattern '^KRIYA_RUNTIME=native' -Quiet)) {
  Die "$Inst belongs to Kriya One 0.4 (the image-based install, port $Port); this app won't change or reuse it. To move over: remove it (kriya-one uninstall; its files stay), move $Inst aside (e.g. to $Inst-0.4; your memory files stay in its data/master/memory), run this again, then sign in again. Nothing was changed."
}
function Prop($o, [string]$n) { if ($o -and $o.PSObject.Properties[$n]) { "$($o.$n)" } else { '' } }
function Healthz { try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 3 -Uri "http://127.0.0.1:$Port/healthz" } catch { $null } }
function BuildOf([string]$dir) { $f = Join-Path $dir 'app/BUILD_ID'; if (Test-Path -LiteralPath $f) { ("$(Get-Content -LiteralPath $f -Raw)").Trim() } else { '' } }
$ShellExe = Join-Path $AppDir 'shell/KriyaOne.exe'
function Get-ShellPids {
  if ($RealWindows) { @(Get-Process -Name KriyaOne -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith((Join-Path $AppDir 'shell'), [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.Id }) }
  else { @(& pgrep -f ([Regex]::Escape($ShellExe)) 2>$null | ForEach-Object { [int]$_ }) }
}
function Stop-Shell { foreach ($p in (Get-ShellPids)) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 500 }
function Start-Shell { if (Test-Path -LiteralPath $ShellExe) { Start-Process -FilePath $ShellExe -WorkingDirectory (Split-Path $ShellExe) | Out-Null } }
function Native([string]$action) {
  $ps1 = Join-Path $AppDir 'app/deploy/one/kriya-native.ps1'
  if (-not (Test-Path -LiteralPath $ps1)) { return }
  # A child PowerShell with -ExecutionPolicy Bypass, as Setup and the app run it (the machine's policy may forbid scripts).
  $ps = if ($RealWindows) { Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' } else { (Get-Process -Id $PID).Path }
  $a = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $ps1, $action, '-AppRoot', (Join-Path $AppDir 'app'), '-Name', $Name)
  if ($Data) { $a += @('-Data', $Data) }
  if ($action -eq 'start') { $a += '-NoWait' }
  & $ps @a *>> (Join-Path $Cache 'install-app.log')
}
# Setup starts Kriya, which stays: Start-Process's own waiting covers the whole process tree and so never ended. Only
# Setup's own process is waited for here. Its exit code, or why it could not start.
function Invoke-Setup([string]$exe, [string[]]$argv, [int]$every = 10) {
  try {
    $p = Start-Process -FilePath $exe -ArgumentList $argv -PassThru
    $null = $p.Handle # (Windows PowerShell 5.1 gives an exit code only when the handle was taken while it ran)
    $t0 = [DateTime]::UtcNow; $next = $every
    while (-not $p.WaitForExit(250)) {
      $s = [int]([DateTime]::UtcNow - $t0).TotalSeconds
      if ($s -ge $next) { Step 'install' "Still installing ($s s). This takes a minute or two."; $next = $s + $every }
    }
    $p.ExitCode
  } catch { "could not start: $($_.Exception.Message)" }
}
function Journal([string]$status, [string]$reason = '') {
  if (-not (Test-Path -LiteralPath $Inst)) { return }
  $d = Join-Path $Inst 'update'
  $null = New-Item -ItemType Directory -Force -Path $d
  Set-Content -LiteralPath (Join-Path $d 'last.json') -Encoding UTF8 -Value ('{{"status":"{0}","from":"{1}","to":"{2}","build":"{3}","reason":"{4}","at":"{5}"}}' -f $status, $OldVer, $V, $NewBuild, (Esc $reason), [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'))
}
function Wait-Build([string]$build) {
  $t0 = [DateTime]::UtcNow
  while (([DateTime]::UtcNow - $t0).TotalSeconds -lt $HealthTimeout) { $h = Healthz; if ((Prop $h 'build') -eq $build) { return $true }; Start-Sleep -Milliseconds ([int]($Poll * 1000)) }
  return $false
}
# A reply in progress is never cut short: idle twice in a row. From PowerShell, at most 10 minutes (then it goes ahead
# and says so); from the app's Update button, as long as it takes.
function Wait-Turn {
  $t0 = [DateTime]::UtcNow; $idle = 0
  while ($true) {
    $h = Healthz
    if (-not $h) { return }
    if ((Prop $h 'master') -eq 'working') {
      $idle = 0; $s = [int]([DateTime]::UtcNow - $t0).TotalSeconds
      $cap = if ($env:KRIYA_TURN_WAIT_S) { [int]$env:KRIYA_TURN_WAIT_S } else { 600 }
      if (-not $FromApp -and $s -ge $cap) { Step 'turn' "The assistant is still replying after $([int]($s / 60)) min: updating now"; return }
      Step 'turn' ('Waiting for the assistant to finish its reply {2} {0}:{1:d2}' -f [int][Math]::Floor($s / 60), ($s % 60), [char]0x00B7) # (ASCII only: Windows PowerShell 5.1 reads this file as ANSI)
    } else { $idle++; if ($idle -ge 2) { return } }
    Start-Sleep -Milliseconds ([int]($Poll * 1000))
  }
}

# Up to 0.5.15 this script waited with Start-Process -Wait, which waits for Kriya itself: its window stays open for as long
# as Kriya runs, and when the next Setup stops Kriya it wakes, opens Kriya again in the middle of the update and removes
# the copy kept for a roll back. Such a PowerShell is known by its folder (.run-<its pid>, with the Setup it ran), and it
# is ended before Kriya is stopped. Kriya goes on without it. Gives back why this run has to stop, or ''.
function Close-OldInstallers([string]$mine = '') {
  foreach ($d in @(Get-ChildItem -LiteralPath $Cache -Directory -Force -Filter '.run-*' -ErrorAction SilentlyContinue)) {
    if ($d.Name -notmatch '^\.run-(\d+)$' -or $d.Name -eq $mine) { continue }
    $id = [int]$Matches[1]
    if ($id -eq $PID) { continue }
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $p -or @('powershell', 'pwsh', 'powershell_ise') -notcontains $p.ProcessName) { continue }
    # A folder left behind, and another PowerShell that got the number since. (An administrator's process tells no start.)
    $since = $null; try { $since = $p.StartTime } catch {}
    if ($since -and $since -gt $d.CreationTime.AddSeconds(2)) { continue }
    $close = "Close that PowerShell window, then run this again. Nothing was changed."
    $setup = @(Get-ChildItem -LiteralPath $d.FullName -Filter 'KriyaOne-Setup-*.exe' -ErrorAction SilentlyContinue)
    $atWork = (-not $setup.Count) -or (Test-Path -LiteralPath (Join-Path $d.FullName 'waits-for-setup-only'))
    foreach ($x in $setup) { if (Get-Process -Name $x.BaseName -ErrorAction SilentlyContinue) { $atWork = $true } }
    if ($atWork) { return "another installer of Kriya One is at work in another window (process $id). Let it finish. If it hangs: $close" }
    if ($p.ProcessName -eq 'powershell_ise') { return "an earlier installer of Kriya One still waits in PowerShell ISE (process $id). $close" } # (it may hold unsaved work)
    Write-Host 'Closing the window of an earlier installer of Kriya One: it was still waiting, and would disturb this one.' -ForegroundColor Yellow
    Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    for ($n = 0; $n -lt 50 -and (Get-Process -Id $id -ErrorAction SilentlyContinue); $n++) { Start-Sleep -Milliseconds 100 }
    if (Get-Process -Id $id -ErrorAction SilentlyContinue) { return "an earlier installer of Kriya One still waits in another window (process $id) and could not be ended. $close" }
    Remove-Item -LiteralPath $d.FullName -Recurse -Force -ErrorAction SilentlyContinue
  }
  return ''
}
# After the stop: what still runs from Kriya's folder keeps its files in use, and no pid file names it (a server started
# on another data folder, whose supervisor starts it again). The supervisors first, then the rest, until nothing is left.
function Stop-Leftovers {
  $fso = if ($RealWindows) { New-Object -ComObject Scripting.FileSystemObject } else { $null }
  $roots = @($AppDir); if ($fso -and (Test-Path -LiteralPath $AppDir)) { $roots += $fso.GetFolder($AppDir).ShortPath } # (RUNNER~1 and its long name)
  $ours = {
    param([string]$file, [string]$line)
    if ($file -and $fso) { try { $short = $fso.GetFile($file).ShortPath } catch { $short = $file } } else { $short = $file }
    foreach ($r in $roots) {
      foreach ($f in @($file, $short)) { if ($f -and $f.StartsWith($r + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { return 2 } }
      if ([IO.Path]::GetFileName($file) -match '^(powershell|pwsh)' -and $line -match '\ssupervise(\s|$)' -and $line -match 'kriya-native' -and $line.IndexOf($r + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return 1 } # (with its \: One2 is another Kriya)
    }
    return 0
  }
  for ($n = 0; $n -lt 20; $n++) {
    $all = if ($RealWindows) { @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Id = [int]$_.ProcessId; File = "$($_.ExecutablePath)"; Line = "$($_.CommandLine)" } }) }
    else { @(Get-Process | ForEach-Object { [pscustomobject]@{ Id = $_.Id; File = "$($_.Path)"; Line = "$($_.CommandLine)" } }) } # (a test run off Windows)
    $found = @($all | Where-Object { $_.Id -ne $PID } | ForEach-Object { $k = & $ours $_.File $_.Line; if ($k) { [pscustomobject]@{ Id = $_.Id; Kind = $k } } } | Sort-Object Kind)
    if (-not $found.Count) { return }
    foreach ($f in $found) { Stop-Process -Id $f.Id -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 500
  }
}
if ($SetupStep) {
  if ($SetupStep -eq 'leftovers') { Stop-Leftovers; exit 0 }
  $why = Close-OldInstallers $(if ($SetupExe) { Split-Path -Leaf (Split-Path -Parent $SetupExe) } else { '' })
  if ($why) { Write-Host $why; exit 42 }
  exit 0
}

# ---------------------------------------------------------------- 1. the release
$null = New-Item -ItemType Directory -Force -Path $Cache
$why = Close-OldInstallers
if ($why) { Die $why }
$Tmp = Join-Path $Cache ".run-$PID"
$null = New-Item -ItemType Directory -Force -Path $Tmp
Set-Content -LiteralPath (Join-Path $Tmp 'waits-for-setup-only') -Value '' # (this one never waits for Kriya: see Close-OldInstallers)
$Keep = "$AppDir.rollback"
$Previous = "$AppDir.previous"   # NAT-UPDBACKUP1: the app before the last good update, for "Roll back"
$Parts = @('app', 'shell', 'runtime', 'bin')
$BId = ''
# There while {app} is half one version and half another: Setup writes it and takes it away at its end, Put-Back too.
$Unfinished = Join-Path $AppDir 'unfinished'
# NAT-UPDBACKUP1: the light backup CLI (Node.js and server\updatebackup.mjs of an app folder: {app}, or a kept copy).
function Backup-Cli([string]$root, [string[]]$cliArgs) {
  $node = Join-Path $root 'runtime/node/node.exe'
  if (-not (Test-Path -LiteralPath $node)) { $node = Join-Path $AppDir 'runtime/node/node.exe' }
  if (-not (Test-Path -LiteralPath $node)) { $c = Get-Command node -ErrorAction SilentlyContinue; if ($c) { $node = $c.Source } else { return $null } }
  $cli = Join-Path $root 'app/server/updatebackup.mjs'
  if (-not (Test-Path -LiteralPath $cli)) { return $null }
  $out = & $node $cli @cliArgs 2>&1
  Add-Content -LiteralPath (Join-Path $Cache 'install-app.log') -Value ($out -join "`n")
  if ($LASTEXITCODE -ne 0) { return $null }
  return ($out -join "`n").Trim()
}
# A kept copy back in {app} (the parts Setup replaces): a rollback, or the recovery below. It is removed only when all of
# it arrived: until then it is the one whole copy, and the next run tries again. Gives back the files that did not.
function Put-Back([string]$from = $Keep) {
  $stuck = New-Object System.Collections.ArrayList
  # Over a folder that could not be removed: a file in use in it (GitHub's Windows, 2 Jan 2027: app\LICENSE, open in
  # another program) stops only itself. By names, never by cutting a path: Windows may write one folder in two ways.
  function Copy-Over([string]$a, [string]$b) {
    foreach ($i in @(Get-ChildItem -LiteralPath $a -Force)) {
      $s = Join-Path $a $i.Name; $t = Join-Path $b $i.Name
      if ($i.PSIsContainer -and (Test-Path -LiteralPath $t -PathType Container)) { Copy-Over $s $t; continue }
      # (Windows PowerShell 5.1 ends the script for a file in use, whatever -ErrorAction says: only try holds it.)
      try { Copy-Item -LiteralPath $s -Destination $t -Recurse -Force -ErrorAction Stop; continue } catch {}
      try { if ((Get-Sum $s) -eq (Get-Sum $t)) { continue } } catch {}
      # A program that runs can't be changed, but it can get another name.
      try { $old = "$t.$([DateTime]::UtcNow.Ticks).old"; [IO.File]::Move($t, $old); try { Copy-Item -LiteralPath $s -Destination $t -Force -ErrorAction Stop } catch { [IO.File]::Move($old, $t); throw }; Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue; continue } catch {}
      $null = $stuck.Add($t)
    }
  }
  $mark = Join-Path $AppDir 'unfinished'; $half = Test-Path -LiteralPath (Join-Path $from 'unfinished') # (a copy of half an installation stays one)
  try { Set-Content -LiteralPath $mark -Value '' } catch {}
  foreach ($p in @($Parts | Sort-Object { $_ -eq 'app' })) { # (app last: it says which version the copy is)
    $src = Join-Path $from $p; $dst = Join-Path $AppDir $p
    if (-not (Test-Path -LiteralPath $src)) { continue }
    try { Remove-Item -LiteralPath $dst -Recurse -Force -ErrorAction SilentlyContinue } catch {}
    # A file in use keeps its folder: moved there, the old version would land inside it (app\app) and never start.
    if (-not $stuck.Count -and -not (Test-Path -LiteralPath $dst)) { try { Move-Item -LiteralPath $src -Destination $dst -ErrorAction Stop; continue } catch {} }
    $null = New-Item -ItemType Directory -Force -Path $dst
    Copy-Over $src $dst
  }
  if (-not $stuck.Count) {
    Remove-Item -LiteralPath $from -Recurse -Force -ErrorAction SilentlyContinue
    if (-not $half) { Remove-Item -LiteralPath $mark -Force -ErrorAction SilentlyContinue }
  }
  return @($stuck)
}
try {
  # A kept copy left over: an earlier update was cut short (power loss, a closed window) before its new version
  # answered. Only a checked version is kept: the previous one goes back first (a copy that was still being made, with
  # no .complete, is only removed), then this run starts over.
  if (Test-Path -LiteralPath $Keep) {
    if (Test-Path -LiteralPath (Join-Path $Keep '.complete')) {
      Step 'recover' 'An earlier update stopped before the new version was checked: putting the previous version back first'
      $up = [bool](Healthz)
      Stop-Shell; if ($up) { Native 'stop' }; Stop-Leftovers
      $stuck = @(Put-Back)
      if ($stuck.Count) { Die "a file of Kriya One is in use ($($stuck[0])), so the previous version could not be put back whole. Restart Windows, then run this again. Your data was not touched." }
      if ($up) { Native 'start' }
    } else { Remove-Item -LiteralPath $Keep -Recurse -Force -ErrorAction SilentlyContinue }
  }
  if ($Rollback) {
    if (-not (Test-Path -LiteralPath (Join-Path $Previous '.complete'))) { Die "no previous version of Kriya One is kept in $Previous (it is kept after an update from 0.5.7 on): nothing was changed" }
    $BId = Backup-Cli $AppDir @('latest', '--inst', $Inst, '--field', 'id')
    if (-not $BId) { Die "no light backup from an update in $Inst\update-backups: nothing was changed" }
    $from = Backup-Cli $AppDir @('latest', '--inst', $Inst, '--field', 'fromVersion')
    $OldBuild = BuildOf $AppDir; $OldVer = ($OldBuild -split '\+')[0]
    $NewBuild = BuildOf $Previous; $V = ($NewBuild -split '\+')[0]
    if ($from -ne $V) { Die "the light backup $BId is from Kriya One $from, but the kept app is ${V}: nothing was changed" }
    Step 'rollback' "Rolling back from Kriya One $OldVer to ${V}: its app, and your data as it was before the update ($BId)"
    $WasUp = [bool](Healthz)
    $OldPids = @(Get-ShellPids)
    if ($WasUp) { Wait-Turn }
    Stop-Shell; Native 'stop'; Stop-Leftovers
    # (A roll back that a file in use had stopped goes on where it was: the data is back already, and may be newer now.)
    if ($OldBuild -ne $NewBuild -and $null -eq (Backup-Cli $AppDir @('restore', '--inst', $Inst, '--id', $BId))) {
      if ($WasUp) { Native 'start' }
      if ($OldPids.Count) { Start-Shell }
      Die "the light backup $BId could not be put back (see $Cache\install-app.log): Kriya One $OldVer keeps running, nothing else was changed"
    }
    $stuck = @(Put-Back $Previous)
    if ($WasUp) { Native 'start' }
    if ($OldPids.Count -or -not $NoOpen) { Start-Shell }
    if ($stuck.Count) { Journal 'failed' "roll back to ${V}: in use: $($stuck[0])"; Die "another program uses $($stuck.Count) file(s) of Kriya One, the first is $($stuck[0]): Kriya One $V could not be put back whole. Close that program or restart Windows, then roll back again. Your data is as it was before the update ($BId)." }
    Journal 'rolled_back' "rolled back by request to $V, with the light backup $BId"
    if ($WasUp -and -not (Wait-Build $NewBuild)) { Die "Kriya One $V is back with your data of $BId, but its server did not answer within $HealthTimeout s. Logs: $Inst\logs" }
    Step 'done' "Rolled back: Kriya One $V is back, with your data as it was before the update ($BId). What the newer version changed is in $Inst\update-backups\$BId."
    return
  }
  Step 'check' 'Kriya One: reading the release'
  if ($Version) { $V = $Version; $Base = "$ReleaseBase/v$Version" } else {
    Fetch "$Channel/latest.json" (Join-Path $Tmp 'latest.json')
    $V = (Prop (Get-Content -LiteralPath (Join-Path $Tmp 'latest.json') -Raw | ConvertFrom-Json) 'version') -replace '^v', ''
    if ($V -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { Die "the release channel has no valid version: $Channel/latest.json" }
    $Base = $Channel
  }
  $OldBuild = BuildOf $AppDir
  $OldVer = ($OldBuild -split '\+')[0]
  $NewBuild = ''
  Fetch "$Base/SHA256SUMS" (Join-Path $Tmp 'SHA256SUMS')
  $File = "KriyaOne-Setup-$V-x64-unsigned.exe"
  $Want = ''
  foreach ($l in (Get-Content -LiteralPath (Join-Path $Tmp 'SHA256SUMS'))) { if ($l -match '^([0-9a-f]{64}) [ *](.+)$' -and $Matches[2].Trim() -eq $File) { $Want = $Matches[1] } }
  if (-not $Want) { Die "the release $V has no $File in its SHA256SUMS (the release changed meanwhile? run this again)" }
  # Half an installation (Setup or a roll back was cut off): what its BUILD_ID says counts for nothing. It is repaired.
  $Broken = (Test-Path -LiteralPath (Join-Path $AppDir 'app')) -and ((Test-Path -LiteralPath $Unfinished) -or -not (Test-Path -LiteralPath (Join-Path $AppDir 'app/server/main.ts')) -or -not (Test-Path -LiteralPath (Join-Path $AppDir 'runtime/node/node.exe')))
  if ($Broken) { Step 'repair' "The installed Kriya One is not whole: installing $V over it. Your data is not touched." }
  if (-not $Force -and -not $FromApp -and -not $Broken -and $OldVer -eq $V) {
    Step 'done' "Kriya One $V is already installed in $AppDir"
    if (-not $NoOpen -and -not (Get-ShellPids)) { Start-Shell }
    return
  }

  # ---------------------------------------------------------------- 2. download (resumable) and check
  $final, $total = Resolve-Url "$Base/$File"
  $part = Join-Path $Cache "$File.part"
  Write-Host "Kriya One ${V}: downloading $File" -ForegroundColor Cyan
  $dl = Start-Process -FilePath (Get-Command $Curl).Source -ArgumentList @('-fsS', '--max-redirs', '0', '-C', '-', '-o', "`"$part`"", "`"$final`"") -NoNewWindow -PassThru
  while (-not $dl.HasExited) { $d = if (Test-Path -LiteralPath $part) { (Get-Item -LiteralPath $part).Length } else { 0 }; Step 'download' "Kriya One ${V}: downloading" $d $total; Start-Sleep -Seconds 1 }
  $dl.WaitForExit()
  if ($dl.ExitCode -ne 0) { Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue; & $Curl -fsS --max-redirs 0 -o $part $final; if ($LASTEXITCODE -ne 0) { Die "download failed: $final" } }
  Step 'verify' "Checking the download (SHA-256 from the release's SHA256SUMS)"
  if ((Get-Sum $part) -ne $Want) { Remove-Item -LiteralPath $part -Force; Die "the download's SHA-256 doesn't match the release's SHA256SUMS: nothing was installed" }
  $Setup = Join-Path $Tmp $File
  Move-Item -LiteralPath $part -Destination $Setup
  Test-ReleaseSignature $Setup (Join-Path $Tmp 'SHA256SUMS')
  # The bytes are the release's (checked above): only then drop the Mark-of-the-Web, so SmartScreen does not stop them.
  Step 'trust' 'Clearing the download''s Mark-of-the-Web (Unblock-File)'
  if ($RealWindows) { Unblock-File -LiteralPath $Setup } # (a test run off Windows: there is no Mark-of-the-Web)

  # ---------------------------------------------------------------- 3. wait for a reply, keep the old copy, install
  $WasUp = [bool](Healthz)
  $OldPids = @(Get-ShellPids)
  if ($WasUp) { Wait-Turn }
  # NAT-UPDBACKUP1: the light backup of an installed instance's important pieces, before anything changes.
  if ((Test-Path -LiteralPath $EnvFile) -and (Test-Path -LiteralPath (Join-Path $AppDir 'app/server/updatebackup.mjs')) -and $env:KRIYA_UPDATE_BACKUP -ne '0') {
    Step 'backup' 'Saving a light backup of your data (memory, skills, settings, chats) before the update'
    if ($null -eq (Backup-Cli $AppDir @('create', '--inst', $Inst, '--from-version', $(if ($OldVer) { $OldVer } else { 'unknown' }), '--to-version', $V, '--from-app', $Previous, '--reason', $(if ($Broken) { 'repair' } else { 'app update' })))) {
      if (-not $Broken) { Die "the light backup of your data before the update failed (see $Cache\install-app.log): nothing was changed" }
    } else { $BId = Backup-Cli $AppDir @('latest', '--inst', $Inst, '--field', 'id') }
  }
  if (Test-Path -LiteralPath (Join-Path $AppDir 'app')) {
    Step 'backup' "Keeping a copy of Kriya One $OldVer until the new one answers"
    Remove-Item -LiteralPath $Keep -Recurse -Force -ErrorAction SilentlyContinue
    $null = New-Item -ItemType Directory -Force -Path $Keep
    foreach ($d in $Parts) { if (Test-Path -LiteralPath (Join-Path $AppDir $d)) { Copy-Item -LiteralPath (Join-Path $AppDir $d) -Destination (Join-Path $Keep $d) -Recurse -Force } }
    if ($Broken) { Set-Content -LiteralPath (Join-Path $Keep 'unfinished') -Value '' }
    Set-Content -LiteralPath (Join-Path $Keep '.complete') -Value $OldBuild   # the copy is whole: it may be put back
  }
  Step 'install' "Installing Kriya One $V$(if ($OldVer) { " (over $OldVer)" })"
  Stop-Shell
  $log = Join-Path $Cache "setup-$V.log"
  if (-not $RealWindows) { & chmod +x $Setup } # (a test run off Windows: the fake Setup is a script)
  $code = Invoke-Setup $Setup @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', "/LOG=`"$log`"")
  $Port = Read-Port
  $NewBuild = BuildOf $AppDir
  function Restore([string]$why) {
    if (-not (Test-Path -LiteralPath $Keep)) { Journal 'failed' $why; Die "Kriya One $V didn't install ($why). Setup's log: $log" }
    Step 'rollback' "Kriya One $V didn't start ($why): putting $OldVer back"
    Stop-Shell; Native 'stop'; Stop-Leftovers
    # NAT-UPDBACKUP1: a migration the new version began is undone too (its server stopped first).
    # (Never $data: PowerShell takes it for -Data, and Native then started Kriya on a data folder with this text as its name.)
    $said = 'your data was not touched'
    if ($BId) { $said = if ($null -ne (Backup-Cli $AppDir @('restore', '--inst', $Inst, '--id', $BId))) { "your data is as it was before the update (light backup $BId)" } else { "the light backup $BId could not be put back (see $Cache\install-app.log)" } }
    $stuck = @(Put-Back)
    if ($WasUp) { Native 'start'; $null = Wait-Build $OldBuild }
    if ($OldPids.Count -or -not $NoOpen) { Start-Shell }
    Journal 'rolled_back' $why
    if ($stuck.Count) { Die "Kriya One $V didn't start ($why), and another program uses a file of Kriya One ($($stuck[0])), so $OldVer could not be put back whole. Restart Windows, then run this again; $said." }
    Die "Kriya One $V didn't start ($why). The previous version ($OldVer) is back; $said."
  }
  if ("$code" -ne '0') { Restore "Setup ended with code $code" }
  if (-not $NewBuild.StartsWith("$V+")) { Restore "Setup left build '$NewBuild' in $AppDir" }
  Remove-Item -LiteralPath $Unfinished -Force -ErrorAction SilentlyContinue # (a Setup before 0.5.16 does not know it)
  if ($OldPids.Count -or -not $NoOpen) { Step 'restart' 'Opening the new Kriya One'; Start-Shell }

  # ---------------------------------------------------------------- 4. healthy, or back to the old one
  if ($WasUp -or (Test-Path -LiteralPath $EnvFile)) {
    Step 'health' "Waiting for Kriya One $V to answer"
    if (-not (Wait-Build $NewBuild)) { Restore "its server did not answer as build $NewBuild within $HealthTimeout s" }
  }
  # NAT-UPDBACKUP1: the old copy is kept (one) for "Roll back to $OldVer", when a light backup goes with it.
  if (-not $Broken) { Remove-Item -LiteralPath $Previous -Recurse -Force -ErrorAction SilentlyContinue } # (half a version is nothing to go back to)
  if ($BId -and -not $Broken -and (Test-Path -LiteralPath (Join-Path $Keep '.complete'))) { Move-Item -LiteralPath $Keep -Destination $Previous } else { Remove-Item -LiteralPath $Keep -Recurse -Force -ErrorAction SilentlyContinue }
  Journal 'ok'
  Step 'done' "Kriya One $V is installed$(if ($WasUp) { ' and running' }).$(if ($BId) { " A light backup of your data from before the update is in $Inst\update-backups\$BId (to go back: Settings, Updates, or -Rollback)." })"
} finally {
  Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}
