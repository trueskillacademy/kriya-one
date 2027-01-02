# D13 Phase 3 · Unsigned Windows Native Installer Packager
# Bundles:
#   1. Portable Node.js Windows x64 runtime (verified against official nodejs.org SHASUMS256.txt)
#   2. Kriya One app + production node_modules
#   3. Go Win32 guard helper (kriya-win-guard.exe)
#   4. Kriya One desktop shell (NAT-SHELL1): the pinned Electron win32-x64 release (MIT, SHA-256 verified against the
#      pin below AND the release's SHASUMS256.txt) as shell\KriyaOne.exe, with desktop\ in shell\resources\app
#   5. Start Menu / Desktop shortcuts to shell\KriyaOne.exe via Inno Setup (ISCC.exe)
#
# Staging layout ({app} after install):
#   shell\KriyaOne.exe, shell\resources\app\   the desktop shell (taskbar + system tray icon, single window)
#   app\                                       the Kriya One server + production node_modules
#   runtime\node\                              Node.js 24 + npm for the server and workers
#   bin\kriya-win-guard.exe, bin\kriya-one-native.cmd
#
# Output:
#   <OutDir>\KriyaOne-Setup-<version>-x64-unsigned.exe
#   <OutDir>\SHA256SUMS
#
# Usage:
#   pwsh -File scripts\package-windows-native.ps1 [-Version 0.4.19] [-NodeVersion 24.24.0] [-ElectronVersion 45.7.0] [-OutDir dist\windows-native]
#        [-Flavor release|lab]
#
# Flavours (NAT-SEC2 / NAT-TEST1, REPORT nat-sim-vs-real-gaps §6): the same code either way.
#   release (default)  KriyaOne-Setup-<v>-x64-unsigned.exe; Electron fuses RunAsNode, EnableNodeOptionsEnvironmentVariable,
#                      EnableNodeCliInspectArguments OFF (scripts/electron-fuses.mjs); the stage is checked by
#                      scripts/release-no-test-hooks.mjs, which also writes <exe>.no-test-hooks.json for scripts/release.mjs.
#   lab                KriyaOneLab-Setup-<v>-x64-unsigned.exe: "Kriya One Lab" (shell\KriyaOneLab.exe, AUMID
#                      in.getkriya.one.lab, %LOCALAPPDATA%\Programs\Kriya One Lab, instance lab in %USERPROFILE%\KriyaLab,
#                      port 8830, task KriyaOneNative-lab; scripts/windows-lab-iss.mjs), shell\resources\app\lab-flavor.json,
#                      the control sidecar in app\lab\sidecar. KRIYA_BUILD_FLAVOR=lab is the same as -Flavor lab.

[CmdletBinding()]
param(
  [string]$Version = '',
  [string]$NodeVersion = '',
  [string]$ElectronVersion = '',
  [string]$OutDir = '',
  [string]$WinGuardBin = '',
  [switch]$SkipNodeDownload,
  [switch]$SkipProgTools,
  [switch]$SkipElectronDownload,
  [switch]$SkipIscc,
  [ValidateSet('release', 'lab')]
  [string]$Flavor = $(if ($env:KRIYA_BUILD_FLAVOR) { $env:KRIYA_BUILD_FLAVOR } else { 'release' })
)

