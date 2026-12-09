# 第 2 批截图链路后端交付报告

分支 `integration/sales-rebuild`，起点 `bf79a16`，Node v24.20.0。以下改动位于工作区，未提交。任务消息未给出 `-o` 的路径，本报告放在仓库根目录。

## ① 草稿、编辑确认和丢弃

改动文件：`sales-inbox/modules/evidence-guard/screenshots.mjs`、`evidence.mjs`（同目录）、`sales-inbox/modules/merge/evidence-routes.mjs`、`sales-inbox/modules/shared/contracts.mjs`、`sales-inbox/sales-team-gateway.mjs`、`deploy/linux/caddy/Caddyfile`。

- 上传成功一律返回 HTTP 200 和完整预览。姓名匹配时也先暂存 24 小时；草稿阶段不会写入聊天证据、红线队列或档案任务。
- 确认时不传 `messages` 可保存原草稿和旧版待确认草稿，包括 `unknown`。传入数组会整体替换草稿，按数组顺序保存回执。服务端检查 1–200 条、去首尾空白后的 1–2000 个 Unicode 码点、方向和带时区的 ISO 时间；确认时刻后恰好 5 分钟仍有效。
- 编号由批次 ID 和零起点、八位补零序号生成。媒体引用按原草稿同序号保留，新增序号没有原图引用。已有证据沿用重叠去重和回执引用逻辑。确认接口的核心、网关和 Caddy 请求体上限统一为 5 MiB，以容纳批量长文本。其他客户 JSON 接口沿用已有上限。
- 丢弃接口按当前写权限、上传人、绑定、租户、企业和客户复核。在事务内标记正在丢弃，阻止并发确认，随后删除该批原图与草稿。文件删除遇到错误，可在草稿有效期内重试。对已确认批次返回 409 `ALREADY_RESOLVED`。
- 原图到期仍走原有 30 天清理。确认的证据文字长期保存。

新增测试（`tests/sales-v2-step5-evidence-screenshots.test.mjs`、`tests/merge-glue.test.mjs`）：

- 整批编辑逐条校验并按传入顺序保存，保留对应原图和服务端编号
- 丢弃仅允许原销售及绑定，删除草稿和全部原图
- 确认路由接收超过旧上限的预览修改，与本地同指纹消息只合并一次

同步更新了旧用例的自动入库和过期断言，以及 `tests/sales-v2-contracts.test.mjs`、`tests/sales-v2-step4-gateway-jssdk.test.mjs` 中的路由、限额约定。原有权限、事务回滚、并发确认、去重、撤销和媒体保留检查继续执行。

## ② 截图时间

改动文件：`sales-inbox/modules/merge/screenshot-vlm.mjs`、`sales-inbox/modules/evidence-guard/screenshots.mjs`、新增的 `sales-inbox/modules/evidence-guard/screenshot-time.mjs`。

提示词要求抄录每条消息上方最近的时间，保留忽略图片指令与禁止补写的要求。导出的纯函数 `parseScreenshotTime` 与 `screenshotMessageTimes` 使用业务时钟按上海时区解析，兼容旧 `occurredAt` 和 `approxTime`。相对星期排除今天，单独时分和无年份月日在越过上传时刻时分别回退一天和一年。

无可用时间的消息标为 `timeEstimated: true`。中间缺失沿用上一条。开头缺失而后文有时间时，使用首个可读时间作为锚点，避免把后面的历史消息全推到上传时刻。整批都没有可读时间则采用上传时刻。遇到倒序取上一条时间，`timeText` 保留识别原文。

新增测试（`tests/screenshot-preview.test.mjs`）：

- 上海截图时标按上传时刻处理跨日、跨周、跨年及十二小时制
- 截图时间缺失继承、逆序钳制、整批无时标与旧 approxTime

## ③ 旧工作区与一户一档

改动文件：`sales-inbox/chat-workspace.mjs`、`sales-inbox/local-wecom-chats.mjs`、`sales-inbox/core/index.mjs`、`sales-inbox/modules/merge/evidence-services.mjs`、`sales-inbox/modules/evidence-guard/evidence.mjs`、`screenshots.mjs`（同目录）。

按租户、企业和客户读取有效截图，只让 `incoming`、`outgoing` 进入工作区。投影使用 `shot-` 前缀、来源“截图”和纯文本类型，按原有时间、方向和文本指纹与历史聊天合并。缓存版本含该客户可见截图行数与最大行号。完整列表和精简聊天统计均可读到新证据。

确认事务调用已有档案队列，聊天、回执、待扫描消息和档案任务一起提交或回滚。集成用例在同一次读投影内先读空列表、再确认并立即读到聊天，核查档案队列、撤销后的读取，以及一户一档整理任务实际读到的时间线文字、来源和方向。沿用 `customer-followup.mjs` 的 `projectTimeline`，没有新增飞书文档或图片写入。验证范围为本地任务输入，未向真实飞书发布。

