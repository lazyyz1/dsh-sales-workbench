[CmdletBinding()]
# -Live remains accepted for existing launch commands; every launch uses real data.
param([ValidateRange(1024,65535)][int] $Port = 3083, [switch] $Live, [string] $ProfileDir, [string] $DataDir)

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
# 旧版启动过的 profile 只写了 dsh-base / dsh-web-app，拉新代码后要把工作台和老板看板补进插件列表，否则看不到老板看板
$manifestJson = Get-Content -LiteralPath $profilePackage -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $manifestJson.dsh) { $manifestJson | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{}) }
if (-not $manifestJson.dsh.profile) { $manifestJson.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{ bundles = @() }) }
$bundles = @($manifestJson.dsh.profile.bundles)
# 旧 profile 的 cordis.patch.yml 已经用 insert 装了 sales-inbox，就不再从插件列表重复装一次
$patchFile = Join-Path $web 'cordis.patch.yml'
$insertedInbox = (Test-Path -LiteralPath $patchFile) -and
    ((Get-Content -LiteralPath $patchFile -Raw -Encoding UTF8) -match '(?m)^\s*-?\s*id:\s*sales-inbox\s*$')
$wanted = @('dsh-boss-board')
if (-not $insertedInbox) { $wanted += 'dsh-sales-inbox' }
$missing = @($wanted | Where-Object { $bundles -notcontains $_ })
if ($missing) {
    $manifestJson.dsh.profile.bundles = @($bundles + $missing)
    [IO.File]::WriteAllText($profilePackage, ($manifestJson | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    Write-Host ('已补上插件：' + ($missing -join '、'))
}

$env:DSH_HOME = $profile
$env:DSH_SALES_LAB_DATA = if ($DataDir) { $DataDir } else { Join-Path $dataRoot 'sales-data' }
$env:DSH_SALES_WORKER_PORT = [string] $Port
Remove-Item Env:DSH_SALES_LAB_DEMO -ErrorAction SilentlyContinue
& node $hostBin --profile web --host 127.0.0.1 --port $Port --no-open
exit $LASTEXITCODE
