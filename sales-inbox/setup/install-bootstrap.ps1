$ErrorActionPreference = 'Stop'
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('SalesWorkbench-' + [Guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($temporary)
    $zip = Join-Path $temporary 'collector.zip'
    $inputFile = [IO.File]::OpenText($env:SALES_WORKBENCH_INSTALLER)
    try {
        do { $line = $inputFile.ReadLine() } until ($line -eq $null -or $line -eq '::SALES-WORKBENCH-ZIP::')
        if ($line -eq $null) { throw 'Missing collector payload.' }
        $outputFile = [IO.File]::Create($zip)
        try {
            while ($null -ne ($line = $inputFile.ReadLine())) {
                $bytes = [Convert]::FromBase64String($line)
                $outputFile.Write($bytes, 0, $bytes.Length)
            }
        } finally { $outputFile.Dispose() }
    } finally { $inputFile.Dispose() }
    if ($env:SALES_WORKBENCH_PAYLOAD_HASH -and (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $env:SALES_WORKBENCH_PAYLOAD_HASH) {
        throw 'Collector installer payload checksum mismatch.'
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $files = Join-Path $temporary 'files'
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $files)
    & (Join-Path $files 'tools\install.ps1') -WhatIf:($env:SALES_WORKBENCH_PREVIEW -eq '1')
} catch {
    Write-Error $_ -ErrorAction Continue
    exit 1
} finally {
    if ((Test-Path -LiteralPath $temporary) -and [IO.Path]::GetDirectoryName($temporary) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
        Remove-Item -LiteralPath $temporary -Recurse -Force
    }
}