新增测试（`tests/merge-glue.test.mjs`）：

- 确认截图刷新旧工作区、档案队列、飞书文字时间线及两端客户卡
- 确认路由接收超过旧上限的预览修改，与本地同指纹消息只合并一次

## ④ 建议上传

改动文件：`sales-inbox/modules/crm-v2/view.mjs`、`sales-inbox/modules/mobile-api/customers-routes.mjs`、`sales-inbox/core/leads.mjs`、`sales-inbox/core/index.mjs`、`sales-inbox/modules/merge/evidence-services.mjs`、`sales-inbox/modules/evidence-guard/evidence.mjs`。

PC 的 team-api 客户列表、详情和移动客户卡都返回 `screenshotUpload`。最近上传取同租户、企业、客户下 `confirmed_screenshot_batches.revoked_at IS NULL` 的最大 `committed_at`，以 ISO 字符串输出，缺失为 null。草稿不参与计算。升级前没有撤销列的旧表也支持只读查询。

| 判定项 | 字段与取值 |
| --- | --- |
| 已分配 | `lead.owner.id` 非空，排除 `unclaimed-` 占位负责人。提示描述客户对其负责销售的状态。 |
| 未结案 | 遵循仓库 `terminalTypes`，`lead.crmV2.terminalType` 或 `stage` 为 `won / lost / sleeping` 时均不提示。 |
| 阶段 | `lead.crmV2.stage` 为 `contacting`（沟通中）、`proposal`（出方案）、`appointed`（已约）。 |
| 评级 | `lead.crmV2.sabcGrade` 有 `S / A / B / C / pending`。复用客户卡的 `sabcGradeView`，按已有 `gradeSource`、`gradeLastCustomerAt` 规则计算，生效评级为 S 或 A 即满足。 |
| 七天窗口 | 阶段或评级满足，且从未确认过截图或距上次有效确认已满 7 × 24 小时。 |

纯函数 `screenshotUploadStatus(lead, committedAt, now)` 可由老板看板复用。该提示不参与上传权限及条数判断。

新增测试：`tests/screenshot-preview.test.mjs` 的“上传建议按负责人、活动阶段或 S/A、终态与七天边界判断”，以及第 ③ 项的两端客户卡集成用例；另在 `tests/sales-v2-step5-evidence-screenshots.test.mjs` 增加“旧回执库在升级前只读提供最近确认时间”。

## ⑤ 红线扫描、投递、处置

改动文件：`sales-inbox/modules/merge/evidence-services.mjs`、`sales-inbox/modules/evidence-guard/redline.mjs`、`sales-inbox/core/index.mjs`。

`config.redlineOnAlert` 接既有投递服务，失败后按已有退避规则由核心投递循环重试。`config.redlineOnResolve` 在处置成功提交后接收更新后的告警。两项都可不配置。常规调度器每五分钟补扫待处理项，保留确认后即时扫描与启动恢复。

新增测试（`tests/merge-glue.test.mjs`）：“五分钟扫描与投递重试从主库恢复，处置回调只在成功提交后执行”。该测试触发五分钟计时器，模拟首次投递失败、重试取得消息回执以及重复处置被拒。`tests/sales-v2-step6-guard-redline-boss.test.mjs` 的重启和事务回滚用例同步走显式确认。`tests/standalone-workbench.test.mjs` 的健康检查同步验证五分钟定时器注册与停止。

## ⑥ 识别失败

改动文件：`sales-inbox/modules/merge/screenshot-vlm.mjs`、`sales-inbox/modules/evidence-guard/screenshots.mjs`。模型端点、密钥、模型名及 DeepSeek 回退逻辑沿用现有配置。

| 场景 | HTTP | code |
| --- | --- | --- |
| AI 已启用，未配置可用模型密钥 | 503 | `VLM_UNCONFIGURED` |
| 模型服务请求失败 | 502 | `VLM_UPSTREAM_ERROR` |
| 服务端识别截止时间到达 | 504 | `VLM_TIMEOUT` |
| 模型回答非 JSON、消息数组缺失或没有可用消息 | 422 | `EMPTY_EXTRACTION` |

新增测试（`tests/merge-glue.test.mjs`）：“识图未配置、上游错误、超时、非 JSON、空消息均清除原图且无草稿证据”。逐项检查 HTTP、错误码、媒体目录、草稿表、回执表和证据表，使用模拟上游并触发实际超时信号分支。

## 接口交接

