[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string] $DataDir,
    [ValidateRange(1024,65535)][int] $Port = 3097,
    [string] $SourcePlugin,
    [string[]] $Link = @(),
    [switch] $Reuse,
    [switch] $AllowReads,
    [switch] $BlockModel,
    [switch] $PrepareOnly
)

$ErrorActionPreference = 'Stop'
if ($Port -eq 3083) { throw 'Choose a sandbox port other than 3083.' }
$repo = Split-Path -Parent $PSScriptRoot
$source = (Resolve-Path -LiteralPath $DataDir).ProviderPath
$local = Join-Path $repo '.local'
$destination = [IO.Path]::GetFullPath((Join-Path $local 'sandbox-data'))
$profile = Join-Path $local 'sandbox-profile'
$separator = [IO.Path]::DirectorySeparatorChar
$comparison = [StringComparison]::OrdinalIgnoreCase
if (!(Test-Path -LiteralPath $source -PathType Container) -or
    $destination.Equals($source, $comparison) -or
    $destination.StartsWith($source.TrimEnd($separator) + $separator, $comparison) -or
    $source.StartsWith($destination + $separator, $comparison)) {
    throw 'Choose a source data directory separate from the sandbox workspace.'
}
foreach ($path in @($source, $local, $destination, $profile)) {
    if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Sandbox data and profile roots must be ordinary directories.'
    }
}
if ($Reuse) {
    if (!(Test-Path -LiteralPath $destination -PathType Container)) { throw 'The sandbox copy does not exist.' }
} else {
    if (Test-Path -LiteralPath $destination) { throw 'A sandbox copy already exists. Use -Reuse or move it aside first.' }
    $entries = @(Get-ChildItem -LiteralPath $source -Force -Recurse)
    if ($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) {
        throw 'Source data contains a junction or link. Copy regular files into a separate directory first.'
    }
    [void](New-Item -ItemType Directory -Path $local -Force)
    $staging = Join-Path $local ('sandbox-copy-' + [Guid]::NewGuid())
    [void](New-Item -ItemType Directory -Path $staging)
    foreach ($item in Get-ChildItem -LiteralPath $source -Force) {
        Copy-Item -LiteralPath $item.FullName -Destination $staging -Recurse
    }
    Move-Item -LiteralPath $staging -Destination $destination
}
if ($SourcePlugin) {
    $arguments = @((Join-Path $PSScriptRoot 'upgrade-3083.mjs'), '--source', $SourcePlugin, '--data-dir', $destination, '--apply')
    foreach ($binding in $Link) { $arguments += @('--link', $binding) }
    & node @arguments
    if ($LASTEXITCODE -ne 0) { throw 'The sandbox copy could not be upgraded.' }
}
Write-Host "Sandbox data $destination"
Write-Host "Sandbox URL http://127.0.0.1:$Port/sales/team"
if ($PrepareOnly) { return }

$env:DSH_SALES_SANDBOX = '1'
$env:DSH_SALES_SANDBOX_LOCAL = '1'
$env:DSH_SALES_SANDBOX_ALLOW_READS = if ($AllowReads) { '1' } else { '0' }
$env:DSH_SALES_SANDBOX_ALLOW_MODEL = if ($BlockModel) { '0' } else { '1' }
$env:DSH_SALES_PREPARE_HOST = '0'
$env:DSH_SALES_WORKER_HOME = $destination
$env:DSH_SALES_ARCHIVE_HOME = Join-Path $destination 'archive'
$env:DSH_SALES_PUBLIC_ORIGIN = "http://127.0.0.1:$Port"
Remove-Item Env:DSH_SALES_CORE_URL -ErrorAction SilentlyContinue
Remove-Item Env:DSH_SALES_CORE_PROXY_TOKEN -ErrorAction SilentlyContinue
& (Join-Path $PSScriptRoot 'dev.ps1') -Port $Port -ProfileDir $profile -DataDir $destination
exit $LASTEXITCODE
