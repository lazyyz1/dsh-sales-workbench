[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $BaseKit,
    [Parameter(Mandatory)][uri] $TeamOrigin,
    [Parameter(Mandatory)][string] $OutputPath
)

$ErrorActionPreference = 'Stop'
if (!$TeamOrigin.IsAbsoluteUri -or $TeamOrigin.Scheme -ne 'https' -or $TeamOrigin.UserInfo -or
    $TeamOrigin.AbsolutePath -ne '/' -or $TeamOrigin.Query -or $TeamOrigin.Fragment) {
    throw 'TeamOrigin must be an HTTPS origin.'
}
$repo = Split-Path -Parent $PSScriptRoot
$sales = Join-Path $repo 'sales-inbox'
$employee = Join-Path $sales 'setup/employee-harness'
$archive = Join-Path $BaseKit 'plugin/archive/WeComArchive.exe'
$collectorHash = '87C8FDE164E3C2517482368A9972FDFFDE09AE41D640DBC0E50D8986B30EB1AE'
if ((Get-FileHash -LiteralPath $archive).Hash -ne $collectorHash) { throw 'Expected the verified WeComArchive 0.0.18 collector.' }
if (Test-Path -LiteralPath $OutputPath) { throw 'Choose a new output file.' }

$files = [ordered]@{}
foreach ($name in @('runtime.tar.gz','node/node.exe','node/LICENSE','node/MicrosoftEdgeWebView2RuntimeInstallerX64.exe',
    'plugin/office-root.cer','plugin/archive/WeComArchive.exe')) {
    $files[$name] = Join-Path $BaseKit $name
}
foreach ($name in @('打开同事版.cmd','使用说明.txt')) { $files[$name] = Join-Path $employee $name }
foreach ($name in @('bridge.mjs','check-office.mjs','client.js','cordis.patch.yml','package.json','chat-sync.mjs',
    'hide-archive.ps1','archive-onboarding.mjs','archive-messages.mjs','local-onboarding.mjs','team-origin.mjs','protocol.mjs',
    'automatic-collection.mjs','collection-hours.mjs','archive/LICENSE.txt')) {
    $files["plugin/$name"] = Join-Path $employee $name
}
foreach ($name in @('automatic-collection.mjs','collection-hours.mjs','archive-messages.mjs','archive-onboarding.mjs','archive-runtime.mjs','batches.mjs','windows-wecom.mjs','protocol.mjs')) {
    $files["plugin/$name"] = Join-Path (Join-Path $sales 'collector') $name
}
foreach ($name in @('sales-team.html','sales-team.js','workspace.js','workspace.css')) {
    $files["plugin/workbench/$name"] = Join-Path $sales $name
}
$files['plugin/workbench/sales-team-renderer.js'] = Join-Path $sales 'wwwroot/sales-team-renderer.js'
$files['plugin/workbench/workbench.js'] = Join-Path $sales 'client.js'
foreach ($item in $files.Values) {
    if (!(Test-Path -LiteralPath $item -PathType Leaf)) { throw "Required package input is missing: $item" }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$destination = [IO.Path]::GetFullPath($OutputPath)
$temporary = $destination + '.partial'
$buildRoot = Join-Path ([IO.Path]::GetTempPath()) ('dsh-sales-package-' + [guid]::NewGuid().ToString('N'))
$ownsTemporary = $false

function Prepare-Runtime {
    $tarCommand = Get-Command tar.exe -ErrorAction SilentlyContinue
    if (!$tarCommand) { $tarCommand = Get-Command tar -ErrorAction SilentlyContinue }
    if (!$tarCommand) { throw 'Building the employee package requires tar.' }
    $original = $files['runtime.tar.gz']
    $entries = @(& $tarCommand.Source -tzf $original)
    if ($LASTEXITCODE) { throw 'Cannot read the base runtime archive.' }
    $alreadyClean = $true
    $hasHarness = $false
    foreach ($entryName in $entries) {
        $normalized = $entryName.Replace('\', '/') -replace '^\./', ''
        if ($normalized -match '^(?:/|[A-Za-z]:)' -or $normalized -match '(^|/)\.\.(/|$)') {
            throw 'The base runtime contains an invalid path.'
        }
        if ($normalized -and ($normalized -notmatch '^(node_modules(?:/|$)|package(?:-lock)?\.json$)' -or
            $normalized -match '(^|/)dsh-sales-inbox(/|$)')) {
            $alreadyClean = $false
        }
        if ($normalized -eq 'node_modules/@deepseek-ai/dsh/lib/bin.js') { $hasHarness = $true }
    }
    if ($alreadyClean -and $hasHarness) { return $original }
    $unpacked = Join-Path $buildRoot 'runtime'
    [void](New-Item -ItemType Directory -Path $unpacked -Force)
    & $tarCommand.Source -xzf $original -C $unpacked
    if ($LASTEXITCODE) { throw 'Cannot unpack the base runtime archive.' }

    # Sales code comes from this checkout, never from the base runtime.
    $dependencies = Join-Path $unpacked 'node_modules'
    if (!(Test-Path -LiteralPath (Join-Path $dependencies '@deepseek-ai/dsh/lib/bin.js') -PathType Leaf)) {
        throw 'The base runtime does not contain Harness.'
    }
    foreach ($legacyPlugin in @(Get-ChildItem -LiteralPath $dependencies -Directory -Recurse -Force -Filter 'dsh-sales-inbox' |
        Sort-Object { $_.FullName.Length } -Descending)) {
        Remove-Item -LiteralPath $legacyPlugin.FullName -Recurse -Force
    }
    $runtimeInputs = @('node_modules')
    foreach ($manifest in @('package.json', 'package-lock.json')) {
        if (Test-Path -LiteralPath (Join-Path $unpacked $manifest) -PathType Leaf) { $runtimeInputs += $manifest }
    }
    # Repack only dependencies and manifests. Old profiles, preview data, archive
    # databases and top-level test fixtures in a base kit are not package inputs.
    $cleanRuntime = Join-Path $buildRoot 'runtime.tar.gz'
    & $tarCommand.Source -czf $cleanRuntime -C $unpacked @runtimeInputs
    if ($LASTEXITCODE) { throw 'Cannot build the clean runtime archive.' }
    return $cleanRuntime
}

function Add-Text($name, $value, $encoding) {
    $entry = $zip.CreateEntry($name)
    $writer = [IO.StreamWriter]::new($entry.Open(), $encoding)
    try { $writer.Write($value) } finally { $writer.Dispose() }
}
try {
    $files['runtime.tar.gz'] = Prepare-Runtime
    $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew)
    $ownsTemporary = $true
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true, [Text.Encoding]::UTF8)
        try {
            foreach ($name in $files.Keys) {
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                    $zip, $files[$name], $name, [IO.Compression.CompressionLevel]::NoCompression)
            }
            Add-Text 'plugin/team-origin.txt' ($TeamOrigin.GetLeftPart([UriPartial]::Authority)) ([Text.UTF8Encoding]::new($false))
            Add-Text 'launch-employee.ps1' ([IO.File]::ReadAllText((Join-Path $employee 'launch-employee.ps1'))) ([Text.UTF8Encoding]::new($true))
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }

    $zip = [IO.Compression.ZipFile]::OpenRead($temporary)
    try {
        $expected = @($files.Keys) + @('plugin/team-origin.txt', 'launch-employee.ps1')
        if ($zip.Entries.Count -ne $expected.Count) { throw 'Unexpected files in the employee package.' }
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName -notin $expected) { throw "Unexpected ZIP entry: $($entry.FullName)" }
        }
        foreach ($name in $files.Keys) {
            $entry = $zip.GetEntry($name)
            if (!$entry -or $entry.Length -ne (Get-Item -LiteralPath $files[$name]).Length) { throw "Invalid ZIP entry: $name" }
        }
    } finally { $zip.Dispose() }
    Move-Item -LiteralPath $temporary -Destination $destination
    $ownsTemporary = $false
} finally {
    if ($ownsTemporary -and (Test-Path -LiteralPath $temporary)) { Remove-Item -LiteralPath $temporary -Force }
    if (Test-Path -LiteralPath $buildRoot) { Remove-Item -LiteralPath $buildRoot -Recurse -Force }
}
Get-Item -LiteralPath $destination
