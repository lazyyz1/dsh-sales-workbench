param(
    [string] $DataRoot = (Join-Path $env:LOCALAPPDATA 'DSH-Sales-Employee'),
    [ValidateRange(1024, 65535)] [int] $Port = 3092,
    [string] $RuntimeRoot = '',
    [switch] $NoOpen
)

$ErrorActionPreference = 'Stop'
$source = $PSScriptRoot
$DataRoot = [IO.Path]::GetFullPath($DataRoot)
$profileRoot = Join-Path $DataRoot 'profile'
$webProfile = Join-Path $profileRoot 'profiles\web'
$pluginPath = Join-Path $webProfile 'node_modules\dsh-sales-inbox'
$launchLog = Join-Path $DataRoot 'launch.log'
$errorLog = Join-Path $DataRoot 'launch-error.log'
$ticketPath = Join-Path $DataRoot 'local-launch-url.txt'
$processPath = Join-Path $DataRoot 'harness.pid'

function Find-Node {
    $bundledNode = Join-Path $source 'node\node.exe'
    if (Test-Path -LiteralPath $bundledNode) { return $bundledNode }
    $found = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($found) {
        $nodeVersion = & $found.Source --version
        $major = if ($nodeVersion -match '^v(\d+)') { $Matches[1] } else { '' }
        if ($major -and [int]$major -ge 24 -and
            ($RuntimeRoot -or (Test-Path -LiteralPath (Join-Path (Split-Path $found.Source) 'npm.cmd')))) {
            return $found.Source
        }
    }
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw '请先安装适合这台电脑的 Node.js 24 LTS，再双击打开。'
    }
    $version = '24.18.0'
    $label = "node-v$version-win-x64"
    $directory = Join-Path $DataRoot $label
    $localNode = Join-Path $directory 'node.exe'
    if ((Test-Path -LiteralPath $localNode) -and (Test-Path -LiteralPath (Join-Path $directory 'npm.cmd'))) {
        return $localNode
    }

    Write-Host '首次使用，正在下载 Node.js 运行环境…'
    $download = Join-Path $DataRoot "$label.zip"
    Invoke-WebRequest -Uri "https://nodejs.org/dist/v$version/$label.zip" -UseBasicParsing -OutFile $download -TimeoutSec 180
    $hash = (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash
    if ($hash -ne '0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821') {
        throw '下载的 Node.js 校验失败，请重新运行。'
    }
    Expand-Archive -LiteralPath $download -DestinationPath $DataRoot -Force
    if (!(Test-Path -LiteralPath $localNode)) { throw 'Node.js 解包失败。' }
    return $localNode
}

function Open-Sales {
    param([string] $LaunchUrl)
    if (!$NoOpen) { Start-Process -FilePath ($LaunchUrl + '#sales-employee') }
    Write-Host '同事版 Harness 已启动。' -ForegroundColor Green
}

function Test-WebView2 {
    $id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($key in @("HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$id",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$id","HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$id")) {
        $value = Get-ItemPropertyValue -LiteralPath $key -Name pv -ErrorAction SilentlyContinue
        if ($value -and $value -ne '0.0.0.0') { return $true }
    }
    foreach ($root in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
        if (!$root) { continue }
        $app = Join-Path $root 'Microsoft\EdgeWebView\Application'
        foreach ($version in @(Get-ChildItem -LiteralPath $app -Directory -ErrorAction SilentlyContinue)) {
            if ($version.Name -match '^\d+(\.\d+){3}$' -and
                (Test-Path -LiteralPath (Join-Path $version.FullName 'msedgewebview2.exe') -PathType Leaf)) { return $true }
        }
    }
    return $false
}

function Ensure-WebView2 {
    if (Test-WebView2) { return }
    $installer = Join-Path $source 'node\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
    if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { throw '安装包缺少企微采集依赖，请重新解压完整安装包。' }
    $signer = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signer.Status -ne 'Valid' -or $signer.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
        throw '无法验证 Microsoft WebView2 安装程序。'
    }
    Write-Host '首次启动，正在安装本机采集依赖…'
    $process = Start-Process -FilePath $installer -ArgumentList '/silent','/install' -WindowStyle Hidden -Wait -PassThru
    if (!(Test-WebView2)) { throw ('Microsoft WebView2 安装未完成，退出码 ' + $process.ExitCode) }
}

