# What Kriya's guard (its own program, as installed) lets start: the shells Claude Code may use on Windows.
$ErrorActionPreference = 'Continue'
$One = "$env:LOCALAPPDATA\Kriya\One"; $guard = "$One\bin\kriya-win-guard.exe"
$w = 'C:\click\guarded'; New-Item -ItemType Directory -Force $w, "$w\tmp" | Out-Null
'--- permissions'
foreach ($f in 'C:\Program Files', 'C:\Program Files\Git', 'C:\Program Files\Git\bin\bash.exe', 'C:\Program Files\Git\usr\bin\bash.exe', 'C:\Program Files\Git\usr\bin\msys-2.0.dll') { icacls $f }
"WSL's bash in System32: $(Test-Path C:\Windows\System32\bash.exe)"
'--- a copy of Git with the permissions that C:\Program Files gives'
New-Item -ItemType Directory -Force 'C:\Program Files\GitCopy' | Out-Null
robocopy 'C:\Program Files\Git' 'C:\Program Files\GitCopy' /E /COPY:DAT /NFL /NDL /NJH /NJS /NP | Out-Null
icacls 'C:\Program Files\GitCopy\bin\bash.exe'
function Try-It([string]$name, [string[]]$cmd) {
  foreach ($iso in 'appcontainer', 'lowil', 'restricted') {
    $o = & $guard --cwd $w --tmp "$w\tmp" --isolation $iso '--' @cmd 2>&1 | Out-String
    "[$name | $iso] code ${LASTEXITCODE}: $(($o -replace '\s+', ' ').Trim())"
  }
}
Try-It 'cmd' @('C:\Windows\System32\cmd.exe', '/c', 'echo hi')
Try-It 'powershell' @('C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe', '-NoProfile', '-Command', 'echo hi')
foreach ($g in 'Git', 'GitCopy') {
  Try-It "$g bin" @("C:\Program Files\$g\bin\bash.exe", '-c', 'echo hi')
  Try-It "$g usr" @("C:\Program Files\$g\usr\bin\bash.exe", '-c', 'echo hi')
}
if (Test-Path C:\Windows\System32\bash.exe) { Try-It 'WSL bash' @('C:\Windows\System32\bash.exe', '-c', 'echo hi') }
exit 0
