# D13 Phase 3 · Kriya Native Windows Manager (Zero Docker Desktop, Zero WSL2)
# Manages native Node.js Kriya One instances under %USERPROFILE%\Kriya\<name>\ with non-admin auto-start
# (Scheduled Task with WIN8 Startup-folder VBScript fallback) and kriya-win-guard.exe (Job Object + Restricted Token).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\one\kriya-native.ps1 <command> [options]
#   Commands: install | start | stop | restart | status | logs | check | uninstall | help
#   Options:  -Name NAME -Port PORT -Bind ADDR -Data DIR -AppRoot DIR -Share PATH[:NAME][:ro]
#             -Memory SIZE -TasksMax N -Unguarded -NoAgents -NoAutoStart -NoStart -NoWait -Follow -Purge -Json -Help
#   Every install/start/supervise/stop/restart/recover/uninstall run is logged to %USERPROFILE%\Kriya\<name>\logs\kriya-native.log.

[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$Command = 'help',
  [string]$Name = $(if ($env:KRIYA_ONE_NAME) { $env:KRIYA_ONE_NAME } else { 'assistant' }),
  [int]$Port = $(if ($env:KRIYA_ONE_PORT) { [int]$env:KRIYA_ONE_PORT } else { 8810 }),
  [string]$Bind = $(if ($env:KRIYA_ONE_BIND) { $env:KRIYA_ONE_BIND } else { '127.0.0.1' }),
  [string]$Data = $(if ($env:KRIYA_DIR) { $env:KRIYA_DIR } else { '' }),
  [string]$AppRoot = $(if ($env:KRIYA_APP_ROOT) { $env:KRIYA_APP_ROOT } else { '' }),
  [string[]]$Share = @(),
  [string]$Memory = $(if ($env:KRIYA_NATIVE_MEMORY_MAX) { $env:KRIYA_NATIVE_MEMORY_MAX } else { '' }),
  [int]$TasksMax = $(if ($env:KRIYA_NATIVE_TASKS_MAX) { [int]$env:KRIYA_NATIVE_TASKS_MAX } else { 0 }),
  [switch]$Unguarded,
  [switch]$NoAgents,
  [switch]$NoAutoStart,
  [switch]$NoStart,
  [switch]$NoWait,
  [Alias('f')][switch]$Follow,
  [switch]$Purge,
  [switch]$Json,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

# NAT-WIN2: what this script did goes to logs\kriya-native.log too: run hidden (installer, desktop app, logon task),
# its console output is lost, and a start that fails before Node runs would otherwise leave no trace at all.
$script:KriyaNativeLog = ''
function Write-KriyaNativeLog([string]$t) {
  if (-not $script:KriyaNativeLog) { return }
  try {
    $dir = Split-Path -Parent $script:KriyaNativeLog
    if (-not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Force -Path $dir }
    $f = Get-Item -LiteralPath $script:KriyaNativeLog -ErrorAction SilentlyContinue
    if ($f -and $f.Length -gt 1MB) { Move-Item -LiteralPath $script:KriyaNativeLog -Destination "$($script:KriyaNativeLog).1" -Force }
    [IO.File]::AppendAllText($script:KriyaNativeLog, "$([DateTime]::UtcNow.ToString('o')) [$PID] $t`r`n", [Text.UTF8Encoding]::new($false))
  } catch {}
}
function Say([string]$t) { Write-Host $t -ForegroundColor Cyan; Write-KriyaNativeLog $t }
function Note([string]$t) { Write-Host $t; Write-KriyaNativeLog $t }
function Warn([string]$t) { [Console]::Error.WriteLine("kriya-native: $t"); Write-KriyaNativeLog "warning: $t" }
function Die([string]$t) { throw [System.Exception]::new("kriya-native: $t") }
# SHA-256 of a file. (Not Get-FileHash: Windows PowerShell 5.1 started from PowerShell 7 may not find it.) No sum: an error, which ends this script.
function Get-Sum([string]$f) {
  $in = [IO.File]::Open((Resolve-Path -LiteralPath $f).ProviderPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
  try { $sha = [Security.Cryptography.SHA256]::Create(); ([BitConverter]::ToString($sha.ComputeHash($in)) -replace '-', '').ToLowerInvariant() } finally { $in.Dispose() }
}

function Get-KriyaSelfScript([string]$root) {
  if ($PSCommandPath) { return $PSCommandPath }
  if ($root) {
    foreach ($n in @('deploy\one\kriya-native.ps1', 'deploy\one\kriya-native')) {
      $p = Join-Path $root $n
      if (Test-Path -LiteralPath $p -PathType Leaf) { return $p }
    }
    return (Join-Path $root 'deploy\one\kriya-native.ps1')
  }
  'kriya-native.ps1'
}

function Get-KriyaSelfName {
  if ($PSCommandPath) { return (Split-Path -Leaf $PSCommandPath) }
  'kriya-native.ps1'
}

function Get-KriyaNativeUsage {
  $inv = Get-KriyaSelfName
  "Kriya Native Windows launcher (D13 Phase 3 - Zero Docker Desktop, Zero WSL2).`nUsage: $inv <command> [options]`n" + @'

Commands:
  install      Create %USERPROFILE%\Kriya\<name>\, write kriya-one.env, register non-admin auto-start, and start
               (-NoStart: do not start; the installer uses it and leaves the start to the desktop app)
  start        Start a native Kriya One instance (supervised; -NoWait: return once the supervisor runs)
  supervise    Run the lightweight foreground supervisor loop (auto-respawns on exit 75 / crash, stops on 0 / 78)
  open         Open the Kriya One desktop app (shell\KriyaOne.exe) when installed, else wait for /healthz and open a
               standalone browser app window (Chrome/Edge/Brave --app=)
  stop         Stop a native Kriya One instance cleanly (graceful HTTP shutdown, taskkill fallback)
  restart      Restart a native Kriya One instance
  status       Show instance status, /healthz, PID, WorkingSet RSS, and auto-start mode (-Json for JSON)
  logs         Show recent logs (-Follow / -f to stream)
  recover      Put back the previous version if an update was cut off mid-swap (start and supervise do this by themselves)
  check        Check Node >= 22.6 (24+ recommended), kriya-win-guard.exe (Job Object + Restricted Token), and Chrome/Edge/Playwright
  uninstall    Stop and remove Scheduled Task / Startup VBScript (keeps data unless -Purge)

Options:
  -Name NAME        Instance name (default: assistant)
  -Port PORT        Panel port (default: 8810; canvas on PORT+100)
  -Bind ADDR        Bind address (default: 127.0.0.1)
  -Data DIR         Base data directory (default: %USERPROFILE%\Kriya or $env:KRIYA_DIR)
  -AppRoot DIR      Path to Kriya One app root (default: auto-detected from script or %LOCALAPPDATA%\Kriya\One\app)
  -Share SPEC       Shared folder PATH[:NAME][:ro] (repeatable)
  -Memory SIZE      Optional Win32 Job Object memory cap (e.g. 4G, 50%, off)
  -TasksMax N       Job Object active process limit (default: 4096)
  -Unguarded        Explicitly opt into unguarded workers if kriya-win-guard.exe is absent
  -NoAgents         Start panel/canvas server only (no agent sessions)
  -NoAutoStart      Do not register logon Scheduled Task or Startup VBScript
  -NoStart          With install: write the instance and auto-start, but do not start it now
  -NoWait           With start/restart/install: return once the supervisor is launched (no /healthz wait)
  -Follow, -f       Follow logs
  -Purge            With uninstall: also remove %USERPROFILE%\Kriya\<name>
  -Json             Emit JSON output (status / check)

(Works under a name without .ps1 if policy blocks *.ps1; run via: & ([scriptblock]::Create((Get-Content -Raw <path>))) <command>)
'@
}

# ---------------------------------------------------------------- Paths & helpers (zero Docker, zero WSL2)

function Get-KriyaHomeDir {
  if ($env:USERPROFILE) { return $env:USERPROFILE }
  if ($env:HOME) { return $env:HOME }
  [Environment]::GetFolderPath('UserProfile')
}

function Get-KriyaLocalDataDir {
  if ($env:LOCALAPPDATA) { return (Join-Path $env:LOCALAPPDATA 'Kriya') }
  Join-Path (Join-Path (Join-Path (Get-KriyaHomeDir) 'AppData') 'Local') 'Kriya'
}

function Trim-KriyaPathSep([string]$p) {
  if (-not $p) { return '' }
  if ($p -match '^[A-Za-z]:[\\/]+$' -or $p -match '^[\\/]+$') { return $p }
  $p.TrimEnd('\', '/')
}

# PowerShell 5.1 (and Start-Process -ArgumentList on all versions) joins -ArgumentList array elements with spaces
# WITHOUT quoting elements that contain spaces (e.g. C:\Users\Ann Example PC\...). Quote-WinArg follows Win32
# CommandLineToArgvW rules so paths with spaces, quotes, or trailing backslashes survive Start-Process intact.
function Quote-WinArg([string]$arg, [switch]$Always) {
  if ($null -eq $arg -or $arg.Length -eq 0) { return '""' }
  if (-not $Always -and $arg -notmatch '[\s"]') { return $arg }
  $escaped = [regex]::Replace($arg, '(\\*)"', '$1$1\"')
  $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
  return "`"$escaped`""
}

function Quote-WinArgs([string[]]$items) {
  @($items | ForEach-Object { Quote-WinArg $_ })
}

# PowerShell 5.1 (and 7.0..7.2, or 7.3+ with PSNativeCommandArgumentPassing=Legacy) wraps native command arguments
# containing spaces in "..." without escaping embedded quotes, causing schtasks.exe /TR '"wscript" //B "C:\Users\Ann Example PC\..."'
# to split on spaces inside the path (ERROR: Invalid argument/option - 'Example').
function Format-WinNativeArg([string]$arg) {
  $legacy = ($PSVersionTable.PSVersion.Major -lt 7) -or ($PSVersionTable.PSVersion.Major -eq 7 -and $PSVersionTable.PSVersion.Minor -lt 3)
  if (-not $legacy) {
    $v = Get-Variable -Name PSNativeCommandArgumentPassing -ErrorAction SilentlyContinue
    if ($v -and $v.Value -eq 'Legacy') { $legacy = $true }
  }
  if ($legacy) {
    $escaped = [regex]::Replace($arg, '(\\*)"', '$1$1\"')
    return [regex]::Replace($escaped, '(\\+)$', '$1$1')
  }
  $arg
}

function Resolve-KriyaAppRoot([string]$explicit) {
  if ($explicit) { return (Trim-KriyaPathSep ([IO.Path]::GetFullPath($explicit))) }
  $here = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { (Get-Location).Path }
  $cands = @(
    [IO.Path]::GetFullPath((Join-Path $here '..\..')),
    (Join-Path (Get-KriyaLocalDataDir) 'One\app')
  )
  foreach ($c in $cands) {
    # Run from <app>.prev (an update cut off between its two renames left only the backup): the app root is <app>.
    if ($c -and $c.EndsWith('.prev') -and (Test-Path -LiteralPath (Join-Path $c 'server\main.ts') -PathType Leaf) -and -not (Test-Path -LiteralPath (Join-Path $c.Substring(0, $c.Length - 5) 'server\main.ts') -PathType Leaf)) { $c = $c.Substring(0, $c.Length - 5) }
    if ($c -and ((Test-Path -LiteralPath (Join-Path $c 'server\main.ts') -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path "$c.prev" 'server\main.ts') -PathType Leaf))) { return (Trim-KriyaPathSep $c) }
  }
  ''
}

# NAT-FV1 F4 (specs/nativeUpdater.qnt AlwaysBootable): the self-updater moves the app root to <root>.prev, then the
# new build to <root>. A crash between the two leaves no server\main.ts to run, so no server can roll anything back:
# the launcher puts <root>.prev back before Node starts (start, supervise before every spawn, recover). The server
# then marks the update interrupted (server/nativeupdater.ts recoverInterruptedSwap). $false when nothing was done.
function Restore-KriyaInterruptedUpdate([string]$root, [string]$instDirForUpdate = '') {
  if (-not $root) { return $false }
  if (Test-Path -LiteralPath (Join-Path $root 'server\main.ts') -PathType Leaf) { return $false }
  $prev = "$root.prev"
  if (-not (Test-Path -LiteralPath (Join-Path $prev 'server\main.ts') -PathType Leaf)) { return $false }
  if (Test-Path -LiteralPath $root) {
    Move-Item -LiteralPath $root -Destination "$root.failed-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())" -Force
  }
  Move-Item -LiteralPath $prev -Destination $root
  Warn "an update was cut off mid-swap: the previous version was put back in $root"
  # update-pending.json says so (the server would find it out at its boot too: .prev gone while pending).
  if ($instDirForUpdate) {
    $upf = Join-Path $instDirForUpdate 'update-pending.json'
    if (Test-Path -LiteralPath $upf -PathType Leaf) {
      try {
        $st = Get-Content -LiteralPath $upf -Raw | ConvertFrom-Json
        if ($st.status -eq 'pending') {
          $st.status = 'interrupted'
          $st | Add-Member -NotePropertyName interruptedAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
          $st | Add-Member -NotePropertyName reason -NotePropertyValue "update $($st.toVersion) was cut off mid-swap; the launcher put $($st.fromVersion) back" -Force
          [IO.File]::WriteAllText("$upf.tmp", ($st | ConvertTo-Json -Depth 5) + "`n", [Text.UTF8Encoding]::new($false))
          Move-Item -LiteralPath "$upf.tmp" -Destination $upf -Force
        }
      } catch {}
    }
  }
  return $true
}

