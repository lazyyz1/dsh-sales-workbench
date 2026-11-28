# 人事工作台与老板看板人事页签

本目录提供人事工作台的 Python 后端、12 个 React 插件，以及老板看板的人事页签和只读快照。人事 Web 使用端口 13091，归档后端使用 13184，独立快照使用 3494。

## 在 Harness 源码工作区运行

使用包含 DeepSeek Harness `0.2.2-rc.3` 源码的独立工作区。此源码包按基线 `39163dd3` 的工作区结构整理。将本目录下 `harness/` 的内容复制到 Harness 根目录，在该目录检查并应用 [工作区配置补丁](workspace-registration.patch)，再安装依赖和构建。

```powershell
$hrDelivery = 'C:\path\to\dsh-hr-workbench'
git apply --check (Join-Path $hrDelivery 'workspace-registration.patch')
git apply (Join-Path $hrDelivery 'workspace-registration.patch')
pnpm install --no-frozen-lockfile
pnpm run build
```

在 Harness 根目录的一个终端中，用独立的模拟数据库启动后端。席位、资料和模板示例使用合成数据。

```powershell
python -m pip install -r hr-preflight/archive/requirements.txt
$env:HR_WORKBENCH_DB = Join-Path (Get-Location) '.cache/hr-delivery-demo/workbench.sqlite3'
$env:HR_WORKBENCH_AUTH = 'mock'
$env:HR_ARCHIVE_MODE = 'local'
$env:HR_EHR_MODE = 'fixture'
Push-Location hr-preflight/archive
python -m uvicorn --factory app:create_app --host 127.0.0.1 --port 13184
Pop-Location
```

在另一个终端中从 Harness 根目录启动 Web。打开启动输出中的访问地址，在侧栏选择「人事工作台」。同一站点内可链接到 `/hr-workbench`，沿用当前登录会话进入「今日工作」。

```powershell
$env:DSH_HOME = Join-Path (Get-Location) '.cache/hr-delivery-harness'
$env:HR_ARCHIVE_SERVICE_ORIGIN = 'http://127.0.0.1:13184'
pnpm dsh --profile web --patch ./hr-preflight/archive.patch.yml --patch ./hr-preflight/workbench-ui.patch.yml --host 127.0.0.1 --port 13091
```

正式飞书模式由管理员在部署环境配置公司应用、OAuth 回调、数据目录和归档加密密钥。启用独立的人事助手覆盖配置前，可在相同基线上应用 [助手所需的工作区补丁](optional-assistant-workspace.patch)。人事工作台与快照可分别运行。

## 接入老板看板

保留已有老板看板的宿主和认证。由管理员在同一 Web profile 额外加载 `hr-preflight/boss-board-view.patch.yml`，挂载人事渲染模板。模板读取老板看板给出的部门快照，使用宿主的导航、样式和访问控制。

在快照进程环境中设置 `HR_WORKBENCH_DB`、`HR_BOSS_BOARD_TENANT_ID`、`HR_BOSS_BOARD_ISSUER`、`HR_BOSS_BOARD_AUDIENCE` 和 `HR_BOSS_BOARD_PUBLIC_KEYS`。后者为 JSON 对象，键为签名密钥 ID，值为对应的 Ed25519 公钥 PEM 路径。启用飞书查看身份核验时，通过 `HR_BOSS_BOARD_OWNER_OPEN_IDS` 设置明确授权的 Feishu Open ID 数组。

```powershell
Push-Location hr-preflight/archive
python -m uvicorn --factory boss_board_service:create_boss_board_app --host 127.0.0.1 --port 3494
Pop-Location
```

参考 [人事快照提供方示例](boss-board-department.example.json)，将人事部门配置加入宿主的 `DSH_BOSS_BOARD_DEPARTMENTS_JSON` 或 `DSH_BOSS_BOARD_CONFIG` 文件。部署时配置同一组 issuer、audience 和签名密钥 ID，私钥通过独立环境变量注入。`revision: "1.1"` 用于返回出勤分布、部门明细、提醒和人员节点。人事工作台升级到 SQLite v36 后支持人员映射，快照以只读方式访问数据库。

## 验收

在归档后端目录安装测试所需的 `httpx` 后，运行以下回归。覆盖考勤日历、晨报预览、审核中心、SQLite 迁移和签名快照。

```powershell
python -m unittest test_attendance test_attendance_week test_morning_report test_review_center test_local_employee test_boss_board
```
