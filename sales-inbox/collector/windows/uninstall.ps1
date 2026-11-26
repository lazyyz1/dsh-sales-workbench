[CmdletBinding(SupportsShouldProcess)]
param([int]$WaitForProcess)
. (Join-Path $PSScriptRoot 'package.ps1')
$root = Get-CollectorRoot
$task = Get-CollectorTask
if (!$PSCmdlet.ShouldProcess($root, 'Remove the current-user collector and its sign-in entries')) { return }
if ($WaitForProcess) { Wait-Process -Id $WaitForProcess -Timeout 30 -ErrorAction SilentlyContinue }
if ([IO.Path]::GetFullPath($PSCommandPath).StartsWith(($root + '\'), [StringComparison]::OrdinalIgnoreCase)) {
    $base = [IO.Path]::GetTempPath()
    $temporary = Join-Path $base ('SalesCollectorUninstall-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($temporary)
    Copy-Item -LiteralPath $PSCommandPath -Destination $temporary
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.ps1') -Destination $temporary
    $power = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Start-Process -FilePath $power -WindowStyle Hidden -WorkingDirectory $base -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        ('"' + (Join-Path $temporary 'uninstall.ps1') + '"'), '-WaitForProcess', $PID)
    return
}
Set-Location -LiteralPath ([IO.Path]::GetTempPath())
Remove-Item -LiteralPath (Get-CollectorStartupShortcut $task) -Force -ErrorAction SilentlyContinue
Stop-CollectorTask $root $task
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
}
if (Test-Path -LiteralPath $root) {
    $shortcut = Get-CollectorDesktopShortcut
    $recordedUrl = Join-Path $root 'desktop-url.txt'
    $target = if (Test-Path -LiteralPath $recordedUrl -PathType Leaf) { [IO.File]::ReadAllText($recordedUrl) }
    else {
        # Older office installers recorded their origin in setup or status.
        $setup = Read-CollectorStatus (Join-Path $root 'collector.json')
        $status = Read-CollectorStatus (Join-Path $root 'status.json')
        $origin = if ($setup.origin) { $setup.origin } else { $status.origin }
        if ($origin -match '^https://[^/\r\n]+/?$') { $origin.TrimEnd('/') + '/sales/team' }
    }
    if ($target -and $shortcut -and (Test-Path -LiteralPath $shortcut -PathType Leaf) -and
        [IO.File]::ReadAllLines($shortcut) -contains ('URL=' + $target)) {
        Remove-Item -LiteralPath $shortcut -Force
    }
    Assert-CollectorTree $root
    Remove-Item -LiteralPath $root -Recurse -Force
}
if ($WaitForProcess -and [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($PSScriptRoot)) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
    [IO.Path]::GetFileName($PSScriptRoot) -match '^SalesCollectorUninstall-[a-f0-9]{32}$') {
    Assert-CollectorTree $PSScriptRoot
    Remove-Item -LiteralPath $PSScriptRoot -Recurse -Force
}
