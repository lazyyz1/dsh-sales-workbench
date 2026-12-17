# 旧状态 → crmV2 映射表（方案 B · T3/T4 依据）

最初按 `origin/main@88c0cd9`（采集器时代）的代码整理，2026-12-15 按 `4fc26c1` 重新核对了文件和行号引用。实现见 `sales-inbox/modules/crm-v2/legacy-mapping.mjs`，用例见 `tests/crm-v2-legacy-mapping.test.mjs`（21 条）。映射是纯函数，迁移脚本和统一业务命令共用。

## 一、旧系统里现有的状态来源

| 来源 | 字段 / 函数 | 取值 | 谁写 |
|---|---|---|---|
| 队列状态 A | `customer-lifecycle.mjs` `customerLifecycle()` | `first 待首联 / following 跟进中 / reactivate 待二次激活 / closed 已结束` | 由 `queueOverride`、`stage`、联系痕迹推出来 |
| 人工覆盖 | `lead.queueOverride` | `following / reactivate / closed` | 日报 `queue-status`（`sales-daily.mjs:283`）、企微删除/恢复（`wecom-leads.mjs:117`） |
| 队列状态 B | `follow-status.mjs` `followStatus()` | 同上四种，看聊天时间、成交、AI outcome 自动算 | 读侧 `core/leads.mjs:163` 覆盖到卡片上 |
| 旧阶段 | `lead.stage` | `待首联 / 已首联 / 已跟进 / 已结束 / 待分派` | M1 建卡（`modules/intake-master/host-sync.mjs:45`）、`core/leads.mjs:421`、日报。原采集器写入（`chat-sync.mjs`、`archive.mjs`）已随采集下线删除 |
| 计划 | `lead.nextAt / nextStep` | `YYYY-MM-DD` / 文本 | 日报 `plan`、换负责人（`wecom-leads.mjs:108`）、Work Pulse（`customer-followup.mjs`） |
| 评级 1 代 | `lead.grade` + `sales-grading.mjs` | `S/A/B/C/D` | 人工；`D` = 历史拒联 |
| 评级 2 代 | `purchase-grading.mjs` 购买事项 | 每个产品 `S/A/B/C` + `restriction.status: open/paused/stopped/closed/won` | AI + 人工采用 |
| 评级 3 代（当前生效） | `chat-grading.mjs` `view()` | `S/A/B/C/待回复/待评估`，来源 `AI/人工/规则`，S/A/B 超 7 天降一级 | AI；人工改写 `events[type=grade]` |
| 热度 | `ai-table-fill.mjs:98` | `热/温/冷` | 只写飞书表 |
| AI outcome | 画像 `portrait.card.outcome` | `open/closed/later(until)/won` | AI；旧逻辑 `closed` 直接判结束 |
| 成交 | `customer-deals`（独立文档） | `status: confirmed/...` | 日报 `deal-*`（`sales-daily.mjs:920`） |
| 联系限制 | `lead.contactRestriction` 文本 | 自由文本，匹配「不要再联系」即停联 | 日报 `plan` |

## 二、旧 → crmV2（迁移和读取用）

按顺序判断，命中即停：

| # | 旧状态 | crmV2 | 迁移报告标记 |
|---|---|---|---|
| 1 | 有已确认成交 | `stage=won, terminalType=won`，原因「已成交 ¥金额（产品）」 | 成交后客户又说话：`won_customer_spoke_after_deal`（旧逻辑会自动重开，新规则不重开） |
| 2 | `wecom.removed` | `lost / customer_deleted` | — |
| 3 | `queueOverride=closed` 或 `stage=已结束` | `lost / legacy_closed` | `legacy_closed_without_reason` |
| 4 | 其余，联系过 | `stage=contacting` | — |
| 5 | 其余，没联系过 | `stage=new` | — |

其他字段：

