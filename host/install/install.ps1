# Kriya Host installer (Windows). Served by the launchpad at /host/install.ps1 with its own address filled in:
#   & ([scriptblock]::Create((irm https://<kriya>/host/install.ps1))) -Join <code> [-Name desk] [-Root C:\kriya-jobs]
#     [-Clicker | -ClickerOnly] [-Replace]
# Downloads kriya-host.exe to %USERPROFILE%\.kriya-host\bin, joins this machine with the one-time code and adds a
# logon task that keeps it connected. Jobs run without tmux: Claude Code in a pseudo-console (ConPTY), task jobs in
# PowerShell (docs/HOST.md, Windows). Claude Code is optional: without it the machine still takes task jobs.
# -Clicker: this machine also reads a presenter for Kriya; -ClickerOnly: it does nothing else (a meeting-room PC, the
# laptop at the TV). Neither needs Node.js (npx kriya-clicker.tgz does the same with it).
# With $env:KRIYA_HOST_HOME (another folder than %USERPROFILE%\.kriya-host: a second Kriya One's join command sets it)
# kriya-host.exe goes to that folder and its own logon task is used (named after the folder, or $env:KRIYA_HOST_UNIT),
# never the machine's own KriyaHost; a task of that name that belongs to another folder is left alone, unless -Replace.
# KH1, the checked update (as install.sh): -Portal <portal> -Version <v> -Sha256 <hex> [-CheckToken <t> [-Wait <s>]]
# downloads kriya-host <v> from the Kriya portal, refuses it unless its SHA-256 is <hex> and it says it is <v>, swaps it
# in (the running one kept as kriya-host.exe.old), restarts the logon task, then waits until Kriya One sees the machine
# rejoin with <v>; else the previous one goes back. A failure is told to Kriya One (POST {failed}).
# HOST-UPD2 (as install.sh): Kriya One's own update job (hwupd...) acts on the folder and the logon task of the Kriya Host
# that runs it; settings that name another Kriya stop it before any change; an update never makes a new folder; any other
# error of it is told to Kriya One; a join over a Kriya Host joined elsewhere needs KRIYA_HOST_HOME_EXPLICIT=1.
param(
  [string]$Join = "",
  [string]$Portal = "",
  [string]$Version = "",
  [string]$Sha256 = "",
  [string]$CheckToken = "",
  [int]$Wait = 180,
  [string]$Url = "__KRIYA_URL__",
  [string]$Name = "",
  [string]$Root = "",
  [string]$Claude = "",
  [switch]$Clicker,
  [switch]$ClickerOnly,
  [switch]$Replace
)
$ErrorActionPreference = 'Stop'
# SHA-256 of a file. (Not Get-FileHash: Windows PowerShell 5.1 started from PowerShell 7 may not find it.) No sum: an error, which ends this script.
function Get-Sum([string]$f) {
  $in = [IO.File]::Open((Resolve-Path -LiteralPath $f).ProviderPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
  try { $sha = [Security.Cryptography.SHA256]::Create(); ([BitConverter]::ToString($sha.ComputeHash($in)) -replace '-', '').ToLowerInvariant() } finally { $in.Dispose() }
}
$Url = $Url.TrimEnd('/')
# Filled in by Kriya One when it serves this script: the Kriya portal and its own version (the Kriya Host to fetch).
$DlPortal = "__KRIYA_PORTAL__"
$DlVersion = "__KRIYA_HOST_VERSION__"
$VersionRe = '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$'
$UrlRe = '^https?://[^\s''"`;|&$<>]+$'
if ($CheckToken -and $CheckToken -notmatch '^[0-9a-f]{32}$') { throw "-CheckToken is 32 hex characters" }
function Fail-Update([string]$why) {
  Write-Host "kriya-host update: $why"
  if ($CheckToken) {
    $body = @{ failed = $why.Substring(0, [Math]::Min(300, $why.Length)) } | ConvertTo-Json -Compress
    try { Invoke-WebRequest -UseBasicParsing -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 20 -Uri "$Url/host/update-check/$CheckToken" | Out-Null } catch { }
  }
  throw "kriya-host update: $why"
}
# HOST-UPD2: any other error of a checked update is told too, in its own words.
trap {
  if ($CheckToken -and "$($_.Exception.Message)" -notlike 'kriya-host update:*') { Fail-Update "$($_.Exception.Message)" }
  break
}
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
$khome = Join-Path $env:USERPROFILE '.kriya-host'
# NAT-HOST3 (as install.sh): without KRIYA_HOST_HOME, the folder already joined to this Kriya; else
# %USERPROFILE%\.kriya-host when it is free; else (it is joined to ANOTHER Kriya) one of this Kriya's own,
# .kriya-host-<host>-<port> with its own logon task, so that join, its key and its task are left alone.
function Read-HostCfg([string]$folder) {
  try { return Get-Content -Raw (Join-Path $folder 'config.json') | ConvertFrom-Json } catch { return $null }
}
function Test-Live($cfg) { return $cfg -and $cfg.url -and $cfg.key -and -not $cfg.revoked }
function Get-UrlSlug([string]$u) {
  $h = ($u.ToLowerInvariant() -replace '^[a-z]*://', '') -replace '[/?#].*$', ''
  $port = ''
  $i = $h.LastIndexOf(':')
  if ($i -ge 0 -and -not $h.EndsWith(']')) { $port = $h.Substring($i + 1); $h = $h.Substring(0, $i) }
  $h = $h -replace '[\[\]]', ''
  if ($h -notmatch '^[0-9.]+$|:') { $h = $h.Split('.')[0] }
  $s = (("$h-$port" -replace '[^a-z0-9]+', '-') -replace '^-+|-+$', '')
  if ($s.Length -gt 40) { $s = $s.Substring(0, 40) }
  if (-not $s) { $s = 'other' }
  return $s
}
function Get-ShownUrl($cfg) { $u = "$($cfg.url)" -replace '//[^/@]*@', '//'; return $u.Substring(0, [Math]::Min(80, $u.Length)) }
# HOST-UPD2: the Kriya Host running Kriya One's own update job (HW_STATE=<folder>\jobs\hwupd...); no other job counts.
$updHome = ''
if (-not $Join -and $env:HW_STATE -and ($env:HW_STATE -match '^(.*)[\\/]jobs[\\/]hwupd[^\\/]*[\\/]?$')) { $updHome = $Matches[1] }
if ($updHome) {
  $env:KRIYA_HOST_HOME = $null; $env:KRIYA_HOST_UNIT = $null; $env:KRIYA_HOST_LAUNCHPAD_HEAL = $null
  if ($updHome -ne $khome) { $env:KRIYA_HOST_HOME = $updHome; $env:KRIYA_HOST_LAUNCHPAD_HEAL = 'off' }
} elseif (-not $env:KRIYA_HOST_HOME -and -not $env:KRIYA_HOST_UNIT) {
  $own = $null
  $cands = @($khome) + @(Get-ChildItem -Directory -Force -ErrorAction SilentlyContinue -Path $env:USERPROFILE -Filter '.kriya-host-*' | ForEach-Object { $_.FullName })
  foreach ($c in $cands) {
    $cfg = Read-HostCfg $c
    if ((Test-Live $cfg) -and $cfg.url.TrimEnd('/') -eq $Url) { $own = $c; break }
  }
  $mine = Read-HostCfg $khome
  if ($own -eq $khome -or (-not $own -and -not (Test-Live $mine))) {
    # the machine's own folder: a first join, or this Kriya's (an update or re-join in place)
  } elseif ($own) {
    Write-Host "Using the Kriya Host already joined to ${Url}: $own (.kriya-host belongs to another Kriya and is left alone)."
    if (-not $Root) { $Root = (Read-HostCfg $own).root }
    $env:KRIYA_HOST_HOME = $own
  } elseif (-not $Join) {
    throw "this computer is not joined to $Url yet (its Kriya Host belongs to $(Get-ShownUrl $mine)): run this again with -Join <code> (Kriya -> Settings -> Machines -> Add machine)"
  } else {
    $slug = Get-UrlSlug $Url
    $own = Join-Path $env:USERPROFILE ".kriya-host-$slug"
    $theirs = Read-HostCfg $own
    if (Test-Live $theirs) { throw "$own is joined to $($theirs.url) already; name a folder of its own for ${Url}: `$env:KRIYA_HOST_HOME=`"`$HOME/.kriya-host-<name>`"; `$env:KRIYA_HOST_UNIT=`"kriya-host-<name>`" first" }
    Write-Host "This machine's Kriya Host (.kriya-host) is joined to $($mine.url) already: it is left alone."
    Write-Host "$Url gets a Kriya Host of its own: $own (logon task kriya-host-$slug, jobs in kriya-jobs-$slug unless -Root)."
    Write-Host "Later kriya-host commands for it: `$env:KRIYA_HOST_HOME=`"$own`"; `$env:KRIYA_HOST_UNIT=`"kriya-host-$slug`"; kriya-host status"
    if (-not $Root) { $Root = Join-Path $env:USERPROFILE "kriya-jobs-$slug" }
    $env:KRIYA_HOST_HOME = $own
    $env:KRIYA_HOST_UNIT = "kriya-host-$slug"
  }
  if ($env:KRIYA_HOST_HOME -and -not $env:KRIYA_HOST_LAUNCHPAD_HEAL) { $env:KRIYA_HOST_LAUNCHPAD_HEAL = 'off' }
}
if ($env:KRIYA_HOST_HOME) { $khome = $env:KRIYA_HOST_HOME -replace '^~[\\/]', ($env:USERPROFILE + '\') }
# NAT-SEC5 (as install.sh): inside a Kriya Host job, -Join on the Kriya Host running that job is refused unless
# KRIYA_HOST_HOME_EXPLICIT=1 (a KRIYA_HOST_HOME the job inherited would replace its key, config and task).
$jobHome = ''
if ($env:HW_STATE -and ($env:HW_STATE -match '^(.*)[\\/]jobs[\\/][^\\/]+[\\/]?$')) { $jobHome = $Matches[1] }
if (-not $jobHome -and $env:KRIYA_HOST_JOB_HOME) { $jobHome = $env:KRIYA_HOST_JOB_HOME }
if ($Join -and $jobHome -and $env:KRIYA_HOST_HOME_EXPLICIT -ne '1') {
  # A function, not a script block run with & (every & in this script runs a .exe: test/nat-win-join1-ps-exe).
  function Get-KhNormPath([string]$p) { try { (Resolve-Path -LiteralPath $p -ErrorAction Stop).Path.TrimEnd('\', '/') } catch { $p.TrimEnd('\', '/') } }
  if ((Get-KhNormPath $khome) -eq (Get-KhNormPath $jobHome)) {
    throw "this runs inside a job of the Kriya Host in ${jobHome}: joining here would replace that Kriya Host's key, config and logon task. For a separate Kriya Host (a test one) set KRIYA_HOST_HOME to a folder of its own (and KRIYA_HOST_UNIT); to re-join this one on purpose, set KRIYA_HOST_HOME_EXPLICIT=1"
  }
}
$cfgNow = Read-HostCfg $khome
$elsewhere = $cfgNow -and $cfgNow.url -and "$($cfgNow.url)".TrimEnd('/') -ne $Url
if ($Join) {
  if ($elsewhere -and (Test-Live $cfgNow) -and $env:KRIYA_HOST_HOME_EXPLICIT -ne '1') {
    throw "the Kriya Host in $khome is joined to $(Get-ShownUrl $cfgNow): joining $Url here would replace its key and settings. For another Kriya set KRIYA_HOST_HOME to a folder of its own (and KRIYA_HOST_UNIT); if your Kriya's address changed, or to replace that join on purpose, set KRIYA_HOST_HOME_EXPLICIT=1"
  }
} else {
  # Before any change: a restart with another Kriya's settings, or with none, would lose this computer.
  $again = 'Nothing was changed. This computer must be joined again: in Kriya, Settings, Devices, Machines, Add machine'
  if ($elsewhere -and ($updHome -or $CheckToken)) { Fail-Update "this computer's Kriya Host settings name another address ($(Get-ShownUrl $cfgNow)), not $Url. $again" }
  if ($updHome -and -not (Test-Live $cfgNow)) { Fail-Update "this computer's Kriya Host settings are missing, incomplete or of a removed machine. $again" }
  if (-not (Test-Path (Join-Path $khome 'config.json'))) { throw "not joined yet: run this again with -Join <code> (Kriya -> Settings -> Machines -> Add machine)" }
}
$dir = Join-Path $khome 'bin'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$exe = Join-Path $dir 'kriya-host.exe'
# The download's own name ends in .exe: PowerShell runs only PATHEXT files (kriya-host.exe.new is a "document").
$new = Join-Path $dir 'kriya-host.new.exe'
$fetched = $false
if (-not $Portal) {
  Write-Host "Downloading kriya-host for windows/$arch from $Url"
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$Url/host/bin/kriya-host-windows-$arch.exe" -OutFile $new
    $fetched = $true
  } catch {
    Remove-Item -Force -ErrorAction SilentlyContinue $new
    # NAT-HOST3: no download of its own here (a native Kriya One): the official Kriya Host from the Kriya portal, for
    # this Kriya One's version, else the portal's latest; checked below against the portal's SHA256SUMS.
    if ($DlPortal -notmatch $UrlRe) { $DlPortal = 'https://getkriya.in' }
    $DlPortal = $DlPortal.TrimEnd('/')
    Write-Host "$Url has no Kriya Host download of its own: getting the official one from $DlPortal (checked against its SHA256SUMS)"
    # As a file: Invoke-WebRequest's .Content of a binary content type is bytes, not text.
    function Get-Sums([string]$v) {
      Invoke-WebRequest -UseBasicParsing -Uri "$DlPortal/host/$v/SHA256SUMS" -OutFile "$exe.sums"
      try { return [string](Get-Content -Raw "$exe.sums") } finally { Remove-Item -Force -ErrorAction SilentlyContinue "$exe.sums" }
    }
    $sums = $null
    if ($DlVersion -match $VersionRe) { try { $sums = Get-Sums $DlVersion } catch { } }
    if (-not $sums) {
      try { $DlVersion = [string](Invoke-RestMethod -Uri "$DlPortal/host/latest.json").version } catch { $DlVersion = '' }
      if ($DlVersion -notmatch $VersionRe) { throw "can't find a Kriya Host on $DlPortal ($DlPortal/host/latest.json); with Node.js: npx -y $DlPortal/kriya-host.tgz join $Url <code>" }
      $sums = Get-Sums $DlVersion
    }
    $want = "kriya-host-windows-$arch.exe"
    $Sha256 = ''
    foreach ($line in ($sums -split "`n")) {
      if ($line.Trim() -match '^([0-9a-f]{64})\s+\*?(\S+)$' -and $Matches[2] -eq $want) { $Sha256 = $Matches[1]; break }
    }
    if (-not $Sha256) { throw "$DlPortal/host/$DlVersion/SHA256SUMS lists no $want" }
    $Portal = $DlPortal
    $Version = $DlVersion
  }
}
if (-not $fetched) {
  $Portal = $Portal.TrimEnd('/')
  if ($Portal -notmatch $UrlRe) { Fail-Update "-Portal is not an http(s) address" }
  if ($Version -notmatch $VersionRe) { Fail-Update "-Portal needs -Version <x.y.z>" }
  if ($Sha256 -cnotmatch '^[0-9a-f]{64}$') { Fail-Update "-Portal needs -Sha256 <the binary's SHA-256 from the portal's SHA256SUMS>" }
  $src = "$Portal/host/$Version/kriya-host-windows-$arch.exe"
  Write-Host "Downloading kriya-host $Version for windows/$arch from $src"
  try { Invoke-WebRequest -UseBasicParsing -Uri $src -OutFile $new } catch { Fail-Update "the download of kriya-host $Version from $src failed" }
  # Checked before it is ever run.
  $got = Get-Sum $new
  if ($got -ne $Sha256) { Remove-Item -Force $new; Fail-Update "checksum mismatch for kriya-host $Version (windows/$arch): expected $Sha256, got $got; nothing was installed" }
  Write-Host "kriya-host ${Version}: checksum OK ($got)"
  $says = "$(& $new version | Select-Object -First 1)".Trim()
  if ($says -ne $Version) { Remove-Item -Force $new; Fail-Update "the downloaded kriya-host says $says, not $Version; nothing was installed" }
}
$old = $null
# A running program can't be replaced but can be renamed: nothing is stopped here (install-service ends and restarts
# this folder's own task; never another Kriya Host's, which the old line `schtasks /End /TN KriyaHost` did).
if (Test-Path $exe) {
  try { Remove-Item -Force "$exe.old" -ErrorAction Stop } catch { }
  $old = if (Test-Path "$exe.old") { "$exe.old-$([DateTime]::UtcNow.Ticks)" } else { "$exe.old" }
  Move-Item -Force $exe $old
}
Move-Item -Force $new $exe
# The previous kriya-host.exe back in its place, and its logon task started again: $false when there was none.
function Restore-Previous {
  if (-not $old -or -not (Test-Path $old)) { return $false }
  Move-Item -Force $exe "$exe.failed-$([DateTime]::UtcNow.Ticks)"
  Move-Item -Force $old $exe
  & $exe install-service | Out-Host
  return $true
}
if ($Join) {
  $skipJoin = $false
  $cfgPath = Join-Path $khome 'config.json'
  if (Test-Path $cfgPath) {
    try {
      $cfg = Get-Content -Raw $cfgPath | ConvertFrom-Json
      if ($cfg.url -and $cfg.url.TrimEnd('/') -eq $Url -and $cfg.key -and -not $cfg.revoked) {
        $skipJoin = $true
        Write-Host "Already joined to $Url in $khome; skipping join."
      }
    } catch { }
  }
  if (-not $skipJoin) {
    if (-not $Root) { $Root = Join-Path $env:USERPROFILE 'kriya-jobs' }
    $a = @('join', '--url', $Url, '--code', $Join, '--root', $Root, '--no-start')
    if ($Name) { $a += @('--name', $Name) }
    if ($Claude) { $a += @('--claude', $Claude) }
    if ($ClickerOnly) { $a += @('--clicker-only') } elseif ($Clicker) { $a += @('--clicker') }
    & $exe @a
    if ($LASTEXITCODE -ne 0) { throw "joining failed" }
  }
}
if ($Replace) { & $exe install-service --replace } else { & $exe install-service }
if ($LASTEXITCODE -ne 0) {
  if ($CheckToken) {
    if (Restore-Previous) { Fail-Update "the logon task for kriya-host $Version could not be installed; rolled back to the previous Kriya Host" }
    Fail-Update "the logon task for kriya-host $Version could not be installed (no previous Kriya Host to roll back to)"
  }
  throw "the logon task was not installed (see above)"
}
Start-Sleep -Seconds 2
& $exe status
if ($CheckToken) {
  # Health check: Kriya One answers 200 once this machine has rejoined with the new version.
  Write-Host "Waiting up to $Wait s for Kriya One to see this machine rejoin with $Version"
  $deadline = (Get-Date).AddSeconds($Wait)
  while ($true) {
    $code = 0
    try { $code = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri "$Url/host/update-check/$CheckToken").StatusCode } catch { }
    if ($code -eq 200) { Write-Host "Kriya One sees this machine: it rejoined with $Version."; exit 0 }
    if ((Get-Date) -ge $deadline) { break }
    Start-Sleep -Seconds 5
  }
  if (Restore-Previous) { Fail-Update "kriya-host $Version did not rejoin within $Wait s; rolled back to the previous Kriya Host" }
  Fail-Update "kriya-host $Version did not rejoin within $Wait s (no previous Kriya Host to roll back to)"
}
if ($Clicker -or $ClickerOnly) {
  Write-Host "Next: plug in the presenter and run: & '$exe' clicker learn   (then press any of its buttons)"
}
