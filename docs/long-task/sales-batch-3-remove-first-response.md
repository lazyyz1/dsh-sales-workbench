# 销售工作台第 3 批 · 下线首响、复响和超时静默

2026-12-09，在 `D:/销售工作台` 的 `integration/sales-rebuild` 分支实施，基准提交 `a44b969`，Node v24.20.0。改动在工作区，未提交、部署或连接线上数据。测试中的数据库、通知收件人和飞书表均为夹具。

## 调度拆分和启动冒烟

先从混跑回调拆出两个任务，运行 standalone 启动测试通过后才拆除响应考核。最终一次启动真实 HTTP 服务，请求 `/healthz`，核对调度器完整任务名和间隔，再通过测试时钟单独触发各任务。

| 任务 | 实际频率 | 验证 |
| --- | --- | --- |
| `behavior-quality` | 每 15 秒调用一次，沿用沙箱及抽查业务开关 | 与 `notifications` 拥有不同定时器。临时库预置一条已复核误报和对应暂停阈值，只触发该任务就写入行为抽查暂停记录；同一时刻录音仍未清理。 |
| `recording-cleanup` | 启动后第一个 60 秒周期检查，随后每 6 小时清理一次，撤销保留期 30 天 | 临时库植入已过保留期的撤销录音，只触发行为抽查时录音未清理，只触发清理任务即写入 `mediaPurgedAt`。 |
| `notifications`、`daily-upload` | 分别为 15 秒和 60 秒 | 分别运行通知和日报，独立任务的执行无需等待这两个回调。停机释放计时器和监听端口。 |

此前超时扫描、静默到期和卡片更新都在通知任务内，没有单独命名的首响 timer。启动断言包含完整清单，仍覆盖首次整理、聊天评级、离职、进线、红线和截图清理。

## 代码与数据

- 删除 `sales-inbox/first-response.mjs`、`sales-inbox/followup-response.mjs`。移除 `createFirstResponse`、`createFollowupResponse`、工作分钟和阈值计算、首轮及后续轮次快照、统计、确认与旧会话匹配。两个迁移/演练脚本使用的人工外发消息判定移到 `collector/archive-messages.mjs`。
- 移除团队 API 和网关的 `POST /sales/team-api/first-response`、`POST /sales/team-api/followup-response` 及旧深链参数。客户卡投影排除历史响应字段和确认事件。桌面和手机时间线不再渲染这些事件。待首联、普通跟进、外联限制及回复客户问题仍有各自的业务语义。
- 本地和归档聊天只移除 `firstResponseEvidence`、`followupResponseEvidence` 和专用于等待回复时加速轮询的选择逻辑。配对、核验、采集、认领、首次整理、消息读取和截图入口继续使用原链路。
- 通知删除 `planFirstResponse`、`planFollowupResponse`、分级群播、重试前的超时/静默检查、卡片状态补丁和超时事实写入。下线类型为 `first-response`、`first-response-5/15/30`、`followup-response-30/60`。出队和最近记录查询限定为现行类型，旧的 pending、failed、sent 行即使到期也不改状态、不重试、不更新卡片。分配卡保留进入客户卡的链接。
- 继续发送分配、转交、跟进到期和逾期摘要、日报、采集异常、可信 IP 与采集熔断通知。行为抽查仍走独立发卡链路。`notify.workHours` 同时用于分配卡，继续保留；设置页面改为“新客分配通知开始/结束时间”。默认北京时间 09:00–21:00，支持跨午夜。实测 09:00 进入的客户在配置的 09:15 开始时只发一次。采集继续使用独立的 `collectionWorkHours`。
- 取消 `firstResponseAlerts`、`followupResponseAlerts`、`firstResponseMinutes`、`escalationMinutes`、`followupStages`、`remindUnmatchedFirstResponse`、静默恢复操作和全局静默二次确认设置。新设置视图和表单不再提供对应项。播报开关、生效时间、日报群、业务线群及采集时间继续工作。旧配置文档保留。
- 日报删除回复段落及上传字段“已回复新客户”“平均几分钟回复”“超时没回”。完整基础写入字段由 19 个变为 16 个。历史群播重试时过滤旧指标段。旧回执的对外视图只包含当前列。飞书客户跟进总表的建行、更新和仅刷新基本信息三条路径均停止写“第一次回复”，保留远端列及原值。历史字段名仍可参与旧映射冲突校验。
- 前端删除首响标签页、状态筛选、列表标记、`FirstResponsePanel`、`FirstResponseReport`、详情确认和匹配动作、团队超时提醒、回复时长指标及专用样式。删除 `retiredFirstResponse`，保留 `retiredCollection`。重建 `sales-inbox/client.js` 和 `mobile-client/dist`。
- 没有数据迁移、删表、删除历史 JSON 或清空字段。测试从旧客户字段、旧确认事件、`first-response-links` 文档、可重试历史通知及飞书历史列构造输入，同时核对输出与存量。既有 schema 的超时事实、静默与回调表保留。共用预览和演练脚本已移除对旧路由、面板及字段的依赖。

