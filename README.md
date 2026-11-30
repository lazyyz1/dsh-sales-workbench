# DeepSeek Harness 多部门 AI 工作台底座（销售工作台 · 老板看板 · 插件基座）

基于 **DeepSeek Harness** 搭建的公司多部门 AI 协同工作台底座。当前已完整落地 **「私域销售工作台（`sales-inbox/`）」** 与 **「老板看板（`boss-board/`）」** 两大插件，并开放 `plugins/` 自动挂载与跨部门接入契约，支持团队同事在同一个 Harness 底座上即插即用地开发 **人事（HR）、客户经理（AM）、拍剪（Production）** 及各类基于 Harness 架构的 AI 功能插件。

---

## 这个项目是干什么的？

面向通过 **企业微信跟进客户**、用 **飞书沉淀档案与汇报** 的业务团队，解决「聊单过程看不见、客户档案靠手写、日报统计耗时、跨部门经营数据割裂」四大痛点：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    DeepSeek Harness 统一工作台底座                       │
├─────────────────────┬──────────────────────┬────────────────────────────┤
│  销售工作台插件      │   独立老板看板插件    │   部门 & AI 扩展插件区      │
│  sales-inbox/       │   boss-board/        │   plugins/<你的插件>/       │
│  · 企微官方实时进线  │  · 六级转化漏斗       │  · 人事（HR）看板与考勤     │
│  · 每日定时安全采集  │  · 聊单跟进与卡点     │  · 客户经理（AM）插件       │
│  · 电话录音转写      │  · 老板关注雷达       │  · 拍剪（Production）插件   │
│  · AI 画像 / SABC   │  · 团队战报与同步态   │  · 基于 Harness 的 AI 插件  │
│  · 飞书一户一档/日报 │  · 多部门契约聚合     │  （scripts/dev.ps1 自动挂载）│
│  · 飞书 AI 群助手   │                      │                            │
└─────────────────────┴──────────────────────┴────────────────────────────┘
```

### 核心角色怎么用

| 角色 | 日常怎么用 |
| :--- | :--- |
| **销售** | 用公司飞书登录工作台，实时查看企微新进线客户、跟进卡点、AI 初评的 S/A/B/C 等级与一户一档纪要；上传电话录音自动转写；每天晚间核对并一键提交飞书日报。 |
| **老板 / 主管** | 打开侧边栏「老板看板」或独立网页 `/boss-board`，按今天 / 本周 / 本月一眼看清成交与付款、新增建联、聊单跟进与卡点、S/A 重点储备、六级漏斗、关注雷达与全员同步态；支持在飞书群里 `@机器人` 直接查数。 |
| **部门开发同事** | 拉取 `main` 即可启动完整 Harness 底座；在 `plugins/<插件名>/` 放入自己的插件或修改 `boss-board/` 部门视图，不影响 `sales-inbox/` 销售主链路。 |

---

## 核心能力一览

1. **企微官方实时进线 + 每日低频安全聊天采集与熔断**
   - **客户列表与新客进线（官方 API，0 封号风险）**：通过企业微信官方「客户联系」接口实时同步新加好友、客户详情与流失状态，新客立刻建卡并支持飞书新客群提醒。
   - **聊天记录低频安全采集（防封号）**：Windows 桌面采集助手默认采用 **`daily_once` 模式（每天 `18:30` 定时抓 1 次）**，拉起 `WeComArchive.exe` 落盘本地中间库后**立刻强制退出整个进程树**，平时不驻留、不触碰企微；支持次日开机补采与断网后本地断点续传（无需企微在线）。
   - **双层安全熔断机制**：采集前只读核验企微 `WXWork.exe` 文件版本号；遇到企微改版导致失败、采集接口拒绝或连续异常时**立即本地熔断停采**，24 小时内 ≥ 2 台设备异常自动触发**全公司全局熔断**，同时推送飞书红色告警并在老板看板置顶标红，仅允许管理员排查兼容性后手动解除。
2. **AI 聊单分析、客户档案、S/A/B/C 分级与一户一档**
   - 同一客户的画像、卡点、成交信号、S/A/B/C 初评与日报事实共用一次统一模型调用，所有结论附带原始聊天/录音证据引用。
   - **电话录音转写**：支持上传 MP3/WAV/M4A/OGG/AAC/AMR（上限 50 MiB / 4 小时），自动 FFmpeg 压缩为 16 kHz / 12 kbps 单声道 MP3，对接 `dsh-audio-tools`（本机 `whisper.cpp` 或云端硅基流动 `SenseVoiceSmall`）并用 DeepSeek 自动标注「销售 / 客户」说话人；已撤销录音物理文件 30 天后自动清理。
   - **飞书一户一档智能纪要**：自动生成飞书原生富文本（目录、表格、分栏、待办、引用）与客户全景 / 跟进脉络 PNG 信息图，严格保留底部人工备注，并自动向飞书主表回填纪要链接。
3. **自动汇总日报与飞书 AI 群助手**
   - 按销售和业务日自动汇总加微、有效沟通、预约、诊断、成交与跟进数，销售核对「待确认」后一键上传飞书日报表。
   - 内置零外部依赖的飞书 AI 机器人（支持飞书长连接 WS 与交互卡片回调），可在群内 `@机器人` 自然语言查团队数据、客户进展。
4. **独立「老板看板」与多部门扩展（`boss-board/`）**
   - 顶部支持 `今天 / 本周 / 本月` 切换与多部门视图标签（销售、人事、客户经理、拍剪、全公司总览），每个自定义部门视图自带 React `ErrorBoundary` 故障隔离。
   - 外部部门服务通过 Ed25519 签名 JWT + 请求体 SHA-256 的只读 HTTP v1.1 契约接入（见 [docs/department-plugin-contract.md](docs/department-plugin-contract.md)），并已内置 `GET /sales/team-api/hr-people-map` 供人事系统做人员映射。
5. **跨平台同代码（Windows 本机 + Linux 云端部署）**
   - 同一套源码同时支持 Windows 本地开发/部署与 Linux 生产上云（`deploy/linux/` 提供 systemd 单元、预检脚本、Nginx/Caddy 反代模板、Windows→Linux 加密数据迁移与回滚工具）。

---

## 项目目录结构

| 目录 / 文件 | 说明 |
| :--- | :--- |
| **`runtime/`** | 锁定版 DeepSeek Harness 运行时依赖（`@deepseek-ai/dsh`）。 |
| **`sales-inbox/`** | 私域销售工作台核心插件（含 `core/`、`platform/`、`store/`、`client-src/`、`collector/` Windows 采集助手）。 |
| **`boss-board/`** | 独立「老板看板」侧边栏与独立网页插件（含前端部门视图注册器与多部门 HTTP 聚合器）。 |
| **`plugins/`** | 自定义 Harness 插件目录。Windows 和 Linux 的 Harness 启动脚本会自动挂载其中的插件包。 [插件目录](plugins/README.md) |
| **`plugins/dsh-hr-workbench/`** | 人事工作台的可部署构建包，包含 Node 后端、浏览器模块和文档依赖。 [人事插件配置](plugins/dsh-hr-workbench/README.md) |
| **`deploy/linux/`** | Linux 生产上云部署包（`systemd`、`preflight.sh`、`launch-core.sh`、`launch-harness.sh`、Nginx/Caddy、迁移脚本）。 |
| **`scripts/`** | 本地启动（`dev.ps1`）、前端构建（`build-client.mjs` / `build-boss-board-client.mjs`）、采集器打包（`build-collector.mjs`）与数据迁移脚本。 |
| **`docs/`** | [同事快速上手指南](docs/colleague-quickstart.md) · [多部门老板看板接入契约](docs/department-plugin-contract.md) · [Linux 上云部署手册](docs/linux-cloud-deploy.md) · [采集助手使用说明](docs/采集助手使用说明.md)。 |
| **`tests/`** | 完整自动化回归测试（采集调度、安全熔断、飞书通知/机器人、老板看板、权限隔离、Linux 上云就绪）。 |

---

## 快速启动（本机开发 / 同事二次开发）

环境要求：**Node.js 24.x**（Windows PowerShell）。详细协作指南见 [docs/colleague-quickstart.md](docs/colleague-quickstart.md)。

```powershell
git clone https://github.com/lazyyz1/dsh-sales-workbench.git
cd dsh-sales-workbench
git checkout main
git pull origin main