function Resolve-KriyaNodeBin([string]$root, [string]$dataBase = '') {
  $local = Get-KriyaLocalDataDir
  $cands = @()
  if ($env:KRIYA_NODE_BIN) { $cands += $env:KRIYA_NODE_BIN }
  if ($root) {
    $cands += (Join-Path (Split-Path -Parent $root) 'runtime\node\node.exe')
    $cands += (Join-Path $root 'runtime\node\node.exe')
    $cands += (Join-Path (Split-Path -Parent $root) 'node\node.exe')
  }
  $cands += (Join-Path $local 'One\runtime\node\node.exe')
  if ($dataBase) {
    $cands += (Join-Path $dataBase 'engine\node\node.exe')
    $cands += (Join-Path $dataBase 'engine\node\bin\node.exe')
  }
  foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c }
  }
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { $cmd = Get-Command node -ErrorAction SilentlyContinue }
  if ($cmd) { return $cmd.Source }
  ''
}

# Ensure a standalone Node.js 24 portable binary is available (zero admin, zero winget, zero Docker/WSL2):
#   1. Explicit KRIYA_NODE_BIN (supports caller-forced Node 22.6..22.17)
#   2. Bundled runtime\node\node.exe (inside KriyaOne-Setup installer)
#   3. Private $dataBase\engine\node\node.exe (>= 24)
#   4. Existing system node.exe (>= 24)
#   5. Auto-download & SHA-256-verify official nodejs.org win-x64/win-arm64 zip into $dataBase\engine\node\
function Ensure-KriyaNodeBin([string]$root, [string]$dataBase) {
  $found = Resolve-KriyaNodeBin $root $dataBase
  if ($found) {
    if ($env:KRIYA_NODE_BIN -and ($found -eq $env:KRIYA_NODE_BIN)) { return $found }
    $verOut = (& $found -v 2>$null | Out-String).Trim()
    $info = Get-KriyaNodeVersionInfo $verOut
    if ($info.Major -ge 24) {
      $nodeDir = Split-Path -Parent $found
      if ($nodeDir -and ($env:PATH -notlike "*$nodeDir*")) { $env:PATH = "$nodeDir;$env:PATH" }
      return $found
    }
    if ($env:KRIYA_NO_NODE_DOWNLOAD -eq '1') { return $found }
  } elseif ($env:KRIYA_NO_NODE_DOWNLOAD -eq '1') {
    Die 'Node.js >= 24 is required (auto-download disabled via KRIYA_NO_NODE_DOWNLOAD=1)'
  }

  $nodeVer = if ($env:KRIYA_NODE_VERSION) { $env:KRIYA_NODE_VERSION.TrimStart('v') } else { '24.24.0' }
  $distBase = if ($env:KRIYA_NODE_DIST_URL) { $env:KRIYA_NODE_DIST_URL.TrimEnd('/') } else { 'https://nodejs.org/dist' }
  $archRaw = if ($env:KRIYA_NATIVE_ARCH) { $env:KRIYA_NATIVE_ARCH } elseif ($env:PROCESSOR_ARCHITECTURE) { $env:PROCESSOR_ARCHITECTURE } else { 'AMD64' }
  $winArch = if ($archRaw -match 'ARM64|aarch64') { 'arm64' } else { 'x64' }
  $zipName = "node-v$nodeVer-win-$winArch.zip"
  $baseUrl = "$distBase/v$nodeVer"

  $engineDir = Join-Path $dataBase 'engine'
  $nodeDest = Join-Path $engineDir 'node'
  $tmpDir = Join-Path $engineDir (".node-dl-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
  $null = New-Item -ItemType Directory -Force -Path $tmpDir
  try {
    $sumsPath = Join-Path $tmpDir 'SHASUMS256.txt'
    $zipPath = Join-Path $tmpDir $zipName
    Note "Downloading standalone Node.js v$nodeVer (win-$winArch) into $nodeDest..."
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHASUMS256.txt" -OutFile $sumsPath
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$zipName" -OutFile $zipPath

    $expectedLine = (Get-Content -LiteralPath $sumsPath | Where-Object { $_ -match "\s+$([regex]::Escape($zipName))$" } | Select-Object -First 1)
    if (-not $expectedLine) { Die "could not find $zipName in SHASUMS256.txt" }
    $expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
    $actualHash = Get-Sum $zipPath
    if ($actualHash -ne $expectedHash) {
      Die "SHA-256 mismatch for ${zipName}: expected $expectedHash, got $actualHash"
    }
    Note "Verified Node.js SHA-256: $actualHash"

    $extractDir = Join-Path $tmpDir 'extract'
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
    $inner = Join-Path $extractDir "node-v$nodeVer-win-$winArch"
    $stageDir = Join-Path $tmpDir 'stage'
    $null = New-Item -ItemType Directory -Force -Path $stageDir
    Copy-Item -LiteralPath (Join-Path $inner 'node.exe') -Destination (Join-Path $stageDir 'node.exe') -Force
    foreach ($shim in @('npm.cmd', 'npx.cmd', 'npm', 'npx', 'npm.ps1', 'npx.ps1')) {
      $srcShim = Join-Path $inner $shim
      if (Test-Path -LiteralPath $srcShim -PathType Leaf) {
        Copy-Item -LiteralPath $srcShim -Destination (Join-Path $stageDir $shim) -Force
      }
    }
    $npmModSrc = Join-Path $inner 'node_modules\npm'
    if (Test-Path -LiteralPath $npmModSrc -PathType Container) {
      $npmModDst = Join-Path $stageDir 'node_modules\npm'
      $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $npmModDst)
      Copy-Item -LiteralPath $npmModSrc -Destination $npmModDst -Recurse -Force
    }
    if (Test-Path -LiteralPath (Join-Path $inner 'LICENSE') -PathType Leaf) {
      Copy-Item -LiteralPath (Join-Path $inner 'LICENSE') -Destination (Join-Path $stageDir 'LICENSE') -Force
    }
    if (Test-Path -LiteralPath $nodeDest) { Remove-Item -LiteralPath $nodeDest -Recurse -Force }
    Move-Item -LiteralPath $stageDir -Destination $nodeDest -Force
  } finally {
    if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
  }

  $nodeExe = Join-Path $nodeDest 'node.exe'
  if ($env:PATH -notlike "*$nodeDest*") { $env:PATH = "$nodeDest;$env:PATH" }
  Note "Installed standalone Node.js v$nodeVer at $nodeExe (zero system dependencies)"
  $nodeExe
}