## 协作文件依赖交接

所列受保护路径均未改变。没有受保护文件直接从被删除的两个模块导入 ES 导出。下表列出实际的导入、依赖注入和数据读取，便于相应负责人进一步删除旧文案与接口。

| 受保护文件 | 依赖与本批适配 |
| --- | --- |
| `sales-inbox/core/feishu-bot.mjs` | 接收并转交 `firstResponse`、`followupResponse`、`mutes` 和 `notices`；保留机器人、离职目录事件及普通问答。注入的两个确认入口共用 410 停用实现。 |
| `sales-inbox/core/feishu-bot-actions.mjs` | 直接导入 `groupTimeoutType`（现恒为 false）、`muteLayers`、`muteScopes`。通过注入调用两个 `.confirm()`、`notices.uniqueCardReceipt()`、`notices.timeouts()`、`mutes.list/get/effective/mute/resume` 以及机器人事件确认接口。超时查询返回空列表，静默状态为空，确认和变更入口只给停用提示。底层禁止产生新超时确认或静默规则。 |
| `sales-inbox/feishu-bot-intent.mjs` | 无上述模块导入。规则与模型提示仍能识别旧意图，执行端已停用。 |
| `sales-inbox/feishu-card-callback.mjs` | 通过注入调用 `receiptFor`、`confirm`、`confirmFollowup`、可选 `cardFor` 及去重回调 `processEvent`。验签及身份校验保留，有效旧动作返回 410 和“响应考核已下线”；已存的旧成功回执不再回放。 |
| `sales-inbox/platform/boss-board.mjs` | 读取 `daily.aggregate().reports[].firstResponseSamples`、旧 `firstResponse?.overdue` 和 `firstResponseAlerts`，声明旧平均值和中位数指标。为旧读取提供空样本，销售 provider 对外过滤两个旧指标，已移除“客户来信几天没人回复”的雷达计算。其他 `platform/boss-board*.mjs` 无相关导入。 |
| `boss-board/` | 无上述模块导入。`board.mjs` 和 `drilldowns.mjs` 有旧钻取目标，`client-src/sales-view.js` 及产物 `client.js` 有旧指标和 SLA 文案，`registry.mjs` 与 `web-entry.js` 有说明文字。静态文案清理由该目录负责人接续。 |
| `sales-inbox/modules/intake-master/` | 无上述模块导入。`publisher.mjs` 两处是新客进线通知的固定提示。进线发布器由同事维护。 |
| `mobile-client/src/pages/boss.js` | 无上述模块导入；公用旧指标列表位于 `mobile-client/src/boss-logic.js`，已从该列表移除回复时间。 |

## 剩余 grep 命中

按指定大小写不敏感表达式遍历 `sales-inbox`、`mobile-client/src`，排除上述协作文件和 `sales-inbox/client.js`。下表逐条列出实际代码行。


| 位置 | 命中行 | 保留原因 |
| --- | --- | --- |
| `sales-inbox/core/index.mjs:662` | `feishuBot = createFeishuBot({ gradeOf, storage, mutes, accounts, load, getLead, firstResponse: retiredConfirmation, followupResponse: retiredConfirmation, notices,` | 受保护机器人所用的两个注入参数，均绑定到只报停用的同一个函数。 |
| `sales-inbox/customer-lifecycle.mjs:4` | `const retiredEvents = new Set(['first-response-confirmed', 'first-response-matched', 'followup-response-confirmed']);` | 读取历史事件时按类型隐藏，避免通用时间线把原字符串显示给用户。 |
| `sales-inbox/sales-daily.mjs:64` | `const { firstResponse, followupResponse, ...customer } = withBackfillIds(lead);` | 从旧文档的视图中剔除两个顶层字段，原文档不变。 |
| `sales-inbox/sales-daily.mjs:474` | `firstResponseSamples: [] }));` | 受保护老板看板依赖此数组；固定空样本。 |
| `sales-inbox/store/feishu-bot-events.mjs:13` | `export const visibleBotReply = text => text.replace(/(新增客户 \d+ 位)，首响超时 \d+ 次。/g, '$1。');` | 兼容受保护机器人产生的固定旧句式，同时覆盖入队前与历史回复投递前；只显示新增客户数。 |
| `sales-inbox/store/feishu-card-events.mjs:25` | `if (['已记录首响', '已记录跟进回复'].includes(response?.toast?.content)) retiredResponseAction();` | 识别并拦截历史去重回执中的旧成功提示，防止重放。 |

