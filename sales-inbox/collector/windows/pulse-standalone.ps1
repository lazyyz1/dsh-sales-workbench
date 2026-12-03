$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,Microsoft.VisualBasic
. (Join-Path $PSScriptRoot 'pulse-menu.ps1')
$source = Split-Path -Parent $PSScriptRoot
$root = Join-Path $env:LOCALAPPDATA 'WorkPulse'
$mutex = [Threading.Mutex]::new($false, ('Local\WorkPulse-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value))
$locked = $false
$app = $tray = $timer = $menu = $null
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    [void][IO.Directory]::CreateDirectory($root)
    $config = Join-Path $root 'work-pulse.json'
    if (![IO.File]::Exists($config) -and !$env:WORK_PULSE_ORIGIN) {
        $origin = [Microsoft.VisualBasic.Interaction]::InputBox('输入 Work Pulse 工作台地址以配对本机。', 'Work Pulse')
        if (!$origin) { return }
        $uri = [Uri]$origin
        if (!$uri.IsAbsoluteUri -or ($uri.Scheme -ne 'https' -and !($uri.Scheme -eq 'http' -and $uri.IsLoopback)) -or $uri.UserInfo) {
            throw '请输入有效的 Work Pulse 地址。'
        }
        [IO.File]::WriteAllText($config, (@{ origin = $uri.GetLeftPart([UriPartial]::Authority) } | ConvertTo-Json))
    }
    $exitFile = Join-Path $root 'request-exit'
    [IO.File]::Delete($exitFile)
    $tray = [Windows.Forms.NotifyIcon]::new()
    $tray.Icon = [Drawing.SystemIcons]::Information
    $tray.Text = 'Work Pulse'
    $menu = [Windows.Forms.ContextMenuStrip]::new()
    $refresh = Add-PulseMenu $menu $root
    $exitItem = $menu.Items.Add('退出 Work Pulse')
    $exitItem.add_Click({ [Windows.Forms.Application]::Exit() })
    $tray.ContextMenuStrip = $menu
    $tray.Visible = $true
    $env:NODE_USE_SYSTEM_CA = '1'
    $app = Start-Process -FilePath (Join-Path $source 'node.exe') -ArgumentList @(
        ('"' + (Join-Path $source 'app\main.mjs') + '"'), ('"' + $root + '"')
    ) -WindowStyle Hidden -PassThru
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 500
    $timer.add_Tick({
        & $refresh
        if ($app.HasExited) { [Windows.Forms.Application]::Exit() }
    })
    $timer.Start()
    [Windows.Forms.Application]::Run()
} finally {
    if ($app -and !$app.HasExited) { [IO.File]::WriteAllText($exitFile,''); $app.WaitForExit() }
    if ($timer) { $timer.Dispose() }
    if ($tray) { $tray.Visible = $false; $tray.Dispose() }
    if ($menu) { $menu.Dispose() }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