三个截图端点的成功状态和字段与任务说明一致。上传的 `expiresAt`、消息的 `occurredAt`、卡片的 `lastUploadedAt` 均使用 UTC ISO 字符串；无错配时省略 `code`。消息的 `index`、`imageIndex` 从 0 开始，多图且无法定位时 `imageIndex` 为 null。原图路径不进入预览响应。方向未选或是 `unknown` 的编辑消息返回 422 `DIRECTION_REQUIRED`，其余消息校验失败返回 422。

## 全量验证

Windows 同一工作区、同一 Node v24.20.0、同一隔离设置，用 TAP 的失败用例全名逐项比对。默认隔离另行验证会报 `spawn EPERM`，因此改动前后均以以下命令为准。

```powershell
$env:NODE_OPTIONS = '--test-isolation=none'
node --test --test-reporter=tap tests/*.test.mjs
```

| 全量运行 | 总数 | 通过 | 失败 | 跳过 | 取消 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 后端改动前 | 1306 | 1242 | 61 | 3 | 0 |
| 最终工作区 | 1317 | 1256 | 58 | 3 | 0 |

**新增失败 0 项。** 最终 58 个失败全在本次改动前出现过。按桌面提供的 `6622e4f` 清单核对，两次运行均有 24 个清单内失败。其余失败从 37 个变为 34 个。没有将运行环境导致的失败算作通过。后端新增 10 个用例；工作区还包含其他人并行修改的前端和测试。以下 3 个原失败用例在最终运行通过，均涉及前端产物或页面，未计为本批后端修复：

- 构建可重复，CRLF 不改变哈希，更新 JS 与 CSS 各自淘汰旧资源
- 详情页挂了聊天记录面板，展开时才请求
- F9 构建产物包含红线页入口且语法合法

截图链路、CRM 卡片与契约定向运行 **104/104 通过**。独立重跑“standalone health reports each subsystem, tracks all timers and releases the listener on stop”亦通过。使用临时 SQLite 和模拟上游，未调用生产 DeepSeek 或发送飞书消息。原始 TAP 日志位于 `%TEMP%\sales-bf79-before-tap.txt`、`%TEMP%\sales-bf79-release-tap.txt`、`%TEMP%\sales-bf79-target-final-tap.txt`。

<details>
<summary>最终失败名录（两组均已按完整用例名核对改动前日志）</summary>

桌面已知失败清单内 24 个：

- shares the manual lock in both directions and reports automatic collection to the disabled manual button
- concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence
- multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS
- media replies and newer phone records prevent a false silence classification
- an administrator can publish only the current customer version to the pinned test table and reuse the original document
- Linux graphics produce structured specs and an explicit fallback without launching a renderer
- team passes real actors and blocks cross-owner reads and management for sales
- M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions
- feishu marks future retry rows while muted, preserves timeout facts and resumes with zero backlog
- wecom marks future retry rows while muted, preserves timeout facts and resumes with zero backlog
- Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh
- manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor
- assigned and daily cards still send and a sent timeout card still patches green during mute
- first collection suppresses historical first-response and follow-up cards, then admits a new round
- people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs
- G02 人工 B 与 AI S 各有来源
- G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期
- G23 拒绝电话保留评级和文字渠道
- G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库
- G25 after a stop, only a specific new incoming question permits drafting a contextual answer
- R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces
- managed sync child uses the same sandbox log and local schedulers stay available
- standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart
- identity login exists only on a local sandbox instance and issues a working session

同环境对照另有 34 个：

- early archive exit retries only once and reports the final exit code and only three event names
- the retry can recover when its own process becomes healthy
- a live archive that misses the readiness deadline reports a timeout without relaunching
- a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed
- Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI
- Windows verifies and expands the next release without selecting it before the startup check
- H11: standalone TCP route separates the bridge credential from the web proxy
- F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness
- PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere
- 人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除
- DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures
- HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation
- collector independently verifies signed releases and rejects stale or tampered update metadata
- Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone
- Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback
- Windows startup retries collector crashes with increasing backoff and honors exit
- Windows uninstaller exits its own installation tree and removes only its recorded shortcuts
- scheduler holds its writer lease across separate processes and waits for in-flight work
- WAL backup restores encrypted config with exported key, re-seal and environment recovery
- --check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令
- verified binding uses the migrated alias when the historical record had no WeCom userid
- profile preparation is asynchronous and its stamp skips only a current, valid profile
- persisted master key encrypts configuration and can be reopened under the service account
- start-sandbox copies source including nested and hidden files without modifying originals
- validates audio magic, decodes supported formats and bounds chunked uploads before publication
- in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer
- expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry
- versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call
- scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated
- 加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版
- Windows deployment scripts parse and accept their parameters with WhatIf
- the daemon reuses its PID, restarts once and stops its owned worker
- dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency
- a failed rename restores every original byte and a killed migration can safely resume from its journal

</details>