# Electron pin: the official v45.7.0 release's SHASUMS256.txt line for electron-v45.7.0-win32-x64.zip.
$DefaultElectronVersion = '45.7.0'
$ElectronSha256Win32X64 = '911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82'

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$RepoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $Version) {
  $Version = (Get-Content -LiteralPath (Join-Path $RepoRoot 'VERSION') -Raw).Trim()
}
if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
  throw "package-windows-native: invalid version '$Version'"
}
if (-not $NodeVersion) {
  # Default to the active Node 24.x version when running on Node >= 24, else pinned 24.24.0 LTS.
  $nv = ''
  if (Get-Command node -ErrorAction SilentlyContinue) {
    $raw = (& node -v 2>$null)
    if ("$raw" -match '^v(24\.\d+\.\d+)$') { $nv = $Matches[1] }
  }
  $NodeVersion = if ($nv) { $nv } else { '24.24.0' }
}
if (-not $ElectronVersion) { $ElectronVersion = $DefaultElectronVersion }
$ElectronVersion = $ElectronVersion.TrimStart('v')
if ($ElectronVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
  throw "package-windows-native: invalid Electron version '$ElectronVersion'"
}
if (-not $OutDir) { $OutDir = Join-Path $RepoRoot 'dist\windows-native' }
$OutDir = [IO.Path]::GetFullPath($OutDir)
$StageDir = Join-Path $OutDir 'stage'
$StageApp = Join-Path $StageDir 'app'
$StageBin = Join-Path $StageDir 'bin'
$StageNode = Join-Path $StageDir 'runtime\node'
$StageShell = Join-Path $StageDir 'shell'
$StageShellApp = Join-Path $StageShell 'resources\app'
$ShellExeName = if ($Flavor -eq 'lab') { 'KriyaOneLab.exe' } else { 'KriyaOne.exe' }

Write-Host "== Packaging Kriya One Native Windows x64 (unsigned) v$Version (Node v$NodeVersion, Electron v$ElectronVersion, $Flavor)" -ForegroundColor Cyan

if (Test-Path -LiteralPath $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force }
foreach ($d in @($OutDir, $StageApp, $StageBin, $StageNode, $StageShell)) {
  $null = New-Item -ItemType Directory -Force -Path $d
}

# ---------------------------------------------------------------- 1. Build or copy kriya-win-guard.exe
$guardOut = Join-Path $StageBin 'kriya-win-guard.exe'
if ($WinGuardBin -and (Test-Path -LiteralPath $WinGuardBin -PathType Leaf)) {
  Copy-Item -LiteralPath $WinGuardBin -Destination $guardOut -Force
} else {
  $hostDir = Join-Path $RepoRoot 'host'
  Write-Host "+ Building kriya-win-guard.exe (windows/amd64)..."
  Push-Location $hostDir
  try {
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'windows'
    $env:GOARCH = 'amd64'
    & go build -trimpath -ldflags "-s -w" -o $guardOut ./cmd/kriya-win-guard
    if ($LASTEXITCODE -ne 0) { throw "go build kriya-win-guard.exe failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

# ---------------------------------------------------------------- 2. Write CLI wrapper bin\kriya-one-native.cmd
$cmdWrapper = @(
  '@echo off'
  'setlocal'
  'set "KRIYA_APP_ROOT=%~dp0..\app"'
  'set "KRIYA_NODE_BIN=%~dp0..\runtime\node\node.exe"'
  'set "KRIYA_WIN_GUARD_BIN=%~dp0kriya-win-guard.exe"'
  'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%KRIYA_APP_ROOT%\deploy\one\kriya-native.ps1" %*'
) -join "`r`n"
[IO.File]::WriteAllText((Join-Path $StageBin 'kriya-one-native.cmd'), ($cmdWrapper + "`r`n"), [Text.UTF8Encoding]::new($false))

# ---------------------------------------------------------------- 3. Stage Kriya One application files
# NAT-PKG1: host\install (Add machine's install.sh / install.ps1, served at /host/: server/hosts/config.ts hostScripts).
$appDirs = @('server', 'web', 'bin', 'tools', 'scripts', 'templates', 'brands', 'deploy\one', 'host\install')
$appFiles = @('package.json', 'package-lock.json', 'VERSION', 'LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.md', 'README.md')

foreach ($d in $appDirs) {
  $src = Join-Path $RepoRoot $d
  if (Test-Path -LiteralPath $src) {
    $dst = Join-Path $StageApp $d
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst)
    Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
  }
}
foreach ($f in $appFiles) {
  $src = Join-Path $RepoRoot $f
  if (Test-Path -LiteralPath $src -PathType Leaf) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $StageApp $f) -Force
  }
}
# NAT-UPG2: app\BUILD_ID = <version>+<commit>[.dirty].<UTC time> (KRIYA_BUILD_ID to set it): /healthz reports it, and
# KriyaOne.exe restarts a backend whose build is not its own app's (kriya-native.ps1 restart).
$buildId = "$env:KRIYA_BUILD_ID"
if (-not $buildId) {
  $sha = ''
  if (Get-Command git -ErrorAction SilentlyContinue) { $sha = "$(& git -C $RepoRoot rev-parse --short=12 HEAD 2>$null)".Trim() }
  if (-not $sha) { $sha = 'nogit' }
  elseif ("$(& git -C $RepoRoot status --porcelain --untracked-files=no 2>$null)".Trim()) { $sha = "$sha.dirty" }
  $buildId = "$Version+$sha.$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ'))"
}
[IO.File]::WriteAllText((Join-Path $StageApp 'BUILD_ID'), "$buildId`n", [Text.UTF8Encoding]::new($false))

