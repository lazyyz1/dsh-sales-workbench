[CmdletBinding()]
# -Live remains accepted for existing launch commands; every launch uses real data.
# -StrictAuth disables local Boss Board dev-open auth so you can test 401/403 behavior locally.
param(
    [ValidateRange(1024,65535)][int] $Port = 3083,
    [switch] $Live,
    [switch] $StrictAuth,
    [string] $ProfileDir,
    [string] $DataDir
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $repo 'runtime'
$hostBin = Join-Path $runtime 'node_modules/@deepseek-ai/dsh/lib/bin.js'
if (!(Test-Path -LiteralPath $hostBin)) {
    throw 'Install the pinned Harness dependencies with npm ci --prefix runtime.'
}
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is in use."
}

$dataRoot = Join-Path $repo '.local'
$profile = if ($ProfileDir) { $ProfileDir } else { Join-Path $dataRoot 'profile' }
$web = Join-Path $profile 'profiles/web'
$modules = Join-Path $web 'node_modules'
$source = Join-Path $repo 'sales-inbox'
$plugin = Join-Path $modules 'dsh-sales-inbox'
[void](New-Item -ItemType Directory -Path $modules -Force)
if (!(Test-Path -LiteralPath $plugin)) {
    [void](New-Item -ItemType Junction -Path $plugin -Target $source)
}
$bossPlugin = Join-Path $modules 'dsh-boss-board'
if (!(Test-Path -LiteralPath $bossPlugin)) {
    [void](New-Item -ItemType Junction -Path $bossPlugin -Target (Join-Path $repo 'boss-board'))
}

# 自动扫描并挂载 plugins/ 下的自定义 Harness 插件（如人事看板、AI 插件等）
$customPlugins = @()
$pluginsDir = Join-Path $repo 'plugins'
if (Test-Path -LiteralPath $pluginsDir) {
    $pluginDirs = Get-ChildItem -LiteralPath $pluginsDir -Directory -ErrorAction SilentlyContinue |
        Where-Object { -not $_.Name.StartsWith('.') }
    foreach ($dir in $pluginDirs) {
        $pkgPath = Join-Path $dir.FullName 'package.json'
        if (!(Test-Path -LiteralPath $pkgPath)) { continue }
        try {
            $pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            Write-Warning ("跳过无法解析的插件 package.json：" + $pkgPath)
            continue
        }
        $pkgName = [string]$pkg.name
        if ([string]::IsNullOrWhiteSpace($pkgName)) { continue }
        if ($pkgName -in @('dsh-sales-inbox', 'dsh-boss-board')) {
            Write-Warning ("插件名与内置插件冲突，已跳过：" + $pkgName)
            continue
        }
        if ($pkgName -notmatch '^(@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$') {
            Write-Warning ("插件包名不合法，已跳过：" + $pkgName)
            continue
        }
        $linkPath = Join-Path $modules ($pkgName -replace '/', '\')
        $linkParent = Split-Path -Parent $linkPath
        if (!(Test-Path -LiteralPath $linkParent)) {
            [void](New-Item -ItemType Directory -Path $linkParent -Force)
        }
        if (Test-Path -LiteralPath $linkPath) {
            $item = Get-Item -LiteralPath $linkPath -Force
            if ($item.LinkType -eq 'Junction') {
                $existingTarget = @($item.Target)[0]
                if ($existingTarget -and ($existingTarget.TrimEnd('\') -ne $dir.FullName.TrimEnd('\'))) {
                    Remove-Item -LiteralPath $linkPath -Force
                    [void](New-Item -ItemType Junction -Path $linkPath -Target $dir.FullName)
                }
            }
        } else {
            [void](New-Item -ItemType Junction -Path $linkPath -Target $dir.FullName)
        }
        $customPlugins += $pkgName
    }
}

$profilePackage = Join-Path $web 'package.json'
if (!(Test-Path -LiteralPath $profilePackage)) {
    $manifest = @'
{
  "name": "dsh-profile-web",
  "private": true,
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-sales-inbox", "dsh-boss-board"] } }
}
'@
    $utf8 = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText($profilePackage, $manifest, $utf8)
    [IO.File]::WriteAllText((Join-Path $web 'cordis.yml'), '[]', $utf8)
    [IO.File]::WriteAllText((Join-Path $web 'cordis.patch.yml'), '[]', $utf8)
}
# 旧版启动过的 profile 只写了 dsh-base / dsh-web-app，拉新代码后要把工作台、老板看板和 plugins/ 下自定义插件补进插件列表
$manifestJson = Get-Content -LiteralPath $profilePackage -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $manifestJson.dsh) { $manifestJson | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{}) }
if (-not $manifestJson.dsh.profile) { $manifestJson.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{ bundles = @() }) }
$bundles = @($manifestJson.dsh.profile.bundles)

