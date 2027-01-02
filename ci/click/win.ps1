# The Windows side of the click-through: install, restart, update, roll back, and what only Windows can tell.
#   win.ps1 channel|install|install-old|restart|vault|chip|update|rollback|logs
# A step that failed ends this script red; the job goes on and ends red too.
param([string]$Do, [string]$At = '2')
$ErrorActionPreference = 'Stop'
$Work = 'C:\click'
# CLICK_USER: a normal user without administrator rights, as most people have; Kriya is installed and runs as that user. Empty: this machine's administrator.
$User = $env:CLICK_USER
$Profile_ = if ($User) { "C:\Users\$User" } else { $env:USERPROFILE }
$Local = "$Profile_\AppData\Local"
$One = "$Local\Kriya\One"
$Inst = "$Profile_\Kriya\assistant"
$Out = $env:CLICK_OUT
$Parts = @('app', 'shell', 'runtime', 'bin')
$script:Bad = 0
New-Item -ItemType Directory -Force -Path $Work, $Out, $env:CLICK_STATE, "$Out\shots" | Out-Null
function Note([string]$id, [string]$did, [string]$want, $ok, [string]$seen) {
  $env:N_ID = $id; $env:N_DID = $did; $env:N_WANT = $want; $env:N_OK = "$([bool]$ok)"; $env:N_SEEN = $seen
  node --input-type=module -e "const {note}=await import('file:///'+process.cwd().replaceAll('\\','/')+'/ci/click/lib.mjs');const e=process.env;note(e.N_ID,e.N_DID,e.N_WANT,e.N_OK==='True',e.N_SEEN)"
  if ($LASTEXITCODE) { $script:Bad++ }
}
function Health { try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 3 -Uri 'http://127.0.0.1:8810/healthz' } catch { $null } }
function Wait-Health([int]$s = 90) { $t = Get-Date; while (((Get-Date) - $t).TotalSeconds -lt $s) { $h = Health; if ($h) { return $h }; Start-Sleep 1 }; $null }
# The whole screen of this machine, as a person sees it: Kriya's real window too.
function Screen([string]$id) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($i)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $i.Save("$Out\shots\$id-screen.png"); $g.Dispose(); $i.Dispose()
  } catch { Write-Host "no picture of the screen: $($_.Exception.Message)" }
}
# Windows PowerShell as a person starts it: Windows' own task service opens it on the desktop, with the user's settings and
# environment and nothing of this PowerShell 7 or of the job. What it says goes to a transcript; `back` = its prompt came back.
function In-PowerShell([string]$line, [string]$log, [int]$limit = 420) {
  $f = "$Out\$log.txt"; $end = "$Work\$log.end"; Remove-Item $f, $end -Force -ErrorAction SilentlyContinue
  $text = "Start-Transcript -LiteralPath '$f' | Out-Null; Write-Host ('Windows PowerShell ' + `$PSVersionTable.PSVersion + ', modules from ' + `$env:PSModulePath); `$code = 0; try { $line } catch { `$code = 1; Write-Host ('ERROR ' + `$_) }; Stop-Transcript | Out-Null; Set-Content -LiteralPath '$end' -Value `$code"
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($text))
  $t = Get-Date
  $a = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-EncodedCommand $enc" -WorkingDirectory $(if ($User) { "C:\Users\Public" } else { $env:USERPROFILE })
  $who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
  if ($User) { Register-ScheduledTask -TaskName "click-$log" -Action $a -Settings $set -User "$env:COMPUTERNAME\$User" -Password (Get-Content "$env:CLICK_STATE\user.txt") -RunLevel Limited -Force | Out-Null }
  else { Register-ScheduledTask -TaskName "click-$log" -Action $a -Principal $who -Settings $set -Force | Out-Null }
  Start-ScheduledTask -TaskName "click-$log"
  while (-not (Test-Path $end) -and ((Get-Date) - $t).TotalSeconds -lt $limit) { Start-Sleep -Milliseconds 500 }
  $back = Test-Path $end; Start-Sleep -Milliseconds 300
  $code = if ($back) { [int](Get-Content $end -Raw).Trim() } else { "no prompt after $limit s; the task says $((Get-ScheduledTaskInfo -TaskName "click-$log").LastTaskResult)" }
  $said = (Get-Content -Raw -ErrorAction SilentlyContinue $f) -replace '(?s)^\*{5,}.*?\*{5,}\s*', ''
  Write-Host "--- $log`n$said`n---"
  @{ done = $back; code = $code; seconds = [int]((Get-Date) - $t).TotalSeconds; said = $said }
}
# Every file of the installed app with its SHA-256: what a roll back must bring back.
function Tree {
  $m = @{}
  foreach ($p in $Parts) { foreach ($x in (Get-ChildItem -LiteralPath "$One\$p" -Recurse -File -Force -ErrorAction SilentlyContinue)) { $m[$x.FullName.Substring($One.Length + 1)] = (Get-FileHash -LiteralPath $x.FullName -ErrorAction SilentlyContinue).Hash } }
  $m
}
function Folders { (Get-ChildItem -LiteralPath "$Local\Kriya" -Force).Name -join ', ' }
$Channel = "`$env:KRIYA_CHANNEL = 'http://127.0.0.1:8899'"
switch ($Do) {
  'channel' {
    Set-Content -LiteralPath "$Work\package\latest.json" -Value '{"version":"0.5.16"}' -Encoding ascii
    Start-Process node -ArgumentList 'ci\click\channel.mjs', "$Work\package", '8899' -WindowStyle Hidden
    Start-Process node -ArgumentList 'ci\click\model.mjs', '11434', "$Out\model.jsonl" -WindowStyle Hidden
    Start-Sleep 2; Invoke-RestMethod http://127.0.0.1:8899/latest.json | Out-Host; Invoke-RestMethod http://127.0.0.1:11434/health | Out-Host
  }
  'user' {
    if (-not $User) { Write-Host 'as this machine''s administrator'; break }
    $pw = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(18)) + 'aA1!'
    New-LocalUser $User -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -PasswordNeverExpires | Out-Null; Add-LocalGroupMember Users $User
    Set-Content "$env:CLICK_STATE\user.txt" $pw -NoNewline
    icacls $Work /grant 'Users:(OI)(CI)(M)' | Out-Null
    icacls $env:CLICK_STATE /inheritance:r /grant "$env:USERNAME`:(OI)(CI)F" 'Users:(CI)(RX)' | Out-Null
    # It may start tasks with its password.
    secedit /export /cfg "$Work\sec.inf" /areas USER_RIGHTS | Out-Null
    $sid = (Get-LocalUser $User).SID.Value
    (Get-Content "$Work\sec.inf") -replace '^(SeBatchLogonRight = .*)$', "`$1,*$sid" | Set-Content "$Work\sec.inf" -Encoding unicode
    secedit /configure /db "$Work\sec.sdb" /cfg "$Work\sec.inf" /areas USER_RIGHTS | Out-Null
    $r = In-PowerShell 'whoami; (New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole(''Administrators''); git --version' 'user' 60
    Note '0-00-user' 'A normal user of this PC, with Git for Windows installed' 'Not an administrator' ($r.done -and $r.said -match '(?m)^False') $r.said
  }
  'install' {
    $r = In-PowerShell "$Channel; irm http://127.0.0.1:8899/install-app.ps1 | iex" 'install'
    $h = Wait-Health; Start-Sleep 8
    $win = @(Get-Process KriyaOne -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)
    Screen '0-01-install'
    Note '0-01-install' 'Ran the one line in Windows PowerShell (from a folder on this machine)' 'Installed, the prompt comes back by itself, Kriya answers, its window is there' ($r.done -and $r.code -eq 0 -and $h.build -like '0.5.16*' -and ($win.Count -gt 0 -or $User)) "code $($r.code) after $($r.seconds) s; build $($h.build); user: $(if ($User) { "$User (no desktop: its window is not seen here)" } else { 'administrator' }); windows: $($win.MainWindowTitle -join ', '); $($r.said)"
    $menu = @(Get-ChildItem "$Profile_\AppData\Roaming\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter 'Kriya One*.lnk' -ErrorAction SilentlyContinue)
    Note '0-02-start-menu' 'Looked in the Start menu' 'An entry Kriya One' ($menu.Count -gt 0) "$($menu.Name -join ', ')"
    # A person may type `powershell` inside PowerShell 7: does the installer's check still find its command there?
    $said = & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command '(Get-Command Get-FileHash).Name' 2>&1 | Out-String
    Note '0-03-powershell-in-7' 'Typed powershell inside PowerShell 7, asked for Get-FileHash' 'It is known there' ($said -match '(?m)^Get-FileHash\s*$') $said
  }
  'install-old' {
    $r = In-PowerShell 'irm https://github.com/trueskillacademy/kriya-one/releases/latest/download/install-app.ps1 | iex' 'install-old' 200
    $h = Wait-Health; Start-Sleep 8
    Screen '3-01-install-released'
    Note '3-01-install-released' 'Installed the released version with its own one line' '0.5.14 answers (its installer is known not to give the prompt back; 0.5.16 mends that)' ($h.build -like '0.5.14*' -and (-not $r.done -or $r.code -eq 0)) "prompt back: $($r.done); code $($r.code) after $($r.seconds) s; build $($h.build); $($r.said)"
    Tree | ConvertTo-Json | Set-Content "$Work\tree-old.json"
    if ($env:CLICK_OLDWINDOW -eq 'closed') {
      # The person closes the window that never came back. Only that PowerShell ends; Kriya goes on.
      $w = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match '-EncodedCommand' })
      $w | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
      Start-Sleep 3; $h = Health
      Note '3-02-old-window-closed' 'Closed the window of the 0.5.14 installer, which was still waiting' 'One window closed, Kriya still answers' ($w.Count -eq 1 -and $h) "windows closed: $($w.Count); build $($h.build)"
    }
  }
  'restart' {
    $was = @(Get-NetTCPConnection -LocalPort 8810 -State Listen -ErrorAction SilentlyContinue).OwningProcess
    $ps1 = "$One\app\deploy\one\kriya-native.ps1"
    $r = In-PowerShell "powershell -NoProfile -ExecutionPolicy Bypass -File '$ps1' stop; powershell -NoProfile -ExecutionPolicy Bypass -File '$ps1' start" 'restart' 180
    $h = Wait-Health
    $now = @(Get-NetTCPConnection -LocalPort 8810 -State Listen -ErrorAction SilentlyContinue).OwningProcess
    Note '2-10b-restart' 'Kriya stopped and started again' 'It answers, as a new process' ($h -and $was -and $now -and "$was" -ne "$now") "after $($r.seconds) s; build $($h.build); process $was, then $now; $($r.said)"
  }
  'vault' {
    # What Kriya itself does when it types the value into a page: the same module, the real key kept by Windows.
    Copy-Item ci\click\vault-read.mjs "$Work\vault-read.mjs" -Force
    $said = (In-PowerShell "`$env:UPA_HOME = '$Inst\agent'; `$env:KRIYA_MODE = 'one'; `$env:KRIYA_RUNTIME = 'native'; & '$One\runtime\node\node.exe' '$Work\vault-read.mjs' '$One\app' 2>&1 | Out-Host" 'vault' 60).said
    Note $(if ($At -eq '2') { '2-12-vault-value' } else { "$At-vault-value" }) 'Read the saved value again, with the key Windows keeps (by the installed Kriya''s own vault module, not by a click)' 'The value that was typed' ($said -match 'RESULT same') $said
    $hits = @(); $logs = @(Get-ChildItem "$Inst\logs" -Recurse -File -ErrorAction SilentlyContinue | Where-Object Length -gt 0)
    foreach ($f in $logs) {
      $t = Get-Content -Raw -LiteralPath $f.FullName
      if ($t -match 'S3cret-click-0516') { $hits += "$($f.Name): the secret" }
      if ($t -match '(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])') { $hits += "$($f.Name): 64 hex digits" }
    }
    if ($At -eq '2') { Note '2-13-vault-log' 'Searched Kriya''s logs' 'Logs are there, with neither the secret nor a long row of hex digits' ($logs.Count -gt 0 -and $hits.Count -eq 0) "$($logs.Name -join ', '); found: $($hits -join '; ')" }
  }
  'chip' {
    $c = @((Get-CimInstance Win32_VideoController).Name | Where-Object { $_ })
    Set-Content "$env:CLICK_STATE\chip.txt" ($c -join "`n")
    Note '2-31-chip' 'Asked Windows for the graphics chip' 'A name, for the voice page to show' ($c.Count -gt 0) "Windows says: $($c -join ', ')"
  }
  'update' {
    $r = In-PowerShell "$Channel; irm http://127.0.0.1:8899/install-app.ps1 | iex" 'update'
    $h = Wait-Health; Start-Sleep 8
    Screen '3-10-update'
    $nested = Test-Path "$One\app\app"; $left = Test-Path "$One.rollback"
    Note '3-10-update' 'The one line, after the web browser was used' '0.5.16 answers, the prompt is back, no folder app\app, no half copy One.rollback' ($r.done -and $r.code -eq 0 -and $h.build -like '0.5.16*' -and -not $nested -and -not $left) "code $($r.code) after $($r.seconds) s; build $($h.build); app\app: $nested; folders: $(Folders); $(($r.said -split 'Kriya One: reading the release')[-1])"
  }
  'again' {
    $r = In-PowerShell "$Channel; irm http://127.0.0.1:8899/install-app.ps1 | iex" 'again'
    $h = Wait-Health; $b = Get-Content "$One\app\BUILD_ID" -ErrorAction SilentlyContinue
    Note '3-13-again' 'Ran the one line once more after the update that failed' '0.5.16 answers' ($r.done -and $r.code -eq 0 -and $h.build -like '0.5.16*') "code $($r.code) after $($r.seconds) s; build $($h.build); BUILD_ID on the disk $b; $(($r.said -split 'Kriya One: reading the release')[-1])"
  }
  'rollback' {
    # A file in use: another program reads one of the app's own files all the time and lets nobody delete or change it.
    $held = "$One\app\LICENSE"; $flag = "$Work\held"; Remove-Item $flag -ErrorAction SilentlyContinue
    $hold = Start-Process pwsh -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', "`$s = [IO.File]::Open('$held', 'Open', 'Read', 'Read'); Set-Content '$flag' 1; Start-Sleep 900"
    $null = $hold.Handle
    for ($n = 0; $n -lt 40 -and -not (Test-Path $flag); $n++) { Start-Sleep -Milliseconds 500 }
    $busy = $false; try { [IO.File]::Open($held, 'Open', 'ReadWrite', 'None').Dispose() } catch { $busy = $true }
    Note '3-19-file-in-use' 'Opened one of the app''s files in another program' 'Windows says that it is in use' ($busy -and -not $hold.HasExited) $held
    $r = In-PowerShell "curl.exe -fsSL http://127.0.0.1:8899/install-app.ps1 -o '$Work\ia.ps1'; $Channel; powershell -NoProfile -ExecutionPolicy Bypass -File '$Work\ia.ps1' -Rollback; if (`$LASTEXITCODE) { throw 'code ' + `$LASTEXITCODE }" 'rollback'
    $h = Wait-Health; Start-Sleep 8
    Screen '3-20-rollback'
    $held2 = -not $hold.HasExited
    $nested = Test-Path "$One\app\app"; $old = @("$One.previous", "$One.rollback" | Where-Object { Test-Path $_ })
    Note '3-20-rollback' 'install-app.ps1 -Rollback, after the web browser was used and with a file in use' '0.5.14 answers, no folder app\app, no old copy left' ($held2 -and $r.done -and $r.code -eq 0 -and $h.build -like '0.5.14*' -and -not $nested -and -not $old.Count) "code $($r.code) after $($r.seconds) s; build $($h.build); file still in use: $held2; app\app: $nested; old copies: $($old -join ', '); folders: $(Folders); $(($r.said -split 'Kriya One: reading the release')[-1])"
    Stop-Process -Id $hold.Id -Force -ErrorAction SilentlyContinue
    $was = Get-Content "$Work\tree-old.json" -Raw | ConvertFrom-Json -AsHashtable; $now = Tree
    $gone = @($was.Keys | Where-Object { -not $now.ContainsKey($_) }); $more = @($now.Keys | Where-Object { -not $was.ContainsKey($_) }); $other = @($was.Keys | Where-Object { $now.ContainsKey($_) -and $now[$_] -ne $was[$_] })
    Note '3-20b-same-files' 'Compared every file of the app with the 0.5.14 that was installed first' 'The same files, none missing, none of 0.5.16 left' ($was.Count -gt 100 -and -not ($gone.Count + $more.Count + $other.Count)) "$($was.Count) files then, $($now.Count) now; missing $($gone.Count): $(($gone | Select-Object -First 8) -join ', '); more $($more.Count): $(($more | Select-Object -First 12) -join ', '); different $($other.Count): $(($other | Select-Object -First 8) -join ', ')"
  }
  'logs' {
    New-Item -ItemType Directory -Force -Path "$Out\logs" | Out-Null
    Copy-Item "$Inst\logs\*" "$Out\logs" -Recurse -ErrorAction SilentlyContinue
    Copy-Item "$Local\Kriya\updates\*.log" "$Out\logs" -ErrorAction SilentlyContinue
  }
  default { throw "win.ps1: $Do ?" }
}
if ($script:Bad) { Write-Host "$($script:Bad) step(s) FAILED"; exit 1 }
exit 0
