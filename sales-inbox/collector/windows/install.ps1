[CmdletBinding(SupportsShouldProcess)]
param()
. (Join-Path $PSScriptRoot 'package.ps1')
$root = Get-CollectorRoot
$task = Get-CollectorTask

$source = Split-Path -Parent $PSScriptRoot
$version = Read-CollectorVersion $source
$config = Join-Path $source 'collector.json'
if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw 'Download your own collector from the workbench.' }
$setup = [IO.File]::ReadAllText($config, [Text.Encoding]::UTF8) | ConvertFrom-Json
$office = !$setup.pairingCode -and $setup.tls
$legacyOffice = $office -and !$setup.tls.mode
if ($office) {
    $address = [Uri]$setup.origin
    if (!$address.IsAbsoluteUri -or $address.Scheme -ne 'https' -or $address.AbsolutePath -ne '/' -or
        $address.UserInfo -or $address.Query -or $address.Fragment) {
        throw '安装包的工作台地址或证书指纹有误。'
    }
}
if ($legacyOffice) {
    if ($setup.tls.fingerprint -notmatch '^[a-f0-9]{64}$') { throw '安装包的证书指纹有误。' }
    $certificatePath = Join-Path $source 'office-root.cer'
    if ((Get-CollectorSha256 $certificatePath) -ne $setup.tls.rootSha256) {
        throw '安装包内的办公室证书校验失败。'
    }
    $certificate = [Security.Cryptography.X509Certificates.X509Certificate2]::new($certificatePath)
}
if (!$PSCmdlet.ShouldProcess($root, 'Install the current-user collector and register its sign-in task')) { return }
if ($legacyOffice) {
    if (!(Test-Path -LiteralPath ('Cert:\CurrentUser\Root\' + $certificate.Thumbprint))) {
        Write-Host '会弹出一个安全提示。核对老板给你的证书指纹，确认后点「是」。'
        Write-Host ('办公室根证书指纹  ' + $certificate.Thumbprint)
        [void](Import-Certificate -FilePath $certificatePath -CertStoreLocation 'Cert:\CurrentUser\Root')
        if (!(Test-Path -LiteralPath ('Cert:\CurrentUser\Root\' + $certificate.Thumbprint))) { throw '办公室证书未安装。' }
    }
}
function Test-CollectorInstallFiles([string]$Directory, [hashtable]$Hashes) {
    foreach ($file in $Hashes.Keys) {
        $path = Join-Path $Directory $file
        if (!(Test-Path -LiteralPath $path -PathType Leaf) -or (Get-CollectorSha256 $path) -ne $Hashes[$file]) {
            return $false
        }
    }
    return $true
}

$versions = [IO.Path]::GetFullPath((Join-Path $root 'versions'))
[void][IO.Directory]::CreateDirectory($versions)
if ((Get-Item -LiteralPath $versions -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe versions directory.' }
$payload = @('node.exe','node-LICENSE.txt','app','archive','tools','version.txt')
if (Test-Path -LiteralPath (Join-Path $source 'package-manifest.json')) { $payload += 'package-manifest.json' }
foreach ($file in $payload) { Assert-CollectorTree (Join-Path $source $file) }
$hashes = @{}
foreach ($file in @('node.exe','archive\WeComArchive.exe','app\main.mjs','app\archive-runtime.mjs','tools\hide-archive.ps1')) {
    $hashes[$file] = Get-CollectorSha256 (Join-Path $source $file)
}
if ($payload -contains 'package-manifest.json') {
    $hashes['package-manifest.json'] = Get-CollectorSha256 (Join-Path $source 'package-manifest.json')
}

$mutex = [Threading.Mutex]::new($false, ((Get-CollectorMutex $root) + '-install'))
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another collector installation is in progress. Try again shortly.' }
    $suffix = [Guid]::NewGuid().ToString('N')
    $destination = [IO.Path]::GetFullPath((Join-Path $versions $version))
    $stage = [IO.Path]::GetFullPath((Join-Path $versions ('stage-' + $suffix)))
    $backup = [IO.Path]::GetFullPath((Join-Path $versions ('repair-backup-' + $suffix)))
    foreach ($path in @($destination, $stage, $backup)) {
        if ([IO.Path]::GetDirectoryName($path) -ne $versions) { throw 'Unsafe installation path.' }
    }
    $installed = Test-Path -LiteralPath $destination
    if ($installed) { Assert-CollectorTree $destination }
    try {
        $replace = !$installed -or !(Test-CollectorInstallFiles $destination $hashes)
        if ($replace) {
            [void](New-Item -ItemType Directory -Path $stage)
            foreach ($file in $payload) {
                Copy-Item -LiteralPath (Join-Path $source $file) -Destination $stage -Recurse
            }
            Assert-CollectorTree $stage
            if (!(Test-CollectorInstallFiles $stage $hashes)) { throw 'Collector package copy failed SHA-256 verification.' }
        }
        Stop-CollectorTask $root $task
        if ($replace) {
            if ((Get-Item -LiteralPath $versions -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe versions directory.' }
            $backedUp = $false
            try {
                if (Test-Path -LiteralPath $destination) {
                    Assert-CollectorTree $destination
                    [IO.Directory]::Move($destination, $backup)
                    $backedUp = $true
                }
                [IO.Directory]::Move($stage, $destination)
            } catch {
                if ($backedUp) { [IO.Directory]::Move($backup, $destination) }
                Remove-Item -LiteralPath (Join-Path $root 'request-exit') -Force -ErrorAction SilentlyContinue
                throw
            }
            if ($backedUp) {
                try {
                    Assert-CollectorTree $backup
                    Remove-Item -LiteralPath $backup -Recurse -Force
                } catch { Write-Warning $_.Exception.Message }
            }
        }
    } finally {
        if (Test-Path -LiteralPath $stage) {
            Assert-CollectorTree $stage
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
    Sync-CollectorTools $root $version
    $tools = Join-Path $root 'tools'
    $uninstall = Join-Path $PSScriptRoot '卸载采集助手.cmd'
    if (!(Test-Path -LiteralPath $uninstall -PathType Leaf)) { $uninstall = Join-Path $source '卸载采集助手.cmd' }
    if (Test-Path -LiteralPath $uninstall -PathType Leaf) { Copy-Item -LiteralPath $uninstall -Destination $root -Force }
    Copy-Item -LiteralPath $config -Destination (Join-Path $root 'collector.json') -Force
    $pulseConfig = Join-Path $source 'work-pulse.json'
    if (Test-Path -LiteralPath $pulseConfig -PathType Leaf) {
        Copy-Item -LiteralPath $pulseConfig -Destination (Join-Path $root 'work-pulse.json') -Force
    }
    if ($office) {
        $shortcut = Get-CollectorDesktopShortcut
        if ($shortcut) {
            $target = $address.GetLeftPart([UriPartial]::Authority) + '/sales/team'
            [IO.File]::WriteAllText($shortcut, "[InternetShortcut]" + [Environment]::NewLine + "URL=" + $target + [Environment]::NewLine)
            [IO.File]::WriteAllText((Join-Path $root 'desktop-url.txt'), $target)
        }
        [IO.File]::WriteAllText((Join-Path $root 'open-workbench'), '')
    }
    Set-CollectorVersion $root $version
    $previousFile = Join-Path $root 'current.txt.previous'
    $previous = if (Test-Path -LiteralPath $previousFile) { [IO.File]::ReadAllText($previousFile).Trim() }
    Remove-OldCollectorVersions $root $version $previous
    Remove-Item -LiteralPath (Join-Path $root 'request-exit') -Force -ErrorAction SilentlyContinue
    $command = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $tools 'start.ps1') + '"'
    Register-CollectorStartup $root $task $command $arguments
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