# Node 22.6..22.17 (and 23.0..23.5) support .ts execution via --experimental-strip-types (default in 22.18+ / 23.6+ / 24+).
function Get-KriyaNodeVersionInfo([string]$verString) {
  if ("$verString".Trim() -match '^v?(\d+)\.(\d+)') {
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    $ok = ($maj -gt 22) -or ($maj -eq 22 -and $min -ge 6)
    $needsStrip = ($maj -eq 22 -and $min -ge 6 -and $min -le 17) -or ($maj -eq 23 -and $min -lt 6)
    return [pscustomobject]@{ Ok = $ok; Major = $maj; Minor = $min; NeedsStripTypes = $needsStrip; Raw = "$verString".Trim() }
  }
  [pscustomobject]@{ Ok = $false; Major = 0; Minor = 0; NeedsStripTypes = $false; Raw = "$verString".Trim() }
}

function Enable-KriyaNodeStripTypes([string]$nodeBin) {
  if (-not $nodeBin) { return @() }
  $verOut = (& $nodeBin -v 2>$null | Out-String).Trim()
  $info = Get-KriyaNodeVersionInfo $verOut
  if (-not $info.Ok) { Die "Node.js >= 22.6 required (24+ recommended; have $verOut)" }
  if ($info.NeedsStripTypes) {
    $opts = if ($env:NODE_OPTIONS) { $env:NODE_OPTIONS } else { '' }
    if (" $opts " -notlike '* --experimental-strip-types *') {
      $opts = if ($opts) { "$opts --experimental-strip-types" } else { '--experimental-strip-types' }
    }
    if (" $opts " -notlike '* --no-warnings *') {
      $opts = if ($opts) { "$opts --no-warnings" } else { '--no-warnings' }
    }
    $env:NODE_OPTIONS = $opts
    return @('--experimental-strip-types', '--no-warnings')
  }
  @()
}

# NAT-BROWSER1: the assistant's web browser needs a Chromium-based browser: the Chrome, Edge, Brave or Chromium this
# computer has, else Kriya's own Chromium, downloaded once (playwright-core, with the Node Kriya runs on) with a
# progress line. Never stops the install or the upgrade: Setup then shows "Browser: not installed - why - Retry".
# -Background (the desktop app's -NoWait / -NoStart runs): in a hidden process, its output in logs\browser-install.log.
# KRIYA_NO_BROWSER_INSTALL=1: skip it (the first browser_open installs it then).
function Install-KriyaBrowser([string]$root, [string]$nodeBin, [string]$instDir, [switch]$Background) {
  if ($env:KRIYA_NO_BROWSER_INSTALL -eq '1' -or $NoAgents) { return }
  $eb = Join-Path $root 'tools\web-browser\bin\ensure-browser.mjs'
  if (-not $nodeBin -or -not (Test-Path -LiteralPath $eb -PathType Leaf)) { return }
  $agentHome = Join-Path $instDir 'agent'
  if ($Background) {
    $log = Join-Path $instDir 'logs\browser-install.log'
    try {
      $hide = if ($PSVersionTable.PSEdition -eq 'Desktop' -or $IsWindows) { @{ WindowStyle = 'Hidden' } } else { @{} }
      Start-Process -FilePath $nodeBin -ArgumentList (Quote-WinArgs @($eb, '--home', $agentHome)) @hide -RedirectStandardOutput $log -RedirectStandardError "$log.err" | Out-Null
      Note "Browser: checked in the background (log: $log)"
    } catch { Warn "the browser check did not start (Setup can retry): $($_.Exception.Message)" }
    return
  }
  try { & $nodeBin $eb --home $agentHome | ForEach-Object { Note $_ } }
  catch { Warn "the browser check did not finish (Setup can retry): $($_.Exception.Message)" }
}

# The app's runtime dependencies (an app unpacked by deploy/one/install.ps1 has none yet): npm ci, production only.
function Install-KriyaAppDeps([string]$root, [string]$nodeBin) {
  if (Test-Path -LiteralPath (Join-Path $root 'node_modules') -PathType Container) { return }
  if (-not (Test-Path -LiteralPath (Join-Path $root 'package-lock.json') -PathType Leaf)) { return }
  Say "Installing Kriya One's dependencies (npm ci)..."
  $npmCli = Join-Path (Split-Path -Parent $nodeBin) 'node_modules\npm\bin\npm-cli.js'
  Push-Location -LiteralPath $root
  try {
    if (Test-Path -LiteralPath $npmCli -PathType Leaf) { & $nodeBin $npmCli ci --omit=dev --ignore-scripts --no-audit --no-fund | Out-Null }
    else { & npm ci --omit=dev --ignore-scripts --no-audit --no-fund | Out-Null }
    if ($LASTEXITCODE -ne 0) { Die "npm ci failed in $root" }
  } finally { Pop-Location }
}

function Resolve-KriyaWinGuardBin([string]$root) {
  $local = Get-KriyaLocalDataDir
  $cands = @()
  if ($env:KRIYA_WIN_GUARD_BIN) { $cands += $env:KRIYA_WIN_GUARD_BIN }
  if ($root) {
    $cands += (Join-Path $root 'bin\kriya-win-guard.exe')
    $cands += (Join-Path $root 'host\bin\kriya-win-guard.exe')
    $cands += (Join-Path (Split-Path -Parent $root) 'bin\kriya-win-guard.exe')
    $cands += (Join-Path $root 'host-dist\kriya-win-guard-windows-amd64.exe')
    $cands += (Join-Path $root 'host-dist\kriya-win-guard.exe')
  }
  $cands += (Join-Path $local 'One\bin\kriya-win-guard.exe')
  $cands += (Join-Path $local 'bin\kriya-win-guard.exe')
  foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c }
  }
  $cmd = Get-Command kriya-win-guard.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  ''
}

function Get-KriyaTaskName([string]$instName) {
  $safe = ($instName -replace '[^A-Za-z0-9_-]', '-')
  "KriyaOneNative-$safe"
}

function Get-KriyaStartupVbsPath([string]$instName) {
  $startupDir = [Environment]::GetFolderPath('Startup')
  if (-not $startupDir) {
    $appData = if ($env:APPDATA) { $env:APPDATA } else { Join-Path (Get-KriyaHomeDir) 'AppData\Roaming' }
    $startupDir = Join-Path $appData 'Microsoft\Windows\Start Menu\Programs\Startup'
  }
  Join-Path $startupDir "$(Get-KriyaTaskName $instName).vbs"
}

# RC3: Windows Script Host reads a .vbs without a byte-order mark in the ANSI code page: written as UTF-8, a folder with a
# non-ASCII letter (C:\Users\José) became another path and the launcher started nothing. UTF-16 LE with its BOM is
# read as Unicode.
function Get-KriyaVbsEncoding { [Text.UnicodeEncoding]::new($false, $true) }

# WIN8-proven Startup VBScript generator: strips CR/LF/NUL and doubles quotes ("") to prevent VBScript injection.
function Get-KriyaNativeStartupVbs([string]$cmdLine) {
  $clean = ($cmdLine -replace "[\r\n\0]", '')
  $escaped = $clean.Replace('"', '""')
  "' Kriya One Native logon launcher (no admin required)`r`nCreateObject(`"WScript.Shell`").Run `"$escaped`", 0, False`r`n"
}

function Resolve-EffectiveShares([string[]]$cliShares, [hashtable]$saved) {
  if (@($cliShares).Count -gt 0) { return $cliShares }
  if ($saved -and $saved.ContainsKey('KRIYA_ONE_SHARES') -and $saved['KRIYA_ONE_SHARES']) {
    return @($saved['KRIYA_ONE_SHARES'].Split('|') | Where-Object { $_ -and $_.Trim() })
  }
  @()
}

function Invoke-GracefulShutdown([string]$bindAddr, [int]$portN, [string]$instDir) {
  $tokenFile = Join-Path $instDir 'agent\.one\shutdown.token'
  $headers = @{}
  if (Test-Path -LiteralPath $tokenFile -PathType Leaf) {
    $tok = (Get-Content -LiteralPath $tokenFile -Raw -ErrorAction SilentlyContinue)
    if ($tok -and $tok.Trim()) { $headers['X-Kriya-Shutdown'] = $tok.Trim() }
  }
  try {
    $null = Invoke-RestMethod -UseBasicParsing -Method Post -Uri "http://${bindAddr}:${portN}/api/one/shutdown" -Headers $headers -TimeoutSec 3 -ErrorAction Stop
    return $true
  } catch {
    return $false
  }
}

