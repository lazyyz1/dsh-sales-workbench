# 隐藏 WeComArchive 的 Tauri 窗口，让采集在后台静默完成。
# 注意：Tauri 会重建窗口（HWND 会变），所以不能命中一次就退出，要在采集期间持续压。
param([int]$ArchiveProcessId)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace NativeHide -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'
Add-Type -Namespace NativeHide -Name Vis -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'
for ($i = 0; $i -lt 100; $i++) {
    Start-Sleep -Milliseconds 300
    if ($ArchiveProcessId -le 0) { exit 0 }
    $p = Get-Process -Id $ArchiveProcessId -ErrorAction SilentlyContinue
    if (-not $p -or $p.ProcessName -ne 'WeComArchive') { exit 0 }
    $h = [IntPtr]$p.MainWindowHandle
    if ($h -ne [IntPtr]::Zero -and [NativeHide.Vis]::IsWindowVisible($h)) {
        [void][NativeHide.Win]::ShowWindow($h, 0)
    }
}
exit 0
