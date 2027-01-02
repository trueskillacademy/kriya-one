# The 2-minute answers with Git for Windows: real Claude Code in Kriya's guard, as this machine's administrator and as a normal user.
$ErrorActionPreference = 'Continue'
$One = "$env:LOCALAPPDATA\Kriya\One"; $T = 'C:\click\tools'
New-Item -ItemType Directory -Force $T, $env:CLICK_OUT | Out-Null
Copy-Item "$One\bin\kriya-win-guard.exe", "$One\runtime\node\node.exe", 'ci\click\diag-claude.mjs', 'ci\click\diag-spawn.mjs', 'ci\click\diag-pty.mjs' $T
$claude = (Get-ChildItem C:\click\cc -Recurse -Filter claude.exe | Sort-Object Length -Descending)[0].FullName; Copy-Item $claude "$T\claude.exe"
Start-Process node -ArgumentList 'ci\click\model.mjs', '11434', "$env:CLICK_OUT\model.jsonl" -WindowStyle Hidden
"Git: $(& 'C:\Program Files\Git\cmd\git.exe' --version); administrator: $(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')); EnableLUA: $((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).EnableLUA)"
Copy-Item ci\click\dacl.ps1, C:\click\guard-mended.exe $T
$run = @"
`$ErrorActionPreference = 'Continue'
whoami /groups | Select-String 'Mandatory|Administrators'
robocopy 'C:\Program Files\Git' "`$env:USERPROFILE\GitOwn" /E /COPY:DAT /NFL /NDL /NJH /NJS /NP /MT:16 | Out-Null
New-Item -ItemType Directory -Force "`$env:USERPROFILE\sp\tmp" | Out-Null; Copy-Item $T\diag-spawn.mjs "`$env:USERPROFILE\sp"
'--- spawn, restricted'; & $T\kriya-win-guard.exe --cwd "`$env:USERPROFILE\sp" --tmp "`$env:USERPROFILE\sp\tmp" --isolation restricted '--' $T\node.exe "`$env:USERPROFILE\sp\diag-spawn.mjs"
'--- who a new process of the guarded program belongs to (default access list)'
& $T\kriya-win-guard.exe --cwd "`$env:USERPROFILE\sp" --tmp "`$env:USERPROFILE\sp\tmp" --isolation restricted '--' powershell -NoProfile -ExecutionPolicy Bypass -File $T\dacl.ps1
'--- claude'; & $T\node.exe $T\diag-claude.mjs $T\kriya-win-guard.exe $T\claude.exe "`$env:USERNAME, guard as released"
& $T\node.exe $T\diag-claude.mjs $T\guard-mended.exe $T\claude.exe "`$env:USERNAME, guard MENDED"
"@
Set-Content "$T\run.ps1" $run
'=== administrator'; & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$T\run.ps1" 2>&1 | Out-String
'=== normal user'
$pw = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(18)) + 'aA1!'
New-LocalUser clicker -Password (ConvertTo-SecureString $pw -AsPlainText -Force) | Out-Null; Add-LocalGroupMember Users clicker
icacls C:\click /grant 'Users:(OI)(CI)(RX)' | Out-Null
Set-Content 'C:\Users\Public\n.cmd' "@powershell -NoProfile -ExecutionPolicy Bypass -File $T\run.ps1 > C:\Users\Public\n.txt 2>&1`r`n@echo done> C:\Users\Public\n.end"
Register-ScheduledTask -TaskName clicker -Action (New-ScheduledTaskAction -Execute 'C:\Windows\System32\cmd.exe' -Argument '/c C:\Users\Public\n.cmd') -User "$env:COMPUTERNAME\clicker" -Password $pw -RunLevel Limited | Out-Null
net localgroup 'Performance Log Users' clicker /add | Out-Null
secedit /export /cfg C:\click\sec.inf /areas USER_RIGHTS | Out-Null
$sid = (Get-LocalUser clicker).SID.Value
(Get-Content C:\click\sec.inf) -replace '^(SeBatchLogonRight = .*)$', "`$1,*$sid" | Set-Content C:\click\sec.inf -Encoding unicode
secedit /configure /db C:\click\sec.sdb /cfg C:\click\sec.inf /areas USER_RIGHTS | Out-Null
Start-ScheduledTask -TaskName clicker
for ($n = 0; $n -lt 330 -and -not (Test-Path C:\Users\Public\n.end); $n++) { Start-Sleep 1 }
"task: $((Get-ScheduledTaskInfo -TaskName clicker).LastTaskResult)"; Get-Content C:\Users\Public\n.txt -ErrorAction SilentlyContinue | Out-String
exit 0