# NAT-VOX1: Start-Process -RedirectStandardOutput truncates its file, so each supervised start wiped the run before it
# (oldwindows: the server.log of the run that hung was gone after Restart server). Before every start the previous
# run's logs move to server.1.log / server.err.1.log (and those to .2): the last two runs always survive a restart.
function Get-KriyaRunLogName([string]$file, [int]$n) {
  $dir = Split-Path -Parent $file
  $leaf = Split-Path -Leaf $file
  $stem = [IO.Path]::GetFileNameWithoutExtension($leaf)
  $ext = [IO.Path]::GetExtension($leaf)
  Join-Path $dir "$stem.$n$ext"
}

function Move-KriyaRunLog([string]$file, [int]$keep = 2) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return }
  if ((Get-Item -LiteralPath $file).Length -eq 0) { return }
  try {
    $oldest = Get-KriyaRunLogName $file $keep
    if (Test-Path -LiteralPath $oldest) { Remove-Item -LiteralPath $oldest -Force -ErrorAction Stop }
    for ($i = $keep - 1; $i -ge 1; $i--) {
      $from = Get-KriyaRunLogName $file $i
      if (Test-Path -LiteralPath $from) { Move-Item -LiteralPath $from -Destination (Get-KriyaRunLogName $file ($i + 1)) -Force -ErrorAction Stop }
    }
    Move-Item -LiteralPath $file -Destination (Get-KriyaRunLogName $file 1) -Force -ErrorAction Stop
  } catch {
    # A file held open by a process that outlived its server (an antivirus scan): keep it, appended to, never lost.
    try {
      [IO.File]::AppendAllText((Get-KriyaRunLogName $file 1), [IO.File]::ReadAllText($file))
      [IO.File]::WriteAllText($file, '')
    } catch {
      Write-KriyaNativeLog "warning: could not keep the previous run's $(Split-Path -Leaf $file): $($_.Exception.Message)"
    }
  }
}

# NAT-VOX1: schtasks /TR takes at most 261 characters, and the full supervise command (powershell.exe's path, the
# script's, -Data, -AppRoot) is about 300 on a normal PC (oldwindows: "ERROR: Value for '/TR' option cannot be more than
# 261 character(s)"), so the logon task always fell back to the Startup folder. The task now runs a short launcher in
# the instance folder (wscript.exe, hidden, the same VBScript the Startup fallback uses).
$script:KriyaTaskTrMax = 261
function Get-KriyaAutoStartWrapperPath([string]$instDir) { Join-Path $instDir 'kriya-autostart.vbs' }
function Get-KriyaTaskCommand([string]$wrapperPath) {
  $sysRoot = if ($env:SystemRoot) { $env:SystemRoot.TrimEnd('\') } else { 'C:\Windows' }
  $wscript = "$sysRoot\System32\wscript.exe"
  $cmd = "`"$wscript`" //B //NoLogo `"$wrapperPath`""
  if ($cmd.Length -gt $script:KriyaTaskTrMax) { $cmd = "wscript.exe //B //NoLogo `"$wrapperPath`"" }
  $cmd
}

function Install-KriyaNativeAutoStart([string]$instName, [string]$nodeBin, [string]$root, [string]$dataBase, [int]$portN, [string]$bindAddr, [string[]]$effectiveShares = @()) {
  $taskName = Get-KriyaTaskName $instName
  $vbsPath = Get-KriyaStartupVbsPath $instName
  $selfScript = Get-KriyaSelfScript $root
  $psExe = (Get-Command powershell.exe -ErrorAction SilentlyContinue)
  $psBin = if ($psExe) { $psExe.Source } else { 'powershell.exe' }
  # L3 & L12: route logon auto-start through the lightweight supervisor loop so pidfiles are always written and exit 75 restarts cleanly.
  $supCommon = "supervise -Name $instName -Port $portN -Bind $bindAddr -Data $(Quote-WinArg $dataBase -Always) -AppRoot $(Quote-WinArg $root -Always)"
  if ($Unguarded) { $supCommon += ' -Unguarded' }
  if ($NoAgents) { $supCommon += ' -NoAgents' }
  if ($Memory) { $supCommon += " -Memory $(Quote-WinArg $Memory)" }
  if ($TasksMax -gt 0) { $supCommon += " -TasksMax $TasksMax" }
  foreach ($s in $effectiveShares) {
    if ($s) { $supCommon += " -Share $(Quote-WinArg $s -Always)" }
  }
  if ($selfScript -like '*.ps1') {
    $runCmd = "$(Quote-WinArg $psBin -Always) -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File $(Quote-WinArg $selfScript -Always) $supCommon"
  } else {
    $sqSelf = $selfScript -replace "'", "''"
    $runCmd = "$(Quote-WinArg $psBin -Always) -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command $(Quote-WinArg "& ([scriptblock]::Create((Get-Content -LiteralPath '$sqSelf' -Raw))) $supCommon" -Always)"
  }

  # 1. Try non-admin Windows Scheduled Task first (ONLOGON, /RL LIMITED), through the short launcher (see above).
  $schtasksOk = $false
  $schtasksErr = ''
  $wrapperPath = Get-KriyaAutoStartWrapperPath (Join-Path $dataBase $instName)
  $taskCmd = Get-KriyaTaskCommand $wrapperPath
  if ((Get-Command schtasks.exe -ErrorAction SilentlyContinue) -and $taskCmd.Length -le $script:KriyaTaskTrMax) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $wrapperDir = Split-Path -Parent $wrapperPath
      if (-not (Test-Path -LiteralPath $wrapperDir)) { $null = New-Item -ItemType Directory -Force -Path $wrapperDir }
      [IO.File]::WriteAllText($wrapperPath, (Get-KriyaNativeStartupVbs $runCmd), (Get-KriyaVbsEncoding))
      $trArg = Format-WinNativeArg $taskCmd
      $out = & schtasks.exe /Create /F /SC ONLOGON /RL LIMITED /TN $taskName /TR $trArg 2>&1
      if ($LASTEXITCODE -eq 0) { $schtasksOk = $true } else { $schtasksErr = ($out | Out-String).Trim() }
    } catch {
      $schtasksErr = $_.Exception.Message
    } finally {
      $ErrorActionPreference = $prevEap
    }
  }
  if ($schtasksOk) {
    if (Test-Path -LiteralPath $vbsPath) { Remove-Item -LiteralPath $vbsPath -Force -ErrorAction SilentlyContinue }
    Note "registered Windows logon Scheduled Task: $taskName -> $taskCmd (no admin required)"
    return 'ScheduledTask'
  }
  if (-not $schtasksErr -and $taskCmd.Length -gt $script:KriyaTaskTrMax) { $schtasksErr = "the task command is $($taskCmd.Length) characters, over the $($script:KriyaTaskTrMax) schtasks allows" }
  if (Test-Path -LiteralPath $wrapperPath) { Remove-Item -LiteralPath $wrapperPath -Force -ErrorAction SilentlyContinue }

  # 2. WIN8 fallback: Startup folder VBScript (works under restricted non-admin Windows policies).
  $startupDir = Split-Path -Parent $vbsPath
  if (-not (Test-Path -LiteralPath $startupDir)) { $null = New-Item -ItemType Directory -Force -Path $startupDir }
  $vbsContent = Get-KriyaNativeStartupVbs $runCmd
  [IO.File]::WriteAllText($vbsPath, $vbsContent, (Get-KriyaVbsEncoding))
  Note "schtasks unavailable ($schtasksErr); installed Startup VBScript launcher: $vbsPath (no admin required)"
  return 'StartupVBS'
}

function Uninstall-KriyaNativeAutoStart([string]$instName, [string]$instDirForWrapper = '') {
  $taskName = Get-KriyaTaskName $instName
  $vbsPath = Get-KriyaStartupVbsPath $instName
  if (Get-Command schtasks.exe -ErrorAction SilentlyContinue) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $null = & schtasks.exe /End /TN $taskName 2>$null
      $null = & schtasks.exe /Delete /TN $taskName /F 2>$null
    } finally {
      $ErrorActionPreference = $prevEap
    }
  }
  if (Test-Path -LiteralPath $vbsPath) {
    Remove-Item -LiteralPath $vbsPath -Force -ErrorAction SilentlyContinue
    Note "removed Startup launcher: $vbsPath"
  }
  if ($instDirForWrapper) {
    $wrapperPath = Get-KriyaAutoStartWrapperPath $instDirForWrapper
    if (Test-Path -LiteralPath $wrapperPath) { Remove-Item -LiteralPath $wrapperPath -Force -ErrorAction SilentlyContinue }
  }
}

function Get-KriyaAutoStartMode([string]$instName) {
  $taskName = Get-KriyaTaskName $instName
  $vbsPath = Get-KriyaStartupVbsPath $instName
  if (Get-Command schtasks.exe -ErrorAction SilentlyContinue) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $null = & schtasks.exe /Query /TN $taskName 2>$null
      if ($LASTEXITCODE -eq 0) { return 'ScheduledTask' }
    } finally {
      $ErrorActionPreference = $prevEap
    }
  }
  if (Test-Path -LiteralPath $vbsPath) { return 'StartupVBS' }
  'none'
}

function Protect-PrivatePath([string]$targetPath) {
  if (-not (Get-Command icacls.exe -ErrorAction SilentlyContinue)) { return }
  if (-not (Test-Path -LiteralPath $targetPath)) { return }
  $user = "$env:USERDOMAIN\$env:USERNAME"
  if ($user -eq '\') { $user = $env:USERNAME }
  if (-not $user) { return }
  $grant = if (Test-Path -LiteralPath $targetPath -PathType Container) { "${user}:(OI)(CI)F" } else { "${user}:F" }
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $null = & icacls.exe $targetPath /inheritance:r /grant:r $grant 2>$null
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Read-NativeEnvFile([string]$envFile) {
  $h = @{}
  if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) { return $h }
  foreach ($line in (Get-Content -LiteralPath $envFile -ErrorAction SilentlyContinue)) {
    if (-not $line -or $line.StartsWith('#')) { continue }
    $idx = $line.IndexOf('=')
    if ($idx -gt 0) { $h[$line.Substring(0, $idx).Trim()] = $line.Substring($idx + 1) }
  }
  $h
}

function Save-NativeEnvFile([string]$envFile, [string]$instName, [string]$root, [string]$dataBase, [string]$instDir, [int]$portN, [string]$bindAddr, [string]$winGuard, [string[]]$effectiveShares = @()) {
  $agentDir = Join-Path $instDir 'agent'
  $sharedDir = Join-Path $instDir 'shared'
  $logsDir = Join-Path $instDir 'logs'
  foreach ($d in @($instDir, $agentDir, (Join-Path $agentDir '.one'), (Join-Path $agentDir 'state'), $sharedDir, $logsDir)) {
    if (-not (Test-Path -LiteralPath $d)) { $null = New-Item -ItemType Directory -Force -Path $d }
  }
  Protect-PrivatePath (Join-Path $agentDir '.one')
  Protect-PrivatePath (Join-Path $agentDir 'state')

  $lines = @(
    "# Kriya One Native `"$instName`" — generated by kriya-native.ps1 on $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
    'KRIYA_RUNTIME=native'
    'KRIYA_MODE=one'
    "KRIYA_APP_ROOT=$root"
    "KRIYA_ONE_NAME=$instName"
    "KRIYA_ONE_PORT=$portN"
    "KRIYA_ONE_CANVAS_PORT=$($portN + 100)"
    "KRIYA_ONE_BIND=$bindAddr"
    'KRIYA_ONE_NETWORK=host'
    "KRIYA_DIR=$dataBase"
    "KRIYA_AGENT_ROOT=$agentDir"
    "UPA_HOME=$agentDir"
    "KRIYA_SHARED_ROOT=$sharedDir"
    "UPA_SHARED_DIR=$sharedDir"
    "UPA_NODE_MODULES=$(Join-Path $root 'node_modules')"
    "UPA_FILE_ROOTS=$sharedDir"
    "UPA_HOST=$bindAddr"
    "UPA_PORT=$portN"
    "UPA_CANVAS_PORT=$($portN + 100)"
  )
  if ($winGuard) { $lines += "KRIYA_WIN_GUARD_BIN=$winGuard" }
  # NAT-WIN2: @(): no shares arrive as $null, and $null.Count throws under Set-StrictMode -Version 2. That throw ended
  # every `install` without -Share (the installer's, the desktop app's first start) after the logs folder was made but
  # before kriya-one.env was written: an empty logs folder and no backend on a fresh install of 0.4.19.
  if (@($effectiveShares).Count -gt 0) { $lines += "KRIYA_ONE_SHARES=$(@($effectiveShares) -join '|')" }
  if ($Memory) { $lines += "KRIYA_NATIVE_MEMORY_MAX=$Memory" }
  if ($TasksMax -gt 0) { $lines += "KRIYA_NATIVE_TASKS_MAX=$TasksMax" }
  if ($Unguarded) { $lines += 'KRIYA_NATIVE_GUARD=unguarded' }
  if ($NoAgents) { $lines += 'UPA_NO_AGENTS=1' }
  # The installer's -ModelUrl / -Model: the setup's Engine step offers that local model (server/one.ts).
  if ($env:KRIYA_ONE_MODEL_URL) { $lines += "KRIYA_ONE_MODEL_URL=$env:KRIYA_ONE_MODEL_URL" }
  if ($env:KRIYA_ONE_MODEL) { $lines += "KRIYA_ONE_MODEL=$env:KRIYA_ONE_MODEL" }

  $tmp = "$envFile.tmp"
  [IO.File]::WriteAllText($tmp, (($lines -join "`r`n") + "`r`n"), [Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $tmp -Destination $envFile -Force
  Protect-PrivatePath $envFile
}

function Wait-KriyaHealthz([string]$bindAddr, [int]$portN, [int]$maxTries = 30) {
  $url = "http://${bindAddr}:${portN}/healthz"
  for ($i = 0; $i -lt $maxTries; $i++) {
    try {
      $resp = Invoke-RestMethod -UseBasicParsing -Uri $url -TimeoutSec 2 -ErrorAction Stop
      if ($resp -and $resp.PSObject.Properties['ok'] -and $resp.ok -eq $true) { return $resp }
    } catch {}
    Start-Sleep -Milliseconds 400
  }
  $null
}

function Resolve-KriyaAppBrowser {
  if ($env:KRIYA_APP_BROWSER -and (Test-Path -LiteralPath $env:KRIYA_APP_BROWSER -PathType Leaf)) {
    return $env:KRIYA_APP_BROWSER
  }
  $pf = [Environment]::GetEnvironmentVariable('ProgramFiles')
  $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  $local = [Environment]::GetEnvironmentVariable('LOCALAPPDATA')
  $cands = @()
  # 1. Google Chrome
  if ($pf) { $cands += (Join-Path $pf 'Google\Chrome\Application\chrome.exe') }
  if ($pf86) { $cands += (Join-Path $pf86 'Google\Chrome\Application\chrome.exe') }
  if ($local) { $cands += (Join-Path $local 'Google\Chrome\Application\chrome.exe') }
  # 2. Microsoft Edge (pre-installed on every Windows 10/11 PC)
  if ($pf86) { $cands += (Join-Path $pf86 'Microsoft\Edge\Application\msedge.exe') }
  if ($pf) { $cands += (Join-Path $pf 'Microsoft\Edge\Application\msedge.exe') }
  if ($local) { $cands += (Join-Path $local 'Microsoft\Edge\Application\msedge.exe') }
  # 3. Brave
  if ($pf) { $cands += (Join-Path $pf 'BraveSoftware\Brave-Browser\Application\brave.exe') }
  if ($pf86) { $cands += (Join-Path $pf86 'BraveSoftware\Brave-Browser\Application\brave.exe') }
  if ($local) { $cands += (Join-Path $local 'BraveSoftware\Brave-Browser\Application\brave.exe') }
  foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c }
  }
  ''
}

# The Kriya One desktop shell (Electron) the installer puts at {app}\shell\KriyaOne.exe, next to {app}\app.
function Resolve-KriyaDesktopExe([string]$root) {
  $cands = @()
  if ($env:KRIYA_DESKTOP_EXE) { $cands += $env:KRIYA_DESKTOP_EXE }
  if ($root) { $cands += (Join-Path (Split-Path -Parent $root) 'shell\KriyaOne.exe') }
  $cands += (Join-Path (Get-KriyaLocalDataDir) 'One\shell\KriyaOne.exe')
  foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c }
  }
  ''
}

