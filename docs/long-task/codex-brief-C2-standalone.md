# 任务 C2：核心服务脱离 Harness 独立运行 + 拆分大文件

你在 Windows 上工作，仓库是 DeepSeek Harness 销售工作台插件。工作目录是独立 worktree，分支 `codex/workbench-phases-3-5`。这个分支上已经完成首响通知、统一客户身份、自动采集、统一 AI 分析、日报自动化、SQLite 存储和飞书应用身份（见 `docs/long-task/` 下各任务的进度记录，请先全部读完）。Node 24，测试命令 `node --test tests/*.test.mjs`。开工前先跑一遍测试，记下基线数字。

## 背景：现在的问题

整个团队服务（业务接口、团队 HTTPS 网关、企微同步守护进程、通知调度、AI 队列）都跑在老板电脑上 DeepSeek Harness 预览版（`0.2.1-rc.2`）的一个插件里：`index.js` 的 `apply(ctx)` 依赖 `ctx.webServer`、`ctx.inject(['connection'])`、`ctx.effect`、Harness 工具（`audio_transcribe`）以及 dsh-feishu 插件提供的扫码登录。Harness 一关、一升级、一崩，全员停。`index.js` 约 1200+ 行、`client.js` 约 2900+ 行，难以维护。

## 第一部分：独立服务

### 1.1 抽出与 Harness 无关的核心
- 新建 `sales-inbox/core/`（目录名可调整，报告里说明）：把 `apply(ctx)` 里所有业务组装（存储、各模块 create*、调度器、路由处理函数）移到一个 `createWorkbenchCore({ dataDir, config, clock, fetch, logger })` 里，返回 `{ routes, start(), stop(), health() }`。核心**不 import 任何 Harness 包**，不读 `ctx`。
- 路由处理函数统一成 Web 标准的 `(Request) => Response`（现在两种风格混用：`connection.fetch.register` 是 Request/Response，`ctx.webServer.register` 是 Node 的 `(request, response)`），在适配层做转换。
- 定时任务（通知、AI 队列、日报提醒、自动上传等）统一由核心的调度器管理，`stop()` 时全部清理；企微同步守护进程的拉起和守护也由核心负责（保留现在的 pid 文件防重）。

### 1.2 两种运行方式
- **独立模式**：新建 `sales-inbox/server.mjs`，`node sales-inbox/server.mjs --data-dir <目录> --config <文件>` 启动。用 `node:http` / `node:https` 提供：
  - 团队网关现有的全部路径（`sales-team-gateway.mjs` 的白名单、CSP、子网限制、证书逻辑原样复用）；
  - 员工版 bridge 需要的全部接口；
  - 企微同步器回调到工作台的本机接口（`/sales/api/lead` 等，仍只允许本机）；
  - `GET /healthz`：返回存储、调度器、企微同步器、飞书模式、模型配置各自的状态，不泄露任何凭据。
- **插件模式**：`index.js` 变成薄适配层。环境变量 `DSH_SALES_CORE_URL` 有值时，把 Harness 内的路由代理到独立服务（转发时保留身份校验所需的头，Harness 侧的老板身份按现有方式映射为 `manager`）；没有值时在进程内创建核心，行为与现在一致。两种模式下 Harness 侧栏和页面功能都要能用。
- Harness 专属能力的处理：
  - `audio_transcribe`（电话录音转写）：独立模式下没有这个工具时，接口返回明确的 503「当前运行方式不支持录音转写」，页面相应置灰；插件模式不变。
  - 飞书扫码登录：独立模式下新增基于飞书网页授权（OAuth 授权码 + 用自建应用凭据换 user 信息）的登录，生成与现在相同结构的会话（`sales-accounts.mjs` 的 session，`method: 'feishu'`，身份字段一致），以便账号绑定、负责人映射完全复用；插件模式仍用现在的 dsh-feishu 扫码。回调地址、state 防伪、过期时间都要有。

### 1.3 部署脚本
- `scripts/install-service.ps1`：用 Windows 计划任务（`Register-ScheduledTask`，开机启动、失败自动重启、以指定用户运行）注册独立服务；`scripts/uninstall-service.ps1` 对应卸载。不引入 NSSM 等第三方工具。
- 日志：独立服务写按天滚动的日志文件，保留 14 天，单文件超过 20MB 截断滚动。
- `README.md` 增加「独立部署」一节：首次部署、从插件模式切换到独立模式的步骤（先停插件内核心、再启服务、再设 `DSH_SALES_CORE_URL`）、回退步骤。

