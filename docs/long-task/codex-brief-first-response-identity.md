# 任务：打通「首响提醒」+ 统一客户身份（销售工作台第一步、第二步）

你在 Windows 上工作，仓库是 DeepSeek Harness 销售工作台插件。工作目录就是本仓库的一个独立 worktree，当前分支 `codex/first-response-identity`，基于 `codex/sales-workbench-phases-4-6`（d223537）。Node 24，测试命令 `node --test tests/*.test.mjs`，开工前基线是 43 项全部通过。

请先完整阅读下面这些文件再动手，不要凭文件名猜实现：
`sales-inbox/index.js`、`sales-inbox/wecom-sync.mjs`、`sales-inbox/local-wecom-chats.mjs`、`sales-inbox/customer-lifecycle.mjs`、`sales-inbox/sales-daily.mjs`、`sales-inbox/sales-grading.mjs`、`sales-inbox/customer-dossier.mjs`、`sales-inbox/customer-master.mjs`、`sales-inbox/chat-workspace.mjs`、`sales-inbox/sales-accounts.mjs`、`sales-inbox/sales-wecom-login.mjs`、`sales-inbox/setup/employee-harness/archive-onboarding.mjs`、`sales-inbox/setup/employee-harness/local-onboarding.mjs`、`tests/` 下全部测试、`docs/long-task/` 下全部文档。

## 背景：现在哪里坏了

1. **首响链路断了**：新客户进来没有任何推送（原来的企微测试群通知已删除，代码里没有任何发消息的调用）；「待首响」没有超时提醒；到期/逾期跟进只在页面上显示。
2. **存量客户进不来**：`wecom-sync.mjs` 首次运行只建基线，`importExisting=false`，存量约 129 位客户永远不进工作台。
3. **删好友、离职转接没被消费**：`state.missing` 只记录不使用，客户一直挂在「跟进中」；负责人变化时 `importWeCom` 直接 409「该客户已归属其他接待人」。
4. **报错刷屏**：某成员没有客户联系权限（errcode 84061）时，每 2 分钟写一遍同样的 WARN，一天几百条。
5. **同一客户两套身份**：企微接口拉来的客户 id 是 `WECOM-<hash(corpId, externalId)>`，存 `leads.json`；员工本机导入的客户在 `employee_chat_leads`，靠 `participant_id == externalId` 匹配，匹配不上就静默新建 `local-wecom-<hash>`，同名只打 `matchNeedsReview` 标记、之后没有任何地方处理。画像和自动评级跨两套身份时依赖 `customer-dossier-target.json` 里手工维护的 `verifiedDialogue` 映射（见 index.js 里 `verifiedDialogue` / `canonicalByLocal` / `gradeSubject` / `dossierMessages`）。

## 第一部分：首响提醒（新建 `sales-inbox/wecom-notify.mjs`）

### 1.1 企微应用消息发送
- 用企微自建应用的「发送应用消息」接口 `POST /cgi-bin/message/send`（文本卡片或文本消息均可，卡片优先，带工作台链接字段可为空）。
- 配置放在 `wecom-sync.config.json` 新增的 `notify` 段：`enabled`（默认 false）、`agentId`、`secret`（可选，没有就复用顶层 `secret`）、`managerUserIds`（数组）、`firstResponseMinutes`（默认 30）、`workHours`（默认 `09:00-21:00`）、`dueDigestAt`（默认 `09:30`）、`workbenchUrl`（可选）。同步更新仓库里的配置示例文件（如没有就新建 `sales-inbox/wecom-sync.config.example.json`，**不要放任何真实 corpId/secret**）。
- access_token 独立缓存，过期或 42001/40014 时刷新重试一次，与现有 `wecomGet` 的错误提示风格一致。
- `enabled=false` 时进入**演练模式**：不发任何网络请求，但把要发的通知照样写进台账，状态记为 `dry-run`，方便老板先核对。

### 1.2 收件人映射
- 推送对象是企微 userid。导入时把原始 `memberId` 存到 `lead.wecom.memberId`；对没有这个字段的旧客户，从 `owner.id` / `wecomOwnerId` 与 `weComOwnerId(corpId, memberId)` 的生成规则反推，推不出来就记一条「无法确定收件人」到台账，**不要猜**。

### 1.3 要发的四类通知
| 类型 | 触发 | 收件人 |
| --- | --- | --- |
| 新客分配 | `importWeCom` 新建客户（不含存量导入） | 负责人 |
| 首响超时 | 客户仍处于 `customerLifecycle(...).queueStatus === 'first'`，且距 `enteredAt` 超过 `firstResponseMinutes`（只在工作时段内计时/发送；非工作时段进来的从下一个工作时段开始计） | 负责人，同时抄送 `managerUserIds` |
| 今日到期汇总 | 每天 `dueDigestAt`，按负责人汇总当天到期和已逾期的跟进（复用 `makeDailyReport` 的 pending 口径） | 各负责人，一人一条 |
| 逾期汇总 | 同一时间，全员逾期客户汇总 | `managerUserIds` |