function Open-KriyaAppWindow([string]$url, [string]$instDir) {
  if ($env:KRIYA_OPEN_BROWSER -ne 'default') {
    $browser = Resolve-KriyaAppBrowser
    if ($browser) {
      $uiProfile = Join-Path $instDir 'ui-profile'
      if (-not (Test-Path -LiteralPath $uiProfile)) {
        $null = New-Item -ItemType Directory -Force -Path $uiProfile
      }
      $argsList = @(
        "--app=$url",
        "--user-data-dir=$uiProfile",
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window'
      )
      Start-Process -FilePath $browser -ArgumentList (Quote-WinArgs $argsList)
      return
    }
  }
  Start-Process $url
}

function Test-KriyaPortFree([string]$bindAddr, [int]$portN) {
  try {
    $ip = [System.Net.IPAddress]::Parse($bindAddr)
    $listener = [System.Net.Sockets.TcpListener]::new($ip, $portN)
    $listener.Start()
    $listener.Stop()
    return $true
  } catch {
    return $false
  }
}

function Find-FreeKriyaPortPair([string]$bindAddr, [int]$startPort, [string]$dataBase, [string]$excludeName) {
  $used = @{}
  if ($dataBase -and (Test-Path -LiteralPath $dataBase -PathType Container)) {
    foreach ($dir in (Get-ChildItem -LiteralPath $dataBase -Directory -ErrorAction SilentlyContinue)) {
      if ($dir.Name -eq $excludeName) { continue }
      $ef = Join-Path $dir.FullName 'kriya-one.env'
      if (Test-Path -LiteralPath $ef -PathType Leaf) {
        $ev = Read-NativeEnvFile $ef
        if ($ev.ContainsKey('KRIYA_ONE_PORT') -and $ev['KRIYA_ONE_PORT'] -match '^\d+$') {
          $p = [int]$ev['KRIYA_ONE_PORT']
          $used[$p] = $true
          $used[$p + 100] = $true
        }
      }
    }
  }
  for ($i = 0; $i -lt 50; $i++) {
    $cand = $startPort + $i
    $canvas = $cand + 100
    if ($canvas -gt 65535) { break }
    if ($used.ContainsKey($cand) -or $used.ContainsKey($canvas)) { continue }
    if ((Test-KriyaPortFree $bindAddr $cand) -and (Test-KriyaPortFree $bindAddr $canvas)) {
      return $cand
    }
  }
  Die "could not find a free port pair starting at $startPort on $bindAddr"
}

