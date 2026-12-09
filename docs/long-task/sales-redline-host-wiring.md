# 红线飞书投递宿主接通与多人白名单

2026-12-09 · `integration/sales-rebuild` · 基于 `37799ba` · Node.js `v24.20.0`。本次仅修改工作区，未提交。验证使用临时 SQLite 库、模拟员工目录和飞书 HTTP 替身，没有向真实员工发卡。

## 配置与启停

在销售宿主的 `core.env` 中配置同一飞书应用下的人员 open_id，重启宿主后生效。下例为占位值。

```dotenv
DSH_SALES_REDLINE_FEISHU_OPEN_IDS=ou_reviewer_a,ou_reviewer_b
```

- 逗号分隔，去掉首尾空格，忽略空项，按有效 open_id 去重。支持 1–5 人；超过 5 个不同的有效 ID 会在创建宿主时抛出 `REDLINE_GRAYSCALE_LIMIT`。沿用适配器的 `ou_` 格式校验。
- 缺省、空值或没有有效 ID 时，宿主不注册环境变量投递钩子和相应的重试服务。通过既有鉴权的红线卡片回调仍返回 503。显式注入的 `config.redlineOnAlert`、`config.redlineOnResolve` 各自优先。
- 投递使用客户跟进总表的 `feishuTransport.application()`。需配置该应用的 App ID 和 Secret，并使用应用客户端模式。处置事件必须来自这个应用；若通知配置单独指定了应用，应使用同一个 App ID。HTTP 回调沿用现有签名、时间戳、verification token、应用及租户校验。
- 宿主启动时立即补扫到期告警，此后沿用既有重试定时器和退避设置。关键词扫描、POST 投递及处置后的 PATCH 均独立于 `DSH_SALES_PAUSE_AI`。宿主测试在该开关为 `1` 时运行。

## 审核人及客户负责人

宿主最多查询五个白名单人员。对每个候选人，用 `accounts.directory.resolvePerson` 按告警租户、投递应用 app_id 和 open_id 查 `people_feishu`。要求告警租户是当前工作区租户、员工同租户且 active，并排除已移除销售权限的员工。用 `accounts.rolesFor`、员工和负责人的团队关系构造 `actorContext`，再检查 `can(actor, 'quality:review')` 和 `canAccessOwner(actor, ownerId, 'quality:review')`。

负责人取当前客户记录的 `owner.id`，同时校验客户的企微 corpId 和飞书租户。历史客户缺少显式 tenantKey 时，按负责人的目录租户确认归属。客户或归属不可确认时不发卡；在客户转交后点击旧卡，也会按新负责人重新鉴权。白名单限制收件人；点击时按事件中的实际操作人重新查员工和权限。

## 文件、表结构与同事复核项

| 文件 | 函数和改动 |
| --- | --- |
| `sales-inbox/core/index.mjs` | `createWorkbenchCore` 读取白名单并创建宿主投递适配器；`reviewerActor`、`redlineCustomerOwner` 和 `resolveReviewers` 复用现有目录、团队和权限函数。给证据服务传入投递/更新钩子，给卡片回调注册同步处置函数，`start` 按实际投递钩子启用补扫。 |
| `sales-inbox/modules/merge/evidence-services.mjs` | `createMobileEvidence` 传入卡片处置所需的负责人查询；`services(connection)` 可使用事件事务已有的连接。常规入口继续使用宿主连接。 |
| `sales-inbox/modules/evidence-guard/redline.mjs` | `ensureRedlineSchema` 建表。`createRedlineService` 为投递提供同库卡片回执，`resolveAlert` 接受属于本告警的任一卡片，保留历史首卡校验，向处置钩子提供卡片列表及可用的同租户处置人姓名。 |
| `sales-inbox/modules/evidence-guard/redline-feishu-delivery.mjs` | 同事的飞书适配器，逐项变更见下。 |
| `sales-inbox/modules/evidence-guard/alert-delivery.mjs` | 同事改过的重试模块。仅调整 `createAlertDelivery` 针对红线的可投递条件，使有部分回执的 open 告警在到期后可继续领取。账户健康告警沿用原查询。 |
| `tests/redline-feishu-delivery.test.mjs` | 将原来拒绝两人的断言改为两人时已启用，相应更新用例名称和注释。保留原有单人实际收发、脱敏、回调、无目标、无效回执及退避断言。 |
| `tests/redline-host-wiring.test.mjs` | 新增 7 个用例，覆盖真实宿主装配、持久化和签名回调入口。 |
| `docs/long-task/sales-redline-host-wiring.md` | 本报告。 |

