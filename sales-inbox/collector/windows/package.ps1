$ErrorActionPreference = 'Stop'

function Get-CollectorRoot {
    if (!$env:LOCALAPPDATA) { throw 'LOCALAPPDATA is unavailable.' }
    $base = [IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
    $root = [IO.Path]::GetFullPath((Join-Path $base 'SalesCollector'))
    if ([IO.Path]::GetDirectoryName($root) -ne $base -or [IO.Path]::GetFileName($root) -ne 'SalesCollector') {
        throw 'Unexpected collector directory.'
    }
    if ((Test-Path -LiteralPath $root) -and ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The collector directory cannot be a reparse point.'
    }
    return $root
}

function Get-CollectorTask {
    return 'SalesCollector-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
}

function Read-CollectorVersion([string]$Directory) {
    $version = [IO.File]::ReadAllText((Join-Path $Directory 'version.txt')).Trim()
    if ($version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid collector version.' }
    return $version
}

function Set-CollectorVersion([string]$Root, [string]$Version) {
    if ($Version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid collector version.' }
    $file = Join-Path $Root 'current.txt'
    $temporary = $file + '.partial'
    [IO.File]::WriteAllText($temporary, $Version)
    if ([IO.File]::Exists($file)) { [IO.File]::Replace($temporary, $file, ($file + '.previous')) }
    else { [IO.File]::Move($temporary, $file) }
}

function Stop-CollectorTask([string]$Root, [string]$Name) {
    $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
    if ($task -and $task.State -eq 'Running') {
        [IO.File]::WriteAllText((Join-Path $Root 'request-exit'), '')
        for ($i = 0; $i -lt 45; $i++) {
            if ((Get-ScheduledTask -TaskName $Name).State -ne 'Running') { return }
            Start-Sleep -Seconds 1
        }
        throw 'Collector is still stopping. Try again shortly.'
    }
}

function Get-CollectorSha256([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($Path)
        try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}

function Expand-CollectorUpdate([string]$Root, [string]$Version, [string]$Sha256) {
    if ($Version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$' -or $Sha256 -notmatch '^[a-f0-9]{64}$') { throw 'Invalid update metadata.' }
    $Root = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    $zip = Join-Path $Root 'update.zip'
    if ((Get-CollectorSha256 $zip) -ne $Sha256) { throw 'Update hash mismatch.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stage = [IO.Path]::GetFullPath((Join-Path $Root ('stage-' + [Guid]::NewGuid().ToString('N'))))
    [void](New-Item -ItemType Directory -Path $stage)
    $prefix = [IO.Path]::GetFullPath($stage + '\')
    try {
        $file = [IO.Compression.ZipFile]::OpenRead($zip)
        try {
            $entries = @{}
            [long]$total = 0
            foreach ($entry in $file.Entries) {
                $name = $entry.FullName
                $total += $entry.Length
                if ($total -gt 268435456 -or $entries.ContainsKey($name) -or $name -match '(^/|:|\\|(^|/)\.\.?(/|$))' -or
                    $name -eq 'collector.json' -or !$entry.Name) { throw 'Invalid file in collector package.' }
                $entries[$name] = $true
                $path = [IO.Path]::GetFullPath([IO.Path]::Combine($prefix, $name.Replace('/', '\')))
                if (!$path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid package path.' }
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $path, $false)
            }
        } finally { $file.Dispose() }
        if ((Read-CollectorVersion $stage) -ne $Version) { throw 'Update version mismatch.' }
        $node = Join-Path $stage 'node.exe'
        & $node (Join-Path $stage 'app\main.mjs') --verify-package
        if ($LASTEXITCODE -ne 0) { throw 'The updated collector could not start.' }
        $destination = Join-Path (Join-Path $Root 'versions') $Version
        if (!(Test-Path -LiteralPath $destination)) { [IO.Directory]::Move($stage, $destination) }
        return $destination
    } finally {
        if ((Test-Path -LiteralPath $stage) -and [IO.Path]::GetDirectoryName($stage) -eq $Root) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
}