## 第二部分：拆分大文件

- `index.js`：拆到只剩插件适配层（目标 300 行以内），业务按链路分到 `core/` 下的模块，例如：客户与进线、聊天与采集、AI 分析、日报与上传、团队账号与登录、配置与接入检查、调度。
- `client.js`：先确认 Harness 客户端加载插件 `./client` 入口时是否支持相对路径的 ES 模块 import（查看 `runtime/` 锁定的 `@deepseek-ai/dsh` 包里客户端插件加载代码；如果本地没有安装依赖且无法联网安装，就以现有仓库内的证据判断，并在报告里写清依据）。
  - 支持：按页面拆成多个模块。
  - 不支持：在仓库里加一个零依赖的拼接脚本 `scripts/build-client.mjs`，源码拆到 `sales-inbox/client-src/` 多个文件，构建产出现在的单文件 `client.js`；测试里加一项「构建产物与提交的 client.js 一致」。
  - 团队页（`/sales/team-static/*`）是我们自己提供文件的，拆成多个文件时同步更新 `teamAssets` 白名单和网关白名单。
- 拆分只搬代码、不改行为。

## 硬性约束

- 不要碰真实数据和服务：不读写 `D:\Documents\ChatGPT\拆解\`，不请求 127.0.0.1:3083，不调用飞书、企微、DeepSeek 真实接口，不真的注册计划任务（脚本写好，测试只做语法/参数检查，如 PowerShell 的 `-WhatIf` 或解析检查）。
- 独立服务测试在随机高端口、临时数据目录启动，测试结束必须关闭。
- 不改业务口径。
- 不 `git push`，不改其他分支。按功能分几次提交（核心抽取 / 独立服务 / 插件适配与代理 / 飞书网页登录 / 部署脚本 / index 拆分 / client 拆分 / 文档），英文祈使句提交信息。把本说明复制到 `docs/long-task/` 一起提交。
- 不新增 npm 依赖。

## 防偷懒要求（逐条做到）

1. 不留 `TODO`、`FIXME`、占位函数、`not implemented`、空 catch。完成后 grep 并贴结果。
2. 已有测试全部继续通过。因为模块搬家而必须改 import 路径的测试，只允许改路径，不改断言，报告里列出。
3. 每个验收项都有自动化测试，至少覆盖：
   - 核心模块不 import 任何 Harness 包（写一个测试扫描 `core/` 的 import）。
   - 独立服务启动、`/healthz` 各项状态、`stop()` 后所有定时器清理、端口释放。
   - 团队网关在独立模式下：白名单路径可访问、非白名单 404、子网外拒绝、CSP 头存在（用现有网关测试的方式）。
   - 插件模式：无 `DSH_SALES_CORE_URL` 时进程内运行；有时代理到独立服务且身份正确映射；独立服务不可达时返回明确错误。
   - 飞书网页登录：state 校验、过期、成功后会话结构与扫码登录一致、未绑定账号的处理与现在一致。
   - 录音转写在独立模式返回 503。
   - 日志滚动按天和按大小。
   - `client.js` 若走构建：构建产物与提交文件一致。
   - `index.js` 行数不超过 300（可以写成测试）。
4. 最后完整运行 `node --test tests/*.test.mjs`，统计行原样贴出；沙箱跑不了就如实说明。
5. 在 `docs/long-task/` 新增本任务进度与验收记录，并写一份 `docs/long-task/workbench-phases-3-5-summary.md`：总结任务 A、B、C1、C2 合起来的最终架构、数据流、配置清单、上线步骤和回退步骤。

## 报告格式（中文）

1. 提交列表 `hash 标题`。
2. 改动文件清单，每个一句话；`index.js`、`client.js` 拆分前后行数。
3. 验收对照表：每条 → 测试文件与测试名 → 结果。
4. Harness 客户端是否支持相对 import 的结论和依据。
5. 修改过的已有测试清单（只应是 import 路径）。
6. 完整测试统计行、TODO/FIXME grep 结果。
7. 没做完或有意不做的部分及原因、上线前需要人工确认的事项（证书、计划任务账号、飞书网页授权回调地址等）。