此外，下划线标识 `first_response_timeouts` 只剩兼容建表/索引，`sales.first_response.*` 用于剔除同事提供的旧指标。手机客户页和自有前端源码的指定表达式命中数均为 0。

## 回归与逐名比较

标准测试隔离模式在本机启动测试子进程报 `spawn EPERM`。以下全量运行均设置 `NODE_OPTIONS=--test-isolation=none`，执行 `node --test --test-reporter=tap tests/*.test.mjs`。TAP 只改变输出格式。按完整测试名比对，动态生成及嵌套用例也纳入比较。

| 运行 | 用例 | 通过 | 失败 | 跳过 | 取消 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原工作区改动前 | 1317 | 1255 | 59 | 3 | 0 |
| 完整归档的 a44b969 临时副本 | 1317 | 1255 | 58 | 4 | 0 |
| 最终工作区 | 1281 | 1226 | 52 | 3 | 0 |

桌面文件列有 32 个历史失败名，原工作区本次复现 24 个，与用户给出的 24 个一致。另有 35 个清单外失败在改动前已经复现。临时副本的失败集合比原工作区少一个 `standalone command line starts from the requested JSON and logs the allocated loopback port`，该用例在干净快照中实际通过；快照额外跳过的是需安装 runtime 依赖的个人 profile 用例。其余失败名完全一致。

最终仍失败 52 个，其中桌面清单内 18 个、清单外 34 个。相对于同一工作区的改动前实测基线，新增失败 0 个。原始全量命令退出码为 1。下表和清单分别呈现绝对结果与变更差异。

### 桌面清单的 32 个用例

| 用例名 | 改前 | 改后 |
| --- | --- | --- |
| `an administrator can publish only the current customer version to the pinned test table and reuse the original document` | 失败 | 失败 |
| `assigned and daily cards still send and a sent timeout card still patches green during mute` | 失败 | 已删除 |
| `chat and settings can wait for the same identified device receipt` | 通过 | 通过 |
| `collector requests turn an empty endpoint error into readable feedback` | 通过 | 通过 |
| `concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence` | 失败 | 失败 |
| `conversation tabs expose review to supervisors and link only attributable portrait evidence` | 通过 | 通过 |
| `Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh` | 失败 | 已删除 |
| `feishu marks future retry rows while muted, preserves timeout facts and resumes with zero backlog` | 失败 | 已删除 |
| `first collection suppresses historical first-response and follow-up cards, then admits a new round` | 失败 | 已删除 |
| `G02 人工 B 与 AI S 各有来源` | 失败 | 失败 |
| `G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期` | 失败 | 失败 |
| `G23 拒绝电话保留评级和文字渠道` | 失败 | 失败 |
| `G25 after a stop, only a specific new incoming question permits drafting a contextual answer` | 失败 | 失败 |
| `G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库` | 失败 | 失败 |
| `identity login exists only on a local sandbox instance and issues a working session` | 失败 | 失败 |
| `Linux graphics produce structured specs and an explicit fallback without launching a renderer` | 失败 | 失败 |
| `M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions` | 失败 | 失败 |
| `managed sync child uses the same sandbox log and local schedulers stay available` | 失败 | 失败 |
| `manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor` | 失败 | 已删除 |
| `media replies and newer phone records prevent a false silence classification` | 失败 | 失败 |
| `multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS` | 失败 | 失败 |
| `onboarding and the customer banner queue the selected retry without blocking entry` | 通过 | 通过 |
| `people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs` | 失败 | 失败 |
| `R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces` | 失败 | 失败 |
| `sales settings group connections and notifications under company, team accounts under team and personal accounts under mine` | 通过 | 通过 |
| `shares the manual lock in both directions and reports automatic collection to the disabled manual button` | 失败 | 失败 |
| `standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart` | 失败 | 失败 |
| `team issues cover permission, late first response, claims, stale collection and missing report with working destinations` | 通过 | 通过 |
| `team passes real actors and blocks cross-owner reads and management for sales` | 失败 | 失败 |
| `temporary sales view scopes an admin session to their own customers and preserves the admin account` | 通过 | 通过 |
| `the sandbox banner only appears on a sandbox instance` | 缺失 | 已删除 |
| `wecom marks future retry rows while muted, preserves timeout facts and resumes with zero backlog` | 失败 | 已删除 |

