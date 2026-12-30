# Kriya One installer for Windows: native only, it runs straight on this computer (Node.js and kriya-win-guard.exe; no
# VM, nothing else to install first). It downloads the release named by the native release manifest (latest.json on
# GitHub Releases, the same one Kriya's self-updater reads), checks its SHA-256, unpacks it into
# %LOCALAPPDATA%\Kriya\app\<version>, and hands over to deploy\one\kriya-native.ps1, which installs Node.js if needed,
# the app's dependencies and the auto-start (no admin rights), and starts it. The Windows setup (.exe) does the same.
#   irm https://getkriya.in/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://getkriya.in/install.ps1))) -Name work -Port 8820
#   (.ps1 blocked at work? irm https://getkriya.in/kriya-win.txt | iex)
# Options:
#   -Name NAME       instance name (default: assistant)
#   -Port PORT       panel port (default: 8810, or the first free pair: PORT and PORT+100, the canvas)
#   -Bind ADDR       address to listen on (default: 127.0.0.1)
#   -Data DIR        Kriya data folder (default: %USERPROFILE%\Kriya, or $env:KRIYA_DIR)
#   -Share SPEC      share a folder with the assistant: PATH[:NAME][:ro] (repeatable)
#   -ModelUrl URL    a local model server the setup offers as the engine; -Model NAME
#   -Version X.Y.Z   install that release instead of the newest
#   -Check           only check this computer (Node.js, kriya-win-guard) and change nothing
#   -Uninstall       stop and remove the auto-start (keeps your data; add -Purge to remove it too)
# Env: KRIYA_UPDATE_MANIFEST_URL (another manifest), KRIYA_APP_ROOT (use this unpacked app; nothing is downloaded).
[CmdletBinding()]
param(
  [string]$Name = 'assistant',
  [int]$Port = 0,
  [string]$Bind = '',
  [string]$Data = '',
  [string[]]$Share = @(),
  [string]$Version = '',
  [string]$ModelUrl = '',
  [string]$Model = '',
  [switch]$Check,
  [switch]$Uninstall,
  [switch]$Purge,
  [switch]$Help
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$RepoUrl = 'https://github.com/trueskillacademy/kriya-one'
function Say([string]$t) { Write-Host $t -ForegroundColor Cyan }
function Die([string]$t) { throw [System.Exception]::new("kriya-one install: $t") }

if ($Help) {
  Get-Content -LiteralPath $PSCommandPath -TotalCount 19 -ErrorAction SilentlyContinue | ForEach-Object { $_ -replace '^# ?', '' }
  return
}
if ($Name -notmatch '^[a-z0-9][a-z0-9-]{0,30}$') { Die '-Name: a-z, 0-9 and -, up to 31 characters' }
if ($Port -and ($Port -lt 1024 -or $Port -gt 65000)) { Die '-Port: a number from 1024 to 65000' }
if ($Version -and $Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { Die '-Version: X.Y.Z' }
$OnWindows = ($PSVersionTable.PSVersion.Major -lt 6) -or $IsWindows
if (-not $OnWindows) { Die 'this installer is for Windows; on macOS and Linux run: curl -fsSL https://getkriya.in/install.sh | sh (or kriya.txt if .sh is blocked)' }
if ([Environment]::Is64BitOperatingSystem -ne $true) { Die 'Kriya One needs 64-bit Windows' }
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Local = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Kriya' } else { Join-Path $env:USERPROFILE 'AppData\Local\Kriya' }

# ---------------------------------------------------------------- the app: this checkout, or the release download
$App = $env:KRIYA_APP_ROOT
if (-not $App -and -not $Version -and $PSCommandPath) {
  $here = Split-Path -Parent $PSCommandPath
  $checkout = [IO.Path]::GetFullPath((Join-Path $here '..\..'))
  if (((Test-Path -LiteralPath (Join-Path $here 'kriya-native.ps1')) -or (Test-Path -LiteralPath (Join-Path $here 'kriya-native'))) -and (Test-Path -LiteralPath (Join-Path $checkout 'server\main.ts'))) { $App = $checkout }
}
if (-not $App -and -not $Check -and -not $Uninstall) {
  $Pinned = @('github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'getkriya.in', 'kriya-ai.web.app')
  $MirrorHost = 'kriya-ai.web.app'; $script:UsedMirror = $false
  $Curl = if (Get-Command curl.exe -ErrorAction SilentlyContinue) { 'curl.exe' } else { 'curl' }
  $manifestUrl = if ($env:KRIYA_UPDATE_MANIFEST_URL) { $env:KRIYA_UPDATE_MANIFEST_URL } elseif ($Version) { "$RepoUrl/releases/download/v$Version/latest.json" } else { "$RepoUrl/releases/latest/download/latest.json" }
  function HostOf([string]$u) { try { ([Uri]$u).Host.ToLowerInvariant() } catch { '' } }
  function UrlOk([string]$u) {
    $h = HostOf $u; if (-not $h) { return $false }
    if ($u -like 'https://*') { return ($Pinned + (HostOf $manifestUrl)) -contains $h }
    if ($u -like 'http://*') { return @('127.0.0.1', 'localhost') -contains $h }
    return $false
  }
  function MirrorUrl([string]$u) { if ($u -match '^https://getkriya\.in(/.*)?$') { return "https://$MirrorHost$($Matches[1])" }; return '' }
  function Test-HtmlBlock([string]$file, [string]$ct) {
    if ($ct -match '(?i)^text/html') { return $true }
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    try {
      $fs = [IO.File]::OpenRead($file)
      try { $b = New-Object byte[] 512; $n = $fs.Read($b, 0, 512) } finally { $fs.Dispose() }
      return ([Text.Encoding]::UTF8.GetString($b, 0, $n) -match '(?i)^\s*(<!doctype\s+html|<html(\s|>|$))')
    } catch { return $false }
  }
  function Fetch-Once([string]$u, [string]$out) {
    $cur = $u
    for ($n = 0; $n -le 5; $n++) {
      if (-not (UrlOk $cur)) { throw "refused ${cur}: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere" }
      $r = & $Curl -sS --connect-timeout 20 --max-redirs 0 -o $out -w '%{http_code}|%{redirect_url}|%{content_type}' $cur
      if ($LASTEXITCODE -ne 0) { Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue; throw "couldn't reach $cur" }
      $parts = "$r" -split '\|', 3
      $code = $parts[0]; $loc = if ($parts.Count -gt 1) { $parts[1] } else { '' }; $ct = if ($parts.Count -gt 2) { $parts[2] } else { '' }
      if (@('301', '302', '303', '307', '308') -contains $code) {
        Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue
        if (-not $loc) { throw "redirect without Location from $cur" }
        $cur = $loc; continue
      }
      if ($code -ne '200') { Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue; throw "HTTP $code from $cur" }
      if (Test-HtmlBlock $out $ct) { Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue; throw "refused ${cur}: got an HTML page instead of a Kriya file (blocked by a firewall?)" }
      return
    }
    throw "too many redirects from $u"
  }
  function Fetch-Checked([string]$u, [string]$out) {
    $m = MirrorUrl $u; $target = if ($script:UsedMirror -and $m) { $m } else { $u }
    $lastErr = ''
    foreach ($tryUrl in $(if ($m -and -not $script:UsedMirror) { @($target, $m) } else { @($target) })) {
      if ($tryUrl -eq $m -and $target -ne $m) { $script:UsedMirror = $true; Say "getkriya.in could not be reached; trying $MirrorHost instead." }
      try { Fetch-Once $tryUrl $out; return } catch { $lastErr = $_.Exception.Message }
    }
    Die $lastErr
  }
  $appBase = Join-Path $Local 'app'
  $tmp = Join-Path $appBase ".download-$PID"
  $null = New-Item -ItemType Directory -Force -Path $tmp
  try {
    Say "Kriya One: reading the release ($manifestUrl)"
    $mFile = Join-Path $tmp 'latest.json'
    Fetch-Checked $manifestUrl $mFile
    $m = Get-Content -LiteralPath $mFile -Raw | ConvertFrom-Json
    $mVer = if ($m -and $m.PSObject.Properties['version']) { "$($m.version)" } else { '' }
    $asset = if ($m -and $m.PSObject.Properties['assets'] -and $m.assets -and $m.assets.PSObject.Properties['win32-x64']) { $m.assets.'win32-x64' } else { $null }
    $assetUrl = if ($asset -and $asset.PSObject.Properties['url']) { "$($asset.url)" } else { '' }
    $assetSha = if ($asset -and $asset.PSObject.Properties['sha256']) { "$($asset.sha256)" } else { '' }
    if (-not $mVer -or -not $assetUrl -or $assetSha -notmatch '^[0-9a-f]{64}$') { Die 'the release has no download for win32-x64' }
    if (-not (UrlOk $assetUrl)) { Die "refused a download that isn't from a pinned https host: $assetUrl" }
    $file = Join-Path $tmp 'app.tar.gz'
    Say "Kriya One ${mVer}: downloading"
    Fetch-Checked $assetUrl $file
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant() -ne $assetSha) { Die "the download's SHA-256 doesn't match the release: nothing was installed" }
    $list = & tar.exe -tzf $file
    if ($LASTEXITCODE -ne 0) { Die 'tar.exe could not read the download (Windows 10 1803 or newer has it)' }
    if ($list | Where-Object { $_ -match '^[\\/]|^[A-Za-z]:|(^|[\\/])\.\.([\\/]|$)' }) { Die 'refused an archive with unsafe paths' }
    & tar.exe -xzf $file -C $tmp
    if ($LASTEXITCODE -ne 0) { Die 'unpacking the download failed' }
    $main = Get-ChildItem -LiteralPath $tmp -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'server\main.ts') } | Select-Object -First 1
    if (-not $main) { Die 'the download is not a Kriya One app' }
    $App = Join-Path $appBase $mVer
    if (Test-Path -LiteralPath $App) { Remove-Item -LiteralPath $App -Recurse -Force }
    Move-Item -LiteralPath $main.FullName -Destination $App
    Set-Content -LiteralPath (Join-Path $appBase 'current.txt') -Value $mVer -Encoding ASCII
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
if (-not $App) {
  $cur = Join-Path $Local 'app\current.txt'
  if (Test-Path -LiteralPath $cur) {
    $curVer = ("$(Get-Content -LiteralPath $cur -Raw)").Trim()
    if ($curVer) { $App = Join-Path $Local "app\$curVer" }
  }
}
$nativePath = ''
if ($App) {
  $nativePath = Join-Path $App 'deploy\one\kriya-native.ps1'
  if (-not (Test-Path -LiteralPath $nativePath)) { $nativePath = Join-Path $App 'deploy\one\kriya-native' }
}
if (-not $nativePath -or -not (Test-Path -LiteralPath $nativePath)) { Die "no Kriya One app found (install it first)" }

# ---------------------------------------------------------------- hand over to kriya-native.ps1
$native = if ($nativePath -like '*.ps1') { $nativePath } else { [scriptblock]::Create((Get-Content -LiteralPath $nativePath -Raw)) }
$p = @{ Name = $Name; AppRoot = $App }
if ($Port) { $p.Port = $Port }
if ($Bind) { $p.Bind = $Bind }
if ($Data) { $p.Data = $Data }
if (@($Share).Count) { $p.Share = $Share }
if ($Check) { & $native check @p; return }
if ($Uninstall) { if ($Purge) { $p.Purge = $true }; & $native uninstall @p; return }
if ($ModelUrl -and $ModelUrl -notmatch '^https?://\S+$') { throw '-ModelUrl: an http(s) address' }
if ($ModelUrl) { $env:KRIYA_ONE_MODEL_URL = $ModelUrl }
if ($Model) { $env:KRIYA_ONE_MODEL = $Model }
& $native install @p
Say "Kriya One is installed on this computer. Manage it with: powershell -File `"$nativePath`" status|logs|restart|uninstall -Name $Name"