# Install production-only node_modules into staged app (fast, clean, zero devDependencies)
Write-Host "+ Installing production node_modules into staged app..."
Push-Location $StageApp
try {
  & npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci --omit=dev failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

# NAT-PKG1: the staged app's server, started on its own (a temp HOME, a free port pair), serves every route of
# scripts/package-manifest.json: Add machine's install scripts and a Kriya Host per os/arch (or their portal fallback),
# the help, the vendored files. --binaries none: the build doesn't download from the portal.
if (-not $env:KRIYA_NO_PACKAGE_CHECK) {
  Write-Host "+ Package check (scripts/package-check.mjs --boot)..."
  & node (Join-Path $RepoRoot 'scripts\package-check.mjs') --boot $StageApp --binaries none --out (Join-Path $OutDir "package-check-$Flavor") | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "the package check failed for $StageApp ($(Join-Path $OutDir "package-check-$Flavor\package-check.md"))" }
}

# V2 core size gate: assert neither onnxruntime-node nor audiocpp_server is bundled in core installer.
if (Test-Path -LiteralPath (Join-Path $StageApp 'node_modules\onnxruntime-node')) {
  throw 'verification failed: onnxruntime-node must not be bundled in core Windows installer (downloaded on demand into %USERPROFILE%\Kriya\engine)'
}
$forbiddenVoiceBins = Get-ChildItem -LiteralPath $StageDir -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -in @('audiocpp_server.exe', 'onnxruntime.dll', 'DirectML.dll')
}
if ($forbiddenVoiceBins) {
  throw ("verification failed: native voice engine binary must not be bundled in core Windows installer: " + ($forbiddenVoiceBins.FullName -join ', '))
}