### 清单外且改动前已失败的用例

这些用例的失败都能在改动前的工作区重现。禁用测试隔离仍会遇到用例内部启动 PowerShell、Node、Git、FFmpeg 等程序受限；部分报告外围断言或配置错误。下表仅认定同名基线结果，不据此认定所有根因均为 EPERM。

| 用例名 | 改前 | 改后 |
| --- | --- | --- |
| `--check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令` | 失败 | 失败 |
| `a failed rename restores every original byte and a killed migration can safely resume from its journal` | 失败 | 失败 |
| `a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed` | 失败 | 失败 |
| `a live archive that misses the readiness deadline reports a timeout without relaunching` | 失败 | 失败 |
| `collector independently verifies signed releases and rejects stale or tampered update metadata` | 失败 | 失败 |
| `DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures` | 失败 | 失败 |
| `dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency` | 失败 | 失败 |
| `early archive exit retries only once and reports the final exit code and only three event names` | 失败 | 失败 |
| `expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry` | 失败 | 失败 |
| `F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness` | 失败 | 失败 |
| `H11: standalone TCP route separates the bridge credential from the web proxy` | 失败 | 失败 |
| `HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation` | 失败 | 失败 |
| `in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer` | 失败 | 失败 |
| `persisted master key encrypts configuration and can be reopened under the service account` | 失败 | 失败 |
| `PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere` | 失败 | 失败 |
| `profile preparation is asynchronous and its stamp skips only a current, valid profile` | 失败 | 失败 |
| `scheduler holds its writer lease across separate processes and waits for in-flight work` | 失败 | 失败 |
| `scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated` | 失败 | 失败 |
| `standalone command line starts from the requested JSON and logs the allocated loopback port` | 失败 | 通过 |
| `start-sandbox copies source including nested and hidden files without modifying originals` | 失败 | 失败 |
| `the daemon reuses its PID, restarts once and stops its owned worker` | 失败 | 失败 |
| `the retry can recover when its own process becomes healthy` | 失败 | 失败 |
| `validates audio magic, decodes supported formats and bounds chunked uploads before publication` | 失败 | 失败 |
| `verified binding uses the migrated alias when the historical record had no WeCom userid` | 失败 | 失败 |
| `versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call` | 失败 | 失败 |
| `WAL backup restores encrypted config with exported key, re-seal and environment recovery` | 失败 | 失败 |
| `Windows deployment scripts parse and accept their parameters with WhatIf` | 失败 | 失败 |
| `Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone` | 失败 | 失败 |
| `Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI` | 失败 | 失败 |
| `Windows startup retries collector crashes with increasing backoff and honors exit` | 失败 | 失败 |
| `Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback` | 失败 | 失败 |
| `Windows uninstaller exits its own installation tree and removes only its recorded shortcuts` | 失败 | 失败 |
| `Windows verifies and expands the next release without selecting it before the startup check` | 失败 | 失败 |
| `人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除` | 失败 | 失败 |
| `加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版` | 失败 | 失败 |

### 全套名称差异

完整名称交集 1276 个。按同名状态统计：失败 → 失败 52 个，失败 → 通过 1 个，跳过 → 跳过 3 个，通过 → 通过 1220 个。
旧名称中，36 个用例删除，5 个调整断言并更名。新名称中，其余新增 0 个。

**删除用例**

`tests/feishu-bot.test.mjs`

- `medium confidence proposes confirmation and low confidence asks, with a stable single-task model request`
- `Option A applies verified boss pause/resume immediately and records redacted receipts`
- `optional confirmation binds the token to app, initiator, chat and sent preview, with expiry, CAS and replay protection`
- `quoted card confirms its current owner and round, and blocks transfers, stale rounds and text IDs`

