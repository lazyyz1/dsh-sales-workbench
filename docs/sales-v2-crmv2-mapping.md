# 旧状态 → crmV2 映射表（方案 B · T3/T4 依据）

基线 `origin/main@88c0cd9`。实现见 `sales-inbox/modules/crm-v2/legacy-mapping.mjs`，用例见 `tests/crm-v2-legacy-mapping.test.mjs`（19 条）。映射是纯函数，迁移脚本和统一业务命令共用。

## 一、旧系统里现有的状态来源

| 来源 | 字段 / 函数 | 取值 | 谁写 |
|---|---|---|---|
| 队列状态 A | `customer-lifecycle.mjs` `customerLifecycle()` | `first 待首响 / following 跟进中 / reactivate 待二次激活 / closed 已结束` | 由 `queueOverride`、`stage`、联系痕迹推出来 |
| 人工覆盖 | `lead.queueOverride` | `following / reactivate / closed` | 日报 `queue-status`（`sales-daily.mjs:271`）、企微删除/恢复（`wecom-leads.mjs:117`） |
| 队列状态 B | `follow-status.mjs` `followStatus()` | 同上四种，看聊天时间、成交、AI outcome 自动算 | 读侧 `core/leads.mjs:167` 覆盖到卡片上 |
| 旧阶段 | `lead.stage` | `待首联 / 已首联 / 已跟进 / 已结束 / 待分派` | `leads.mjs:435`、`chat-sync.mjs:353`、`archive.mjs:20`、日报 |
| 计划 | `lead.nextAt / nextStep` | `YYYY-MM-DD` / 文本 | 日报 `plan`、换负责人（`wecom-leads.mjs:105`）、Work Pulse（`customer-followup.mjs`） |
| 评级 1 代 | `lead.grade` + `sales-grading.mjs` | `S/A/B/C/D` | 人工；`D` = 历史拒联 |
| 评级 2 代 | `purchase-grading.mjs` 购买事项 | 每个产品 `S/A/B/C` + `restriction.status: open/paused/stopped/closed/won` | AI + 人工采用 |
| 评级 3 代（当前生效） | `chat-grading.mjs` `view()` | `S/A/B/C/待回复/待评估`，来源 `AI/人工/规则`，S/A/B 超 7 天降一级 | AI；人工改写 `events[type=grade]` |
| 热度 | `ai-table-fill.mjs:66` | `热/温/冷` | 只写飞书表 |
| AI outcome | 画像 `portrait.card.outcome` | `open/closed/later(until)/won` | AI；旧逻辑 `closed` 直接判结束 |
| 成交 | `customer-deals`（独立文档） | `status: confirmed/...` | 日报 `deal-*`（`sales-daily.mjs:1021`） |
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
3. **评级衰减**：`gradeSource=ai` 时 `sabcGrade` 存 **降级前** 的 AI 原始等级（聊天评级 `view()` 新增只读字段 `aiGrade`），同时存 `gradeLastCustomerAt`；读侧统一用 `sabcGradeView(crmV2, now)` 按 chat-sabc-v1 同一规则降级，不会重复降级。人工和规则等级不降级。
4. **`legacy_closed`**：历史结束客户统一记「旧系统已结束（原因未记录）」，不追溯。

相对 V3 总纲 crmV2 字段表**新增**的字段（请同步进 `contracts.mjs`）：`schema`、`terminalAt`、`gradeLastCustomerAt`、`contactRestrictionReason`。原有字段的含义和取值不变。

## 五、现有测试基线（`origin/main@88c0cd9`，与本次改动无关）

跑相关测试时有 6 个失败，撤掉本次改动后结果相同：
- `purchase-grading` G02、G38、G23：断言里的文案已过时（实现已改成「依据很充分」等），属于测试没跟上；
- `purchase-grading` G03：断言「未选事项不能主动排期」（`canProactiveOutreach=false`），实现返回 `true`，**可能是真回归**，需要 2 代评级的负责人确认；
- `m5-business` G25、`daily-deals` M5：多个文件并行跑时失败，单独跑通过，属于偶发。

这些属于 2 代评级和日报，不在 B 线范围，未修改。

## 六、下一步（T4 接入点）

接入统一命令时要改的写入点：`sales-daily.mjs` 的 `queue-status / plan / deal-*`，`core/leads.mjs:435`，`core/archive.mjs:20`，`wecom-leads.mjs:105/117`，`customer-followup.mjs:375`。读的地方：`core/leads.mjs:167/219`、`core/index.mjs:449` 的 `gradeOf`、`followStatusOf`。其中 `wecom-leads.mjs` 的归属等 A 确认。
