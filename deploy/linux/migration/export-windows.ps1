[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string] $DataDir,
    [Parameter(Mandatory)][string] $BackupDir,
    [Parameter(Mandatory)][string] $KeyDir,
    [string] $Node = 'node'
)
$ErrorActionPreference = 'Stop'
$source = [IO.Path]::GetFullPath($DataDir)
$backup = [IO.Path]::GetFullPath($BackupDir)
$keys = [IO.Path]::GetFullPath($KeyDir)
function Is-Inside([string] $Path, [string] $Parent) {
    $prefix = $Parent.TrimEnd('\', '/') + '\'
    return $Path.Equals($Parent, [StringComparison]::OrdinalIgnoreCase) -or
        $Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}
if ((Is-Inside $backup $source) -or (Is-Inside $keys $source) -or
    (Is-Inside $keys $backup) -or (Is-Inside $backup $keys)) {
    throw 'Use separate output directories outside the data directory.'
}
if (!(Test-Path -LiteralPath $source -PathType Container)) { throw 'Data directory does not exist.' }
if ((Test-Path -LiteralPath $backup) -or (Test-Path -LiteralPath $keys)) { throw 'Use new output directories.' }
if (!$PSCmdlet.ShouldProcess($source, 'Export protected SQLite snapshots and a separate configuration key')) { return }

$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($identity in @([Security.Principal.WindowsIdentity]::GetCurrent().User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
}
foreach ($path in @($backup, $keys)) {
    if (Test-Path -LiteralPath $path) { throw 'Output path already exists.' }
    [void][IO.Directory]::CreateDirectory($path)
    Set-Acl -LiteralPath $path -AclObject $acl
}
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
$script = @'
import { join } from 'node:path';
import { acquireSchedulerLease } from './sales-inbox/core/scheduler.mjs';
import { exportWorkbenchKey } from './sales-inbox/workbench-config.mjs';
import { backupWorkbench } from './deploy/linux/migration/backup.mjs';
const [, , data, backup, keys] = process.argv;
const release = acquireSchedulerLease(data);
try {
  await backupWorkbench(data, join(backup, 'db'));
  exportWorkbenchKey(data, join(keys, 'workbench-key.bin'));
} finally { release(); }
'@
Push-Location -LiteralPath $root
try {
    $script | & $Node --input-type=module - $source $backup $keys
    if ($LASTEXITCODE -ne 0) { throw 'The export did not complete. Check the error before using either output.' }
} finally { Pop-Location }
Write-Host 'SQLite snapshots and key exported to separate protected directories.'
