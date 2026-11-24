[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$DataDir,
    [Parameter(Mandatory)][string]$Config,
    [Parameter(Mandatory)][string]$User,
    [ValidateNotNullOrEmpty()][string]$TaskName = 'DSH Sales Workbench',
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$server = Join-Path $repo 'sales-inbox\server.mjs'
$resolvedConfig = (Resolve-Path -LiteralPath $Config).ProviderPath
$resolvedData = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DataDir)
if (-not (Test-Path -LiteralPath $resolvedConfig -PathType Leaf)) { throw 'Config must be a JSON file.' }
if (-not $NodePath) { $NodePath = (Get-Command node.exe -CommandType Application).Source }
$node = (Resolve-Path -LiteralPath $NodePath).ProviderPath
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw 'NodePath must point to node.exe.' }

if ($PSCmdlet.ShouldProcess("$TaskName ($User)", 'Register workbench startup task')) {
    $credential = Get-Credential -UserName $User -Message 'Enter the Windows account that runs the sales workbench.'
    if ($null -eq $credential) { throw 'Windows credentials are required.' }
    if ($credential.UserName -ine $User) { throw 'The submitted Windows user differs from -User.' }
    if ($resolvedData.EndsWith('\')) { $resolvedData += '\' }
    $action = New-ScheduledTaskAction -Execute $node -WorkingDirectory $repo -Argument ('"{0}" --data-dir "{1}" --config "{2}"' -f $server, $resolvedData, $resolvedConfig)
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $options = @{
        StartWhenAvailable = $true
        MultipleInstances = 'IgnoreNew'
        RestartCount = 5
        RestartInterval = (New-TimeSpan -Minutes 1)
        ExecutionTimeLimit = [TimeSpan]::Zero
        AllowStartIfOnBatteries = $true
        DontStopIfGoingOnBatteries = $true
    }
    $settings = New-ScheduledTaskSettingsSet @options
    $registration = @{
        TaskName = $TaskName
        Action = $action
        Trigger = $trigger
        Settings = $settings
        User = $User
        Password = $credential.GetNetworkCredential().Password
        RunLevel = 'Limited'
        Force = $true
    }
    Register-ScheduledTask @registration
}
