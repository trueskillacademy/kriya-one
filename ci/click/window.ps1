# The release's own window, used with Windows' mouse and keyboard: full size, X, and open again from the Start menu and from its file.
$ErrorActionPreference = 'Stop'
$Out = $env:CLICK_OUT; $script:Bad = 0
New-Item -ItemType Directory -Force -Path "$Out\shots" | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace K -Name W -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
'@
[void][K.W]::SetProcessDPIAware()
function Note([string]$id, [string]$did, [string]$want, $ok, [string]$seen) {
  $env:N_ID = $id; $env:N_DID = $did; $env:N_WANT = $want; $env:N_OK = "$([bool]$ok)"; $env:N_SEEN = $seen
  node --input-type=module -e "const {note}=await import('file:///'+process.cwd().replaceAll('\\','/')+'/ci/click/lib.mjs');const e=process.env;note(e.N_ID,e.N_DID,e.N_WANT,e.N_OK==='True',e.N_SEEN,e.N_ID+'-screen.png')"
  if ($LASTEXITCODE) { $script:Bad++ }
}
function Win { @(Get-Process KriyaOne -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })[0] }
function Wait-Win([bool]$there, [int]$s = 30) { for ($n = 0; $n -lt $s * 2; $n++) { $w = Win; if ([bool]$w -eq $there) { return $w }; Start-Sleep -Milliseconds 500 }; Win }
function Rect($w) { $r = New-Object K.W+R; [void][K.W]::GetWindowRect($w.MainWindowHandle, [ref]$r); $r }
function Say($w) { if (-not $w) { return 'no window' }; $r = Rect $w; "`"$($w.MainWindowTitle)`" at $($r.L),$($r.T) to $($r.Rt),$($r.B), full size: $([K.W]::IsZoomed($w.MainWindowHandle))" }
function Click([int]$x, [int]$y, [int]$times = 1) { [void][K.W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 200; for ($n = 0; $n -lt $times; $n++) { [K.W]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [K.W]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80 } }
function Shot([string]$id) { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save("$Out\shots\$id-screen.png"); $g.Dispose(); $i.Dispose() }
function Front($w) { [void][K.W]::SetForegroundWindow($w.MainWindowHandle); Start-Sleep -Milliseconds 800 }
function Lnk { @(Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter 'Kriya One.lnk')[0].FullName }

$w = Wait-Win $true; Shot '11-01'
Note '11-01' 'Looked at the screen after the install' 'Kriya One''s own window is there' ([bool]$w) (Say $w)
if (-not $w) { Write-Host 'no window: nothing more to click'; exit 1 }
Front $w; $r = Rect $w; $was = [K.W]::IsZoomed($w.MainWindowHandle)
Click ([int](($r.L + $r.Rt) / 2)) ($r.T + 14) 2; Start-Sleep 2; Shot '11-02'
Note '11-02' 'Double click on the title bar' 'Full size, or back from it' ([K.W]::IsZoomed($w.MainWindowHandle) -ne $was) (Say (Win))
$r = Rect (Win); Click ($r.Rt - 24) ($r.T + 16); Start-Sleep 1
$gone = Wait-Win $false 15; Shot '11-03'
$alive = try { [bool](Invoke-RestMethod -TimeoutSec 5 http://127.0.0.1:8810/healthz) } catch { $false }
Note '11-03' 'X of the window' 'The window goes away, Kriya goes on running' (-not $gone -and $alive) "window: $(Say $gone); Kriya answers: $alive; programs KriyaOne: $(@(Get-Process KriyaOne -ErrorAction SilentlyContinue).Count)"
$lnk = Lnk
[System.Windows.Forms.SendKeys]::SendWait('^{ESC}'); Start-Sleep 2; [System.Windows.Forms.SendKeys]::SendWait('Kriya One'); Start-Sleep 12; Shot '11-04-menu'; [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
$w = Wait-Win $true 20; Start-Sleep 6; Shot '11-04'
Note '11-04' 'Start menu: typed Kriya One, Enter' 'The window is back' ([bool]$w) (Say $w)
if ($w) { Front $w; $r = Rect $w; Click ($r.Rt - 24) ($r.T + 16); [void](Wait-Win $false 15) }
[System.Windows.Forms.SendKeys]::SendWait('{ESC}'); Start-Sleep 1; Invoke-Item -LiteralPath $lnk; $w = Wait-Win $true 20; Start-Sleep 6; Shot '11-05'
Note '11-05' 'X again, then opened the Start menu''s entry itself' 'The window is back, with the same page' ([bool]$w) (Say $w)
if ($script:Bad) { exit 1 }