同事提交 `2550bec` 中的飞书适配器有以下改动。

1. `createRedlineFeishuDelivery` 在构造时检查去重后的上限，`isEnabled` 要求 enabled 为真并有 1–5 名有效收件人。
2. `idempotencyUuid(alertId, openId)` 对带命名空间的参数数组做 SHA-256，取 48 个十六进制字符。同一告警的不同收件人使用不同 UUID，同一收件人的重试复用 UUID。
3. `onAlert(alert, cardStore)` 逐人发送，对每个有效的飞书消息 ID 立即持久化。某人失败后继续尝试其他人，本轮结束时抛出首个错误。下轮重新求授权交集，只补缺少回执的人。交集为空仍抛 `REDLINE_GRAYSCALE_NO_TARGET`。
4. `onResolve(resolvedAlert, cards)` 从回执和兼容首卡中汇总并去重所有消息 ID，逐张更新。单张失败通过 `logger.warn` 记录告警 ID、消息 ID 和错误类型。若处置发生时另一张卡还在发送，迟到的成功回执也会触发该卡更新。
5. 沿用 `buildRedlineCard` 的脱敏字段和处置结果展示。已处置卡显示处置人及结果，移除处置按钮；无目录姓名时使用处置人 ID。

与告警共用数据库，启动红线服务时幂等执行以下建表语句。

```sql
CREATE TABLE IF NOT EXISTS redline_alert_cards (
  alert_id TEXT NOT NULL REFERENCES redline_alerts(id),
  open_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (alert_id, open_id)
);
```

`sent_at` 是宿主时钟的 Unix 毫秒数。每人成功后的短事务同时插入回执，并在为空时填写 `redline_alerts.card_message_id`。首张成功卡可立即处置。整条告警的 `delivery_status='sent'`、`delivery_message_id` 和 `delivered_at` 只在本轮所有授权目标都成功后填写。部分成功保留首卡，告警进入 failed/退避。历史单卡可直接用原 `card_message_id` 处置和回刷。

## 处置事务与事件去重

飞书 HTTP 或 WS 入口经现有身份及参数校验后，`processEvent` 使用 `(tenant_key, app_id, event_id)` 查询 `feishu_card_events`。首次事件在同一个 SQLite 事务和连接内同步完成身份与权限复核、卡片归属校验、证据和告警版本检查、状态更新、事件回执写入。传给 `resolveAlert` 的字段为 `actor`、`tenantKey`、`alertId`、`expectedVersion`、`expectedEvidenceVersion`、`action: cmd.decision`、`messageId`。

相同事件与命令摘要重放直接返回原响应。相同事件 ID 换命令会返回 409。权限不足返回 403；版本变化、证据撤销或告警已处置返回 409。失败事务回滚，无成功回执。卡片更新通过 `storage.afterCommit` 排队，提交后异步执行。测试观察到 PATCH 时成功回执已可见；测试主动让回执 INSERT 失败时，告警仍为 open，处置钩子调用次数为零。

## 专项验证

在指定工作区运行 `redline-host-wiring`、`redline-feishu-delivery`、`feishu-card-callback`、`sales-v2-step6-guard-redline-boss` 四个测试文件，30/30 通过。新增 7 项覆盖以下路径。

| 用例 | 验证结果 |
| --- | --- |
| 两人投递、第二人首次失败、第二张卡处置、同事件重放 | 首卡立即入库；30 秒前无补发，到期只补第二人；两张卡各 PATCH 一次；一次状态变更、一次成功回执。 |
| 角色、团队、租户、应用和在职状态 | 五名不合格候选均未收到卡，零命中后退避；调整一人的团队后只发给该人。 |
| 无权、客户转交、版本过期及单卡 PATCH 失败 | 403/409 均未处置；有权操作成功，某张回刷失败记 warn，另一张继续更新。 |
| 未配置白名单 | 无红线重试定时器，告警保持 pending，通过签名校验的回调返回 503。 |
| 处置与发送回执交错 | 首卡已处置时第二张 POST 才返回，两张卡最终均更新为已处置。 |
| 宿主注入与事务回滚 | 两个注入钩子独立优先；回执写入失败时处置回滚，随后用同事件成功重试。 |
| 白名单边界 | 五个不同 ID 加重复项可启用，显式 disabled 停用，六个不同 ID 在构造时抛错。 |

