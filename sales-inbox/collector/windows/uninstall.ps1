[CmdletBinding(SupportsShouldProcess)]
param()
. (Join-Path $PSScriptRoot 'package.ps1')
$root = Get-CollectorRoot
$task = Get-CollectorTask
if (!$PSCmdlet.ShouldProcess($root, 'Remove the current-user collector and its sign-in task')) { return }
Stop-CollectorTask $root $task
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
}
if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