# 清理指向已删除 plugins/ 子目录的失效软链及残留登记，防止删插件后底座起不来
$removedPlugins = @()
$pluginsPrefix = $pluginsDir.TrimEnd('\') + '\'
$candidateLinks = @()
foreach ($entry in (Get-ChildItem -LiteralPath $modules -Force -ErrorAction SilentlyContinue)) {
    if ($entry.Name.StartsWith('@') -and $entry.PSIsContainer -and -not $entry.LinkType) {
        foreach ($sub in (Get-ChildItem -LiteralPath $entry.FullName -Force -ErrorAction SilentlyContinue)) {
            $candidateLinks += [pscustomobject]@{ Name = "$($entry.Name)/$($sub.Name)"; Item = $sub }
        }
    } else {
        $candidateLinks += [pscustomobject]@{ Name = $entry.Name; Item = $entry }
    }
}
foreach ($link in $candidateLinks) {
    if ($link.Item.LinkType -ne 'Junction') { continue }
    $target = @($link.Item.Target)[0]
    if ($target -and $target.StartsWith($pluginsPrefix, [StringComparison]::OrdinalIgnoreCase) -and !(Test-Path -LiteralPath $target)) {
        Remove-Item -LiteralPath $link.Item.FullName -Force -ErrorAction SilentlyContinue
        $removedPlugins += $link.Name
    }
}
if ($removedPlugins) {
    $bundles = @($bundles | Where-Object { $removedPlugins -notcontains $_ })
}

# 旧 profile 的 cordis.patch.yml 已经用 insert 装了 sales-inbox，就不再从插件列表重复装一次
$patchFile = Join-Path $web 'cordis.patch.yml'
$insertedInbox = (Test-Path -LiteralPath $patchFile) -and
    ((Get-Content -LiteralPath $patchFile -Raw -Encoding UTF8) -match '(?m)^\s*-?\s*id:\s*sales-inbox\s*$')
$wanted = @('dsh-boss-board')
if (-not $insertedInbox) { $wanted += 'dsh-sales-inbox' }
$wanted += $customPlugins
$missing = @($wanted | Where-Object { $bundles -notcontains $_ })
if ($missing -or $removedPlugins) {
    $manifestJson.dsh.profile.bundles = @($bundles + $missing)
    [IO.File]::WriteAllText($profilePackage, ($manifestJson | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    if ($missing) { Write-Host ('已补上插件：' + ($missing -join '、')) }
    if ($removedPlugins) { Write-Host ('已清理失效插件：' + ($removedPlugins -join '、')) }
}
if ($customPlugins) {
    Write-Host ('已挂载自定义插件（plugins/）：' + ($customPlugins -join '、'))
}

$sidebarScript = Join-Path $repo 'deploy/linux/office-sidebar.mjs'
if (Test-Path -LiteralPath $sidebarScript) {
    try {
        & node $sidebarScript --apply-patch $web (Join-Path $runtime 'package.json') | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Warning '销售侧栏二级目录适配失败，本次启动使用 Harness 原生侧栏。'
        }
    } catch {
        Write-Warning ('销售侧栏二级目录适配失败，本次启动使用 Harness 原生侧栏：' + $_.Exception.Message)
    }
}

$env:DSH_HOME = $profile
$env:DSH_SALES_LAB_DATA = if ($DataDir) { $DataDir } else { Join-Path $dataRoot 'sales-data' }
$env:DSH_SALES_WORKER_PORT = [string] $Port
# 本地开发默认放开老板看板独立页权限，方便直接调试；传入 -StrictAuth 可恢复严格鉴权（不影响云端部署）
if ($StrictAuth) {
    Remove-Item Env:DSH_BOSS_BOARD_DEV_OPEN -ErrorAction SilentlyContinue
} else {
    $env:DSH_BOSS_BOARD_DEV_OPEN = '1'
}
Remove-Item Env:DSH_SALES_LAB_DEMO -ErrorAction SilentlyContinue
& node $hostBin --profile web --host 127.0.0.1 --port $Port --no-open
exit $LASTEXITCODE