# NAT-WIN2: a pid file left by a killed supervisor (its finally never ran) may name a pid Windows has given to an
# unrelated process since: only Kriya's own process kinds count (else start says "already running" forever, and
# stop would kill a stranger).
function Get-RunningPid([string]$pidFile) {
  if (-not (Test-Path -LiteralPath $pidFile -PathType Leaf)) { return $null }
  $raw = (Get-Content -LiteralPath $pidFile -Raw -ErrorAction SilentlyContinue)
  if (-not $raw -or $raw.Trim() -notmatch '^\d+$') { return $null }
  $pidNum = [int]$raw.Trim()
  $proc = Get-Process -Id $pidNum -ErrorAction SilentlyContinue
  if (-not $proc) { return $null }
  $kinds = @('node', 'powershell', 'pwsh', 'kriya-win-guard')
  if ($proc.ProcessName -in $kinds) { return $proc }
  # (Linux names node's main thread "MainThread": its program's name counts too; pwsh runs this in the tests.)
  $exe = $null
  try { $exe = $proc.Path } catch {}
  if ($exe -and [IO.Path]::GetFileNameWithoutExtension($exe) -in $kinds) { return $proc }
  $null
}

# A process's command line: CIM on Windows, /proc elsewhere (pwsh in the tests); '' when it can't be read.
function Get-KriyaCommandLine([int]$id) {
  try { $cl = (Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop).CommandLine; if ($cl) { return [string]$cl } } catch {}
  $f = "/proc/$id/cmdline"
  if (Test-Path -LiteralPath $f) { try { return ([IO.File]::ReadAllText($f) -replace "`0", ' ').Trim() } catch {} }
  ''
}

# The supervisor of this script (powershell ... kriya-native[.ps1] supervise), not some other PowerShell that got its pid.
function Test-KriyaSupervisorProcess($proc) {
  if (-not $proc -or ($proc.ProcessName -notin @('powershell', 'pwsh'))) { return $false }
  $cl = Get-KriyaCommandLine $proc.Id
  if (-not $cl) { return $true } # no command line here: the process kind is all there is to go on
  $selfLeaf = if ($PSCommandPath) { Split-Path -Leaf $PSCommandPath } else { '' }
  return (($cl -like '*kriya-native*' -or ($selfLeaf -and $cl -like "*$selfLeaf*")) -and $cl -like '* supervise *')
}

# NAT-HOST2: the server a pid file names, not a program that got its pid since: node (or kriya-win-guard) running
# native-start.mjs or server/main.ts.
function Test-KriyaServerProcess($proc) {
  if (-not $proc) { return $false }
  $cl = Get-KriyaCommandLine $proc.Id
  if (-not $cl) { return ($proc.ProcessName -in @('node', 'kriya-win-guard')) }
  return ($cl -match 'native-start\.mjs|server[\\/]main\.ts')
}