# ---------------------------------------------------------------- 4. Bundle portable Node.js Windows x64 runtime
if (-not $SkipNodeDownload) {
  $zipName = "node-v$NodeVersion-win-x64.zip"
  $distBase = if ($env:KRIYA_NODE_DIST_URL) { $env:KRIYA_NODE_DIST_URL.TrimEnd('/') } else { 'https://nodejs.org/dist' }
  $baseUrl = "$distBase/v$NodeVersion"
  $cacheDir = Join-Path $OutDir '.cache'
  $null = New-Item -ItemType Directory -Force -Path $cacheDir
  $zipPath = Join-Path $cacheDir $zipName
  $sumsPath = Join-Path $cacheDir "SHASUMS256-$NodeVersion.txt"

  Write-Host "+ Fetching Node.js $zipName + SHASUMS256.txt..."
  Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHASUMS256.txt" -OutFile $sumsPath
  if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) {
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$zipName" -OutFile $zipPath
  }

  $expectedLine = (Get-Content -LiteralPath $sumsPath | Where-Object { $_ -match "\s+$([regex]::Escape($zipName))$" } | Select-Object -First 1)
  if (-not $expectedLine) { throw "could not find $zipName in nodejs.org SHASUMS256.txt" }
  $expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
  $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) {
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    throw "SHA-256 mismatch for ${zipName}: expected $expectedHash, got $actualHash"
  }
  Write-Host "  verified SHA-256: $actualHash"

  $extractTmp = Join-Path $OutDir '.node-extract'
  if (Test-Path -LiteralPath $extractTmp) { Remove-Item -LiteralPath $extractTmp -Recurse -Force }
  Expand-Archive -LiteralPath $zipPath -DestinationPath $extractTmp -Force
  $inner = Join-Path $extractTmp "node-v$NodeVersion-win-x64"
  Copy-Item -LiteralPath (Join-Path $inner 'node.exe') -Destination (Join-Path $StageNode 'node.exe') -Force
  foreach ($shim in @('npm.cmd', 'npx.cmd', 'npm', 'npx', 'npm.ps1', 'npx.ps1')) {
    $srcShim = Join-Path $inner $shim
    if (Test-Path -LiteralPath $srcShim -PathType Leaf) {
      Copy-Item -LiteralPath $srcShim -Destination (Join-Path $StageNode $shim) -Force
    }
  }
  $npmModSrc = Join-Path $inner 'node_modules\npm'
  if (Test-Path -LiteralPath $npmModSrc -PathType Container) {
    $npmModDst = Join-Path $StageNode 'node_modules\npm'
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $npmModDst)
    Copy-Item -LiteralPath $npmModSrc -Destination $npmModDst -Recurse -Force
  }
  if (Test-Path -LiteralPath (Join-Path $inner 'LICENSE') -PathType Leaf) {
    Copy-Item -LiteralPath (Join-Path $inner 'LICENSE') -Destination (Join-Path $StageNode 'LICENSE') -Force
  }
  Remove-Item -LiteralPath $extractTmp -Recurse -Force
}

# ---------------------------------------------------------------- 4b. Bundle pinned uv, CPython & portable MinGit (NAT-TOOLS2)
if (-not $SkipProgTools -and -not $SkipNodeDownload) {
  $ptOut = Join-Path $StageApp 'vendor\progtools'
  $ptCache = Join-Path $OutDir '.cache\progtools'
  Write-Host "+ Bundling uv, relocatable CPython, and portable MinGit into app\vendor\progtools..."
  & node (Join-Path $RepoRoot 'scripts\bundle-progtools.mjs') --platform win32 --arch x64 --out $ptOut --cache $ptCache
  if ($LASTEXITCODE -ne 0) { throw "bundle-progtools.mjs failed ($LASTEXITCODE)" }
  foreach ($req in @('uv\bin\uv.exe', 'python\python.exe', 'python\python3.cmd', 'git\cmd\git.exe', 'VERSION', 'licenses\SOURCE.txt', 'licenses\git-LICENSE.txt', 'licenses\python-LICENSE.txt', 'licenses\uv-LICENSE.txt')) {
    if (-not (Test-Path -LiteralPath (Join-Path $ptOut $req) -PathType Leaf)) {
      throw "verification failed: missing bundled programming tool file vendor\progtools\$req"
    }
  }
}

