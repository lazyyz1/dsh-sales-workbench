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
$versions = Join-Path $root 'versions'
[void][IO.Directory]::CreateDirectory($versions)
if ((Get-Item -LiteralPath $versions -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe versions directory.' }
Stop-CollectorTask $root $task
$destination = Join-Path $versions $version
if (!(Test-Path -LiteralPath $destination)) {
    $stage = Join-Path $root ('stage-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        foreach ($file in @('node.exe','node-LICENSE.txt','app','archive','tools','version.txt')) {
            Copy-Item -LiteralPath (Join-Path $source $file) -Destination $stage -Recurse
        }
        [IO.Directory]::Move($stage, $destination)
    } finally {
        if ((Test-Path -LiteralPath $stage) -and [IO.Path]::GetDirectoryName($stage) -eq $root) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
}
Sync-CollectorTools $root $version
$tools = Join-Path $root 'tools'
$uninstall = Join-Path $PSScriptRoot '卸载采集助手.cmd'
if (!(Test-Path -LiteralPath $uninstall -PathType Leaf)) { $uninstall = Join-Path $source '卸载采集助手.cmd' }
if (Test-Path -LiteralPath $uninstall -PathType Leaf) { Copy-Item -LiteralPath $uninstall -Destination $root -Force }
Copy-Item -LiteralPath $config -Destination (Join-Path $root 'collector.json') -Force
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
