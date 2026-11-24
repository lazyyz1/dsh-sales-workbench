. (Join-Path $PSScriptRoot 'package.ps1')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$root = Get-CollectorRoot
$statusFile = Join-Path $root 'status.json'
$status = $null
$colors = @{ green = [Drawing.Color]::ForestGreen; yellow = [Drawing.Color]::Goldenrod; red = [Drawing.Color]::Firebrick }
$icons = @{}
foreach ($tone in $colors.Keys) {
    $bitmap = [Drawing.Bitmap]::new(16, 16)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $brush = [Drawing.SolidBrush]::new($colors[$tone])
    $graphics.FillEllipse($brush, 1, 1, 14, 14)
    $icons[$tone] = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
    $brush.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
}
$tray = [Windows.Forms.NotifyIcon]::new()
$tray.Icon = $icons.yellow
$tray.Text = '采集助手'
$menu = [Windows.Forms.ContextMenuStrip]::new()
$open = $menu.Items.Add('打开工作台')
$collect = $menu.Items.Add('立即采集')
$view = $menu.Items.Add('查看状态')
$exit = $menu.Items.Add('退出')
$tray.ContextMenuStrip = $menu
$open.add_Click({
    if ($script:status -and $script:status.origin -match '^https://') {
        $path = if ($script:status.pairingId) { '/sales/team?collectorPair=' + $script:status.pairingId } else { '/sales/team?collector=1' }
        Start-Process -FilePath ($script:status.origin + $path)
    }
})
$collect.add_Click({ [IO.File]::WriteAllText((Join-Path $root 'request-collect'), '') })
$view.add_Click({
    $message = if ($script:status) { $script:status.label + [Environment]::NewLine + $script:status.guide } else { '采集助手正在启动。' }
    [void][Windows.Forms.MessageBox]::Show($message, '我的采集')
})
$exit.add_Click({
    [IO.File]::WriteAllText((Join-Path $root 'request-exit'), '')
    [Windows.Forms.Application]::Exit()
})
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 1000
$timer.add_Tick({
    if (!(Test-Path -LiteralPath $statusFile)) { return }
    try {
        $script:status = [IO.File]::ReadAllText($statusFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($icons.ContainsKey([string]$script:status.color)) { $tray.Icon = $icons[$script:status.color] }
        $tray.Text = '采集助手 · ' + $script:status.label
        $collect.Enabled = $script:status.state -notin @('busy','pairing','revoked')
    } catch [IO.IOException] { Write-Verbose '采集状态正在更新。' }
})
$tray.Visible = $true
$timer.Start()
try { [Windows.Forms.Application]::Run() }
finally { $timer.Dispose(); $tray.Visible = $false; $tray.Dispose(); $menu.Dispose() }
