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
param(
  [string]$Join = "",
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
Write-Host "Downloading kriya-host for windows/$arch from $Url"
Invoke-WebRequest -UseBasicParsing -Uri "$Url/host/bin/kriya-host-windows-$arch.exe" -OutFile "$exe.new"
# A running program can't be replaced but can be renamed: nothing is stopped here (install-service ends and restarts
# this folder's own task; never another Kriya Host's, which the old line `schtasks /End /TN KriyaHost` did).
if (Test-Path $exe) {
  try { Remove-Item -Force "$exe.old" -ErrorAction Stop } catch { }
  $old = if (Test-Path "$exe.old") { "$exe.old-$([DateTime]::UtcNow.Ticks)" } else { "$exe.old" }
  Move-Item -Force $exe $old
}
Move-Item -Force "$exe.new" $exe
if ($Join) {
  if (-not $Root) { $Root = Join-Path $env:USERPROFILE 'kriya-jobs' }
  $a = @('join', '--url', $Url, '--code', $Join, '--root', $Root, '--no-start')
  if ($Name) { $a += @('--name', $Name) }
  if ($Claude) { $a += @('--claude', $Claude) }
  if ($ClickerOnly) { $a += @('--clicker-only') } elseif ($Clicker) { $a += @('--clicker') }
  & $exe @a
  if ($LASTEXITCODE -ne 0) { throw "joining failed" }
} elseif (-not (Test-Path (Join-Path $khome 'config.json'))) {
  throw "not joined yet: run this again with -Join <code> (Kriya -> Settings -> Machines -> Add machine)"
}
if ($Replace) { & $exe install-service --replace } else { & $exe install-service }
if ($LASTEXITCODE -ne 0) { throw "the logon task was not installed (see above)" }
Start-Sleep -Seconds 2
& $exe status
if ($Clicker -or $ClickerOnly) {
  Write-Host "Next: plug in the presenter and run: & '$exe' clicker learn   (then press any of its buttons)"
}