- 「已首响」判定必须复用现有 `customerLifecycle`，并把本机聊天里的首条 outgoing 消息时间（`localWeCom.summary(...).firstOutgoingAt`）传进去，不要另写一套口径。
- 日期统一用现有的 `businessDate` 等工具函数，不要新引入另一套时区逻辑。

### 1.4 防重与可靠性
- 在 `employee-wecom-chats.sqlite`（或同目录新建一个 SQLite 文件，二选一并说明理由）建通知台账表：唯一键 = 通知类型 + 客户 id + 业务日/批次 + 收件人。重启、重复触发都不能重发。
- 状态：`pending` / `sent` / `failed` / `dry-run` / `skipped`（附原因）。失败按 1、5、30 分钟退避，最多 3 次；能确定没发出去（网络未连通、配置缺失）才重试，接口已返回 errcode 的按错误码区分是否重试。
- 调度挂在插件 `ctx.effect` 里用定时器，参考 index.js 里现有的 dossier 定时任务写法；插件卸载时必须清理定时器。
- 页面上（现有配置/接入检查区域）加一个最小的「通知」状态块：开关状态、最近 20 条台账、失败原因。只读即可。

## 第二部分：同步器修复（`wecom-sync.mjs`）

### 2.1 存量客户一次性导入
- 新增 `--import-existing` 一次性模式（再加 `--dry-run` 只打印将要导入的人数和每位负责人的分布，不写任何东西）。
- 对基线里的客户逐个取详情、按 `follow_user` 最早添加的那位定负责人，走同一个 `/sales/api/lead` 接口，请求里带 `backfill: true`。
- `backfill: true` 的客户：来源标「企微存量导入」，**不触发新客分配和首响超时通知**；导入后 `state.seen` 去掉 `baseline` 标记。
- 遵守现有 `callGapMs` / `maxPerTick` 限速，能断点续跑（中途退出再运行不会重复导入、也不会漏）。

### 2.2 删好友与转接
- 客户在**连续两轮**扫描里都不在任何成员的好友列表 → 向工作台发 `action: 'wecom-lifecycle', kind: 'removed'`；工作台把客户置为已结束（`queueOverride: 'closed'`），在 `events` 里追加一条 `type: 'wecom-removed'` 事件，保留全部历史，不删数据。客户重新出现时发 `kind: 'restored'`，恢复为跟进中并记事件。
- 已导入客户的 `follow_user` 里不再有当前负责人、但有其他成员 → 发 `kind: 'owner-changed'`，工作台追加现有格式的 `type: 'handoff'` 事件（带 `fromOwner`），更新 owner，并给新负责人发一条「客户转交」通知。
- `importWeCom` 现有的 409「已归属其他接待人」保持不变：负责人只能通过 lifecycle 这条路改，避免误覆盖。
- lifecycle 请求用与 `wecom-import` 相同的 `x-sales-pilot` 校验。

### 2.3 报错去重
- 同一成员、同一错误码，一天只完整打印一次 WARN，之后只计数；每天第一轮扫描时输出一行前一天的汇总。
- 84061（not external contact）：把该成员标记为「无客户联系权限」，当天后续扫描直接跳过，状态写进 state 文件，并在 `/sales/api/status` 返回里体现，页面能看到是哪位成员。

## 第三部分：统一客户身份

### 3.1 规则
- **唯一客户 id = `WECOM-<hash(corpId, externalId)>`**。所有面向用户的代码（客户卡、画像、分级、档案、日报、客户主表上传）只认这个 id。
- 本机导入（`local-wecom-chats.mjs` 的 `onboard` batch 分支）：
  - 带 `externalId` 且能匹配到负责人名下的 WECOM 客户 → 照旧写入该客户。
  - 匹配不到 → **不再静默新建 `local-wecom-*` 客户**。改为写入新的「待认领」表（会话、来源、名称、负责人、最后消息时间、消息数），消息先暂存在待认领名下，回执里返回 `pendingClaim: 1`。
  - 已经绑定过的会话（`employee_chat_threads` 有记录）继续沿用原绑定。
- 新增认领接口（挂在现有 team-api 路由体系里，并加进 `sales-team-gateway.mjs` 的路径白名单）：列出待认领、`attach`（并入某个 WECOM 客户，负责人必须一致，老板可跨负责人操作并留事件）、`create`（确认这是接口里没有的客户，才生成独立客户，事件里写明原因）、`ignore`。认领后消息迁到目标客户名下、线程绑定更新、排队一次 dossier 任务。
- 前端在客户区加「待认领会话」列表和这三个操作按钮，销售看自己的，老板看全部。界面文案沿用现有风格，用中文。

### 3.2 存量数据迁移脚本 `scripts/migrate-customer-identity.mjs`
- 默认 `--dry-run`，只输出报告；`--apply` 才写。`--apply` 前先把数据目录下所有会改动的 JSON 和 SQLite 做带时间戳的备份（SQLite 用一致性快照，比如 `VACUUM INTO`），备份失败直接中止。
- 合并来源，按优先级：
  1. `customer-dossier-target.json` 的 `verifiedDialogue` 里已有的映射 → 直接合并。
  2. 同负责人名下恰好一个同名 WECOM 客户 → dry-run 列出，`--apply` 时合并。
  3. 其他 → 转为待认领。
