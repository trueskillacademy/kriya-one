# O1 · Kriya One Native Windows System Tray Helper (0 Electron bloat)
# Lightweight PowerShell + .NET System.Windows.Forms.NotifyIcon tray icon for Kriya One Native.
# Provides Open Kriya, Restart, View Logs, Status, and Quit actions directly from the Windows tray.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -WindowStyle Hidden -File deploy\one\kriya-tray.ps1 [-Name assistant] [-Port 8810] [-Bind 127.0.0.1] [-Data DIR] [-AppRoot DIR] [-Check] [-Help]

[CmdletBinding()]
param(
  [string]$Name = $(if ($env:KRIYA_ONE_NAME) { $env:KRIYA_ONE_NAME } else { 'assistant' }),
  [int]$Port = $(if ($env:KRIYA_ONE_PORT) { [int]$env:KRIYA_ONE_PORT } else { 8810 }),
  [string]$Bind = $(if ($env:KRIYA_ONE_BIND) { $env:KRIYA_ONE_BIND } else { '127.0.0.1' }),
  [string]$Data = $(if ($env:KRIYA_DIR) { $env:KRIYA_DIR } else { '' }),
  [string]$AppRoot = $(if ($env:KRIYA_APP_ROOT) { $env:KRIYA_APP_ROOT } else { '' }),
  [switch]$Check,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

function Get-KriyaTrayUsage {
  @'
Kriya One Native Windows System Tray Helper (0 Electron bloat).
Usage: kriya-tray.ps1 [options]

Options:
  -Name NAME      Instance name (default: assistant)
  -Port PORT      Panel port (default: 8810)
  -Bind ADDR      Bind address (default: 127.0.0.1)
  -Data DIR       Base data directory (default: %USERPROFILE%\Kriya)
  -AppRoot DIR    Kriya One app root directory
  -Check          Print resolved tray configuration as JSON and exit (no GUI)
  -Help           Show this help
'@
}

function Get-KriyaTrayHome {
  if ($env:USERPROFILE) { return $env:USERPROFILE }
  if ($env:HOME) { return $env:HOME }
  [Environment]::GetFolderPath('UserProfile')
}

function Resolve-KriyaNativeScript([string]$root) {
  $here = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { (Get-Location).Path }
  $cands = @(
    (Join-Path $here 'kriya-native.ps1')
  )
  if ($root) { $cands += (Join-Path $root 'deploy\one\kriya-native.ps1') }
  foreach ($c in $cands) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c }
  }
  Join-Path $here 'kriya-native.ps1'
}

function Get-KriyaTrayConfig {
  $dataBase = if ($Data) { [IO.Path]::GetFullPath($Data) } else { Join-Path (Get-KriyaTrayHome) 'Kriya' }
  $instDir = Join-Path $dataBase $Name
  $envFile = Join-Path $instDir 'kriya-one.env'
  $effPort = $Port
  $effBind = $Bind
  $effRoot = $AppRoot
  if (Test-Path -LiteralPath $envFile -PathType Leaf) {
    foreach ($line in (Get-Content -LiteralPath $envFile -ErrorAction SilentlyContinue)) {
      if (-not $line -or $line.StartsWith('#')) { continue }
      $idx = $line.IndexOf('=')
      if ($idx -le 0) { continue }
      $k = $line.Substring(0, $idx).Trim()
      $v = $line.Substring($idx + 1).Trim()
      if ($k -eq 'KRIYA_ONE_PORT' -and -not $PSBoundParameters.ContainsKey('Port') -and $v -match '^\d+$') { $effPort = [int]$v }
      if ($k -eq 'KRIYA_ONE_BIND' -and -not $PSBoundParameters.ContainsKey('Bind') -and $v) { $effBind = $v }
      if ($k -eq 'KRIYA_APP_ROOT' -and -not $effRoot -and $v) { $effRoot = $v }
    }
  }
  $managerScript = Resolve-KriyaNativeScript $effRoot
  [ordered]@{
    name          = $Name
    port          = $effPort
    bind          = $effBind
    url           = "http://${effBind}:${effPort}/"
    healthzUrl    = "http://${effBind}:${effPort}/healthz"
    dataBase      = $dataBase
    instanceDir   = $instDir
    logFile       = (Join-Path $instDir 'logs\server.log')
    managerScript = $managerScript
    menuItems     = @('Open Kriya', 'Restart', 'View Logs', 'Quit')
  }
}

