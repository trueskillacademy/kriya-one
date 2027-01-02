# The Windows side of the click-through: install, restart, update, roll back, and what only Windows can tell.
#   win.ps1 channel|install|restart|vault|chip|update|rollback|logs
param([string]$Do, [string]$Version = '')
$ErrorActionPreference = 'Stop'
$Work = 'C:\click'
$One = "$env:LOCALAPPDATA\Kriya\One"
$Inst = "$env:USERPROFILE\Kriya\assistant"
$Out = $env:CLICK_OUT
New-Item -ItemType Directory -Force -Path $Work, $Out | Out-Null
function Note([string]$id, [string]$did, [string]$want, $ok, [string]$seen) {
  $env:N_ID = $id; $env:N_DID = $did; $env:N_WANT = $want; $env:N_OK = "$ok"; $env:N_SEEN = $seen
  node --input-type=module -e "const {note}=await import('file:///'+process.cwd().replaceAll('\\','/')+'/ci/click/lib.mjs');const e=process.env;note(e.N_ID,e.N_DID,e.N_WANT,e.N_OK==='True',e.N_SEEN)"
}
function Health { try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 3 -Uri 'http://127.0.0.1:8810/healthz' } catch { $null } }
function Wait-Health([int]$s = 90) { $t = Get-Date; while (((Get-Date) - $t).TotalSeconds -lt $s) { $h = Health; if ($h) { return $h }; Start-Sleep 1 }; $null }
# Windows PowerShell 5.1, in a process of its own, as a person's window; its words in a file. The time limit ends it.
function In-PowerShell([string]$script, [string]$log, [int]$limit = 420) {
  # The jobs run in PowerShell 7, whose PSModulePath would reach the 5.1 window and hide its own modules there (Get-FileHash).
  $script = "`$env:PSModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine'); $script"
  $f = "$Work\run-$(Get-Random).ps1"; Set-Content -LiteralPath $f -Value $script -Encoding UTF8
  $t = Get-Date
  $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $f -RedirectStandardOutput "$Out\$log.txt" -RedirectStandardError "$Out\$log.err.txt" -PassThru -WindowStyle Hidden
  $null = $p.Handle
  $done = $p.WaitForExit($limit * 1000)
  @{ done = $done; code = $(if ($done) { $p.ExitCode } else { 'still running' }); seconds = [int]((Get-Date) - $t).TotalSeconds; said = (Get-Content -Raw -ErrorAction SilentlyContinue "$Out\$log.txt") }
}
$Channel = "`$env:KRIYA_CHANNEL = 'http://127.0.0.1:8899'; `$env:KRIYA_RELEASE_BASE = ''"
switch ($Do) {
  'channel' {
    Set-Content -LiteralPath "$Work\package\latest.json" -Value '{"version":"0.5.16"}' -Encoding ascii
    Start-Process node -ArgumentList 'ci\click\channel.mjs', "$Work\package", '8899' -WindowStyle Hidden
    Start-Process node -ArgumentList 'ci\click\model.mjs', '11434', "$Out\model.jsonl" -WindowStyle Hidden
    Start-Sleep 2; Invoke-RestMethod http://127.0.0.1:8899/latest.json | Out-Host; Invoke-RestMethod http://127.0.0.1:11434/health | Out-Host
  }
  'install' {
    $r = In-PowerShell "$Channel; irm http://127.0.0.1:8899/install-app.ps1 | iex" 'install'
    $h = Wait-Health
    $win = @(Get-Process KriyaOne -ErrorAction SilentlyContinue)
    Note '0-01-install' 'Ran the one line in Windows PowerShell (from a folder on this machine)' 'Installed, the prompt comes back by itself, Kriya answers, its window is there' ($r.done -and $r.code -eq 0 -and $h -and $win.Count -gt 0) "code $($r.code) after $($r.seconds) s; build $($h.build); KriyaOne processes $($win.Count); $($r.said)"
    $menu = Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter 'Kriya One*.lnk' -ErrorAction SilentlyContinue
    Note '0-02-start-menu' 'Looked in the Start menu' 'An entry Kriya One' ($null -ne $menu) "$($menu.Name -join ', ')"
  }
  'install-old' {
    $r = In-PowerShell "irm https://github.com/trueskillacademy/kriya-one/releases/latest/download/install-app.ps1 | iex" 'install-old'
    $h = Wait-Health
    Note '3-01-install-released' 'Installed the released version with its own one line' 'It answers' ($r.done -and $h -and $h.build -notlike '0.5.16*') "code $($r.code) after $($r.seconds) s; build $($h.build)"
  }
  'restart' {
    $r = In-PowerShell "& '$One\app\deploy\one\kriya-native.ps1' stop; & '$One\app\deploy\one\kriya-native.ps1' start" 'restart' 180
    $h = Wait-Health
    Note '2-10b-restart' 'Kriya stopped and started again' 'It answers' ([bool]$h) "code $($r.code) after $($r.seconds) s; build $($h.build)"
  }
  'vault' {
    # What Kriya itself does when it types the value into a page: the same module, the real key kept by Windows.
    $env:UPA_HOME = "$Inst\agent"; $env:KRIYA_MODE = 'one'; $env:KRIYA_RUNTIME = 'native'
    $said = & "$One\runtime\node\node.exe" ci\click\vault-read.mjs "$One\app" 2>&1 | Out-String
    Note '2-12-vault-value' 'Read the saved value after the restart, with the key Windows keeps (by the installed Kriya''s own vault module, not by a click)' 'The value that was typed' ($said -match 'RESULT same') $said
    $hits = @()
    foreach ($f in (Get-ChildItem "$Inst\logs" -Recurse -File)) {
      $t = Get-Content -Raw -LiteralPath $f.FullName -ErrorAction SilentlyContinue
      if ($t -match 'S3cret-click-0516') { $hits += "$($f.Name): the secret" }
      if ($t -match '(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])') { $hits += "$($f.Name): 64 hex digits" }
    }
    Note '2-13-vault-log' 'Searched Kriya''s logs' 'Neither the secret nor a long row of hex digits' ($hits.Count -eq 0) "$((Get-ChildItem "$Inst\logs" -File).Name -join ', '); found: $($hits -join '; ')"
  }
  'chip' {
    $c = (Get-CimInstance Win32_VideoController).Name -join ', '
    Note '2-31-chip' 'Asked Windows for the graphics chip' 'To compare with the picture of the voice page' $true "Windows says: $c"
  }
  'update' {
    $r = In-PowerShell "$Channel; irm http://127.0.0.1:8899/install-app.ps1 -OutFile $Work\ia.ps1; & $Work\ia.ps1 -Force" 'update'
    $h = Wait-Health
    $nested = Test-Path "$One\app\app"
    Note "3-10-update" 'The one line again, after the web browser was used' '0.5.16 answers, the prompt is back, no folder app\app' ($r.done -and $r.code -eq 0 -and $h.build -like '0.5.16*' -and -not $nested) "code $($r.code) after $($r.seconds) s; build $($h.build); app\app: $nested; $($r.said)"
  }
  'rollback' {
    $r = In-PowerShell "$Channel; irm http://127.0.0.1:8899/install-app.ps1 -OutFile $Work\ia.ps1; & $Work\ia.ps1 -Rollback" 'rollback'
    $h = Wait-Health
    $nested = Test-Path "$One\app\app"
    Note "3-20-rollback" 'install-app.ps1 -Rollback, after the web browser was used' 'The older version answers, no folder app\app' ($r.done -and $r.code -eq 0 -and $h -and $h.build -notlike '0.5.16*' -and -not $nested) "code $($r.code) after $($r.seconds) s; build $($h.build); app\app: $nested; $($r.said)"
  }
  'logs' {
    New-Item -ItemType Directory -Force -Path "$Out\logs" | Out-Null
    Copy-Item "$Inst\logs\*" "$Out\logs" -Recurse -ErrorAction SilentlyContinue
    Copy-Item "$env:LOCALAPPDATA\Kriya\updates\*.log" "$Out\logs" -ErrorAction SilentlyContinue
  }
}
