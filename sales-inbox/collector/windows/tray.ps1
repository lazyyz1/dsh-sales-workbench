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
$pulseMenu = Join-Path $PSScriptRoot 'pulse-menu.ps1'
$refreshPulse = $null
if (Test-Path -LiteralPath $pulseMenu) {
    . $pulseMenu
    $refreshPulse = Add-PulseMenu $menu (Join-Path $root 'work-pulse')
    & $refreshPulse
}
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
$lastCircuitAlertAt = $null
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 1000
$timer.add_Tick({
    if ($refreshPulse) { & $refreshPulse }
    if (!(Test-Path -LiteralPath $statusFile)) { return }
    $next = Read-CollectorStatus $statusFile
    if (!$next -or $next.label -isnot [string] -or $next.label.Length -gt 50) { return }
    $script:status = $next
    if ($icons.ContainsKey([string]$script:status.color)) { $tray.Icon = $icons[[string]$script:status.color] }
    $tray.Text = ('采集助手 · ' + $script:status.label).Substring(0, [Math]::Min(63, ('采集助手 · ' + $script:status.label).Length))
    $collect.Enabled = $script:status.state -notin @('busy','pairing','revoked','circuit-open')
    if ($script:status.state -eq 'circuit-open') {
        $trippedAt = if ($script:status.circuitBreaker) { [string]$script:status.circuitBreaker.trippedAt } else { '1' }
        if ($script:lastCircuitAlertAt -ne $trippedAt) {
            $script:lastCircuitAlertAt = $trippedAt
            $tray.BalloonTipTitle = '企微采集安全熔断已触发'
            $tray.BalloonTipText = [string]$script:status.guide
            $tray.BalloonTipIcon = [Windows.Forms.ToolTipIcon]::Error
            $tray.ShowBalloonTip(10000)
        }
    }
})
$tray.Visible = $true
$timer.Start()
try { [Windows.Forms.Application]::Run() }
finally { $timer.Dispose(); $tray.Visible = $false; $tray.Dispose(); $menu.Dispose() }
