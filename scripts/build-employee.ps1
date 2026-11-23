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
    'hide-archive.ps1','archive-onboarding.mjs','local-onboarding.mjs','team-origin.mjs','archive/LICENSE.txt')) {
    $files["plugin/$name"] = Join-Path $employee $name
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
$stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew)
$zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $false, [Text.Encoding]::UTF8)
function Add-Text($name, $value, $encoding) {
    $entry = $zip.CreateEntry($name)
    $writer = [IO.StreamWriter]::new($entry.Open(), $encoding)
    try { $writer.Write($value) } finally { $writer.Dispose() }
}
try {
    foreach ($name in $files.Keys) {
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip, $files[$name], $name, [IO.Compression.CompressionLevel]::NoCompression)
    }
    Add-Text 'plugin/team-origin.txt' ($TeamOrigin.GetLeftPart([UriPartial]::Authority)) ([Text.UTF8Encoding]::new($false))
    Add-Text 'launch-employee.ps1' ([IO.File]::ReadAllText((Join-Path $employee 'launch-employee.ps1'))) ([Text.UTF8Encoding]::new($true))
} finally {
    $zip.Dispose()
    $stream.Dispose()
}

$zip = [IO.Compression.ZipFile]::OpenRead($temporary)
try {
    foreach ($name in $files.Keys) {
        $entry = $zip.GetEntry($name)
        if (!$entry -or $entry.Length -ne (Get-Item -LiteralPath $files[$name]).Length) { throw "Invalid ZIP entry: $name" }
    }
} finally { $zip.Dispose() }
Move-Item -LiteralPath $temporary -Destination $destination
Get-Item -LiteralPath $destination
