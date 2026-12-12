# REAL-ENV P0 host task for oldwindows (docs/testing/real-env.md). Run from the repo checkout of the commit under test,
# in a normal (not elevated) PowerShell, as the person's own user:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File test\real-env\host-task.ps1 `
#     -Lab dist\native-windows\KriyaOneLab-Setup-<v>-x64-unsigned.exe `
#     -Release "$env:LOCALAPPDATA\Programs\Kriya One" `
#     [-N1 <Lab setup N+1>] [-N2 <Lab setup N+2>]
#
# -Release is an INSTALLED release folder (or an unpacked one): RE-00 starts a second instance of it ("re00", port
# 8850, %USERPROFILE%\KriyaLab\re00), never the person's "assistant" instance.
# Results: %USERPROFILE%\KriyaLab\results\windows-p0-<UTC time>\ (REPORT.md, report.html, results.jsonl, screenshots\).
param(
  [Parameter(Mandatory = $true)][string]$Lab,
  [Parameter(Mandatory = $true)][string]$Release,
  [string]$N1 = '',
  [string]$N2 = '',
  [double]$BudgetUsd = 1,
  [switch]$Stop
)
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..\..'))
if (-not $env:REAL_ENV_TOKENS) { $env:REAL_ENV_TOKENS = '1' }
$env:REAL_ENV_BUDGET_USD = "$BudgetUsd"
$out = Join-Path $env:USERPROFILE ("KriyaLab\results\windows-p0-" + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
New-Item -ItemType Directory -Force -Path $out | Out-Null
if (-not $env:CHROMIUM_PATH) {
  $c = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'ms-playwright') -Filter chrome.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { $env:CHROMIUM_PATH = $c.FullName }
}
$runnerArgs = @('test\real-env\run.mjs', '--machine', 'windows', '--tier', 'p0', '--out', $out, '--lab', $Lab, '--release', $Release)
if ($N1) { $runnerArgs += @('--n1', $N1) }
if ($N2) { $runnerArgs += @('--n2', $N2) }
if ($Stop) { $runnerArgs += '--stop' }
& node @runnerArgs 2>&1 | Tee-Object -FilePath (Join-Path $out 'runner.log')
$code = $LASTEXITCODE
Write-Host "report: $out\REPORT.md"
exit $code