# ---------------------------------------------------------------- 5. Kriya One desktop shell (pinned Electron win32-x64)
if (-not $SkipElectronDownload) {
  $ezipName = "electron-v$ElectronVersion-win32-x64.zip"
  $edistBase = if ($env:KRIYA_ELECTRON_DIST_URL) { $env:KRIYA_ELECTRON_DIST_URL.TrimEnd('/') } else { 'https://github.com/electron/electron/releases/download' }
  $ebaseUrl = "$edistBase/v$ElectronVersion"
  $ecacheDir = Join-Path $OutDir '.cache'
  $null = New-Item -ItemType Directory -Force -Path $ecacheDir
  $ezipPath = Join-Path $ecacheDir $ezipName
  $esumsPath = Join-Path $ecacheDir "SHASUMS256-electron-v$ElectronVersion.txt"

  Write-Host "+ Fetching Electron $ezipName + SHASUMS256.txt..."
  Invoke-WebRequest -UseBasicParsing -Uri "$ebaseUrl/SHASUMS256.txt" -OutFile $esumsPath
  if (-not (Test-Path -LiteralPath $ezipPath -PathType Leaf)) {
    Invoke-WebRequest -UseBasicParsing -Uri "$ebaseUrl/$ezipName" -OutFile $ezipPath
  }

  # SHASUMS256.txt lines are "<sha256> *<file>" (binary-mode marker).
  $eline = (Get-Content -LiteralPath $esumsPath | Where-Object { $_ -match "^[0-9a-fA-F]{64}\s+\*?$([regex]::Escape($ezipName))$" } | Select-Object -First 1)
  if (-not $eline) { throw "could not find $ezipName in Electron SHASUMS256.txt" }
  $eexpected = ($eline -split '\s+')[0].ToLowerInvariant()
  if ($ElectronVersion -eq $DefaultElectronVersion) {
    if ($eexpected -ne $ElectronSha256Win32X64) {
      throw "Electron SHASUMS256.txt for $ezipName ($eexpected) does not match the pinned SHA-256 ($ElectronSha256Win32X64)"
    }
  } else {
    Write-Warning "Electron v$ElectronVersion is not the pinned v$DefaultElectronVersion; checking SHASUMS256.txt only"
  }
  $eactual = (Get-FileHash -LiteralPath $ezipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($eactual -ne $eexpected) {
    Remove-Item -LiteralPath $ezipPath -Force -ErrorAction SilentlyContinue
    throw "SHA-256 mismatch for ${ezipName}: expected $eexpected, got $eactual"
  }
  Write-Host "  verified Electron SHA-256: $eactual"

  Expand-Archive -LiteralPath $ezipPath -DestinationPath $StageShell -Force
  $electronExe = Join-Path $StageShell 'electron.exe'
  if (-not (Test-Path -LiteralPath $electronExe -PathType Leaf)) { throw "$ezipName has no electron.exe" }
  Move-Item -LiteralPath $electronExe -Destination (Join-Path $StageShell 'KriyaOne.exe') -Force
  if ($ShellExeName -ne 'KriyaOne.exe') { Move-Item -LiteralPath (Join-Path $StageShell 'KriyaOne.exe') -Destination (Join-Path $StageShell $ShellExeName) -Force }
  $defaultApp = Join-Path $StageShell 'resources\default_app.asar'
  if (Test-Path -LiteralPath $defaultApp) { Remove-Item -LiteralPath $defaultApp -Force }
  if (Test-Path -LiteralPath (Join-Path $StageShell 'LICENSE') -PathType Leaf) {
    Move-Item -LiteralPath (Join-Path $StageShell 'LICENSE') -Destination (Join-Path $StageShell 'LICENSE.electron.txt') -Force
  }
}

# The shell's own files (Electron loads resources\app): plain JS, no build step; version stamped from VERSION.
$null = New-Item -ItemType Directory -Force -Path $StageShellApp
foreach ($f in @('main.mjs', 'lib.mjs', 'flavor.mjs', 'kriyadir.mjs', 'updater.mjs', 'dictation.mjs', 'preload.cjs', 'splash.html', 'welcome.html', 'companionwin.mjs', 'universewin.mjs', 'shortcut.mjs', 'appsmac.mjs', 'appssetup.mjs', 'coachwin.mjs')) {
  Copy-Item -LiteralPath (Join-Path $RepoRoot "desktop\$f") -Destination (Join-Path $StageShellApp $f) -Force
}
Copy-Item -LiteralPath (Join-Path $RepoRoot 'desktop\icons') -Destination (Join-Path $StageShellApp 'icons') -Recurse -Force
$shellPkg = Get-Content -LiteralPath (Join-Path $RepoRoot 'desktop\package.json') -Raw | ConvertFrom-Json
$shellPkg.version = $Version
[IO.File]::WriteAllText((Join-Path $StageShellApp 'package.json'), (($shellPkg | ConvertTo-Json -Depth 5) + "`n"), [Text.UTF8Encoding]::new($false))
foreach ($req in @('package.json', 'main.mjs', 'flavor.mjs', 'kriyadir.mjs', 'updater.mjs', 'dictation.mjs', 'preload.cjs', 'splash.html', 'welcome.html', 'companionwin.mjs', 'universewin.mjs', 'shortcut.mjs', 'appsmac.mjs', 'appssetup.mjs', 'coachwin.mjs', 'icons\kriya.ico')) {
  if (-not (Test-Path -LiteralPath (Join-Path $StageShellApp $req) -PathType Leaf)) { throw "verification failed: missing shell\resources\app\$req" }
}
if (-not $SkipElectronDownload -and -not (Test-Path -LiteralPath (Join-Path $StageShell $ShellExeName) -PathType Leaf)) {
  throw "verification failed: missing shell\$ShellExeName"
}

# Kriya One Lab only: lab-flavor.json next to the shell (desktop\flavor.mjs) and the control sidecar in app\lab\sidecar.
if ($Flavor -eq 'lab') {
  $sha = ''
  if (Get-Command git -ErrorAction SilentlyContinue) { $sha = "$(& git -C $RepoRoot rev-parse --short=12 HEAD 2>$null)".Trim() }
  $labProfile = [ordered]@{ flavor = 'lab'; title = 'Kriya One Lab'; appUserModelId = 'in.getkriya.one.lab'; instance = 'lab'; dataDirName = 'KriyaLab'; port = 8830; cdpPort = 0; version = $Version; commit = $sha; builtAt = [DateTime]::UtcNow.ToString('o') }
  [IO.File]::WriteAllText((Join-Path $StageShellApp 'lab-flavor.json'), (($labProfile | ConvertTo-Json) + "`n"), [Text.UTF8Encoding]::new($false))
  $sidecarSrc = Join-Path $RepoRoot 'test\real-env\sidecar'
  if (-not (Test-Path -LiteralPath $sidecarSrc -PathType Container)) { throw 'lab flavour: test\real-env\sidecar is missing' }
  $null = New-Item -ItemType Directory -Force -Path (Join-Path $StageApp 'lab')
  Copy-Item -LiteralPath $sidecarSrc -Destination (Join-Path $StageApp 'lab\sidecar') -Recurse -Force
}

# NAT-SEC2: this flavour's Electron fuses, then the release-no-test-hooks check of the whole stage.
if (-not $SkipElectronDownload) {
  & node (Join-Path $RepoRoot 'scripts\electron-fuses.mjs') write --flavor $Flavor $StageShell
  if ($LASTEXITCODE -ne 0) { throw 'could not set the Electron fuses' }
}
$hookArgs = @((Join-Path $RepoRoot 'scripts\release-no-test-hooks.mjs'), '--expect', $Flavor, '--json')
if ($SkipElectronDownload) { $hookArgs += '--allow-no-electron' }
$hookJson = (& node @hookArgs $StageDir) -join "`n"
$hookOk = ($LASTEXITCODE -eq 0)
Write-Host $hookJson
if (-not $hookOk) { throw "release-no-test-hooks failed for the $Flavor flavour (stage $StageDir)" }

# ---------------------------------------------------------------- 5b. No file of Microsoft's Visual C++ runtime is passed on
# One exception, decided by the owner: the two files that are part of Python for Windows, which Python's licence covers.
function Get-ForbiddenVcFiles([string]$stage) {
  $python = Join-Path $stage 'app/vendor/progtools/python'
  $allowed = @{ 'vcruntime140.dll' = 'd5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066'; 'vcruntime140_1.dll' = '1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f' }
  $licence = Join-Path $stage 'app/vendor/progtools/licenses/python-LICENSE.txt'
  foreach ($f in (Get-ChildItem -LiteralPath $stage -Recurse -File -Force)) {
    if ($f.Name -notmatch '^((vcruntime|msvcp|msvcr|concrt|vccorlib|vcomp|vcamp|mfcm?)\d+.*\.dll|vc_?redist.*)$') { continue }
    $ok = $allowed.ContainsKey($f.Name) -and $f.DirectoryName -eq (Get-Item -LiteralPath $python -ErrorAction SilentlyContinue).FullName -and
      (Get-FileHash -Algorithm SHA256 -LiteralPath $f.FullName).Hash -eq $allowed[$f.Name] -and
      (Test-Path -LiteralPath $licence) -and (Select-String -LiteralPath $licence -SimpleMatch 'Microsoft Distributable Code' -Quiet)
    if (-not $ok) { $f.FullName }
  }
}
$vc = @(Get-ForbiddenVcFiles $StageDir)
if ($vc.Count) { throw "verification failed: files of Microsoft's Visual C++ runtime may not be passed on: $($vc -join ', ')" }

# ---------------------------------------------------------------- 6. Compile unsigned .exe with Inno Setup (ISCC.exe)
$exeName = if ($Flavor -eq 'lab') { "KriyaOneLab-Setup-$Version-x64-unsigned.exe" } else { "KriyaOne-Setup-$Version-x64-unsigned.exe" }
$exePath = Join-Path $OutDir $exeName
$issFile = Join-Path $RepoRoot 'deploy\one\windows\kriya-one-native.iss'
if ($Flavor -eq 'lab') {
  $labIss = Join-Path $OutDir 'kriya-one-lab-native.iss'
  & node (Join-Path $RepoRoot 'scripts\windows-lab-iss.mjs') $issFile $labIss
  if ($LASTEXITCODE -ne 0) { throw 'could not write the Kriya One Lab installer script' }
  $issFile = $labIss
}

if (-not $SkipIscc) {
  $iscc = $null
  $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if ($cmd) { $iscc = $cmd.Source }
  if (-not $iscc) {
    foreach ($cand in @(
      "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
      "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
      "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    )) {
      if ($cand -and (Test-Path -LiteralPath $cand -PathType Leaf)) { $iscc = $cand; break }
    }
  }
  if (-not $iscc) {
    throw 'Inno Setup 6 (ISCC.exe) not found. Install Inno Setup 6 or run on GitHub windows-latest.'
  }

  Write-Host "+ Running Inno Setup compiler: $iscc"
  & $iscc "/DMyAppVersion=$Version" "/DStageDir=$StageDir" "/DOutputDir=$OutDir" $issFile
  if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed ($LASTEXITCODE)" }
  if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
    throw "expected installer not produced at $exePath"
  }

  # Copy standalone kriya-win-guard.exe into OutDir and write SHA256SUMS
  $outGuard = Join-Path $OutDir 'kriya-win-guard-windows-amd64.exe'
  Copy-Item -LiteralPath $guardOut -Destination $outGuard -Force

  $sumLines = @()
  foreach ($artifact in @($exeName, 'kriya-win-guard-windows-amd64.exe')) {
    $fp = Join-Path $OutDir $artifact
    $h = (Get-FileHash -LiteralPath $fp -Algorithm SHA256).Hash.ToLowerInvariant()
    $sumLines += "$h  $artifact"
  }
  $sumsOut = Join-Path $OutDir 'SHA256SUMS'
  [IO.File]::WriteAllText($sumsOut, (($sumLines -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))

  # The receipt scripts/release-no-test-hooks.mjs accepts for this exact setup .exe (no innounp needed later).
  $receipt = [ordered]@{ artefact = $exeName; sha256 = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash.ToLowerInvariant(); expect = $Flavor; ok = $true; at = [DateTime]::UtcNow.ToString('o'); stage = $StageDir; check = ($hookJson | ConvertFrom-Json) }
  [IO.File]::WriteAllText("$exePath.no-test-hooks.json", (($receipt | ConvertTo-Json -Depth 8) + "`n"), [Text.UTF8Encoding]::new($false))

  Write-Host "== Built unsigned Windows installer:" -ForegroundColor Green
  Get-ChildItem -LiteralPath $OutDir -File | Where-Object { $_.Name -in @($exeName, 'kriya-win-guard-windows-amd64.exe', 'SHA256SUMS') } | Format-Table Name, Length -AutoSize
  Write-Host (Get-Content -LiteralPath $sumsOut -Raw)
}
