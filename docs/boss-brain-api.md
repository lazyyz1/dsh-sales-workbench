# 老板大脑与指令接口（V1.1 已部署）

据[线上现状](CURRENT-STATUS.md)，`9a15d54` 已为同一名单内的 4 位显式老板启用 4B 四项只读工具、4C AI 公司大脑和 4D 交办发起功能。三者代码默认关闭，4B 团队范围（`TEAM`）线上仍关闭。销售接收与办理交办按[销售侧契约](sales-v2-mobile-api.md#上级交办)独立验权。

2026-12-29 主工作台已部署 `f0e4590`。语音输入、四阶段进度、受控批量拟稿及限频保护已上线。新增的四项飞书开关 `DSH_BOSS_DAILY_BRIEF_PUSH`、`DSH_BOSS_DAILY_BRIEF_AI`、`DSH_FEISHU_BOSS_BRAIN` 和 `DSH_FEISHU_BOSS_DIRECTIVES` 默认关闭，本次部署未开启。

沿用[公司登录](office-feishu-identity.md)与[销售看板权限](sales-v4-accounts.md)。本契约独立于移动端 `API_CONTRACTS`。旧看板的 `board` 和 `departments` 维持只读。4C 由 Core 保存本人对话，按需调用模型和进程内工具。完整看板的电脑及手机浏览器可按授权显示「AI 公司大脑」和「我下发的交办」。老板可手工或通过问答起草，在确认卡编辑、下发、撤回，在问答中追查进度和回执。只有人工确认下发才会对销售可见并进入飞书个人卡投递流程。

## 认证与传输

- Core 使用进程环境变量。大脑要求 `DSH_BOSS_BRAIN=1` 和 `DSH_BOSS_BRAIN_EMPLOYEES`，老板指令另用 `DSH_BOSS_DIRECTIVES=1` 和 `DSH_BOSS_DIRECTIVES_EMPLOYEES`。名单为逗号分隔的工作台员工稳定键。缺失、空、含非法项或本人未命中时返回 404。
- 办公网关和 Core 独占 `DSH_BOSS_BRAIN_PROXY_TOKEN`，仅允许 32 至 256 位字母、数字、下划线或连字符。不得复用销售代理、录音、跟进桥或 Work Pulse 凭据。网关转发员工 Cookie、可选的 `x-boss-brain-context` 和必要的正文类型，另加内部服务头 `x-office-boss-brain-auth`。缺少可用代理配置或连接失败返回 503 `UPSTREAM_UNAVAILABLE`。不走个人 Harness、会话宽限或重定向。销售可信入口在进程内分发。
- 浏览器仅凭唯一有效的 `sales_workbench` 登录，不接受 Authorization。POST、PATCH、DELETE 必须携带与固定 HTTPS 入口一致的原始 Origin，拒绝跨站请求。JSON 正文上限 16 KiB，DELETE 可以无正文。所有响应均为 `Cache-Control: private, no-store` 和 `X-Content-Type-Options: nosniff`。
- Core 逐次核验当前应用、租户、在职状态、销售资格及任期、显式老板配置和两项看板权限的 ALL 范围。拒绝销售视图、仅汇总、已撤权或待重新登录的会话。响应前复核原会话、权限版本、开关和北京时间 22 点业务日。客户端不得指定 `teamId`。

## 语音输入（已上线）

`POST /api/boss-board/v1/brain/voice-transcribe` 沿用大脑权限、同源写保护和返回前复验。无查询参数，直接提交 PCM WAV（`audio/wav`、`audio/wave` 或 `audio/x-wav`），上限 2 MiB + 4096 字节，0.15–65 秒。成功返回 200 JSON `{schemaVersion:1,text,durationSec}`。文本最多 1000 字符，仅供填入输入框。服务端仅在内存处理，不写日志、会话、录音、日报或客户档案。

配置 `DSH_SALES_DOUBAO_ASR_KEY` 后默认使用 `DSH_VOICE_INPUT_MODE=flash`，可用 `DSH_VOICE_INPUT=0` 关闭。切换到 `auc` 需要现有 HTTPS 销售网关，临时取音链接只在本次识别期间有效。两入口按租户和员工共用每进程每 60 秒 12 次限制。错误为 400 `VOICE_INVALID_AUDIO`、413 `VOICE_TOO_LARGE`、415 `UNSUPPORTED_MEDIA_TYPE`、422 `VOICE_EMPTY`、429 `RATE_LIMITED`、503 `VOICE_UNAVAILABLE`（含沙箱和暂停）或 `VOICE_ASR_UNAVAILABLE`。

## 接口

下表相对路径统一以 `/api/boss-board/v1` 为前缀。

| 方法 | 路径 | 授权通过后的响应 |
| --- | --- | --- |
| GET | `/brain/meta` | 200，`schemaVersion=1`、`enabled=true`、登录上下文标记 `contextId`、`scopeLevel=ALL`、配置标记 `modelConfigured`、已挂载部门 `departments`、获准工具 `tools` 和 `quickPrompts`。另含语音开关 `voiceInputEnabled` 与进度开关 `turnProgressEnabled`。配置标记不表示模型服务可调用 |
| GET | `/brain/progress/:clientRequestId` | 200，返回本轮真实可验证阶段进度（Wave 3 已上线，见下文）；无匹配或非本人返回 404 `NOT_FOUND` |
| GET | `/brain/conversations` | 200，`schemaVersion=1` 和 `conversations`。本人最近更新的 20 条有效会话，各含 `id,title,updatedAt,turnCount` |
| GET | `/brain/conversations/:id` | 200，`schemaVersion=1`、`conversation` 与按写入顺序排列的 `turns`。每条含 `id,requestId,role,content,createdAt,payload`，助手轮次保留原结构化响应，用户轮次的 payload 为 null |
| DELETE | `/brain/conversations/:id` | 200，`{"ok":true,"deleted":true}`，仅删除本会话、轮次和请求 |
| POST | `/brain/chat` | 200，返回本轮回答与服务端核验的数据，见下文 |
| GET | `/directives` | 200，`{items}`。只列当前租户、本人当前任期发起的交办，按更新时间倒序。可选单值筛选 `id, status, department, assigneePersonId` |
| POST | `/directives/draft` | 200，创建未确认草稿，版本 1，卡片版本 0 |
| PATCH | `/directives/:id` | 200，局部编辑本人草稿 |
| POST | `/directives/:id/confirm` | 200，仅从草稿下发，记录确认时间，卡片版本 1 |
| POST | `/directives/:id/cancel` | 200，取消本人草稿、已下发或已接受的交办。取消草稿不写确认时间 |

大脑会话编号为 1 至 128 个字母、数字、下划线或连字符。交办编号为 `DIR-` 加 24 位小写十六进制。未登记的子路径返回 404。销售接收与回执见[销售交办接口](sales-v2-mobile-api.md#上级交办)。

参数错误返回 400 `INVALID_ARGUMENT`，登录失效返回 401 `LOGIN_REQUIRED`，权限或来源不符返回 403 `FORBIDDEN_SCOPE`，方法错误返回 405 `METHOD_NOT_ALLOWED`，超限返回 413 `BODY_TOO_LARGE`，格式不支持返回 415 `UNSUPPORTED_MEDIA_TYPE`。

## 交办写入与状态

- `GET /brain/meta` 增加布尔字段 `directivesEnabled`，按当前老板及交办开关实时计算。仅为 true 时附带本公司当前可选执行人 `assignees: [{personId, name}]`。选人和写入共用销售资格规则，提交时重新核验。姓名均脱敏，缺失为 null。手工表单生成未绑定客户的草稿，关联客户的卡片可从原客户入口下钻。
- 仅完整看板且该字段为 true 时挂载交办。交办请求同样回传 `X-Boss-Brain-Context` 并校验。换人、退出、401/403、纯汇总均清除交办状态。确认卡只使用当前本人列表的版本，全面勿扰须勾选且仅允许内部核查。
- 老板及销售的交办投影增加 `issuerName` 和 `assigneeName`，按人员目录展示脱敏姓名，人员已删除或姓名缺失为 null。

- 写请求均为 JSON 对象，禁止查询参数、未知字段和指定发起人。每次必传 1 至 128 字且无首尾空白的 `idempotencyKey`。除创建外必传正整数 `expectedVersion`。同一租户、部门、操作者、操作及键下，同参返回原成功响应，异参返回 409 `IDEMPOTENCY_CONFLICT`。提交前重新验权。每次变更版本加一，确认后的每次变更也递增卡片版本。
- 创建必传 `assigneePersonId, actionType, title, instruction`，标题 1–120 字，内容 1–2000 字。可选 `department`（默认且仅支持 sales）、`priority`（normal 或 high）、`dueAt`（Unix 毫秒）、`conversationId`（本人有效对话的弱关联）、`contextKind, contextId, purchaseItemId, channel`。编辑可改除部门和对话外的业务字段，可空字段传 null 清除。
- 不绑客户时省略上下文和购买事项。绑定时成对传 `contextKind=sales.customer` 和 `contextId`，两类交办都要求执行人是本公司跟进池内客户的当前主责。不得把联系要求写成内部核查。内部核查 `internal_check` 的渠道须为空。对客跟进 `customer_followup` 仅允许符合购买事项、渠道及联系限制的安排。渠道可为 wechat、phone 或 any，未指定按 any 校验，拒电时须明确选择 wechat。
- 确认时在写事务内复验执行人任期、客户和限制。全面勿扰和旧 D 级禁止对客跟进，仅可内部核查，确认须额外传 `ackContactRestricted: true`。此确认不能解除禁联。取消只需公共写参数。删除关联对话不删除交办。
- 成功写入返回 `{directive}`。列表项与写响应都含 `id, department, issuerPersonId, assigneePersonId, conversationId, title, instruction, priority, dueAt, actionType, channel, purchaseItemId, contextKind, contextId, contextLabel, restrictionSnapshot, status, cancelReason, receiptText, version, cardVersion, overdue, createdAt, confirmedAt, acceptedAt, completedAt, cancelledAt, updatedAt, actionLinks`。时间为 Unix 毫秒，未发生为 null。仅已下发或已接受且超过期限才标为逾期。客户标签脱敏，限制快照含 `fullDnd, contactRestricted, blockedChannels, warnings`。链接仅作导航，打开后须独立验权。
- 不存在或无权操作返回 404 `DIRECTIVE_NOT_FOUND`。409 包括版本冲突 `DIRECTIVE_VERSION_CONFLICT`、非法迁移 `DIRECTIVE_INVALID_STATE`、无效执行人 `DIRECTIVE_ASSIGNEE_INVALID`、客户或事项无效 `DIRECTIVE_CONTEXT_INVALID`、禁联 `DIRECTIVE_DND_BLOCKS_FOLLOWUP`、未确认警示 `DIRECTIVE_DND_ACK_REQUIRED`、渠道或联系内容受限 `DIRECTIVE_CHANNEL_BLOCKED`。
- **受控拟稿限频与未确认草稿积压保护（Wave 1 已上线）**：`POST /directives/draft` 与 `directives_draft_v1` 共享按 `(tenant_key, issuer_person_id)` 的滑动窗口限频（默认 10 分钟 20 条，可由 `DSH_BOSS_DIRECTIVES_DRAFT_RATE_LIMIT`、`DSH_BOSS_DIRECTIVES_DRAFT_WINDOW_MS` 调整）及按本任期的未确认草稿积压上限（默认 30 条，可由 `DSH_BOSS_DIRECTIVES_DRAFT_BACKLOG_LIMIT` 调整）。超限分别返回 429 `RATE_LIMITED` 和 429 `DIRECTIVE_DRAFT_BACKLOG_LIMIT`。已成功草稿的同键同参幂等重放不消耗额度且不受限频/积压阻断；确认或取消旧草稿即释放积压槽位。老板端受控批量拟稿单批最多 5 项、逐项独立幂等键，全面勿扰客户仅限内部核查且严禁批量确认。`directives_draft_v1` 遇到上述 429 时不转 503，而是将错误码透传给编排层并保留本轮已成功的先序草稿。

### 拟稿与飞书投递保护（本地候选）

- 批量拟稿遇到 HTTP 408、网络中断或 5xx 时保留原请求和幂等键。原键重试再次超时，结果仍为未知。
- 飞书预览卡上的执行人或客户身份缺失、脱敏或与当前资料不符时，只能取消或转网页确认。旧库首次增加 `web_only` 时，待处理卡仅保留原取消令牌的哈希。已处理卡的回执不变。
- 飞书明确拒绝权限（HTTP 403 或 HTTP 200 携带权限拒绝码，如 `99991672`）且没有送达迹象时，四条通道均停止自动重试。简报、私聊回复及其父任务记为 `blocked`，交办首发和逾期提醒沿用 `failed` 并停止调度。权限拒绝原因只写入内部投递记录。请求中断、5xx 或可能已有消息编号时保留 `unknown`，不自动重发。

## 飞书个人交办卡

- 确认时在同一事务入队。仅老板本人已确认的交办可返回 `deliveryStatus`，取值为 `pending`、`sending`、`sent`、`failed`、`unknown` 或 `unmapped`。历史交办无队列记录时省略。幂等重放返回原响应，最新状态以列表为准。销售端不返回投递状态，两端均不返回收件标识、消息编号、幂等发送码或错误详情。
- 仅按本租户、执行人和实际通知应用查询个人映射。应用未配置或映射不符时显示“站内已达，飞书未绑定”，不向群聊或替代身份发送。应用配置沿用销售通知设置。启用 `DSH_BOSS_DIRECTIVES=1` 后重启 Core 才注册 15 秒轮询，关闭开关、只读和沙箱模式均阻断外发。
- 首发前复验本人、任期、业务范围及收件映射。明确失败按退避重试，最多 3 次。超时、缺有效消息编号或首发租约过期标记为 `unknown` 并记录事件，须人工核对。已发卡按原消息编号更新，`sent` 表示已取得消息编号，卡片版本仍可能待同步。首发尝试与更新失败共用计数，计数达到 6 时停止自动更新。
- 卡片仅展示脱敏摘要，要求最多 400 字，完成回执最多 300 字。取消后仅显示原因。直达按钮只使用已配置的 HTTPS 域名和交办编号，打开后按当前会话重新验权。

## 22:05 确定性经营简报私聊推送（Wave 1 已部署，默认关闭）

- 独立开关 `DSH_BOSS_DAILY_BRIEF_PUSH=1` 与白名单 `DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES` 同时启用且非只读/非沙箱时，Core 注册 15 秒轮询，于每晚北京时间 22:05 起向合资格显式老板投递刚结束业务日的确定性 Card 2.0 简报（`aiCalls: 0`，含全池/在池双口径上传率与未知保留）。
- 投递记录持久化于 `boss_daily_brief_deliveries`（`pending / sending / sent / failed / unknown / unmapped / blocked` 七态），跨午夜重试固定原目标业务日与 `send_uuid`，默认次日北京时间 10:00 截止补发窗口。租约过期或含糊回执转 `unknown` 停止自动重发，发前实时复核权限、任期、白名单与飞书个人映射。
- **可选全公司公共 AI 短评（Wave 2 已部署，默认关闭）**：独立开关 `DSH_BOSS_DAILY_BRIEF_AI=1` 开启时，仅基于白名单脱敏的全公司 `ALL` 汇总指标生成 1–2 句（10–180 字）简短提示，按 `(tenantKey, businessDate, 'ALL', aggregateHash)` 跨老板复用缓存，绝不混入人名、交办、客户明细或个体隐私。走独立日限额 `boss-daily-brief-ai-usage`（默认 10 次/日，可通过 `DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT` 调整，不扣老板个人 120 次/日大脑额度）及 Core 全局健康熔断；数字、未知不报零与人名/联系方式校验不通过或超过 10 秒硬超时时静默省略短评，不阻断确定性简报投递。

## 飞书私聊老板大脑与交办（Wave 2 已部署，默认关闭）

- 独立开关 `DSH_FEISHU_BOSS_BRAIN=1` 与白名单 `DSH_FEISHU_BOSS_BRAIN_EMPLOYEES`（均纳入 `brainSwitchHash`）同时启用且非只读/非沙箱时，Core 启用独立 1 秒队列 `feishu-boss-dm` 承接老板在飞书与机器人的一对一私聊只读问数；关闭或未命中白名单时原有普通飞书机器人能力与回落逻辑保持不变。
- `channel-auth.mjs` 统一管理 `web_boss`、`daily_brief`、`feishu_dm_readonly` 和 `feishu_directive` 四类渠道授权。飞书私聊严格按 `(feishuTenant, feishuAppId, feishuOpenId)` 三元组精确匹配在职显式老板并实时核验 `sales_epoch`、`boss:board(ALL)`、`sales:board:read(ALL)` 与 `customers:read`，严禁降级到 `union_id`/`user_id`。
- 消息经 `feishu_boss_dm_tasks` 异步入队并快速 ACK，推理与回复独立于普通机器人事件流；未获下述私聊拟稿授权时仅开放只读工具（名录、客户检索带姓名指纹，枚举与执行双重拒绝 `directives.draft.v1`）。回复以 Card 2.0 卡片发送，经营数字仅由程序依据已核实工具结果拼装，含数字的模型自由文本会被服务端兜底替换；发前实时复验资格、映射与租约，超时且有本轮真数时按降级卡片回复，未知回执或回复租约过期转 `unknown` 停止自动重发。
- 会话历史按 `(channel='feishu_dm', channel_app_id, channel_chat_id)` 与网页会话隔离，仅续接同业务日最近 6 条消息（约 3 组问答）；与网页大脑共享按 `(tenant_key, person_id)` 的单并发租约与每日默认 120 次提问额度，并通过 `brain_budget_charges` 账本防止跨进程重启接管同一 `request_id` 时重复扣费。离职、停用、移出销售、换任期、换租户或删人触发器同步清理并阻断待处理私聊任务。
- **飞书私聊交办预览卡与短锁本人确认（Wave 3 已部署，默认关闭）**：仅在 `DSH_FEISHU_BOSS_DIRECTIVES=1`、`DSH_FEISHU_BOSS_BRAIN=1` 与 `DSH_BOSS_DIRECTIVES=1` 同时开启，且本人同时命中 `DSH_FEISHU_BOSS_BRAIN_EMPLOYEES` 和 `DSH_BOSS_DIRECTIVES_EMPLOYEES` 两份名单时，才开放 `feishu_directive` 渠道与私聊拟稿。拟稿回复以 Card 2.0 预览卡发送（禁止转发，30 分钟有效，确认与取消按钮各持独立随机令牌，库内仅存哈希）；全面勿扰客户预览卡不渲染确认按钮，仅引导回网页端二次确认，伪造确认由服务端 `DIRECTIVE_DND_ACK_REQUIRED` 拒绝。
- 卡片点击回调在 `feishu-card-events.mjs` 最外层事件事务显式使用 `busyTimeoutMs=800` 短锁，严格保持 HTTP（验签+AES 加密+Token）与 WS 信任隔离；逐项核对 `tenantKey + appId + operatorOpenId + issuerPersonId + issuerEpoch + openMessageId + directiveId + expectedVersion + action + expiresAt` 十项绑定并经专用草稿接口 `confirmDraftFromCard` / `cancelDraftFromCard` 断言 `status='draft' AND confirmed_at IS NULL`（绝不误撤已下发或已接单交办）。回调内零网络 I/O 并立即返回 Toast；预览卡终态刷新由独立 5 秒轮询 `feishu-boss-draft-patch` 异步 PATCH（最多重试 3 次，失败绝不重跑确认或重发销售个人卡），离职触发器同步阻断待确认预览卡。

## 可验证真实阶段进度（Wave 3 已上线）

- `/brain/meta` 返回 `turnProgressEnabled` 布尔字段。网页端仅在明确为 `true` 时于 `POST /brain/chat` 附带可选预关联标识 `clientRequestId`（8 至 128 位字母、数字、下划线或连字符，不参与幂等哈希，绝不作为授权凭证）并轮询 `GET /brain/progress/:clientRequestId`（无查询参数，响应 `private, no-store`）。
- 进度查询走完整老板大脑鉴权（`touch=false` 不续期不写库）并在读取前后双复验 `reverify()`，不调用模型、不消耗每日 120 次额度。仅按进程内真实编排埋点返回封闭枚举阶段（`verifying_scope`、`planning`、`calling_tools`、`synthesizing`）与注册表工具标题（`toolId, department, title, status`），严禁定时器伪造或透出提问原文、模型推理、原始工具参数、客户信息、经营数字或未确认草稿。
- 失权、切日、换 `contextId`、中止或查他人/已清理 ID 时返回 401/403/404；前端遇 404 绝不清空当前正常会话，取消或切换会话时立即中止轮询并丢弃迟到响应。

## 对话与幂等

纯汇总入口及 `boardSummaryOnly` 不探测大脑。完整看板只在 meta 返回 200 且明确启用后显示标签。刷新、切换统计周期或从后台恢复时，重新核验后才展示原会话。换人、授权版本改变、进入汇总或收到 401/403 时取消请求，清除本地列表、轮次及草稿。对话内容不写浏览器持久存储。

`contextId` 为会话与授权版本的不可逆摘要（64 位小写十六进制）。看板在后续历史、删除及问答请求中用 `X-Boss-Brain-Context` 回传，网关透传。Core 在原鉴权基础上比对，标记不符返回 403，避免另一标签页换号后提交旧草稿。该请求头仅作附加前置条件，不能替代登录凭据。既有未携带标记的调用仍须完成全部鉴权。

4C 接口不接受查询参数。`POST /brain/chat` 只接受 JSON 对象，必填非空字符串 `message`（1 至 1000 字）与 `idempotencyKey`（8 至 128 字）。续聊另传 `conversationId`，规则同路径编号。一次成功写入一对用户和助手轮次，时间字段 `createdAt,updatedAt` 使用 Unix 毫秒。没有已完成轮次的会话不出现在列表。

返回字段为 `schemaVersion=1, conversationId, turnId, requestId, answer, degraded, dataAsOf, toolTraces, cards, drilldowns, draftDirectives`。其中 `turnId` 为助手轮次编号，`draftDirectives` 为本轮服务端实际创建的 0 至 2 个老板侧交办对象，结构同手工起草返回的 `directive`。忽略模型提供的对象及编号。助手轮次的 `brain_turns.payload_json` 和幂等响应保留生成时的快照。聊天返回时立即按编号合并到本人面板，历史气泡按编号引用当前列表，编辑、确认和撤回后两处使用同一版本。历史快照不赋予操作权限。

- `answer` 仅作文本展示，不解释为 HTML 或可执行链接。经营数字以 `cards[].data` 为准。每张卡含工具编号、标题、状态、覆盖情况、观察时间和口径提示，未知保留 null。`toolTraces` 记录本轮成功取得数据的工具及指标版本。`dataAsOf` 为最后一项真数的 ISO 时间，无数据为 null。
- 每个 `toolTraces[]` 项包含 `toolId, department, title, status, asOf, metricVersion, coverage`，部门与工具标题取自大脑工具注册表。
- 正常与降级回答使用同一投影。`sales.customers.search.v1` 卡片的 `data` 含 `totalMatched, returnedCount, truncated, items`。每行仅含 `customerId, displayName, organization, grade, stage, ownerName, uploadStatus, overdue, contactRestricted, fullDnd`。文本沿用工具脱敏，含标记或可疑指令的姓名用星号遮蔽。未知上传状态保留 null，截断时显示总数和实际返回数。
- `drilldowns` 仅含服务端校验并去重的 `target, webHref, harnessHash, label` 和客户目标的 `ref`。客户来自检索实际返回项，标签取「查看客户：」加脱敏显示名和已有评级，待评省略等级。汇总对应「查看团队日报」，同批对应「查看销售团队」。模型文案不参与生成。客户端只允许三种目标及与之匹配的同源路径和 Harness 哈希，下钻入口独立复验。
- 只读问答遇到模型故障且已有本轮真数时，复验通过才返回 200 和 `degraded=true`，显示“AI 总结暂时繁忙，已为你拉出本轮实时只读数据”。失权或跨北京时间 22 点一律中止，返回 403 `FORBIDDEN_SCOPE`，不返回数据卡。
- 历史按租户、本人、销售任期与授权版本隔离。Core 另从服务配置文件核实显式老板角色，文件无法核实时拒绝。会话不存在、已过期、属于他人或授权版本不匹配返回 404 `NOT_FOUND`。停用、换租户、离职或删除人员时清除三表对应数据。最后成功对话后保留 30 天，启动及每小时分批清理。
- 同一老板跨会话仅允许一条进行中请求，冲突返回 409 `BOSS_BRAIN_BUSY`。租约 45 秒，认领前及定时清理时回收，旧令牌无法写回。同一请求键更换消息或会话返回 409 `IDEMPOTENCY_CONFLICT`。同参成功响应仅在同一业务日、同一授权下重放，不重复计费。切日后旧键返回 403，需重新提问。

## 模型与限额

进程环境按 `DSH_BOSS_BRAIN_MODEL`、`DSH_OFFICE_DEFAULT_MODEL`、当前工作台模型、`deepseek-flash` 顺序选择，跳过停用型号。非流式请求最多 4 轮、8 次工具调用，每条工具消息上限 24 KiB，携带同一业务日最近 6 条消息（约 3 组问答）。每次上游请求 JSON 上限 96 KiB，输出上限 2048 token，整轮共用 35 秒截止信号。

每老板每上海业务日默认 120 次提问，使用 `DSH_BOSS_BRAIN_DAILY_LIMIT` 设置非负整数。删除历史不返还额度。每次模型往返独立计入 Core 全局用量和熔断，不扣手机销售额度。额度耗尽返回 429 `BOSS_BRAIN_RATE_LIMITED`。暂停、沙箱及熔断返回 503 `BOSS_BRAIN_PAUSED`。模型未配置或模型失败且无可用数据时返回 503 `BOSS_BRAIN_UNAVAILABLE`。

## 交办工具

仅当大脑和交办两个开关及对应名单都允许本人时，`/brain/meta` 和模型函数列表才包含以下两项，快捷问题追加「我安排的交办谁完成了？」。两者均属 `directives`，要求 `boss:board` 的 ALL 范围和原大脑完整授权。参数为封闭对象，拒绝额外字段、原型键和 `teamId`。交办授权纳入会话授权版本，失去权限后不再提供原会话、上下文和重放。模型没有编辑、确认、撤回、接收、完成或发送工具。

### directives.draft.v1

`directives_draft_v1` 的类型为 `draft`。老板明确要求交办时，模型先调用 `sales_roster_v1`，涉及客户再调用 `sales_customers_search_v1`。服务端校验本轮实际返回的员工编号、客户编号及主责对应关系，再复验身份，由交办总线独立事务核对当前资格、归属和联系限制。

- 必填 `assigneePersonId`、`actionType`（internal_check 或 customer_followup）、`title`（1 至 120 字）、`instruction`（1 至 2000 字）。可选 `department` 固定 sales，默认 sales。可选 `priority` 为 normal 或 high，默认 normal。可选 `dueAt` 为正整数 Unix 毫秒，最大 8640000000000000。
- `channel` 可选 wechat、phone、any，内部核查必须省略。关联客户时成对提供 `contextKind=sales.customer` 与 `contextId`。检索出该执行人名下全面勿扰客户时不得丢弃关联。对勿扰客户尝试跟进返回工具错误 `DIRECTIVE_DND_BLOCKS_FOLLOWUP`，仅可保留原客户改拟内部核查，老板确认仍须 `ackContactRestricted=true`。
- 单次问答最多尝试两次，失败也占次数。第三次返回模型内部错误 `DRAFT_LIMIT_REACHED`。服务端绑定本次会话和保留的幂等键 `brain-draft:<requestId>:<序号>`。草稿为 `status=draft`、`confirmedAt=null`，模型只收到拟定结果和勿扰标记。成功提示由服务端生成，最后一轮成功拟定也可直接展示确认卡。
- 草稿创建后发生撤权、切日、请求中止、模型故障或保存失败时，清理本轮仍为未确认草稿的记录、关联事件和幂等键。进程中断后通过过期租约及保留键回收。已确认或已取消的交办保留。删除已完成的问答不删除交办。

### directives.status.v1

`directives_status_v1` 的类型为 `read`。在公共只读快照中按当前租户、发起人本人、当前销售任期隔离。可选 `assigneePersonId` 和 `department=sales` 限定统计范围。可选 `status` 为 all（默认）、open、draft、dispatched、accepted、completed、cancelled 或 overdue。可选 `limit` 为 1 至 20 的整数，默认 10。

- 结构化卡片的 `data.counts` 含 `total, draft, dispatched, accepted, completed, cancelled, overdue`，不受状态筛选或列表截断影响。进行中为 dispatched 加 accepted，逾期为进行中且截止时间早于快照时间的子集。覆盖本任期全部日期，不能从更新时间推断今天下发的数量。
- `totalMatched` 为状态筛选后的总数，`returnedCount` 为实际返回数，`truncated` 表示未列全。`items` 按更新时间倒序，每项仅含 `id, department, title, assigneePersonId, assigneeName, actionType, contextLabel, status, overdue, dueAt, receiptText, cancelReason, feishuDeliveryStatus, updatedAt`。没有投递记录时投递状态为 null。姓名、标题、客户标签与回执遮蔽联系方式及可疑指令，不返回要求正文、飞书身份或消息编号。超出模型消息预算时缩短发给模型的列表并重标截断，保留卡片及权威计数。

## 销售只读工具

`/brain/meta` 不执行大脑工具查询。当前挂载 `sales`，每项公开 `id`、`modelToolName`、`department`、`title`、`description`、`kind`、`permission`、`scopes`、`sensitivity`、`metricVersion`。六项均为 `read`、`sales:board:read`、`["ALL"]`。同批未获批时只列五项。

| 内部 ID | 模型函数名 | 查询边界 |
| --- | --- | --- |
| `sales.summary.v1` | `sales_summary_v1` | 今日、本周、本月汇总。工作号仅有部分指标，预约阶段为当前库存 |
| `sales.cohort.v1` | `sales_cohort_v1` | 上个完整业务日的企微同批，全公司去重 |
| `sales.focusCustomers.v1` | `sales_focus_customers_v1` | 当前 S/A 管道、阶段、逾期和七天截图提示 |
| `sales.workItems.v1` | `sales_work_items_v1` | 当前工作事项，未获同批审批时该分类关闭 |
| `sales.roster.v1` | `sales_roster_v1` | 按可选姓名 `query` 查询当前同租户在职销售 |
| `sales.customers.search.v1` | `sales_customers_search_v1` | 仅跟进池、公司归属校验通过且主责有效的客户。按客户姓名或机构名查询，返回总数、截断标记和最多 20 条摘要 |

4B 双凭据接口继续独立校验 `DSH_SALES_READ_TOOLS*`。4C 使用大脑开关、名单与原始 Cookie 身份。两者共用全公司授权、业务时钟、快照与四项投影。4C 在快照前、快照内及退出后复验，失权、切日或范围版本变化均丢弃结果。工具只接受对象参数，禁止额外字段、原型键与任何层级的 `teamId`。

客户检索可传 `query`（1 至 60 字）、`grades`（S/A/B/C 去重）、`ownerPersonId`、`overdueOnly`、`limit`（1 至 20，默认 10）、`uploadState`（默认 all，可选 uploaded、unuploaded、waived）和 `cohortDate`（已完成业务日）。姓名和机构名先遮蔽连续 11 位及以上数字再匹配。列表不记录详情查看，打开下钻后由详情入口独立验权和审计。

- 普通查询沿用列表的截图、录音、已核 MD 与粘贴口径。材料表缺失且无已知材料时，上传状态为 null，依赖上传状态的筛选不可用。
- 指定同批业务日后按进线后证据重算，有依据含有效速记，仅尝试与暂无依据归入未上传。时间待核单列为 `timePending`，有效豁免仅在处置生效时单列。未上传不代表未联系。
- 同批汇总、工作事项中的同批分类与同批检索均受 `bossCohortEnabled` 控制。未获审批、缺进线源或覆盖不足时，同批检索的 `status` 和 `coverage.cohort` 均为 `unavailable`，数量及截断标记为 null，名单为空。
- `contactRestricted` 含渠道及事项限制，`fullDnd` 表示全面禁联。只依据结构化限制和既有规则，不以检索结果或未复核的再联系许可放行任何对客操作。