# NAT-HANG1 + NAT-HOST2: a frozen backend (suspended, or its event loop stuck) goes with everything under it: the
# supervisor, native-start.mjs and the server it runs. Not taskkill /T: it follows parent ids, and a parent that ended
# long ago may have left its id to one of these (oldwindows 13 Dec: a Kriya Host task job died with the stop that
# ran from it). A child counts only when it started after its parent. Deepest first, then the process itself.
function Get-KriyaProcessTable {
  try {
    return @(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ Id = [int]$_.ProcessId; Parent = [int]$_.ParentProcessId; Start = $_.CreationDate } })
  } catch {}
  # pwsh on Linux/macOS (the tests): Get-Process has Parent and StartTime there.
  @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
      $pp = 0; $st = $null
      try { if ($_.Parent) { $pp = [int]$_.Parent.Id }; $st = $_.StartTime } catch {}
      [pscustomobject]@{ Id = [int]$_.Id; Parent = $pp; Start = $st }
    })
}
function Get-KriyaDescendantPids([int]$id, $table) {
  $byId = @{}
  foreach ($p in $table) { $byId[$p.Id] = $p }
  $out = New-Object System.Collections.Generic.List[int]
  $todo = New-Object System.Collections.Generic.Queue[int]
  $todo.Enqueue($id)
  while ($todo.Count -gt 0) {
    $cur = $todo.Dequeue()
    $cs = if ($byId.ContainsKey($cur)) { $byId[$cur].Start } else { $null }
    foreach ($p in $table) {
      if ($p.Parent -ne $cur -or $p.Id -eq $cur -or $out.Contains($p.Id)) { continue }
      if ($cs -and $p.Start -and $p.Start -lt $cs) { continue } # older than its "parent": that id was reused
      $out.Add($p.Id)
      $todo.Enqueue($p.Id)
    }
  }
  $out
}
function Stop-KriyaProcessTree([int]$id) {
  $kids = @(Get-KriyaDescendantPids $id (Get-KriyaProcessTable))
  [array]::Reverse($kids)
  foreach ($k in $kids) { Stop-Process -Id $k -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
}

# The web browser tool's helper (tools\web-browser\lib\browserd.mjs, and guard.mjs) is detached and runs on the app's own
# node.exe: left running, it made an update or an uninstall of Kriya fail on files in use. Chromium ends by itself when
# its pipe to browserd closes, so its profile is written out.
function Stop-KriyaBrowserHelper([string]$instDir) {
  $state = Join-Path $instDir 'agent\tool-data\web-browser'
  foreach ($f in @('browserd\browserd.json', 'guard.pid')) {
    try {
      $t = [IO.File]::ReadAllText((Join-Path $state $f)).Trim()
      $id = if ($f -like '*.json') { [int](ConvertFrom-Json $t).pid } else { [int]$t }
      if ((Get-KriyaCommandLine $id) -notmatch 'web-browser[\\/]lib[\\/](browserd|guard)\.mjs') { continue }
      Write-KriyaNativeLog "stop: the web browser's helper (pid $id) is stopped"
      Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    } catch {}
  }
}

# NAT-HANG1: who still listens on the port once the pid files' trees are gone (an orphaned server). Windows: netstat.
function Get-KriyaPortOwnerPids([int]$portN) {
  if (-not (Get-Command netstat.exe -ErrorAction SilentlyContinue)) { return @() }
  @(& netstat.exe -ano -p TCP 2>$null | ForEach-Object { if ($_ -match "^\s*TCP\s+\S+:$portN\s+\S+\s+LISTENING\s+(\d+)\s*$") { [int]$Matches[1] } } | Where-Object { $_ -gt 0 } | Sort-Object -Unique)
}

# ---------------------------------------------------------------- Commands

function Invoke-KriyaNative {
  if ($Help -or $Command -in @('help', '-h', '--help', '')) {
    Write-Host (Get-KriyaNativeUsage)
    return
  }
  if ($Command -notin @('install', 'start', 'supervise', 'open', 'stop', 'restart', 'status', 'logs', 'check', 'uninstall', 'recover')) {
    Die "unknown command '$Command' (run with -Help)"
  }
  if ($Name -cnotmatch '^[a-z0-9][a-z0-9-]{0,30}$') { Die "invalid -Name '$Name' (a-z, 0-9, -, up to 31 chars)" }
  if ($Port -lt 1024 -or $Port -gt 65000) { Die "invalid -Port '$Port' (must be 1024..65000)" }

  $dataBase = Trim-KriyaPathSep $(if ($Data) { [IO.Path]::GetFullPath($Data) } else { Join-Path (Get-KriyaHomeDir) 'Kriya' })
  $instDir = Join-Path $dataBase $Name
  $envFile = Join-Path $instDir 'kriya-one.env'
  $oldEnv = Read-NativeEnvFile $envFile
  # 0.5.0: Kriya One 0.4 (the image-based install) keeps the same kriya-one.env (KRIYA_ONE_IMAGE, no KRIYA_RUNTIME=native)
  # and port. Never rewrite, start, stop or remove such an instance.
  if ($Command -notin @('status', 'logs', 'check') -and $oldEnv.ContainsKey('KRIYA_ONE_IMAGE') -and $oldEnv['KRIYA_RUNTIME'] -ne 'native') {
    Die "$instDir belongs to Kriya One 0.4 (the image-based install, port $($oldEnv['KRIYA_ONE_PORT'])); this won't change or reuse it. To keep both, use another name (-Name kriya). To move over: remove it (kriya-one uninstall; its files stay), move $instDir aside (e.g. to $instDir-0.4; your memory files stay in its data/master/memory), run this again, then sign in again."
  }
  $pidFile = Join-Path $instDir 'kriya-native.pid'
  $supPidFile = Join-Path $instDir 'kriya-supervisor.pid'
  $logFile = Join-Path $instDir 'logs\server.log'
  $errLogFile = Join-Path $instDir 'logs\server.err.log'

  if ($Command -in @('install', 'start', 'supervise', 'stop', 'restart', 'recover', 'uninstall')) {
    $script:KriyaNativeLog = Join-Path $instDir 'logs\kriya-native.log'
    $flags = @(@{ NoAutoStart = $NoAutoStart; NoStart = $NoStart; NoWait = $NoWait; Unguarded = $Unguarded; NoAgents = $NoAgents }.GetEnumerator() | Where-Object { $_.Value } | ForEach-Object { "-$($_.Key)" } | Sort-Object) -join ' '
    Write-KriyaNativeLog "$(Get-KriyaSelfName) $Command -Name $Name -Data $dataBase -AppRoot $AppRoot $flags (user $env:USERNAME, PowerShell $($PSVersionTable.PSVersion))"
    # NAT-HANG1: the desktop shell looks for this line: an "exit 0" without it is a PowerShell that never ran the script.
    [Console]::Out.WriteLine("kriya-native: ran $Command (pid $PID)")
  }

  $saved = Read-NativeEnvFile $envFile
  $effectiveShares = @(Resolve-EffectiveShares $Share $saved)
  $root = Resolve-KriyaAppRoot $(if ($AppRoot) { $AppRoot } elseif ($saved.ContainsKey('KRIYA_APP_ROOT')) { $saved['KRIYA_APP_ROOT'] } else { '' })
  if (-not $PSBoundParameters.ContainsKey('Port') -and $saved.ContainsKey('KRIYA_ONE_PORT')) { $Port = [int]$saved['KRIYA_ONE_PORT'] }
  if (-not $PSBoundParameters.ContainsKey('Bind') -and $saved.ContainsKey('KRIYA_ONE_BIND')) { $Bind = $saved['KRIYA_ONE_BIND'] }
  $nodeBin = Resolve-KriyaNodeBin $root $dataBase
  $winGuard = Resolve-KriyaWinGuardBin $root

  switch ($Command) {
    'recover' {
      $null = Restore-KriyaInterruptedUpdate $root $instDir
      if (-not $root -or -not (Test-Path -LiteralPath (Join-Path $root 'server\main.ts') -PathType Leaf)) { Die "no Kriya One app in $(if ($root) { $root } else { '(unknown: pass -AppRoot DIR)' }) nor in its .prev backup" }
      Note "app: $root"
    }

    'check' {
      if (-not $root) { Die 'cannot locate Kriya One app root (pass -AppRoot DIR)' }
      if (-not $nodeBin) { Die "Node.js >= 24 is required (run '$(Get-KriyaSelfName) install' to auto-download standalone Node.js 24 into $dataBase\engine\node)" }
      $null = Enable-KriyaNodeStripTypes $nodeBin
      $env:KRIYA_WIN_GUARD_BIN = $winGuard
      & $nodeBin (Join-Path $root 'scripts\native-start.mjs') --name $Name --data $dataBase --check
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }

    'supervise' {
      # L3 & L12: lightweight foreground supervisor loop used by both `start` and logon auto-start.
      # Writes pidfiles consistently, respawns on exit 75 (requested restart) or unexpected crash with backoff,
      # and stops cleanly on exit 0 or exit 78 (duplicate instance / EADDRINUSE).
      if (-not $root) { Die 'cannot locate Kriya One app root (pass -AppRoot DIR)' }
      $null = Restore-KriyaInterruptedUpdate $root $instDir
      $nodeBin = Ensure-KriyaNodeBin $root $dataBase
      $logsDir = Split-Path -Parent $logFile
      if (-not (Test-Path -LiteralPath $logsDir)) { $null = New-Item -ItemType Directory -Force -Path $logsDir }
      foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
      $stripFlags = Enable-KriyaNodeStripTypes $nodeBin
      if ($winGuard) { $env:KRIYA_WIN_GUARD_BIN = $winGuard }
      $env:KRIYA_WIN_SUPERVISED = '1'

      [IO.File]::WriteAllText($supPidFile, "$PID`r`n", [Text.UTF8Encoding]::new($false))
      $entry = Join-Path $root 'scripts\native-start.mjs'
      $nodeArgs = @($stripFlags + @($entry, '--name', $Name, '--port', "$Port", '--bind', $Bind, '--data', $dataBase))
      if ($Unguarded -or $saved['KRIYA_NATIVE_GUARD'] -eq 'unguarded') { $nodeArgs += '--unguarded' }
      if ($NoAgents -or $saved['UPA_NO_AGENTS'] -eq '1') { $nodeArgs += '--no-agents' }
      if ($Memory) { $nodeArgs += @('--memory', $Memory) }
      if ($TasksMax -gt 0) { $nodeArgs += @('--tasks-max', "$TasksMax") }
      foreach ($s in $effectiveShares) { $nodeArgs += @('--share', $s) }
      $nodeArgs = Quote-WinArgs $nodeArgs

      $backoffSec = 2
      try {
        while ($true) {
          $startedAt = Get-Date
          $null = Restore-KriyaInterruptedUpdate $root $instDir
          # NAT-UPG1: run from the instance folder, never the app folder an upgrade replaces (Windows would refuse to
          # move a folder a process runs in, so the updater's swap would fail).
          # NAT-VOX1: the redirect below truncates: the previous run's logs move aside first (server.1.log).
          Move-KriyaRunLog $logFile
          Move-KriyaRunLog $errLogFile
          # (-WindowStyle exists only on Windows; pwsh on Linux/macOS runs this loop in the tests.)
          $hide = if ($PSVersionTable.PSEdition -eq 'Desktop' -or $IsWindows) { @{ WindowStyle = 'Hidden' } } else { @{} }
          $proc = Start-Process -FilePath $nodeBin -ArgumentList $nodeArgs -WorkingDirectory $instDir @hide -RedirectStandardOutput $logFile -RedirectStandardError $errLogFile -PassThru
          # NAT-VOX1: without its handle taken now, a Start-Process process's ExitCode reads empty once it has exited
          # (oldwindows: "exited with code  after 2610 s"), and 75 (a requested restart) looked like a crash.
          $null = $proc.Handle
          [IO.File]::WriteAllText($pidFile, "$($proc.Id)`r`n", [Text.UTF8Encoding]::new($false))
          Write-KriyaNativeLog "supervisor: started node (pid $($proc.Id)): $nodeBin $($nodeArgs -join ' ')"
          $proc.WaitForExit()
          $code = $proc.ExitCode
          if ($null -eq $code) { $code = 'unknown' }
          Write-KriyaNativeLog "supervisor: node (pid $($proc.Id)) exited with code $code after $([int]((Get-Date) - $startedAt).TotalSeconds) s"
          if ($code -eq 0 -or $code -eq 78) { break }
          if ($code -eq 75) {
            $backoffSec = 2
            Start-Sleep -Milliseconds 300
            continue
          }
          if (((Get-Date) - $startedAt).TotalSeconds -ge 60) { $backoffSec = 2 }
          Start-Sleep -Seconds $backoffSec
          $backoffSec = [Math]::Min(10, $backoffSec * 2)
        }
      } finally {
        if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $supPidFile) { Remove-Item -LiteralPath $supPidFile -Force -ErrorAction SilentlyContinue }
      }
    }

    'start' {
      if (-not $root) { Die 'cannot locate Kriya One app root (pass -AppRoot DIR)' }
      $null = Restore-KriyaInterruptedUpdate $root $instDir
      $nodeBin = Ensure-KriyaNodeBin $root $dataBase
      $existing = Get-RunningPid $pidFile
      if ($existing) {
        Note "kriya-one ($Name) is already running (pid $($existing.Id))"
        return
      }
      $logsDir = Split-Path -Parent $logFile
      # NAT-WIN2: a supervisor that is still bringing Node up (the installer's start, the logon task, a first click)
      # is this start: a second one would only race it for the port.
      $startingSup = Get-RunningPid $supPidFile
      if ($startingSup -and (Test-KriyaSupervisorProcess $startingSup)) {
        Note "kriya-one ($Name) is already starting (supervisor pid $($startingSup.Id)); logs: $logFile"
        if ($NoWait) { return }
        if (Wait-KriyaHealthz $Bind $Port) {
          Say "Kriya One Native `"$Name`" is running: http://${Bind}:${Port} (canvas http://${Bind}:$($Port + 100))"
          return
        }
        Warn "the supervisor (pid $($startingSup.Id)) is running, but http://${Bind}:${Port}/healthz did not answer yet (check logs: $logFile)"
        exit 1
      }
      if (-not (Test-Path -LiteralPath $logsDir)) { $null = New-Item -ItemType Directory -Force -Path $logsDir }

      $selfScript = Get-KriyaSelfScript $root
      $psExe = (Get-Command powershell.exe -ErrorAction SilentlyContinue)
      # (pwsh on Linux/macOS runs start in the tests: the supervisor is that same pwsh, without -WindowStyle.)
      $onWin = $PSVersionTable.PSEdition -eq 'Desktop' -or $IsWindows
      $psBin = if ($psExe) { $psExe.Source } elseif (-not $onWin) { (Get-Process -Id $PID).Path } else { 'powershell.exe' }
      $hideArg = if ($onWin) { @('-WindowStyle', 'Hidden') } else { @() }
      $hide = if ($onWin) { @{ WindowStyle = 'Hidden' } } else { @{} }
      $supTail = @('supervise', '-Name', $Name, '-Port', "$Port", '-Bind', $Bind, '-Data', $dataBase, '-AppRoot', $root)
      if ($Unguarded -or $saved['KRIYA_NATIVE_GUARD'] -eq 'unguarded') { $supTail += '-Unguarded' }
      if ($NoAgents -or $saved['UPA_NO_AGENTS'] -eq '1') { $supTail += '-NoAgents' }
      if ($Memory) { $supTail += @('-Memory', $Memory) }
      if ($TasksMax -gt 0) { $supTail += @('-TasksMax', "$TasksMax") }
      foreach ($s in $effectiveShares) { $supTail += @('-Share', $s) }
      if ($selfScript -like '*.ps1') {
        $supArgs = @(@('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass') + $hideArg + @('-File', $selfScript) + $supTail)
      } else {
        $sqSelf = $selfScript -replace "'", "''"
        $tailStr = ($supTail | ForEach-Object { if ($_ -match "^-|^[A-Za-z0-9._-]+$") { $_ } else { "'" + ($_ -replace "'", "''") + "'" } }) -join ' '
        $supArgs = @(@('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass') + $hideArg + @('-Command', "& ([scriptblock]::Create((Get-Content -LiteralPath '$sqSelf' -Raw))) $tailStr"))
      }
      $supArgs = Quote-WinArgs $supArgs

      if (-not (Test-Path -LiteralPath $instDir)) { $null = New-Item -ItemType Directory -Force -Path $instDir }
      $supProc = Start-Process -FilePath $psBin -ArgumentList $supArgs -WorkingDirectory $instDir @hide -PassThru
      [IO.File]::WriteAllText($supPidFile, "$($supProc.Id)`r`n", [Text.UTF8Encoding]::new($false))
      Write-KriyaNativeLog "start: launched supervisor (pid $($supProc.Id)): $psBin $($supArgs -join ' ')"
      if ($NoWait) {
        Note "Kriya One Native `"$Name`" is starting (supervisor pid $($supProc.Id)): http://${Bind}:${Port} (logs: $logFile)"
        return
      }

      $hz = Wait-KriyaHealthz $Bind $Port
      if ($hz) {
        Say "Kriya One Native `"$Name`" is running: http://${Bind}:${Port} (canvas http://${Bind}:$($Port + 100))"
      } else {
        Warn "started supervisor (pid $($supProc.Id)), but http://${Bind}:${Port}/healthz did not answer yet (check logs: $logFile)"
        exit 1
      }
    }

    'stop' {
      $proc = Get-RunningPid $pidFile
      $supProc = Get-RunningPid $supPidFile
      # L4: request graceful HTTP shutdown first so state flushes and children exit cleanly before taskkill fallback.
      $gracefulSent = Invoke-GracefulShutdown $Bind $Port $instDir
      if ($gracefulSent) {
        for ($i = 0; $i -lt 25; $i++) {
          $stillServer = Get-RunningPid $pidFile
          $stillSup = Get-RunningPid $supPidFile
          if (-not $stillServer -and -not $stillSup) { break }
          Start-Sleep -Milliseconds 200
        }
      }
      $prevEap = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      try {
        foreach ($p in @((Get-RunningPid $supPidFile), (Get-RunningPid $pidFile))) {
          if (-not $p -or $p.HasExited) { continue }
          # NAT-HOST2: a pid file a killed supervisor left may name a program that got that pid since: never touched.
          $ours = if ($p.ProcessName -in @('powershell', 'pwsh')) { Test-KriyaSupervisorProcess $p } else { Test-KriyaServerProcess $p }
          if (-not $ours) {
            Write-KriyaNativeLog "stop: pid $($p.Id) ($($p.ProcessName)) in a pid file is not Kriya's (its id was reused): left alone"
            continue
          }
          Write-KriyaNativeLog "stop: killing pid $($p.Id) ($($p.ProcessName)) and everything under it"
          Stop-KriyaProcessTree $p.Id
        }
        foreach ($o in @(Get-KriyaPortOwnerPids $Port)) {
          $op = Get-Process -Id $o -ErrorAction SilentlyContinue
          if (-not $op -or -not (Test-KriyaServerProcess $op)) { continue }
          Write-KriyaNativeLog "stop: pid $o ($($op.ProcessName)) still listened on port ${Port}: killed"
          Stop-KriyaProcessTree $o
        }
      } finally {
        $ErrorActionPreference = $prevEap
      }
      Stop-KriyaBrowserHelper $instDir
      if ($proc -or $supProc -or $gracefulSent) {
        Note "stopped native instance $Name"
      }
      if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue }
      if (Test-Path -LiteralPath $supPidFile) { Remove-Item -LiteralPath $supPidFile -Force -ErrorAction SilentlyContinue }
    }

    'restart' {
      $Command = 'stop'; Invoke-KriyaNative
      $Command = 'start'; Invoke-KriyaNative
      Install-KriyaBrowser $root $nodeBin $instDir -Background:$NoWait
    }

    'status' {
      $proc = Get-RunningPid $pidFile
      $autoStart = Get-KriyaAutoStartMode $Name
      $hz = $null
      try { $hz = Invoke-RestMethod -UseBasicParsing -Uri "http://${Bind}:${Port}/healthz" -TimeoutSec 2 -ErrorAction Stop } catch {}
      $rssMb = if ($proc) { [math]::Round($proc.WorkingSet64 / 1MB, 1) } else { $null }
      if ($Json) {
        [ordered]@{
          name      = $Name
          runtime   = 'native'
          platform  = 'win32'
          data      = $instDir
          panelUrl  = "http://${Bind}:${Port}"
          canvasUrl = "http://${Bind}:$($Port + 100)"
          running   = [bool]$proc
          pid       = if ($proc) { $proc.Id } else { $null }
          rssMb     = $rssMb
          autoStart = $autoStart
          winGuard  = if ($winGuard) { $winGuard } else { $null }
          health    = $hz
        } | ConvertTo-Json -Depth 4 -Compress
        return
      }
      Note "Instance:   $Name (runtime: native)"
      Note "Data:       $instDir"
      Note "Panel:      http://${Bind}:${Port}  (canvas: http://${Bind}:$($Port + 100))"
      Note "Auto-start: $autoStart"
      Note "WinGuard:   $(if ($winGuard) { $winGuard } else { 'missing (degraded)' })"
      if ($proc) { Note "Process:    running (pid $($proc.Id), WorkingSet ${rssMb} MB)" }
      else { Note 'Process:    stopped' }
      if ($hz) { Note "Health:     $(ConvertTo-Json -InputObject $hz -Compress)" }
    }

    'logs' {
      if (-not (Test-Path -LiteralPath $logFile -PathType Leaf)) {
        Note "no logs found for $Name ($logFile)"
        return
      }
      if ($Follow) { Get-Content -LiteralPath $logFile -Tail 100 -Wait }
      else { Get-Content -LiteralPath $logFile -Tail 100 }
    }

    'open' {
      # Installed desktop app: KriyaOne.exe starts Kriya itself (splash while it comes up) and is single-instance, so
      # opening it again only brings its window back. CLI-only installs fall back to a browser app window below.
      $desktopExe = Resolve-KriyaDesktopExe $root
      if ($desktopExe -and $env:KRIYA_OPEN_BROWSER -ne 'default') {
        Start-Process -FilePath $desktopExe -WorkingDirectory (Split-Path -Parent $desktopExe)
        return
      }
      # Wait until an in-flight install/start answers /healthz (or start it if not running yet), then open standalone app window.
      $hz = Wait-KriyaHealthz $Bind $Port 5
      if (-not $hz) {
        $existing = Get-RunningPid $pidFile
        if (-not $existing) {
          $Command = 'start'
          Invoke-KriyaNative
        } else {
          $hz = Wait-KriyaHealthz $Bind $Port 110
        }
      }
      Open-KriyaAppWindow "http://${Bind}:${Port}/" $instDir
    }

    'install' {
      if (-not $root) { Die 'cannot locate Kriya One app root (pass -AppRoot DIR)' }
      $nodeBin = Ensure-KriyaNodeBin $root $dataBase
      $null = Enable-KriyaNodeStripTypes $nodeBin
      Install-KriyaAppDeps $root $nodeBin
      # O6: Detect port collision when installing a second named instance without explicit -Port.
      if (-not $PSBoundParameters.ContainsKey('Port') -and -not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
        $pickedPort = Find-FreeKriyaPortPair $Bind $Port $dataBase $Name
        if ($pickedPort -ne $Port) {
          Note "port $Port is already in use; selected free port pair $pickedPort / $($pickedPort + 100) for $Name"
          $Port = $pickedPort
        }
      }
      Save-NativeEnvFile $envFile $Name $root $dataBase $instDir $Port $Bind $winGuard $effectiveShares
      if (-not $NoAutoStart) {
        $mode = Install-KriyaNativeAutoStart $Name $nodeBin $root $dataBase $Port $Bind $effectiveShares
        Write-KriyaNativeLog "install: auto-start $mode"
      }
      if ($NoStart) {
        Install-KriyaBrowser $root $nodeBin $instDir -Background
        Say "Kriya One Native `"$Name`" is installed in $instDir (not started: Kriya One starts it when it opens)."
        return
      }
      $Command = 'start'
      Invoke-KriyaNative
      Install-KriyaBrowser $root $nodeBin $instDir -Background:$NoWait
    }

    'uninstall' {
      $Command = 'stop'; Invoke-KriyaNative
      Uninstall-KriyaNativeAutoStart $Name $instDir
      if ($Purge) {
        $script:KriyaNativeLog = '' # the log lives in the folder about to go
        Start-Sleep -Milliseconds 250
        if (Test-Path -LiteralPath $instDir) { Remove-Item -LiteralPath $instDir -Recurse -Force }
        Say "Kriya One Native `"$Name`" uninstalled and data removed ($instDir)."
      } else {
        Say "Kriya One Native `"$Name`" uninstalled. Data preserved in $instDir."
      }
    }
  }
}

if ($MyInvocation.InvocationName -ne '.') {
  try {
    Invoke-KriyaNative
  } catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    Write-KriyaNativeLog "failed: $($_.Exception.Message) $($_.InvocationInfo.PositionMessage -replace '\s+', ' ')"
    exit 1
  }
}