| crmV2 字段 | 规则 |
|---|---|
| `nextFollowAt / nextStep` | 活跃客户沿用 `nextAt / nextStep`；日期不合法丢弃（`invalid_next_at_dropped`）；`reactivate` 且没计划 → 今天（`reactivate_due_today`）；终态清空（`terminal_plan_archived`）；受限客户清空（`restricted_plan_cleared`） |
| `sabcGrade / gradeSource` | 旧 `D` → `C / manual`；否则取聊天评级 `view()` 的 S/A/B/C，来源 `人工→manual`、`规则→rule`、其他 `ai`；`待回复/待评估` → `pending`；聊天评级关闭时退回 `lead.grade` |
| `contactRestricted` | 旧 `D`；或 `contactRestriction` 命中停联句式；或当前购买事项 `stopped` 且无放行 |
| `aiPendingSuggestion` | 只给活跃客户。outcome `closed→{type:lost}`、`later→{type:sleeping, wakeAt}`、`won`（未确认/驳回/撤销）→`{type:won}`；客户在那句话之后又开口则作废。**旧逻辑里 AI 直接结案改为只留建议**（`ai_close_downgraded_to_suggestion`） |
| `tags` | `lead.source` → 渠道；购买事项产品名 → 产品（去重） |
| `wakeAt` | 迁移时一律 `null`（旧系统没有休眠） |
| 不迁移 | 热度（废弃）；1/2 代评级与购买事项明细留在原字段不动，供日报和二期使用 |

## 三、crmV2 → 旧字段（双向兼容写入用）

| crmV2 | 写回旧字段 |
|---|---|
| `won` / `lost` | `queueOverride=closed`，清空 `nextAt / nextStep` |
| `sleeping` | `queueOverride=following`，`nextAt=wakeAt`，`nextStep` 默认「休眠到期，重新联系」 |
| `new` | 删除 `queueOverride` |
| `contacting / proposal / appointed` | `queueOverride=following`，`nextAt=nextFollowAt` |
| 从「已结束」重开 | 另写 `stage=待首联`（同日报 `queue-status` 的做法） |
| 人工改 SABC | 追加 `events[{type:'grade', decision:'manual', toGrade, gradeReason}]`，`manualChatGrade()` 能直接读出 |

`won` 在旧系统里靠成交记录判定，统一命令把客户标为成交时要同时走成交登记（`deals.add/confirm`），映射本身不建成交记录。

## 四、已定的取舍（不改契约字段，只新增）

1. **成交后客户又开口**：保持 `won`，不自动回流。新增 `terminalAt`（成交确认时间 / 删好友事件时间 / 最后一次人工结束时间，查不到为 `null`），读侧用 `newMessageAfterTerminal(crmV2, lastIncomingAt)` 在列表上提示「结案后有新消息」，由销售决定是否重开。
2. **`proposal / appointed` 不从旧数据推断**：迁移后一律 `contacting`，由销售手动推进，避免按 S/A 误判。
3. **评级衰减**：`gradeSource=ai` 时 `sabcGrade` 存 **降级前** 的 AI 原始等级（聊天评级 `view()` 新增只读字段 `aiGrade`），同时存 `gradeLastCustomerAt`；读侧统一用 `sabcGradeView(crmV2, now)`。**已被第 5 批 chat-sabc-v2 取代**：不再按沉默天数降级，改为按工作日复核（见 [sales-sop-rules.md](sales-sop-rules.md) 第二节）。
4. **`legacy_closed`**：历史结束客户统一记「旧系统已结束（原因未记录）」，不追溯。

相对 V3 总纲 crmV2 字段表**新增**的字段（请同步进 `contracts.mjs`）：`schema`、`terminalAt`、`gradeLastCustomerAt`、`contactRestrictionReason`。原有字段的含义和取值不变。

## 五、当时的测试基线（`origin/main@88c0cd9`，历史记录）

跑相关测试时有 6 个失败，撤掉本次改动后结果相同：
- `purchase-grading` G02、G38、G23：断言里的文案已过时（实现已改成「依据很充分」等），属于测试没跟上；
- `purchase-grading` G03：断言「未选事项不能主动排期」（`canProactiveOutreach=false`），实现返回 `true`，**可能是真回归**，需要 2 代评级的负责人确认；
- `m5-business` G25、`daily-deals` M5：多个文件并行跑时失败，单独跑通过，属于偶发。

