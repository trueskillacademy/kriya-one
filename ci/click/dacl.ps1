# The default access list of this process's token: who may open the processes it starts.
Add-Type -Namespace K -Name T -MemberDefinition '[DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t); [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess(); [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr t, int c, IntPtr b, int n, out int r);'
$t = [IntPtr]::Zero; [void][K.T]::OpenProcessToken([K.T]::GetCurrentProcess(), 8, [ref]$t)
$n = 0; [void][K.T]::GetTokenInformation($t, 6, [IntPtr]::Zero, 0, [ref]$n); $b = [Runtime.InteropServices.Marshal]::AllocHGlobal($n); [void][K.T]::GetTokenInformation($t, 6, $b, $n, [ref]$n)
$p = [Runtime.InteropServices.Marshal]::ReadIntPtr($b); $len = [Runtime.InteropServices.Marshal]::ReadInt16($p, 2); $raw = New-Object byte[] $len; [Runtime.InteropServices.Marshal]::Copy($p, $raw, 0, $len)
foreach ($a in (New-Object Security.AccessControl.RawAcl $raw, 0)) { "DEFAULT $($a.AceType) $(try { $a.SecurityIdentifier.Translate([Security.Principal.NTAccount]) } catch { $a.SecurityIdentifier }) $('0x{0:x}' -f $a.AccessMask)" }
