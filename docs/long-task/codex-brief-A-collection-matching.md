# 任务 A：员工端自动采集 + 本机会话与企微客户的身份匹配 + 非文本消息

你在 Windows 上工作，仓库是 DeepSeek Harness 销售工作台插件。工作目录是独立 worktree，分支 `codex/workbench-phases-3-5`，基于 `codex/first-response-identity`（a828420，71 项测试全部通过）。Node 24，测试命令 `node --test tests/*.test.mjs`。

上一轮（见 `docs/long-task/codex-brief-first-response-identity.md` 和 `docs/long-task/first-response-identity-progress.md`）已经完成：首响通知 `wecom-notify.mjs`、同步器存量导入和生命周期、统一客户 id `WECOM-<hash(corpId, externalId)>`、本机未匹配会话进入「待认领」、迁移脚本。请先读这两份文档。

开工前完整阅读：`sales-inbox/local-wecom-chats.mjs`、`sales-inbox/customer-identity-db.mjs`、`sales-inbox/customer-identity-data.mjs`、`sales-inbox/wecom-leads.mjs`、`sales-inbox/wecom-sync.mjs`、`sales-inbox/wecom-notify.mjs`、`sales-inbox/index.js`、`sales-inbox/chat-workspace.mjs`、`sales-inbox/sales-daily.mjs`、`sales-inbox/client.js` 里客户区、待认领和接入检查相关部分、`sales-inbox/setup/employee-harness/` 下全部文件、`scripts/migrate-customer-identity.mjs`、`tests/` 下全部测试。

## 已核实的真实数据事实（来自真实归档库的表结构和统计，不含任何内容）

本机归档器 WeComArchive 0.0.18 的 `archive.db` 结构：
- `participants(participant_id, display_name, participant_kind, metadata_json)`：`participant_id` **是企微客户端内部的纯数字 id，长度 5、16、17 位，没有一个以 `wm`/`wo` 开头**。`metadata_json` 里只见过 `english_name`、`organization`、`mobile` 三个字段（都可能缺失）。`participant_kind` 只见过 `null` 和 `bot`。
- `conversations.conversation_type` 取值：`direct`、`group`、`document`、`system`。
- `messages.message_type` 取值和数量：`unsupported` 58（`raw_type` 有 573、31、1011、673、1023、132、1988、2101 等）、`text` 31（`raw_type` 2 或 0）、`system` 17（`raw_type` 38、1002、1022、1017、501）、`link` 2（`raw_type` 13）。另有 `payload_json`、`body_text`（可能为 null）、`media`、`message_media` 表。
- 结论：**本机会话里拿不到 `external_userid`**。上一轮「带 externalId 直接并入」在真实数据上基本不会命中，绝大多数会话都会进入待认领。这一轮必须补上可靠的匹配。

## 第一部分：本机会话 → 企微客户的身份匹配

### 1.1 同步器补充匹配线索
`wecom-sync.mjs` 导入和刷新客户时，从 `/externalcontact/get` 的结果里额外带上并存到 `lead.wecom`：`name`、`corpName`、负责人那条 `follow_user` 的 `remark`、`description`、`remark_corp_name`、`remark_mobiles`（数组）、`createtime`。已导入的老客户：在生命周期刷新那一轮顺带补齐（限速不变），不要另起全量扫描。

### 1.2 匹配器（新建 `sales-inbox/conversation-matcher.mjs`，纯函数，便于测试）
输入：一个本机会话（显示名、参与者 metadata、首条消息时间、首条「已添加你为联系人」类系统消息的时间，如有）+ 该负责人名下**尚未绑定本机会话**的 WECOM 客户列表。输出：`{ decision: 'bind' | 'suggest' | 'none', leadId?, suggestions: [{ leadId, score, reasons[] }] }`。

