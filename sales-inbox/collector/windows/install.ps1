[CmdletBinding(SupportsShouldProcess)]
param()
. (Join-Path $PSScriptRoot 'package.ps1')
$root = Get-CollectorRoot
$task = Get-CollectorTask
if (!$PSCmdlet.ShouldProcess($root, 'Install the current-user collector and register its sign-in task')) { return }

$source = Split-Path -Parent $PSScriptRoot
$version = Read-CollectorVersion $source
$config = Join-Path $source 'collector.json'
if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw 'Download your own collector from the workbench.' }
$account = [Security.Principal.WindowsIdentity]::GetCurrent()
$versions = Join-Path $root 'versions'
[void][IO.Directory]::CreateDirectory($versions)
Stop-CollectorTask $root $task
$destination = Join-Path $versions $version
if (!(Test-Path -LiteralPath $destination)) {
    $stage = Join-Path $root ('stage-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        foreach ($file in @('node.exe','app','archive','tools','version.txt')) {
            Copy-Item -LiteralPath (Join-Path $source $file) -Destination $stage -Recurse
        }
        [IO.Directory]::Move($stage, $destination)
    } finally {
        if ((Test-Path -LiteralPath $stage) -and [IO.Path]::GetDirectoryName($stage) -eq $root) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
}
$tools = Join-Path $root 'tools'
[void][IO.Directory]::CreateDirectory($tools)
foreach ($file in @('start.ps1','tray.ps1','package.ps1','uninstall.ps1')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $tools -Force
}
$uninstall = Get-ChildItem -LiteralPath $source -File -Filter '*.cmd' | Where-Object { $_.Name.StartsWith([string][char]0x5378) } | Select-Object -First 1
if ($uninstall) { Copy-Item -LiteralPath $uninstall.FullName -Destination $root -Force }
Copy-Item -LiteralPath $config -Destination (Join-Path $root 'collector.json') -Force
Set-CollectorVersion $root $version
Remove-Item -LiteralPath (Join-Path $root 'request-exit') -Force -ErrorAction SilentlyContinue
$command = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $tools 'start.ps1') + '"'
$action = New-ScheduledTaskAction -Execute $command -Argument $arguments
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account.Name
$principal = New-ScheduledTaskPrincipal -UserId $account.User.Value -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
[void](Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force)
Start-ScheduledTask -TaskName $task