这些属于 2 代评级和日报，不在 B 线范围，未修改。

## 六、统一业务命令与旧入口同步（T4，已在本地实现）

**两条写入路径，共用同一份映射：**

| 路径 | 实现 | 说明 |
|---|---|---|
| 新命令（手机端） | `modules/crm-v2/command.mjs` `createCrmCommand().apply()` | 一次 `updateCustomer(..., { expectedVersion })` 内写 `crmV2` + 旧兼容字段 + 旧时间线 `queue-status` / `grade` 事件 + 审计；版本冲突 409。权限由调用方传 `authorize(lead)` 在事务内复核 |
| 旧入口（旧 PC、日报、企微、采集、Work Pulse） | `modules/crm-v2/sync.mjs` + 存储层 `storage.setCustomerWriteHook()` | 所有客户卡写入都经过 `updateCustomer / insertCustomer`，钩子按旧字段的变化同步 `crmV2`，各入口代码不用改；`wecom-leads.mjs` 不需要动 |
| 成交 | `sales-daily.mjs` 成交确认 / 登记 / 撤销 | 成交记录在独立文档，同一事务内按最新已确认成交调用 `applyDealState()` |

**旧字段变化 → crmV2：**

| 旧变化 | crmV2 |
|---|---|
| 客户删好友 / 恢复 | `lost / customer_deleted`（已成交的不动）/ 重开 |
| `queueOverride` 变成 `closed` | `lost / pc_closed`（新原因：旧版工作台手动结束，未选原因） |
| 从结束恢复（`following / reactivate / auto`） | 重开为 `contacting` 或 `new` |
| `reactivate` 且无日期 | `nextFollowAt = 今天` |
| `stage` 变成 `已跟进` | `new → contacting` |
| `nextAt / nextStep` 变化 | 活跃客户同步计划；休眠客户改日期 = 改唤醒日，清空日期 = 唤醒 |
| `grade` 改为 `D` / `S-A-B-C`；新的人工 `grade` 事件 | 人工等级；`D` 另加限制联系、清空计划 |
| `contactRestriction` 文本变化 | 命中停联句式即限制；原先由文本限制的、改后不再命中即解除 |

**命令的校验：** 补丁只允许 `stage / terminalReason / wakeAt / nextFollowAt / nextStep / sabcGrade / gradeReason / tags / dealId`；缺省不改，`null` 清空。结束必须选原因（明确拒绝 / 预算不符 / 同行或广告 / 客户删好友）；成交必须带已登记的 `dealId`，否则 409 `DEAL_REQUIRED`；休眠必须带今天以后的唤醒日；结案后不能排计划；限制联系的客户不能排计划（409 `CONTACT_RESTRICTED`）；未迁移的客户 409 `CRM_NOT_MIGRATED`。

**安全措施：**
- 迁移（`workbench_migrations` 里的 `crm-v2-v1`）完成前，钩子只处理已有 `crmV2` 的客户，新建客户也不初始化。
- 钩子出错时不阻断旧写入，只给 `crmV2` 打 `needsResync` 标记，留给迁移或巡检补算。
- 审计写在 `crmV2.audit`（最多 50 条），不往旧 `events` 里加新类型，旧时间线渲染不受影响。

**测试：** `tests/crm-v2-command.test.mjs` 17 条加映射 21 条，共 38 条全部通过。完整套件改动前后都是 32 个失败，失败列表完全相同，都是基线原有的。

## 七、存量迁移（T3，已在本地实现）

实现：`sales-inbox/modules/crm-v2/migrate.mjs`（核心对外暴露为 `core.crmV2Migration`），命令行 `scripts/migrate-crm-v2.mjs`。

```
node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>]            # 试运行，只出报告
node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>] --apply    # 先备份，再正式迁移
node scripts/migrate-crm-v2.mjs --data-dir <数据目录> --apply --force                  # 补算迁移后才出现的未迁移卡和待补算卡
```

