# What try/windows.mjs can't see by itself: the windows of a program, a click on Yes, where a Start menu entry leads.
# NOT RUN YET: written on Linux, see BUILD.md.
param(
  [Parameter(Mandatory)] [ValidateSet('windows', 'yes', 'shot', 'link', 'version')] [string] $Do,
  [int] $Id = 0,
  [long] $Window = 0,
  [string] $File = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($Do -in 'windows', 'yes') {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Look {
  delegate bool Each(IntPtr window, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr state);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  public static string[] Of(uint wanted) {
    var all = new List<string>();
    EnumWindows((window, state) => {
      uint id;
      GetWindowThreadProcessId(window, out id);
      if (id == wanted && IsWindowVisible(window)) {
        var title = new StringBuilder(300);
        var kind = new StringBuilder(300);
        GetWindowTextW(window, title, 300);
        GetClassNameW(window, kind, 300);
        all.Add(window.ToInt64() + "\t" + kind + "\t" + title);
      }
      return true;
    }, IntPtr.Zero);
    return all.ToArray();
  }
  // WM_COMMAND with IDYES: what a click on Yes sends.
  public static bool Yes(long window) { return PostMessageW(new IntPtr(window), 0x111, new IntPtr(6), IntPtr.Zero); }
}
'@
}
switch ($Do) {
  'windows' { [Look]::Of([uint32] $Id) }
  'yes' { if (-not [Look]::Yes($Window)) { throw 'the question is gone' } }
  'link' {
    $folder = (New-Object -ComObject Shell.Application).NameSpace((Split-Path -Parent $File))
    $folder.ParseName((Split-Path -Leaf $File)).GetLink.Path
  }
  'version' { [Diagnostics.FileVersionInfo]::GetVersionInfo($File).FileDescription }
  'shot' {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $picture = New-Object Drawing.Bitmap $b.Width, $b.Height
    $g = [Drawing.Graphics]::FromImage($picture)
    $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
    $picture.Save($File, [Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $picture.Dispose()
  }
}