规则（按强度）：
1. 手机号：metadata 的 `mobile` 与客户 `remark_mobiles` 任一项规范化后（去空格、去 +86、只留数字）完全相等，且只命中一个客户 → `bind`。
2. 名称：会话显示名 / `english_name` 与客户 `remark` 或 `name` 规范化后（去空格、全半角统一、去常见后缀如「-公司名」）完全相等，且在该负责人的候选里唯一，**并且**满足下面任一佐证 → `bind`：
   - 会话最早消息或添加类系统消息时间与客户 `createtime` 相差 48 小时以内；
   - metadata `organization` 与 `corpName` 或 `remark_corp_name` 相等。
3. 只满足名称唯一、没有佐证，或者有多个候选 → `suggest`，按分数给出最多 3 个候选和中文理由（例如「备注名一致」「添加时间相差 3 小时」）。
4. 什么都对不上 → `none`。

分数和阈值写成常量放在文件顶部并加注释。**不允许用模糊相似度直接 bind**，模糊匹配只能进 `suggest`。

### 1.3 接入点
- `local-wecom-chats.mjs` 的 onboard batch 分支：现有「externalId 命中」逻辑保留；之后用匹配器判断。`bind` → 直接并入客户并写绑定；`suggest` / `none` → 进待认领，并把 `suggestions` 存进待认领记录。
- 新建持久绑定表（放进现有 identity 相关的 SQLite 表定义里）：`(tenant, source, participant_id) → lead id`，带创建方式（`mobile` / `name+time` / `name+org` / `manual-attach` / `migration`）和时间。之后同一参与者的会话直接按绑定走，不再重复匹配。认领 `attach` 时也要写这张表。
- 绑定必须在负责人一致时才生效；客户转交（handoff）后，绑定跟着客户走，不要失效。
- 待认领 UI：每条显示候选和理由，旁边有「并入这位」一键按钮（调用现有 attach）。老板视图同理。
- `scripts/migrate-customer-identity.mjs` 的 dry-run 报告里，对每个将进入待认领的旧本机客户也跑一遍匹配器，列出 `bind` / `suggest` 结果；`--apply` 时 `bind` 的直接合并，`suggest` 的进待认领并带候选。

## 第二部分：员工端自动增量采集

现在员工必须手动点「采集本机企微 → 选客户 → 同步」。改成后台自动：

- 在 `setup/employee-harness/` 里加调度：默认每 10 分钟一轮，只在工作时段（默认 08:30–21:30，可配置）运行；配置项放进员工版现有配置位置，没有就新建并写进使用说明。
- 每轮：检查企微客户端在运行且已登录、采集器空闲、办公网络检查（复用 `check-office.mjs`）、团队会话有效 → 触发一次本机采集 → 只读取 `conversation_type = 'direct'` 的会话里**上一轮之后新增或修订**的消息 → 已绑定的会话自动上传，未绑定的外部单聊按第一部分进入匹配/待认领。群聊、文档、系统会话一律跳过。
- 游标：每个会话记住已上传到的最后一条消息（`sent_at` + `stable_message_id`），存在员工本机状态文件里；采集器重建数据库或游标失效时，退回到「按批次防重全量重传最近 7 天」，靠服务端现有批次和消息 id 去重，不能产生重复消息。
- 任一前置条件不满足：本轮跳过，记录原因，**不弹窗、不刷日志**（同一原因一小时内只记一次）。
- 状态上报：每轮结束向 3083 报告本员工的最近成功时间、最近失败原因、本轮上传条数、待认领数。3083 存一张员工采集状态表，老板的「接入检查」里列出每位员工的采集新鲜度。
- 工作时段内某员工超过 2 小时没有成功采集 → 用上一轮的通知模块发一条新类型 `collection-stale` 给该员工，每人每天最多一次，同样走台账防重。
- 手动采集按钮保留，和自动采集互斥（正在跑时按钮显示「自动采集中」）。

## 第三部分：非文本消息