- **上下文**：每张卡从核心现有服务取迁移输入，包括聊天评级 `view()`、最新已确认成交、画像 outcome 和成交匹配状态、购买事项评级，以及首次外发和最近客户来信的时间。取不到时按客户卡本身迁移，并标 `context_unavailable`。
- **安全**：
  - 默认试运行，不写库。
  - `--apply` 写库前先用 `VACUUM INTO` 把数据库完整备份到数据目录（`workbench.sqlite.bak-<时间>`）。已经迁移过的再跑不会备份。
  - 正式迁移在一个事务内写完全部客户并登记 `crm-v2-v1`，任何一张出错就整体回滚。
  - 已有 `crmV2` 的卡跳过；标了 `needsResync` 的重算，并保留原来的审计。
  - 旧字段不动。每张卡的 `version` 加一，所以迁移应安排在没人操作的时段。
- **报告**：写在数据目录，不进 Git。内容是阶段、评级、标记、AI 建议的分布，以及有标记的客户清单，只列客户编号和负责人编号，**不含姓名和聊天内容**。
- **登记后的效果**：写入钩子开始生效，新建客户自动带上 `crmV2`，旧入口的修改同步到 `crmV2`。
- **测试**：`tests/crm-v2-migrate.test.mjs` 8 条，含真实命令行跑一遍试运行、正式迁移和重复运行。完整套件 880 条，失败与基线一致（32 个，都是原有的）。

## 八、画像分析后的 AI 待确认建议

统一画像引用客户原话后，`suggestion.mjs` 按同一套规则生成迁移建议和分析建议。客户在原话一秒之后再次来信，原结论即作废。分析建议另存 `analysisId`、证据 `signature` 和画像提交时间 `createdAt`，原有 `at` 仍指客户说这句话的时间。

| 画像 outcome | 待确认建议 | 销售采纳后的变化 |
|---|---|---|
| `closed` | `lost`，原因 `refused` | 结束跟进，清空旧计划，旧队列显示「已结束」 |
| `later` | `sleeping`，附可识别的唤醒日期 | 销售可覆盖日期，日期须晚于今天。旧队列显示「跟进中」，下次跟进日为唤醒日 |
| `won` | `won`，附产品和金额。已匹配确认、驳回或撤销的成交时跳过 | 先走成交登记，采纳命令须带 `dealId`，缺少时返回 409 `DEAL_REQUIRED` |

**写入时机。** `customer-analysis.mjs` 在外层存储事务成功提交本次统一画像后调用 `onPortraitCommitted`。缓存命中、仅提交评级等分项结果和提交失败都不会触发。在 `core/analysis.mjs` 中，`storeLead` 开启独立事务，重读客户卡并核对该客户和负责人最新画像的 ID，再用最新来信和成交匹配结果计算建议。只有需要更新时才调用 `updateCustomer`。写卡异常记日志，已经提交的画像仍可使用。

**生成和撤回。** AI 只写 `aiPendingSuggestion` 及其审计。未迁移和已成交、已流失的卡跳过，休眠卡只接收流失或成交建议。类型和签名均相同的待确认建议或忽略记录跳过，保留版本号。新分析返回空建议时，调用方仍将本次 `signature` 传给 `mergeSuggestion`，只有签名变化才清掉原建议。新增、替换、清除各保留一条 `source: 'ai'` 审计，记录建议的前后值。

**销售处理。** `createCrmCommand().resolveSuggestion` 与 `apply` 共用客户版本检查、事务内授权和写入。没有建议返回 409 `NO_SUGGESTION`，签名缺失或不符返回 409 `SUGGESTION_CHANGED`。迁移生成的历史建议沿用原结构，下次提交符合条件的统一画像后才有可用于处理的签名。

- `accept` 按上表调用阶段校验并清除建议，旧队列、旧计划和时间线随同更新。
- `dismiss` 只清除建议，保存最近一次 `suggestionDismissed = { type, signature, at, actorId }`。原阶段、计划和旧时间线保留。
- 两种决定均在同一条命令审计中记录 `decision`、`signature`、操作人和字段前后值。版本冲突返回 409，非法决定返回 400。