另用临时磁盘库实测相反的失败顺序。第一人失败、第二人成功后关闭 SQLite，重开数据库并重建适配器和红线服务，到期只补发第一人，UUID 与首次一致。最终保留第二人作为首张成功卡，告警已投递且有两条回执。

## 全量测试与基线逐名比对

提供的普通隔离基线为 1292 个用例、18 个失败。本次在未改动的 HEAD 上先验证了默认隔离确实报 `spawn EPERM`，随后在同一工作区、同一 Node 和 PowerShell 环境下运行以下两轮。第一轮结束前工作区源码保持原样。两份完整 TAP 输出分别位于 `%TEMP%/redline37799-before.tap` 和 `%TEMP%/redline37799-after.tap`。

```powershell
$env:NODE_OPTIONS = '--test-isolation=none'
node --test --test-reporter=tap --test-reporter-destination="$env:TEMP/redline37799-before.tap" tests/*.test.mjs
# 应用本次更改后
node --test --test-reporter=tap --test-reporter-destination="$env:TEMP/redline37799-after.tap" tests/*.test.mjs
```

| 同环境运行 | 用例 | 通过 | 失败 | 跳过 | 取消 | 耗时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 原始 HEAD | 1292 | 1237 | 52 | 3 | 0 | 242.15 秒 |
| 修改后工作区 | 1299 | 1244 | 52 | 3 | 0 | 245.96 秒 |

**按完整用例名比对，改后新增失败 0，基线失败消失 0。** 两轮都命中桌面清单中的 18 项，另有 34 项清单外失败也在原始 HEAD 复现。桌面清单共有 32 项，其中 7 项在两轮均通过，7 项在两份 TAP 均无同名用例。在这个受限环境中，两轮全量的退出码均为 1；普通进程隔离模式下的“仅清单内失败”未能独立复验。

已有环境差异的直接证据包括子测试显式报 `spawnSync powershell.exe EPERM`、移动端构建检查报 `spawnSync ...node.exe EPERM`、人事工具在无隔离模式下将 `tests/*.test.mjs` 当作文件名传给 `createRequire`。其他条目按两轮实际结果记录。两轮比对使用 TAP 中的完整用例名，不依赖顺序、编号或失败总数。

