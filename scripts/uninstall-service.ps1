[CmdletBinding(SupportsShouldProcess)]
param([ValidateNotNullOrEmpty()][string]$TaskName = 'DSH Sales Workbench')

$ErrorActionPreference = 'Stop'
if ($PSCmdlet.ShouldProcess($TaskName, 'Stop and unregister workbench startup task')) {
    $task = Get-ScheduledTask -TaskName $TaskName
    if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task }
    Unregister-ScheduledTask -InputObject $task -Confirm:$false
}