## 九、手机端待办分组和跟进日索引

`sales-inbox/modules/crm-v2/view.mjs` 导出 `actionBucket(crmV2, facts, { now })`。调用方传入同一时刻的毫秒时间戳、Date 或带时区的 ISO 时间，以及 `customerFacts()` 的结果。分组按下表自上而下取首个匹配项。

| 顺序 | 条件 | bucket | reason | dueDate |
|---|---|---|---|---|
| 1 | 成交或流失，包括结案后客户再次来信 | P3_CLOSED | terminal_closed | null |
| 2 | 休眠，唤醒日在未来 / 过去 / 今天或缺失 | P3_CLOSED / P1_OVERDUE / P1_DUE | sleeping_waiting / sleeping_overdue / sleeping_due | 唤醒日，缺失为 null |
| 3 | 联系受限 | P2_WAITING | contact_restricted | null |
| 4 | 阶段为 new，且 CRM 首联时间和聊天首次外发时间均为空 | P0_URGENT | never_contacted | null |
| 5 | 评级视图标记回流 | P0_URGENT | returning | null |
| 6 | CRM 最近跟进在今天 | P2_WAITING | touched_today | null |
| 7 | 跟进日早于今天 | P1_OVERDUE | follow_overdue | 跟进日 |
| 8 | 跟进日等于今天 | P1_DUE | follow_due | 跟进日 |
| 9 | 其余活跃客户 | P2_WAITING | waiting | 未来跟进日或 null |

- 业务日按 Asia/Shanghai 划分。日期字段支持 `YYYY-MM-DD` 和 ISO 时间，卡片的日期字段及 `dueDate` 统一返回业务日。
- 每个分组都返回布尔字段 `touchedToday`。联系受限时另附 `contactRestricted: true`。
- `facts` 缺失或 `count === 0` 时，`evidenceCoverage` 为 `none`。有聊天数据时为 `chat`，首次外发时间参与首联判断。
- `crmCardView(lead, facts, { now })` 只返回 `id / name / ownerId / stage / terminalType / terminalReason / wakeAt / nextFollowAt / nextStep / grade / tags / contactRestricted / aiPendingSuggestion / actionBucket`。其中 `grade` 为 `sabcGradeView` 的展示对象，`actionBucket` 为完整分组结果。两种投影对未迁移客户均返回 `null`。
- `bucketOrder` 的顺序是 P0_URGENT、P1_OVERDUE、P1_DUE、P2_WAITING、P3_CLOSED。`bucketCounts(items)` 可统计卡片或分组结果，忽略空投影，始终返回这五个键的数量。

`initializeWorkbench` 在新库和已有 SQLite 库中登记 `crm-v2-follow-index-v1`。索引 `customers_crm_follow` 的第一列为 `owner_id`，第二列为 `COALESCE(json_extract(body, '$.crmV2.nextFollowAt'), json_extract(body, '$.crmV2.wakeAt'))`。查询复用该表达式，优先取跟进日，缺失时取唤醒日。

`sales-inbox/store/index.mjs` 的 `storage.crmFollowDue({ ownerIds, through })` 接受已授权的负责人 ID 数组和含当天的截止业务日，返回 `{ id, version, body }[]`，空数组负责人返回 `[]`。为兼容 ISO 偏移，先用索引查到字面日期比截止日多一天的候选，再按上海业务日过滤。无日期的卡片不出现在此查询中，包括按规则应列为 P1_DUE 的无唤醒日休眠卡。此接口仅查询有日期的到期客户，完整待办分组使用卡片投影。

## 十、下一步

1. **AI 建议写入与采纳 / 忽略命令（本地实现已完成）**，见第八节。
2. **读侧统一**：`core/leads.mjs` 的卡片投影、`core/index.mjs` 的 `gradeOf / followStatusOf`、日报和雷达改为从 `crmV2` 读（评级显示用 `sabcGradeView`）。这一步会改变旧 PC 的显示，要和同事对齐后再做。