function Update-SalesPlugin {
    [void](New-Item -ItemType Directory -Path $pluginPath -Force)
    $payload = Join-Path $source 'plugin'
    $changed = $false
    # Remove retired plugin code left by an older installation. Business data
    # and the local archive are handled separately and are not removed here.
    foreach ($relative in @('workspace-demo.mjs','daily-feishu-simulation.mjs','feishu-manual-test.mjs',
        'customer-master-preview.mjs','customer-master-feishu-trial.mjs','wecom-test-notices.mjs','inbox.html',
        'workbench\workspace-demo.mjs','workbench\daily-feishu-simulation.mjs','workbench\feishu-manual-test.mjs',
        'workbench\customer-master-preview.mjs','workbench\customer-master-feishu-trial.mjs',
        'workbench\wecom-test-notices.mjs','workbench\inbox.html')) {
        $retired = Join-Path $pluginPath $relative
        if (Test-Path -LiteralPath $retired -PathType Leaf) {
            Remove-Item -LiteralPath $retired -Force
            $changed = $true
        }
    }
    foreach ($relative in @('bridge.mjs','client.js','cordis.patch.yml','package.json','office-root.cer',
        'chat-sync.mjs','archive-onboarding.mjs','archive-messages.mjs','local-onboarding.mjs','team-origin.mjs','team-origin.txt',
        'check-office.mjs','automatic-collection.mjs','collection-hours.mjs','archive-runtime.mjs','batches.mjs','windows-wecom.mjs','protocol.mjs',
        'hide-archive.ps1','archive\WeComArchive.exe','archive\LICENSE.txt',
        'workbench\sales-team.html','workbench\sales-team.js','workbench\sales-team-renderer.js',
        'workbench\workbench.js','workbench\workspace.js','workbench\workspace.css')) {
        $from = Join-Path $payload $relative
        $to = Join-Path $pluginPath $relative
        if (!(Test-Path -LiteralPath $from -PathType Leaf)) { throw '安装包解压不完整，请解压整个文件夹后重试。' }
        if ((Test-Path -LiteralPath $to -PathType Leaf) -and
            (Get-FileHash -LiteralPath $from).Hash -eq (Get-FileHash -LiteralPath $to).Hash) { continue }
        [void](New-Item -ItemType Directory -Path (Split-Path $to) -Force)
        Copy-Item -LiteralPath $from -Destination $to -Force
        $changed = $true
    }
    $patch = Join-Path $webProfile 'cordis.patch.yml'
    if (!(Test-Path -LiteralPath $patch)) {
        Copy-Item -LiteralPath (Join-Path $payload 'cordis.patch.yml') -Destination $patch
    } elseif ($changed) {
        Add-Content -LiteralPath $patch -Encoding UTF8 -Value ('# Sales plugin updated ' + [DateTime]::UtcNow.ToString('o'))
    }
}

