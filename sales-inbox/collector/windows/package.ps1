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

function Get-CollectorMutex([string]$Root) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $path = [IO.Path]::GetFullPath($Root).ToUpperInvariant()
        $key = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($path))).Replace('-', '')
        return 'Global\' + (Get-CollectorTask) + '-' + $key
    } finally { $sha.Dispose() }
}

function Read-CollectorVersion([string]$Directory) {
    $version = [IO.File]::ReadAllText((Join-Path $Directory 'version.txt')).Trim()
    if ($version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid collector version.' }
    return $version
}

function Set-CollectorVersion([string]$Root, [string]$Version) {
    if ($Version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid collector version.' }
    $file = Join-Path $Root 'current.txt'
    if ([IO.File]::Exists($file) -and [IO.File]::ReadAllText($file).Trim() -eq $Version) { return }
    $temporary = $file + '.partial'
    [IO.File]::WriteAllText($temporary, $Version)
    if ([IO.File]::Exists($file)) { [IO.File]::Replace($temporary, $file, ($file + '.previous')) }
    else { [IO.File]::Move($temporary, $file) }
}

function Stop-CollectorTask([string]$Root, [string]$Name) {
    if (!(Test-Path -LiteralPath $Root -PathType Container)) { return }
    [IO.File]::WriteAllText((Join-Path $Root 'request-exit'), '')
    $processes = @(Get-CollectorProcesses $Root)
    for ($i = 0; $i -lt 15 -and $processes.Count; $i++) {
        Start-Sleep -Seconds 1
        $processes = @(Get-CollectorProcesses $Root)
    }
    foreach ($process in $processes) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
    if ($task -and $task.State -eq 'Running') {
        Stop-ScheduledTask -TaskName $Name -ErrorAction Stop
    }
    if (@(Get-CollectorProcesses $Root).Count) { throw 'Collector is still stopping. Try again shortly.' }
}

function Get-CollectorProcesses([string]$Root) {
    $escaped = [Regex]::Escape([IO.Path]::GetFullPath($Root).TrimEnd('\'))
    Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'node.exe' OR Name = 'WeComArchive.exe'" |
        Where-Object {
            $_.ProcessId -ne $PID -and (
                $_.ExecutablePath -match ('^' + $escaped + '\\versions\\\d{1,6}\.\d{1,6}\.\d{1,6}\\(node\.exe|archive\\WeComArchive\.exe)$') -or
                ($_.Name -eq 'powershell.exe' -and $_.CommandLine -match ('(?i)(?:^|\s)-File\s+"?' + $escaped + '\\tools\\(?:start|tray)\.ps1(?:"|\s|$)')))
        }
}

function Get-CollectorStartupShortcut([string]$Name) {
    $startup = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup, [Environment+SpecialFolderOption]::DoNotVerify)
    if (!$startup) { throw 'The current-user Startup folder is unavailable.' }
    return Join-Path $startup ($Name + '.lnk')
}

function Get-CollectorDesktopShortcut {
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    if ($desktop) { return Join-Path $desktop '销售工作台.url' }
}

function Register-CollectorStartup([string]$Root, [string]$Name, [string]$Command, [string]$Arguments) {
    $account = [Security.Principal.WindowsIdentity]::GetCurrent()
    $shortcutPath = Get-CollectorStartupShortcut $Name
    try {
        $action = New-ScheduledTaskAction -Execute $Command -Argument $Arguments
        $triggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $account.Name
        $triggerDaily = New-ScheduledTaskTrigger -Daily -At '18:29'
        $principal = New-ScheduledTaskPrincipal -UserId $account.User.Value -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
        [void](Register-ScheduledTask -TaskName $Name -Action $action -Trigger @($triggerLogon, $triggerDaily) -Principal $principal -Settings $settings -Force -ErrorAction Stop)
        Remove-Item -LiteralPath $shortcutPath -Force -ErrorAction SilentlyContinue
        Start-ScheduledTask -TaskName $Name -ErrorAction Stop
    } catch {
        if ($_.CategoryInfo.Category -ne 'PermissionDenied' -and
            $_.Exception -isnot [UnauthorizedAccessException] -and $_.Exception.HResult -ne -2147024891 -and
            $_.FullyQualifiedErrorId -notmatch '(0x80070005|AccessDenied)' -and $_.Exception.Message -notmatch '(?i)access is denied|拒绝访问') { throw }
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($shortcutPath))
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $Command
        $shortcut.Arguments = $Arguments
        $shortcut.WorkingDirectory = $Root
        $shortcut.Save()
        Start-Process -FilePath $Command -ArgumentList $Arguments -WindowStyle Hidden
    }
}

function Assert-CollectorTree([string]$Directory) {
    $item = Get-Item -LiteralPath $Directory -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ('Unsafe collector path: ' + $Directory) }
    if ($item.PSIsContainer) {
        Get-ChildItem -LiteralPath $Directory -Force | ForEach-Object { Assert-CollectorTree $_.FullName }
    }
}

function Sync-CollectorTools([string]$Root, [string]$Version) {
    if ($Version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$') { throw 'Invalid installed version.' }
    $versions = Join-Path $Root 'versions'
    $versionHome = Join-Path $versions $Version
    foreach ($item in @($versions, $versionHome)) {
        if ((Get-Item -LiteralPath $item -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe version path.' }
    }
    $source = Join-Path $versionHome 'tools'
    $tools = Join-Path $Root 'tools'
    Assert-CollectorTree $source
    [void][IO.Directory]::CreateDirectory($tools)
    Assert-CollectorTree $tools
    Get-ChildItem -LiteralPath $source -Filter '*.ps1' -File | ForEach-Object {
        $target = Join-Path $tools $_.Name
        $temporary = $target + '.partial'
        [IO.File]::Copy($_.FullName, $temporary, $true)
        if ([IO.File]::Exists($target)) {
            $backup = $target + '.previous'
            [IO.File]::Replace($temporary, $target, $backup)
            [IO.File]::Delete($backup)
        } else { [IO.File]::Move($temporary, $target) }
    }
}

function Remove-OldCollectorVersions([string]$Root, [string]$Current, [string]$Previous) {
    $versions = [IO.Path]::GetFullPath((Join-Path $Root 'versions'))
    $item = Get-Item -LiteralPath $versions -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe versions directory.' }
    $old = @(Get-ChildItem -LiteralPath $versions -Directory -Force | Where-Object {
        $_.Name -match '^\d{1,6}\.\d{1,6}\.\d{1,6}$' -and $_.Name -ne $Current
    })
    $old | Where-Object { $_.Name -ne $Previous } | ForEach-Object {
        $target = [IO.Path]::GetFullPath($_.FullName)
        if ([IO.Path]::GetDirectoryName($target) -ne $versions) { throw 'Unsafe old version path.' }
        Assert-CollectorTree $target
        Remove-Item -LiteralPath $target -Recurse -Force
    }
}

function Read-CollectorStatus([string]$File) {
    try {
        return [IO.File]::ReadAllText($File, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
    } catch {
        Write-Verbose 'Collector status is unavailable or being updated.'
        return $null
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
    $versions = Join-Path $Root 'versions'
    if ((Get-Item -LiteralPath $versions -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe versions directory.' }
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
        $destination = Join-Path $versions $Version
        if (Test-Path -LiteralPath $destination) {
            if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($destination)) -ne $versions) {
                throw 'Unsafe update path.'
            }
            Assert-CollectorTree $destination
            Remove-Item -LiteralPath $destination -Recurse -Force
        }
        [IO.Directory]::Move($stage, $destination)
        return $destination
    } finally {
        if ((Test-Path -LiteralPath $stage) -and [IO.Path]::GetDirectoryName($stage) -eq $Root) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
}
