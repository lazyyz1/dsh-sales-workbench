. (Join-Path $PSScriptRoot 'package.ps1')
$root = Get-CollectorRoot
$name = Get-CollectorTask
$mutex = [Threading.Mutex]::new($false, ('Global\' + $name))
$locked = $false
$tray = $null
$app = $null
$exitRequest = Join-Path $root 'request-exit'
$startedFile = Join-Path $root 'started.json'
$updateFile = Join-Path $root 'update.json'
$power = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Start-CollectorApp([string]$Version) {
    $directory = Join-Path (Join-Path $root 'versions') $Version
    Remove-Item -LiteralPath $startedFile -Force -ErrorAction SilentlyContinue
    $env:NODE_USE_SYSTEM_CA = '1'
    $process = Start-Process -FilePath (Join-Path $directory 'node.exe') -ArgumentList @(
        ('"' + (Join-Path $directory 'app\main.mjs') + '"'), ('"' + $root + '"')
    ) -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $root 'collector-error.log')
    # Windows PowerShell needs the handle before the process exits to retain its exit code.
    [void]$process.Handle
    return $process
}

function Test-CollectorStartup($Process, [string]$Version) {
    for ($i = 0; $i -lt 30; $i++) {
        if ($Process.HasExited) { return $false }
        if (Test-Path -LiteralPath $startedFile) {
            $marker = [IO.File]::ReadAllText($startedFile) | ConvertFrom-Json
            if ($marker.version -eq $Version -and $marker.pid -eq $Process.Id) { return $true }
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    if (Test-Path -LiteralPath $exitRequest) { return }
    $version = [IO.File]::ReadAllText((Join-Path $root 'current.txt')).Trim()
    if ($version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid installed version.' }
    $tray = Start-Process -FilePath $power -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-STA',
        '-File', ('"' + (Join-Path $PSScriptRoot 'tray.ps1') + '"')) -WindowStyle Hidden -PassThru
    $app = Start-CollectorApp $version
    while ($true) {
        $app.WaitForExit()
        if (Test-Path -LiteralPath $exitRequest) { break }
        if ($app.ExitCode -ne 42 -or !(Test-Path -LiteralPath $updateFile)) { exit $app.ExitCode }
        $update = $null
        try {
            $update = [IO.File]::ReadAllText($updateFile) | ConvertFrom-Json
            if ([version]$update.version -le [version]$version) { throw 'The update is not newer.' }
            [void](Expand-CollectorUpdate $root $update.version $update.sha256)
            $app = Start-CollectorApp $update.version
            if (!(Test-CollectorStartup $app $update.version)) { throw 'Updated process failed to initialize.' }
            Set-CollectorVersion $root $update.version
            $version = $update.version
        } catch {
            if ($update) {
                $failed = @{ version = $update.version; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
                [IO.File]::WriteAllText((Join-Path $root 'update-failed.json'), ($failed | ConvertTo-Json -Compress))
            }
            [IO.File]::WriteAllText((Join-Path $root 'update-error.log'), $_.Exception.Message)
            if ($app -and !$app.HasExited) { $app.Kill(); $app.WaitForExit() }
            $app = Start-CollectorApp $version
        } finally {
            foreach ($file in @($updateFile, (Join-Path $root 'update.zip'))) {
                Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
            }
        }
    }
} finally {
    if ($tray -and !$tray.HasExited) { $tray.Kill() }
    if ($locked) {
        Remove-Item -LiteralPath $exitRequest -Force -ErrorAction SilentlyContinue
        $mutex.ReleaseMutex()
    }
    $mutex.Dispose()
}