- 合并要覆盖**所有按客户 id 存放数据的地方**。请你自己 grep 全仓库找出所有以 lead id 为键的存储（至少包括 `local_chat_messages`、`local_chat_revisions`、`local_chats`、`employee_chat_threads`、`employee_chat_leads`、`customer_dossier_jobs`、`sales-grade-suggestions.json`、`communication-reviews.json`、`appointment-reviews.json`、`diagnosis-reviews.json`、客户档案存储、上传回执/版本化上传存储、`leads.json` 里的 events），在报告里逐一列出你找到的存储和处理方式，漏一个都算没完成。
- 冲突规则：人工等级以 WECOM 客户为准，两边都有人工等级且不同时保留 WECOM 那边、把另一个写成 `type: 'grade'` 冲突事件；events 按时间合并去重；业务事实（businessEvents）合并后保留各自修订历史。
- 迁移完成后，运行时代码里不再需要 `verifiedDialogue` / `canonicalByLocal` 这类映射：把它们从 index.js 的运行路径里移除，只在迁移脚本里读取。若数据目录还没迁移过（检测到仍存在未合并的 `local-wecom-*` 且有映射配置），启动时打印明确的一行提示「请先运行迁移脚本」，但不要崩溃、不要自动迁移。
- 迁移脚本必须幂等：对已迁移的数据再跑一遍 `--apply` 不产生任何变化。

## 硬性约束

- **不要碰真实数据和服务**：不要读写 `D:\Documents\ChatGPT\拆解\` 下的任何东西，不要请求 127.0.0.1:3083，不要调用企微、飞书、DeepSeek 的真实接口。所有网络调用都要能注入假的 `fetch` / `callFeishu`，测试里全部用假实现。
- 不改 AI 分析、分级规则、日报口径、飞书上传逻辑，除非是为了改用统一客户 id 而必须改的那几行。
- 不要 `git push`，不要改其他分支。在当前分支上按功能分几次提交（建议：通知模块 / 同步器修复 / 身份统一与认领 / 迁移脚本 / 文档），提交信息用英文祈使句。
- 不要升级或新增 npm 依赖，只用 Node 24 内置模块（`node:sqlite`、`fetch` 等）。
- 不要大规模重排现有代码格式，只改需要改的地方。

## 防偷懒要求（必须逐条做到）

1. 不允许留 `TODO`、`FIXME`、占位函数、`throw new Error('not implemented')`、空的 catch 吞错。完成后自己 grep 一遍并在报告里贴结果。
2. 不允许为了通过而修改或删除已有测试的断言；已有 43 项必须继续全部通过。
3. **每个验收项都要有对应的自动化测试**，新测试放在 `tests/` 下，至少覆盖：
   - 新客分配通知发送一次、重启后不重发；`backfill` 客户不发。
   - 首响超时：工作时段内超时才发；非工作时段进线顺延；已有 outgoing 消息的不发；抄送老板。
   - 到期/逾期汇总按负责人拆分、每天只发一次。
   - 演练模式不发网络请求但写台账；失败退避和最多 3 次。
   - 收件人推不出来时记 `skipped`，不发。
   - 同步器：连续两轮缺失才发 removed；restored；owner-changed 生成 handoff 并通知新负责人；84061 当天只记一次并跳过该成员；`--import-existing --dry-run` 不写任何东西；断点续跑不重复。
   - 本机导入：有 externalId 直接并入；无匹配进待认领、不再新建 `local-wecom-*`；attach/create/ignore 三个动作及负责人校验；网关白名单包含新路径。
   - 迁移脚本：dry-run 不改文件；apply 前生成备份；三种合并来源；所有按 id 存储的数据都被迁移；人工等级冲突处理；二次 apply 无变化。
4. 最后完整跑一次 `node --test tests/*.test.mjs`，把末尾的统计行原样贴进报告。如果测试因为沙箱无法运行（例如 `spawn EPERM`），如实说明，不要声称通过。
5. 更新 `README.md` 的团队部署/配置小节（通知配置、存量导入、迁移脚本的用法），并在 `docs/long-task/` 下新增一份本任务的进度与验收记录，格式参考现有文档。

## 完成后的报告格式（用中文）

1. 提交列表：`hash 标题`。
2. 改动文件清单，每个文件一句话说明。
3. 验收对照表：上面「防偷懒要求 3」里的每一条 → 对应的测试文件和测试名 → 结果。
4. 迁移脚本找到的全部「按客户 id 存储」清单及处理方式。
5. 完整测试输出的统计行（tests / pass / fail）。
6. TODO/FIXME grep 结果。
7. 没做完或有意不做的部分、原因，以及上线前需要人工确认的配置项（比如 agentId、managerUserIds、企微后台需要开的权限）。