| 完整用例名 | 桌面清单 | 改动前 | 改动后 |
| --- | --- | --- | --- |
| Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh | 在 | 未见同名用例 | 未见同名用例 |
| G02 人工 B 与 AI S 各有来源 | 在 | 失败 | 失败 |
| G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期 | 在 | 失败 | 失败 |
| G23 拒绝电话保留评级和文字渠道 | 在 | 失败 | 失败 |
| G25 after a stop, only a specific new incoming question permits drafting a contextual answer | 在 | 失败 | 失败 |
| G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库 | 在 | 失败 | 失败 |
| Linux graphics produce structured specs and an explicit fallback without launching a renderer | 在 | 失败 | 失败 |
| M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions | 在 | 失败 | 失败 |
| R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces | 在 | 失败 | 失败 |
| an administrator can publish only the current customer version to the pinned test table and reuse the original document | 在 | 失败 | 失败 |
| assigned and daily cards still send and a sent timeout card still patches green during mute | 在 | 未见同名用例 | 未见同名用例 |
| chat and settings can wait for the same identified device receipt | 在 | 通过 | 通过 |
| collector requests turn an empty endpoint error into readable feedback | 在 | 通过 | 通过 |
| concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence | 在 | 失败 | 失败 |
| conversation tabs expose review to supervisors and link only attributable portrait evidence | 在 | 通过 | 通过 |
| feishu marks future retry rows while muted, preserves timeout facts and resumes with zero backlog | 在 | 未见同名用例 | 未见同名用例 |
| first collection suppresses historical first-response and follow-up cards, then admits a new round | 在 | 未见同名用例 | 未见同名用例 |
| identity login exists only on a local sandbox instance and issues a working session | 在 | 失败 | 失败 |
| managed sync child uses the same sandbox log and local schedulers stay available | 在 | 失败 | 失败 |
| manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor | 在 | 未见同名用例 | 未见同名用例 |
| media replies and newer phone records prevent a false silence classification | 在 | 失败 | 失败 |
| multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS | 在 | 失败 | 失败 |
| onboarding and the customer banner queue the selected retry without blocking entry | 在 | 通过 | 通过 |
| people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs | 在 | 失败 | 失败 |
| sales settings group connections and notifications under company, team accounts under team and personal accounts under mine | 在 | 通过 | 通过 |
| shares the manual lock in both directions and reports automatic collection to the disabled manual button | 在 | 失败 | 失败 |
| standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart | 在 | 失败 | 失败 |
| team issues cover permission, late first response, claims, stale collection and missing report with working destinations | 在 | 通过 | 通过 |
| team passes real actors and blocks cross-owner reads and management for sales | 在 | 失败 | 失败 |
| temporary sales view scopes an admin session to their own customers and preserves the admin account | 在 | 通过 | 通过 |
| the sandbox banner only appears on a sandbox instance | 在 | 未见同名用例 | 未见同名用例 |
| wecom marks future retry rows while muted, preserves timeout facts and resumes with zero backlog | 在 | 未见同名用例 | 未见同名用例 |
| early archive exit retries only once and reports the final exit code and only three event names | 不在 | 失败 | 失败 |
| the retry can recover when its own process becomes healthy | 不在 | 失败 | 失败 |
| a live archive that misses the readiness deadline reports a timeout without relaunching | 不在 | 失败 | 失败 |
| a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed | 不在 | 失败 | 失败 |
| Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI | 不在 | 失败 | 失败 |
| Windows verifies and expands the next release without selecting it before the startup check | 不在 | 失败 | 失败 |
| H11: standalone TCP route separates the bridge credential from the web proxy | 不在 | 失败 | 失败 |
| F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness | 不在 | 失败 | 失败 |
| PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere | 不在 | 失败 | 失败 |
| 人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除 | 不在 | 失败 | 失败 |
| DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures | 不在 | 失败 | 失败 |
| HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation | 不在 | 失败 | 失败 |
| collector independently verifies signed releases and rejects stale or tampered update metadata | 不在 | 失败 | 失败 |
| Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone | 不在 | 失败 | 失败 |
| Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback | 不在 | 失败 | 失败 |
| Windows startup retries collector crashes with increasing backoff and honors exit | 不在 | 失败 | 失败 |
| Windows uninstaller exits its own installation tree and removes only its recorded shortcuts | 不在 | 失败 | 失败 |
| scheduler holds its writer lease across separate processes and waits for in-flight work | 不在 | 失败 | 失败 |
| WAL backup restores encrypted config with exported key, re-seal and environment recovery | 不在 | 失败 | 失败 |
| --check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令 | 不在 | 失败 | 失败 |
| verified binding uses the migrated alias when the historical record had no WeCom userid | 不在 | 失败 | 失败 |
| profile preparation is asynchronous and its stamp skips only a current, valid profile | 不在 | 失败 | 失败 |
| persisted master key encrypts configuration and can be reopened under the service account | 不在 | 失败 | 失败 |
| start-sandbox copies source including nested and hidden files without modifying originals | 不在 | 失败 | 失败 |
| validates audio magic, decodes supported formats and bounds chunked uploads before publication | 不在 | 失败 | 失败 |
| in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer | 不在 | 失败 | 失败 |
| expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry | 不在 | 失败 | 失败 |
| versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call | 不在 | 失败 | 失败 |
| scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated | 不在 | 失败 | 失败 |
| 加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版 | 不在 | 失败 | 失败 |
| Windows deployment scripts parse and accept their parameters with WhatIf | 不在 | 失败 | 失败 |
| the daemon reuses its PID, restarts once and stops its owned worker | 不在 | 失败 | 失败 |
| dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency | 不在 | 失败 | 失败 |
| a failed rename restores every original byte and a killed migration can safely resume from its journal | 不在 | 失败 | 失败 |

两轮跳过的 3 项为 `H01: installed Harness runs the three tools and publishes the saved fixture with real business code`、`Linux starts with an existing profile, mounts a dropped bundle, and removes its stale binding on restart`、`Harness may append its own settings to the profile patch but not change the shipped entries`。