- 员工端读取时不再只取 `message_type = 'text'`：
  - `text`：照旧。
  - `link`：从 `payload_json` 里**防御性**解析标题和链接（字段名可能是 `title`/`url`/`description` 之类，解析不到就用 `body_text`，再不行就是「[链接]」），正文写成「[链接] 标题 URL」。
  - `unsupported`：正文写成「[非文本消息]」，并保留 `raw_type`。**不要自己猜 raw_type 对应图片还是语音**，只记录原值。
  - `system`：不作为聊天消息上传；但如果 `body_text` 含「添加」「联系人」「开始聊天」之类，取它的时间作为匹配器的「添加时间」线索。
- 服务端 `local_chat_messages` 增加 `kind` 列（`text` / `link` / `placeholder`，默认 `text`）和 `raw_type` 列，用 `ALTER TABLE` 做向后兼容迁移（表已存在时检测列再加）。`parseRows` 接受这两个字段并校验。
- 聊天展示：占位消息用灰色样式显示「[非文本消息]」。
- AI 上下文：占位消息以「[客户发送了一条非文本消息]」/「[销售发送了一条非文本消息]」进入对话，`redactConversationText` 等脱敏逻辑照常生效。
- 沟通统计：占位和链接消息计入发送/接收条数和「首次外发时间」。

## 硬性约束

- 不要碰真实数据和服务：不要读写 `D:\Documents\ChatGPT\拆解\` 下的任何东西，不要请求 127.0.0.1:3083，不要调用企微、飞书、DeepSeek 真实接口，不要启动真实的 WeComArchive。测试里用和上面真实结构一致的**合成** SQLite 归档库（纯数字 participant_id、四种 message_type、payload_json 等）。
- 不改 AI 分析、分级、日报口径、飞书上传（这些是后续任务），除非为了接入 `kind` 字段或绑定必须改的那几行。
- 不 `git push`，不改其他分支。按功能分几次提交（匹配器与绑定 / 自动采集 / 非文本消息 / 迁移脚本更新 / 文档），英文祈使句提交信息。这份说明文件也一起提交。
- 不新增 npm 依赖。
- 不要大规模重排代码格式。

## 防偷懒要求（逐条做到）

1. 不留 `TODO`、`FIXME`、占位函数、`not implemented`、空 catch。完成后 grep 并贴结果。
2. 已有 71 项测试必须继续通过。只有当已有断言编码了**本说明明确改变的行为**时才允许修改，并且在报告里逐条列出改了哪条、为什么。
3. 每个验收项都要有自动化测试，至少覆盖：
   - 匹配器：手机号唯一命中 bind；手机号命中多个不 bind；名称唯一 + 时间 48h 内 bind；名称唯一 + 公司一致 bind；名称唯一无佐证 suggest；多候选 suggest 且按分数排序带理由；只有模糊相似 → suggest 不 bind；已绑定客户不再作为候选；跨负责人不匹配。
   - 绑定表：bind 后同一参与者再次同步直接走绑定；attach 写绑定；handoff 后绑定仍有效。
   - 自动采集：前置条件不满足时跳过且一小时内同一原因只记一次；只上传 direct 会话；游标增量只传新增；游标失效回退 7 天重传不产生重复；与手动采集互斥；状态上报落库；`collection-stale` 每人每天一次。
   - 非文本：link 解析三种回退；unsupported 保留 raw_type；system 不上传但提供添加时间；旧表自动加列；占位消息计入首次外发时间。
   - 迁移脚本：dry-run 报告包含匹配结果；apply 时 bind 合并、suggest 带候选进待认领；二次 apply 无变化。
4. 最后完整运行 `node --test tests/*.test.mjs`，统计行原样贴出；沙箱跑不了就如实说明。
5. 更新 `README.md`（自动采集配置、匹配规则一句话说明）、员工版使用说明，并在 `docs/long-task/` 新增本任务进度与验收记录。

## 报告格式（中文）

1. 提交列表 `hash 标题`。
2. 改动文件清单，每个一句话。
3. 验收对照表：每条 → 测试文件与测试名 → 结果。
4. 修改过的已有断言清单（没有就写「无」）。
5. 完整测试统计行。
6. TODO/FIXME grep 结果。
7. 没做完或有意不做的部分及原因、上线前需要人工确认的事项。