try {
    if ($Port -in @(3083, 3443)) { throw '请选择同事版专用端口，例如 3092。' }
    [void](New-Item -ItemType Directory -Path $DataRoot -Force)
    $node = Find-Node
    Write-Host '正在检查办公室网络和团队工作台…'
    & $node (Join-Path $source 'plugin\check-office.mjs')
    if ($LASTEXITCODE) { throw '连不上公司 3083。请连办公室网络，并确认工作台主机已开机。' }
    Ensure-WebView2
    if ((Test-Path -LiteralPath $processPath) -and (Test-Path -LiteralPath $ticketPath)) {
        $ticket = (Get-Content -LiteralPath $ticketPath -Raw).Trim()
        if ($ticket -match '^http://127\.0\.0\.1:(\d+)/\?token=[A-Za-z0-9_-]+$') {
            $runningPort = [int]$Matches[1]
            $ownedId = (Get-Content -LiteralPath $processPath -Raw).Trim()
            $existing = Get-NetTCPConnection -LocalPort $runningPort -State Listen -ErrorAction SilentlyContinue |
                Where-Object { $_.LocalAddress -eq '127.0.0.1' -and [string]$_.OwningProcess -eq $ownedId } |
                Select-Object -First 1
            if ($existing -and (Get-Process -Id $existing.OwningProcess).StartTime -le (Get-Item -LiteralPath $ticketPath).LastWriteTime) {
                Update-SalesPlugin
                Open-Sales $ticket
                exit 0
            }
        }
    }

    $usedPorts = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort)
    $available = @($Port..([Math]::Min($Port + 10, 65535)) |
        Where-Object { $_ -notin $usedPorts -and $_ -notin @(3083,3443) })
    if (!$available) { throw '本机启动端口都被占用，请重启电脑后再打开工作台。' }
    $Port = $available[0]
    $bundledRuntime = Join-Path $source 'runtime'
    if (!$RuntimeRoot -and (Test-Path -LiteralPath (Join-Path $bundledRuntime 'node_modules\@deepseek-ai\dsh\lib\bin.js'))) {
        $RuntimeRoot = $bundledRuntime
    }
    $runtimeArchive = Join-Path $source 'runtime.tar.gz'
    if (!$RuntimeRoot -and (Test-Path -LiteralPath $runtimeArchive -PathType Leaf)) {
        $hash = (Get-FileHash -LiteralPath $runtimeArchive).Hash
        $RuntimeRoot = Join-Path $DataRoot ('runtime-' + $hash.Substring(0, 12))
        $ready = Join-Path $RuntimeRoot '.bundle-ready'
        if (!(Test-Path -LiteralPath $ready) -or (Get-Content -LiteralPath $ready -Raw).Trim() -ne $hash) {
            Write-Host '正在安装随包附带的 Harness 运行环境…'
            [void](New-Item -ItemType Directory -Path $RuntimeRoot -Force)
            $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
            if (!(Test-Path -LiteralPath $tar)) { throw '请在支持系统解包的 Windows 10 或 Windows 11 上启动。' }
            & $tar -xzf $runtimeArchive -C $RuntimeRoot
            if ($LASTEXITCODE -or !(Test-Path -LiteralPath (Join-Path $RuntimeRoot 'node_modules\@deepseek-ai\dsh\lib\bin.js'))) {
                throw '随包运行环境解包失败，请重新解压外层 ZIP 后再启动。'
            }
            [IO.File]::WriteAllText($ready, $hash)
        }
    }
    $env:Path = (Split-Path $node) + ';' + $env:Path
    if (!$RuntimeRoot) {
        $RuntimeRoot = Join-Path $DataRoot 'runtime'
        [void](New-Item -ItemType Directory -Path $RuntimeRoot -Force)
        $bin = Join-Path $RuntimeRoot 'node_modules\@deepseek-ai\dsh\lib\bin.js'
        $runtimePackage = Join-Path $RuntimeRoot 'node_modules\@deepseek-ai\dsh\package.json'
        if (!(Test-Path -LiteralPath $bin) -or !(Test-Path -LiteralPath $runtimePackage) -or
            (Get-Content -LiteralPath $runtimePackage -Raw | ConvertFrom-Json).version -ne '0.2.1-rc.2') {
            Write-Host '首次使用，正在安装 Harness 运行环境…'
            foreach ($name in @('package.json','package-lock.json')) {
                Copy-Item -LiteralPath (Join-Path $source ('runtime\' + $name)) -Destination $RuntimeRoot -Force
            }
            $npm = Join-Path (Split-Path $node) 'npm.cmd'
            & $npm ci --prefix $RuntimeRoot --omit=dev --no-audit --no-fund --registry https://registry.npmjs.org
            if ($LASTEXITCODE) { throw 'Harness 运行环境安装失败，请检查网络后重试。' }
        }
    }
    $bin = Join-Path $RuntimeRoot 'node_modules\@deepseek-ai\dsh\lib\bin.js'
    if (!(Test-Path -LiteralPath $bin)) { throw '找不到 Harness 运行环境。' }

    Update-SalesPlugin

    $env:DSH_HOME = $profileRoot
    $env:DSH_SALES_EMPLOYEE_PORT = [string]$Port
    [IO.File]::WriteAllText($ticketPath, '')
    $arguments = @(('"' + $bin + '"'), '--profile', 'web', '--host', '127.0.0.1', '--port', "$Port", '--no-open')
    $child = Start-Process -FilePath $node -ArgumentList $arguments -WorkingDirectory $DataRoot -RedirectStandardOutput $launchLog -RedirectStandardError $errorLog -WindowStyle Hidden -PassThru
    [IO.File]::WriteAllText($processPath, [string]$child.Id)
    $ticket = $null
    for ($i = 0; $i -lt 120; $i++) {
        Start-Sleep -Milliseconds 500
        if ($child.HasExited) { break }
        $launchUrl = (Get-Content -LiteralPath $ticketPath -Raw -ErrorAction SilentlyContinue)
        if ($launchUrl -match "^http://127\.0\.0\.1:$Port/\?token=[A-Za-z0-9_-]+$" -and
            (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
                Where-Object { $_.OwningProcess -eq $child.Id })) {
            $ticket = $launchUrl
            break
        }
    }
    if (!$ticket) { throw "Harness 启动未就绪。日志位于 $DataRoot。" }
    Open-Sales $ticket
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