function Quote-WinArg([string]$arg) {
  if ($null -eq $arg -or $arg.Length -eq 0) { return '""' }
  if ($arg -notmatch '[\s"]') { return $arg }
  $escaped = [regex]::Replace($arg, '(\\*)"', '$1$1\"')
  $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
  return "`"$escaped`""
}

function Quote-WinArgs([string[]]$items) {
  @($items | ForEach-Object { Quote-WinArg $_ })
}

function Invoke-KriyaManager([hashtable]$cfg, [string]$cmd) {
  $psExe = (Get-Command powershell.exe -ErrorAction SilentlyContinue)
  $psBin = if ($psExe) { $psExe.Source } else { 'powershell.exe' }
  $argsList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $cfg.managerScript, $cmd, '-Name', $cfg.name, '-Port', "$($cfg.port)", '-Bind', $cfg.bind, '-Data', $cfg.dataBase)
  Start-Process -FilePath $psBin -ArgumentList (Quote-WinArgs $argsList) -WindowStyle Hidden
}

function Start-KriyaTray {
  if ($Help) {
    Write-Host (Get-KriyaTrayUsage)
    return
  }
  $cfg = Get-KriyaTrayConfig
  if ($Check) {
    $cfg | ConvertTo-Json -Depth 4 -Compress
    return
  }

  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing

  $notifyIcon = New-Object System.Windows.Forms.NotifyIcon
  $notifyIcon.Icon = [System.Drawing.SystemIcons]::Application
  $notifyIcon.Text = "Kriya One ($($cfg.name)) — :$($cfg.port)"
  $notifyIcon.Visible = $true

  $menu = New-Object System.Windows.Forms.ContextMenuStrip

  $openItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open Kriya')
  $openItem.Add_Click({
    Invoke-KriyaManager $cfg 'open'
  })

  $restartItem = New-Object System.Windows.Forms.ToolStripMenuItem('Restart')
  $restartItem.Add_Click({
    $notifyIcon.ShowBalloonTip(2000, 'Kriya One', "Restarting $($cfg.name)...", [System.Windows.Forms.ToolTipIcon]::Info)
    Invoke-KriyaManager $cfg 'restart'
  })

  $logsItem = New-Object System.Windows.Forms.ToolStripMenuItem('View Logs')
  $logsItem.Add_Click({
    if (Test-Path -LiteralPath $cfg.logFile -PathType Leaf) {
      Start-Process -FilePath 'notepad.exe' -ArgumentList (Quote-WinArg $cfg.logFile)
    } else {
      $notifyIcon.ShowBalloonTip(2500, 'Kriya One', "No log file yet at $($cfg.logFile)", [System.Windows.Forms.ToolTipIcon]::Warning)
    }
  })

  $sep = New-Object System.Windows.Forms.ToolStripSeparator

  $quitItem = New-Object System.Windows.Forms.ToolStripMenuItem('Quit')
  $quitItem.Add_Click({
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    Invoke-KriyaManager $cfg 'stop'
    [System.Windows.Forms.Application]::Exit()
  })

  $null = $menu.Items.Add($openItem)
  $null = $menu.Items.Add($restartItem)
  $null = $menu.Items.Add($logsItem)
  $null = $menu.Items.Add($sep)
  $null = $menu.Items.Add($quitItem)

  $notifyIcon.ContextMenuStrip = $menu
  $notifyIcon.Add_DoubleClick({
    Invoke-KriyaManager $cfg 'open'
  })

  # Periodically refresh tooltip with live /healthz status
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 15000
  $timer.Add_Tick({
    try {
      $hz = Invoke-RestMethod -UseBasicParsing -Uri $cfg.healthzUrl -TimeoutSec 2 -ErrorAction Stop
      if ($hz -and $hz.ok -eq $true) {
        $notifyIcon.Text = "Kriya One ($($cfg.name)) — running :$($cfg.port)"
      } else {
        $notifyIcon.Text = "Kriya One ($($cfg.name)) — degraded :$($cfg.port)"
      }
    } catch {
      $notifyIcon.Text = "Kriya One ($($cfg.name)) — stopped"
    }
  })
  $timer.Start()

  try {
    [System.Windows.Forms.Application]::Run()
  } finally {
    $timer.Stop()
    $timer.Dispose()
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
  }
}

if ($MyInvocation.InvocationName -ne '.') {
  Start-KriyaTray
}
