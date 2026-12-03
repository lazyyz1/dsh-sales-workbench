function Add-PulseMenu($Menu, [string]$Directory) {
    $group = $Menu.Items.Add('Work Pulse')
    $info = $group.DropDownItems.Add('查看状态与配对码')
    $pause = $group.DropDownItems.Add('暂停桌面活动记录')
    $resume = $group.DropDownItems.Add('恢复桌面活动记录')
    $open = $group.DropDownItems.Add('打开 Work Pulse')
    $file = Join-Path $Directory 'status.json'
    $command = Join-Path $Directory 'tray-command.json'
    $state = { try { return [IO.File]::ReadAllText($file) | ConvertFrom-Json } catch { return $null } }.GetNewClosure()
    $write = {
        param($action)
        $tmp = $command + '.partial'
        [IO.File]::WriteAllText($tmp, ('{"action":"' + $action + '"}'))
        if ([IO.File]::Exists($command)) { [IO.File]::Replace($tmp,$command,$null) }
        else { [IO.File]::Move($tmp,$command) }
    }.GetNewClosure()
    $info.add_Click({
        $s = & $state
        if (!$s) { return }
        $message = "Work Pulse · " + $s.state
        if ($s.pairingId) { $message += [Environment]::NewLine + '配对编号 ' + $s.pairingId + [Environment]::NewLine + '短码 ' + $s.shortCode }
        [void][Windows.Forms.MessageBox]::Show($message,'Work Pulse')
    }.GetNewClosure())
    $open.add_Click({
        $s = & $state
        if ($s.origin -match '^https?://[^/\s]+$') { Start-Process -FilePath ($s.origin + '/work-pulse') }
    }.GetNewClosure())
    $pause.add_Click({ & $write 'pause' }.GetNewClosure())
    $resume.add_Click({ & $write 'resume' }.GetNewClosure())
    return {
        $s = & $state
        $group.Visible = $null -ne $s
        if ($s) {
            $level = if ($s.l2Enabled) { 'L1 + L2' } else { 'L1' }
            $group.Text = 'Work Pulse · ' + $s.state + ' · ' + $level
            $pause.Enabled = !$s.localPaused -and $s.state -notin @('revoked','stopped')
            $resume.Enabled = $s.localPaused -and $s.state -notin @('revoked','stopped')
        }
    }.GetNewClosure()
}
