# DeepSeek Harness 多部门 AI 工作台底座（销售工作台 · 老板看板 · Work Pulse · 插件基座）

> **2026-12-13 · [销售前端总交接，B 从这里开始](docs/frontend-handoff/README.md)**　含整条 A 分支、B 候选与 #46 对照、合流阻断、接口、界面截图及测试结果。尚未合并或部署。

> **⚠️ 重要阅读导航（先看这里再看其他文档）**
> - **当前线上真实状态、已上线功能、待充值/待测试项与已下线功能**：统一见 **[docs/CURRENT-STATUS.md](docs/CURRENT-STATUS.md)**。
> - **`main` 是线上正在运行的最新稳定版**；日常开发与合流在 `integration/sales-rebuild`，每次部署后同步到 `main`。
> - **全仓文档目录**见 **[docs/README.md](docs/README.md)**。早期过程稿已删除；**首响考核**和**销售本机企微采集**已彻底下线。

基于 **DeepSeek Harness** 搭建的公司多部门 AI 协同工作台底座，包含 **「私域销售工作台（`sales-inbox/`）」**、**「独立老板看板（`boss-board/`）」** 与 **「Work Pulse 员工工作脉搏与日报（`plugins/dsh-work-pulse/`）」**，并开放 `plugins/` 自动挂载与跨部门只读接入契约，支持人资（HR）、客户经理（AM）、拍剪（Production）等插件并排运行。

---