`tests/feishu-notify.test.mjs`

- `Feishu confirmation cards switch between WS callbacks and workbench links with live bot status`
- `verified group event persists across reopen, rolls back failed confirms, and rejects conflicts and other members`

`tests/first-response.test.mjs`

- `18 raw system types and an unknown outgoing placeholder never establish a human response`
- `first response separates unmatched, stale, matched waiting, valid human replies and the historical cutoff`
- `intake and takeover SLA stay on their start dates while timeouts count on the trigger date`
- `pre-send local evidence only loads the requested owners and keeps their linked and unmatched chats`
- `workbench reply link records one authenticated owner confirmation and daily stats use that evidence`
- `working-time clock defers after-hours intake and carries minutes into the next work window`

`tests/followup-response.test.mjs`

- `continuous customer messages use the first arrival and carry only working minutes overnight`
- `follow-up excludes waiting first response, closed cases and messages from a prior owner period`
- `follow-up timing shares working hours and validates two strictly increasing integer stages`
- `manual resolution is owner scoped, idempotent, and leaves later incoming messages in a new round`

`tests/notification-mutes.test.mjs`

- `assigned and daily cards still send and a sent timeout card still patches green during mute`
- `Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh`
- `feishu marks future retry rows while muted, preserves timeout facts and resumes with zero backlog`
- `first collection suppresses historical first-response and follow-up cards, then admits a new round`
- `fresh and upgraded databases persist expiry boundaries, early CAS resume and historical fences across restart`
- `global, owner and customer rules overlap across tenant/team layers and follow owner fences`
- `manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor`
- `wecom marks future retry rows while muted, preserves timeout facts and resumes with zero backlog`

`tests/r2-notifications.test.mjs`

- `confirmed legacy conversation preserves both customer cards and supplies the real outgoing time exactly once`
- `enabled Feishu card callback records the reply against the actual sent card while old pending timeouts are blocked`
- `Feishu timeout tiers use one selected group, mention sales and active admins, and patch every original card`
- `first response skips crossed tiers and pre-enable backlog, and unmatched customers get a safe unmentioned card`
- `follow-up group cards notify at 30 and 60 minutes, preserve mentions while uncertain and close after workbench or WeCom reply`
- `unknown possible reply gets only the first card and a reply before escalation cancels all later tiers`
- `WeCom sends 5, 15 and 30 minute reminders with distinct titles when no purchase is selected`

`tests/wecom-notify.test.mjs`

- `a first-response switch flipped during token acquisition also prevents sending`
- `disabling first-response cancels queued retries without canceling new assignments`
- `first response counts working time, defers after hours, suppresses outgoing, and copies managers`
- `first-response retries stop after an outgoing message is recorded`
- `queued top-tier first and follow-up timeouts move to the new Feishu group without duplicate sends`

**改写并更名的混合用例**

| 原名 | 新名 | 改后 |
| --- | --- | --- |
| `M5 sales aggregation shares daily facts and derives first response median from the original samples` | `M5 sales aggregation shares daily facts and leaves retired board samples empty` | 通过 |
| `a signed card click stays available during mute and its dedupe is independent from bot messages` | `signed retired cards return 410 and leave the event ledger unchanged` | 通过 |
| `confirmed deals are the sole daily source and a deal-only day writes and verifies exactly 19 fields` | `confirmed deals are the sole daily source and a deal-only day writes and verifies exactly 16 fields` | 通过 |
| `customer projection collects first and follow-up responses once using the computed automatic statuses` | `customer projection excludes historical response fields and keeps automatic follow-up status` | 通过 |
| `switching off followup cancels queued tasks even before they are due` | `historical timeout rows remain unchanged and invisible even when a retry is due` | 通过 |

### 构建与边界检查

- `node scripts/build-client.mjs`、`node scripts/build-mobile-client.mjs` 已执行；两者的 `--check` 均退出 0。
- `git diff --check` 通过。受保护路径的 diff 为空，暂存区为空；原有未跟踪的 `.claude/` 保留。
- 启动冒烟、SQL 历史行保护、新旧卡片确认、飞书字段保留和通知发送测试均使用本地隔离数据。全量结果包含环境失败，未执行真实飞书投递、线上回调或部署。
