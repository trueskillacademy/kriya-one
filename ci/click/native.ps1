# native.ps1 stop|start: as Kriya's own stop and start.
param([string]$Do)
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Kriya\One\app\deploy\one\kriya-native.ps1" $Do
exit $LASTEXITCODE