## 系统架构一览

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    DeepSeek Harness 统一工作台底座                       │
├──────────────────────┬─────────────────────┬────────────────────────────┤
│  M1 独立企微进线     │  销售工作台 & 手机端 │  独立老板看板 & 部门插件   │
│  intake-master/      │  sales-inbox/        │  boss-board/ · plugins/    │
│  · 企微客户联系轮询  │  · 聊天截图入档核对  │  · 转化漏斗 / 上传情况     │
│  · 飞书总表建行/更新 │  · 电话录音转写      │  · 聊单卡点 / S·A 储备     │
│  · Card 2.0 群播报   │  · AI 画像 / SABC    │  · Work Pulse 日报/脉冲    │
│  （独立 systemd）    │  · 红线白名单卡片    │  · HR / AM / 拍剪扩展      │
│                      │  · 飞书一户一档/日报 │                            │
└──────────────────────┴─────────────────────┴────────────────────────────┘
```

### 核心角色怎么用

| 角色 | 日常怎么用 |
| :--- | :--- |
| **销售** | 通过移动端工作台（`/sales/m/`）或飞书快捷入口查看企微新进线客户，上传沟通截图与电话录音，核对 AI 生成的客户画像与 S/A/B/C 评级，跟进提醒与提交日报。 |
| **主管 / 老板** | 打开老板看板（`/boss-board` 或移动端老板视图）查看今天/本周/本月成交、建联、截图上传进度、S/A 储备、转化漏斗与红线告警；通过飞书卡片白名单（1–5 人）直接点击处置红线告警，或 `@机器人` 查询团队进展。 |
| **插件与服务开发者** | 从 `integration/sales-rebuild` 拉取代码；在 `plugins/<插件名>/` 放入自定义插件或扩展 `boss-board/` 部门视图，不影响销售主链路与独立进线服务。 |

---

## 核心能力（当前现行架构）

1. **M1 独立企微进线服务（`sales-inbox/modules/intake-master/`，官方 API，0 封号风险）**
   - 独立进程运行在 `/opt/dsh-sales-intake`（`dsh-sales-intake.service`，`127.0.0.1:8091`），通过企业微信官方「客户联系」接口同步加微、详情编辑与流失状态。
   - 写入飞书「客户跟进总表」（自适应表头别名、不覆盖手工「负责销售」、非空表缺少「客户编号」时拒绝盲目建列），并推送 **Card 2.0 新客/老客重加卡片**（突出接待企微账号、过滤 `201/202` 内部继承刷屏、带总表记录链接与 `/sales/m/c/<客户编号>` 客户直达按钮）。
2. **聊天截图入档、电话录音转写与红线飞书闭环**
   - **截图入档与核对**：替代旧的本地企微聊天采集，销售在移动端/工作台上传聊天截图，进入草稿预览、人工编辑确认后入档。
   - **电话录音转写**：支持 MP3/WAV/M4A/OGG/AAC/AMR 上传转写并标注「销售 / 客户」角色，撤销录音自动过期清理。
   - **红线风控**：支持 `1–5` 人白名单飞书卡片投递、手机号/卡号自动脱敏与 Markdown 转义；任意白名单审核人处置后，其余接收人的卡片同步更新为「已处置」。
3. **AI 聊单分析、客户档案与飞书一户一档 / 日报**
   - 围绕客户生成画像、卡点、成交信号、S/A/B/C 分级与飞书富文本一户一档纪要，并按日汇总日报待确认后回传飞书（注：线上由 DeepSeek 模型驱动，停机维护或余额不足时可通过运维开关安全降级暂停）。
4. **独立「老板看板」（`boss-board/`）与 Work Pulse（`plugins/dsh-work-pulse/`）**
   - 老板看板支持多时间窗口与部门视图切换（销售、人事、客户经理、拍剪、总览），外部门通过 Ed25519 签名 + 请求体摘要的只读契约接入（见 [docs/department-plugin-contract.md](docs/department-plugin-contract.md)）。
   - Work Pulse 独立保留 Windows 桌面活动脉冲（`pulse-only` 打包模式，不再包含销售聊天采集）与服务端定时日报归档。
5. **飞书 AI 群助手 & 跨平台部署**
   - 内置零外部依赖飞书长连接机器人与交互卡片回调，可在群内自然语言查团队与客户数据（已移除首响与本地采集相关过时指令）。
   - 支持 Windows 本地开发沙箱与 Linux 云端多 systemd 服务隔离部署（见 [docs/linux-cloud-deploy.md](docs/linux-cloud-deploy.md)）。

---

## 项目目录结构

| 目录 / 文件 | 说明 |
| :--- | :--- |
| **`docs/CURRENT-STATUS.md`** | **当前线上真实现状、已上线项、待办与环境开关（先看这里）**。 |
| **`docs/`** | **[文档总目录](docs/README.md)** · [同事快速上手](docs/colleague-quickstart.md) · [多部门契约](docs/department-plugin-contract.md) · [Linux 上云手册](docs/linux-cloud-deploy.md)。 |
| **`sales-inbox/`** | 销售工作台核心插件（含 `modules/intake-master/` M1 进线、`modules/evidence-guard/` 截图与红线、`core/`、`platform/`、`store/`、`client-src/`）。 |
| **`mobile-client/`** | 移动端销售工作台与老板看板 H5 前端源码及构建产物（`/sales/m/`）。 |
| **`boss-board/`** | 独立老板看板前后端聚合与多部门视图插件。 |
| **`plugins/`** | 自定义 Harness 插件目录（含 `dsh-work-pulse/`、`dsh-hr-workbench/`）。 [插件目录](plugins/README.md) |
| **`deploy/linux/`** | Linux 生产上云脚本与 systemd 单元（含 `dsh-sales-intake.service`、`dsh-sales-core.service`、`dsh-work-pulse-*.service` 等）。 |
| **`scripts/`** | 本地启动（`dev.ps1`）、客户端与看板构建、Work Pulse 打包与运维脚本。 |
| **`runtime/`** | 锁定版 DeepSeek Harness 运行时依赖（`@deepseek-ai/dsh`）。 |
| **`tests/`** | 自动化回归测试套件。 |

---

## 快速启动（本地开发）

环境要求：**Node.js 24.x**（Windows PowerShell）。完整协作流程见 [docs/colleague-quickstart.md](docs/colleague-quickstart.md)。

```powershell
git clone https://github.com/lazyyz1/dsh-sales-workbench.git
cd dsh-sales-workbench
git checkout integration/sales-rebuild
git pull origin integration/sales-rebuild

# 1. 安装锁定版 DeepSeek Harness 运行时依赖
npm ci --prefix runtime

# 2. 一键启动本地工作台（自动挂载销售工作台、老板看板与 plugins/ 下的插件）
powershell -NoProfile -File scripts/dev.ps1 -Port 3083
```

修改前端代码后，需重新构建并校验：

```powershell
node scripts/build-client.mjs && node scripts/build-client.mjs --check
node scripts/build-boss-board-client.mjs && node scripts/build-boss-board-client.mjs --check
node scripts/build-mobile-client.mjs --check
```

---

## 常用验收命令

```powershell
node scripts/build-client.mjs --check
node scripts/build-boss-board-client.mjs --check
node scripts/build-mobile-client.mjs --check
git diff --check
node --test tests/mobile-client.test.mjs tests/redline-feishu-delivery.test.mjs tests/redline-host-wiring.test.mjs tests/sales-v2-step3-intake-master.test.mjs tests/wp-core.test.mjs
```
