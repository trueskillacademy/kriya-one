# NAT-TEST2 host task for Windows (oldwindows): Kriya One as installed (test/real-env/installed.mjs, docs/RELEASING.md
# step 5d). Run from the repo checkout of the release commit, as the PC's own user (no admin):
#   powershell -ExecutionPolicy Bypass -File test\real-env\installed-host-task.ps1 -Channel <release folder|public|build> [-From public] [-Only fresh,upgrade]
# Every install is a throwaway: its own name (t2-...), port pair from 19700, data folder and %LOCALAPPDATA% in a scratch
# folder, so the PC's own Kriya One (%USERPROFILE%\Kriya, %LOCALAPPDATA%\Kriya\app, its logon task) is never touched; it
# is uninstalled with -Purge at the end. Add machine is by hand on Windows: its steps are written next to the report.
param(
  [string]$Channel = 'public',
  [string]$From = 'public',
  [string]$Only = 'fresh,upgrade',
  [string]$Out = ''
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')
if (-not $Out) { $Out = Join-Path $env:USERPROFILE ("KriyaLab\results\installed-" + (Get-Date -Format 'yyyyMMddTHHmmss')) }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'installed-host-task: Node.js 24 is needed' }
if (-not (Test-Path -LiteralPath 'node_modules\playwright-core')) {
  & npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
}
$null = New-Item -ItemType Directory -Force -Path $Out
& node test\real-env\installed.mjs --channel $Channel --from $From --only $Only --out $Out
$code = $LASTEXITCODE
Write-Host "installed-host-task: exit $code; report: $(Join-Path $Out 'REPORT.md')"
exit $code
