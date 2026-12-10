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
$Url = $Url.TrimEnd('/')
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
$khome = Join-Path $env:USERPROFILE '.kriya-host'
if ($env:KRIYA_HOST_HOME) { $khome = $env:KRIYA_HOST_HOME -replace '^~[\\/]', ($env:USERPROFILE + '\') }
$dir = Join-Path $khome 'bin'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$exe = Join-Path $dir 'kriya-host.exe'
if ($CheckToken -and $CheckToken -notmatch '^[0-9a-f]{32}$') { throw "-CheckToken is 32 hex characters" }
function Fail-Update([string]$why) {
  Write-Host "kriya-host update: $why"
  if ($CheckToken) {
    $body = @{ failed = $why.Substring(0, [Math]::Min(300, $why.Length)) } | ConvertTo-Json -Compress
    try { Invoke-WebRequest -UseBasicParsing -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 20 -Uri "$Url/host/update-check/$CheckToken" | Out-Null } catch { }
  }
  throw "kriya-host update: $why"
}
if ($Portal) {
  $Portal = $Portal.TrimEnd('/')
  if ($Portal -notmatch '^https?://[^\s''"`;|&$<>]+$') { Fail-Update "-Portal is not an http(s) address" }
  if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { Fail-Update "-Portal needs -Version <x.y.z>" }
  if ($Sha256 -cnotmatch '^[0-9a-f]{64}$') { Fail-Update "-Portal needs -Sha256 <the binary's SHA-256 from the portal's SHA256SUMS>" }
  $src = "$Portal/host/$Version/kriya-host-windows-$arch.exe"
  Write-Host "Downloading kriya-host $Version for windows/$arch from $src"
  try { Invoke-WebRequest -UseBasicParsing -Uri $src -OutFile "$exe.new" } catch { Fail-Update "the download of kriya-host $Version from $src failed" }
  # Checked before it is ever run.
  $got = (Get-FileHash -Algorithm SHA256 "$exe.new").Hash.ToLowerInvariant()
  if ($got -ne $Sha256) { Remove-Item -Force "$exe.new"; Fail-Update "checksum mismatch for kriya-host $Version (windows/$arch): expected $Sha256, got $got; nothing was installed" }
  Write-Host "kriya-host ${Version}: checksum OK ($got)"
  $says = "$(& "$exe.new" version | Select-Object -First 1)".Trim()
  if ($says -ne $Version) { Remove-Item -Force "$exe.new"; Fail-Update "the downloaded kriya-host says $says, not $Version; nothing was installed" }
} else {
  Write-Host "Downloading kriya-host for windows/$arch from $Url"
  Invoke-WebRequest -UseBasicParsing -Uri "$Url/host/bin/kriya-host-windows-$arch.exe" -OutFile "$exe.new"
}
$old = $null
# A running program can't be replaced but can be renamed: nothing is stopped here (install-service ends and restarts
# this folder's own task; never another Kriya Host's, which the old line `schtasks /End /TN KriyaHost` did).
if (Test-Path $exe) {
  try { Remove-Item -Force "$exe.old" -ErrorAction Stop } catch { }
  $old = if (Test-Path "$exe.old") { "$exe.old-$([DateTime]::UtcNow.Ticks)" } else { "$exe.old" }
  Move-Item -Force $exe $old
}
Move-Item -Force "$exe.new" $exe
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
} elseif (-not (Test-Path (Join-Path $khome 'config.json'))) {
  throw "not joined yet: run this again with -Join <code> (Kriya -> Settings -> Machines -> Add machine)"
}
if ($Replace) { & $exe install-service --replace } else { & $exe install-service }
if ($LASTEXITCODE -ne 0) { throw "the logon task was not installed (see above)" }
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
  if ($old -and (Test-Path $old)) {
    Move-Item -Force $exe "$exe.failed-$([DateTime]::UtcNow.Ticks)"
    Move-Item -Force $old $exe
    & $exe install-service
    Fail-Update "kriya-host $Version did not rejoin within $Wait s; rolled back to the previous Kriya Host"
  }
  Fail-Update "kriya-host $Version did not rejoin within $Wait s (no previous Kriya Host to roll back to)"
}
if ($Clicker -or $ClickerOnly) {
  Write-Host "Next: plug in the presenter and run: & '$exe' clicker learn   (then press any of its buttons)"
}