# 1. 安装锁定版 DeepSeek Harness 运行时依赖
npm ci --prefix runtime

# 2. 一键启动本地工作台（自动挂载销售工作台、老板看板与 plugins/ 下的自定义插件）
powershell -NoProfile -File scripts/dev.ps1 -Port 3083
```

打开终端输出的地址即可进入 Harness 界面，左侧栏直接可见 **「销售」** 与 **「老板看板」**：
- `scripts/dev.ps1` 启动时默认对本机回环开启老板看板独立页开发免鉴权（`DSH_BOSS_BOARD_DEV_OPEN=1`，仅限真实回环连接且拒绝反代头，不影响云端生产权限）；如需本地测 401/403 拦截，加 `-StrictAuth` 启动即可。
- 改动 `sales-inbox/client-src/` 或 `boss-board/client-src/` 后，运行以下构建脚本并校验：
  ```powershell
  node scripts/build-client.mjs && node scripts/build-client.mjs --check
  node scripts/build-boss-board-client.mjs && node scripts/build-boss-board-client.mjs --check
  ```

---

## 采集助手发布与员工使用

员工在自己的 Windows 电脑上通过工作台「我的采集」下载安装包并完成配对，无需在员工电脑上跑完整 Harness。

### 打包发布新版采集助手

准备 Windows Node.js 24 的 `node.exe`（及 `LICENSE`）与经 SHA-256 核验的 `WeComArchive.exe`（0.0.18）：

```powershell
node scripts/build-collector.mjs --version 1.3.0 --node $WindowsNodeExe --node-license $NodeLicense --archive $WeComArchiveExe --out $ReleaseDir
```

将产出的 `collector-<版本>.zip` 和 `release.json` 放到服务端 `DSH_SALES_LAB_DATA/collector-release/` 后，已安装的员工电脑会自动静默检查更新、校验哈希并原子切换版本。

### 安全采集策略说明

- 默认配置为 **`collector.mode = "daily_once"`**、**`collector.dailyAt = "18:30"`**、**`notify.firstResponseAlerts = false`**，可在工作台「设置 → 连接 → 消息提醒」随时修改。
- 协议已升级至设备策略 v3：旧版高频采集助手连入低频模式服务端时会自动收到 `COLLECTOR_UPGRADE_REQUIRED` 并停止轮询，仅保留心跳与自动升级通道。

---

## 生产部署（Linux 上云与独立服务）

- **Linux 生产上云（推荐）**：支持「独立 Core（`127.0.0.1:3093`）+ Harness 代理（`127.0.0.1:3083`）+ Nginx/Caddy TLS 443 反代」，完整安装、Windows→Linux 加密迁移、换钥与回滚步骤见 [docs/linux-cloud-deploy.md](docs/linux-cloud-deploy.md)。
- **Linux 人事部署**使用独立人事库和 VPN 内的 HTTPS 入口。使用分支内的预构建包，按人事配置准备环境后重启 Harness。 [管理员部署步骤](docs/linux-cloud-deploy.md#人事工作台)
- **Windows 独立服务与沙箱演练**：
  ```powershell
  # 启动隔离沙箱副本演练（不向真实飞书/企微写入）
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-sandbox.ps1 -DataDir $DataDir -BlockModel

  # 独立 Core 服务启动
  node sales-inbox/server.mjs --data-dir 'D:/sales/data' --config 'D:/sales/service.json'
  ```
- **飞书开放平台常用权限**：`bitable:app`、`wiki:wiki:readonly`、`docx:document:readonly`、`im:message`（若启用机器人群聊另开 `im:message.group_at_msg:readonly` 与长连接事件 `im.message.receive_v1`）。
- **数据存储与安全**：服务端业务数据统一存入 `DSH_SALES_LAB_DATA/workbench.sqlite`（WAL + 外键）；凭据采用 Windows DPAPI / Linux `0600` 主密钥加密保存，仓库内不存放任何真实密钥、证书或客户数据。

---

## 常用验收命令

```powershell
node scripts/build-client.mjs --check
node scripts/build-boss-board-client.mjs --check
git diff --check
node --test tests/collector-daily-circuit-breaker.test.mjs tests/collector-r3.test.mjs tests/boss-board-plugin.test.mjs tests/hr-people-map.test.mjs tests/linux-cloud-readiness.test.mjs tests/linux-cloud-runtime.test.mjs tests/m3-platform.test.mjs
```
