# 人事工作台与老板看板人事页签

本目录提供人事工作台的 Python 后端、12 个 React 插件，以及老板看板的人事页签和只读快照。人事 Web 使用端口 13091，归档后端使用 13184，独立快照使用 3494。

## 合并说明

请审阅 [`dsh-hr-workbench` 分支](https://github.com/lazyyz1/dsh-sales-workbench/tree/dsh-hr-workbench)与 [`main` 的差异](https://github.com/lazyyz1/dsh-sales-workbench/compare/main...dsh-hr-workbench)。分支交付集中在新增的 `dsh-hr-workbench/` 目录，合并和启用由仓库管理员安排。

- **人事工作台**提供首页待办、员工档案、考勤登记和周异常核对、文档中心、审核中心、备用金及晨报。站内晨报可独立预览，飞书群发送单独配置。
- **老板看板人事页签**提供在职规模、出勤分布、部门出勤明细、关注提醒和人员节点。页签顶部的入口经 `GET /hr-workbench` 跳到「今日工作」，沿用当前会话权限。
- **人事快照服务**按同一租户提供签名校验后的只读数据，包含人员映射的 SQLite v36 迁移以及快照、考勤、晨报和审核的回归测试。

接入时请核对以下四项。

1. **构建与挂载。** 人事组件按 DeepSeek Harness `0.2.2-rc.3` 源码基线 `39163dd3` 构建。销售仓库当前锁定的运行时为 `0.2.1-rc.2`。先在独立 Harness 源码工作区按下方步骤构建，再由管理员选择集成运行时。人事页签和工作台应加载到同一个 Web profile。
2. **服务地址。** 本机验收使用 Web `13091`、人事归档 `13184`、只读快照 `3494`。Web 的 `HR_ARCHIVE_SERVICE_ORIGIN` 指向归档服务，看板的人事提供方指向快照服务。实际部署端口或域名变更时，同步调整访问地址和 OAuth 回调。
3. **正式飞书与数据。** 归档启用 `HR_WORKBENCH_AUTH=feishu` 后，设置 `HR_FEISHU_APP_ID`、`HR_FEISHU_APP_SECRET`、`HR_FEISHU_TENANT_KEY` 和 `HR_FEISHU_REDIRECT_URI`。在飞书应用中登记实际 Web 地址下的 `/hr-archive/api/workbench/auth/feishu/callback`。Web 处理 OAuth 时，Web 和归档进程通过 `HR_FEISHU_HOST_KEY_FILE` 读取同一份 32 字节交换密钥。先备份现有 SQLite，再用原有 `HR_WORKBENCH_KEY_FILE` 启动归档并核对 v36 迁移。
4. **快照协议与授权。** 按[提供方示例](boss-board-department.example.json)配置 `revision: "1.1"`，让看板取得出勤分布和部门明细。签名端与快照服务使用相同的租户、`issuer`、`audience` 和 `kid`，私钥由看板宿主读取，公钥路径由快照服务的 `HR_BOSS_BOARD_PUBLIC_KEYS` 提供。若宿主使用飞书查看身份核验，`HR_BOSS_BOARD_OWNER_OPEN_IDS` 填明确授权的账号。生产数据库、应用密钥和签名私钥通过部署环境提供。

功能提交 `349c435` 已通过 65 项后端回归和 Harness 前后端聚合类型检查。合并前可按[验收步骤](#验收)复跑，并用部署环境的飞书账号核对工作台登录、人事页签的出勤明细和顶部跳转。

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

飞书花名册的离职状态与最后工作日由同一次同步确认写入。升级前生成且尚未确认的预览需要重新读取飞书差异。

在归档后端目录安装测试所需的 `httpx` 后，运行以下回归。覆盖考勤日历、晨报预览、审核中心、飞书离职同步、SQLite 迁移和签名快照。

```powershell
python -m unittest test_attendance test_attendance_week test_morning_report test_review_center test_local_employee test_boss_board test_roster_sync
```
