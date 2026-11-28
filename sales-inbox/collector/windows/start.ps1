. (Join-Path $PSScriptRoot 'package.ps1')
$root = Get-CollectorRoot
$mutex = [Threading.Mutex]::new($false, (Get-CollectorMutex $root))
$locked = $false
$tray = $null
$app = $null
$exitRequest = Join-Path $root 'request-exit'
$startedFile = Join-Path $root 'started.json'
$updateFile = Join-Path $root 'update.json'
$power = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Stop-OrphanedCollectorArchive {
    $processes = @(Get-CollectorProcesses $root)
    if ($processes | Where-Object Name -eq 'node.exe') { return }
    foreach ($orphan in ($processes | Where-Object Name -eq 'WeComArchive.exe')) {
        $process = Get-Process -Id $orphan.ProcessId -ErrorAction SilentlyContinue
        if (!$process -or $process.Path -ne $orphan.ExecutablePath) { continue }
        try {
            [void]$process.Handle
            if (!$process.HasExited -and !($process.CloseMainWindow() -and $process.WaitForExit(1500))) {
                $process.Kill()
                if (!$process.WaitForExit(3000)) { throw 'An orphaned archive process is still running.' }
            }
        } finally { $process.Dispose() }
    }
}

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
            $marker = Read-CollectorStatus $startedFile
            if ($marker -and $marker.version -eq $Version -and $marker.pid -eq $Process.Id) { return $true }
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Start-CollectorTray {
    Start-Process -FilePath $power -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-STA',
        '-File', ('"' + (Join-Path $PSScriptRoot 'tray.ps1') + '"')) -WindowStyle Hidden -PassThru
}

try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    if (Test-Path -LiteralPath $exitRequest) { return }
    $version = [IO.File]::ReadAllText((Join-Path $root 'current.txt')).Trim()
    if ($version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid installed version.' }
    Sync-CollectorTools $root $version
    $tray = Start-CollectorTray
    $crashes = 0
    while ($true) {
        if (Test-Path -LiteralPath $exitRequest) { break }
        if (!$app -or $app.HasExited) {
            Stop-OrphanedCollectorArchive
            $app = Start-CollectorApp $version
        }
        $since = [DateTime]::UtcNow
        $app.WaitForExit()
        if (Test-Path -LiteralPath $exitRequest) { break }
        if ($app.ExitCode -ne 42 -or !(Test-Path -LiteralPath $updateFile)) {
            if (([DateTime]::UtcNow - $since).TotalMinutes -ge 5) { $crashes = 0 }
            $crashes = [Math]::Min($crashes + 1, 6)
            $delay = [int][Math]::Min(60, [Math]::Pow(2, $crashes))
            for ($i = 0; $i -lt $delay -and !(Test-Path -LiteralPath $exitRequest); $i++) { Start-Sleep -Seconds 1 }
            continue
        }
        $update = $null
        $candidate = $null
        try {
            $update = Read-CollectorStatus $updateFile
            if (!$update) { throw 'Unreadable update metadata.' }
            if ([version]$update.version -le [version]$version) { throw 'The update is not newer.' }
            $current = Join-Path $root ('versions\' + $version)
            & (Join-Path $current 'node.exe') (Join-Path $current 'app\main.mjs') --verify-release $root
            if ($LASTEXITCODE -ne 0) { throw 'The release signature could not be verified.' }
            [void](Expand-CollectorUpdate $root $update.version $update.sha256)
            $candidate = Start-CollectorApp $update.version
            if (!(Test-CollectorStartup $candidate $update.version)) { throw 'Updated process failed to initialize.' }
            Sync-CollectorTools $root $update.version
            Set-CollectorVersion $root $update.version
            $previous = $version
            $version = $update.version
            $app = $candidate
            $candidate = $null
            $crashes = 0
            try {
                if ($tray -and !$tray.HasExited) { $tray.Kill(); $tray.WaitForExit() }
                $tray = Start-CollectorTray
                Remove-OldCollectorVersions $root $version $previous
            } catch { Write-Warning $_.Exception.Message }
        } catch {
            if ($update) {
                $failed = @{ version = $update.version; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
                [IO.File]::WriteAllText((Join-Path $root 'update-failed.json'), ($failed | ConvertTo-Json -Compress))
            }
            [IO.File]::WriteAllText((Join-Path $root 'update-error.log'), $_.Exception.Message)
            if ($candidate -and !$candidate.HasExited) { $candidate.Kill(); $candidate.WaitForExit() }
            Sync-CollectorTools $root $version
            try {
                $backup = Join-Path $root 'current.txt.previous'
                $rollback = if (Test-Path -LiteralPath $backup) { [IO.File]::ReadAllText($backup).Trim() }
                Remove-OldCollectorVersions $root $version $rollback
            } catch { Write-Warning $_.Exception.Message }
        } finally {
            foreach ($file in @($updateFile, (Join-Path $root 'update.zip'))) {
                Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
            }
        }
    }
} finally {
    if ($app -and !$app.HasExited) { $app.Kill(); $app.WaitForExit() }
    if ($tray -and !$tray.HasExited) { $tray.Kill() }
    if ($locked) {
        Remove-Item -LiteralPath $exitRequest -Force -ErrorAction SilentlyContinue
        $mutex.ReleaseMutex()
    }
    $mutex.Dispose()
}
