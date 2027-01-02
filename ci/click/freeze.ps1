# freeze.ps1 stop|go: Kriya's own server (the program that listens on 8810) stands still, as on a drive that does not answer, or goes on.
param([string]$Do)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace K -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
$file = "$env:CLICK_STATE\frozen.txt"
if ($Do -eq 'stop') { Set-Content $file @(Get-NetTCPConnection -LocalPort 8810 -State Listen)[0].OwningProcess }
$p = Get-Process -Id ([int](Get-Content $file)); $h = $p.Handle
$r = if ($Do -eq 'stop') { [K.P]::NtSuspendProcess($h) } else { [K.P]::NtResumeProcess($h) }
"$Do $($p.ProcessName) $($p.Id): $r"
if ($r) { exit 1 }
