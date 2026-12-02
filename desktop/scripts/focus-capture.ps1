param(
  [string]$TitleMatch = "OrcaMind",
  [string]$Out = "D:\Tools\DeepSeek Harness\Others\shot.png",
  [int]$DelayMs = 1200
)

# Bring a window to the foreground by title substring, then capture the screen.
# Used to verify OrcaMind's caption/taskbar icons per theme.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Win {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
}
"@

[void][Win]::SetProcessDPIAware()

$script:found = [IntPtr]::Zero
$script:match = $TitleMatch
$cb = {
  param($h, $p)
  if ([Win]::IsWindowVisible($h)) {
    $sb = New-Object System.Text.StringBuilder 512
    [void][Win]::GetWindowText($h, $sb, 512)
    $t = $sb.ToString()
    if ($t -and $t -like "*$($script:match)*") {
      $script:found = $h
      return $false
    }
  }
  return $true
}
[void][Win]::EnumWindows($cb, [IntPtr]::Zero)

if ($script:found -eq [IntPtr]::Zero) {
  Write-Host "window not found: $TitleMatch"
  exit 1
}

[void][Win]::ShowWindow($script:found, 9)   # SW_RESTORE
[void][Win]::SetForegroundWindow($script:found)
Start-Sleep -Milliseconds $DelayMs

$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
Write-Host ("focused hwnd={0} saved={1} {2}x{3}" -f $script:found, $Out, $b.Width, $b.Height)
