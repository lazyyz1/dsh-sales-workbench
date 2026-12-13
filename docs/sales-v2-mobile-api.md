# 手机端客户与草稿接口（M4 / M5）

网关向销售核心透传手机 Bearer、查询串、请求方法和 Content-Type，响应保留状态码与 `Cache-Control: no-store`。Bearer 方案名不区分大小写，之后为一个空格、小写 `dsh_m_` 和 43 个 base64url 字符。客户、截图与签名接口使用 `sales_wecom` 会话，企业身份取自已核验的绑定。红线接口也接受 `boss_feishu`。

工作台当前租户须有效且与员工 `actor.tenantId` 一致。客户卡显式设置的 `tenantKey` 须与工作台一致。历史卡缺少此字段或值为 null 时，服务端按当前负责人 ID 查询人员目录的飞书租户；全范围销售也适用。列表在分组计数和分页前剔除越界及无法证明归属的卡。跨公司、跨租户或无法证明归属的客户，按 ID 或企微号读取、写入、成交、交接和侧边栏军师都返回 404 `CUSTOMER_NOT_FOUND`。同公司同事的客户可以读，写入返回 403 `READ_ONLY`。会话与当前工作台租户不符时，客户入口（含列表、军师）同样返回 404；朋友圈草稿和签名入口返回 403 `MOBILE_SCOPE_FORBIDDEN`。

| 方法与路径 | 查询参数或 JSON 请求体 | 200 返回 | 主要错误 |
|---|---|---|---|
| `GET /sales/m-api/customers` | 可选 `scope, planBucket, focus, bucket, stage, grade, q, ownerId, wecomAccount, tag, targetOnly, cursor, limit, asOf` | `{asOf, counts, planCounts?, items: Card[], nextCursor}` | 400 `INVALID_ARGUMENT / CURSOR_INVALID`，403 `MOBILE_BOARD_FORBIDDEN` |
| `GET /sales/m-api/customers/by-external` | 必填 `corpId, externalId`，按 `weComCustomerId` 定位 | `Detail` | 400 `INVALID_ARGUMENT`，404 `CUSTOMER_NOT_FOUND` |
| `GET /sales/m-api/customers/:id` | 路径中的客户 ID | `Detail` | 404 `CUSTOMER_NOT_FOUND` |
| `POST /sales/m-api/customers/:id/crm` | `{version, patch}` | `{version, customer: Card}` | 400 字段或组合无效，404 超出范围，409 版本或业务冲突，413 体积超限 |
| `POST /sales/m-api/customers/:id/crm/suggestion` | `{version, decision, signature, wakeAt?, dealId?}` | `{version, customer: Card}` | 同上，另有 409 `NO_SUGGESTION / SUGGESTION_CHANGED` |
| `POST /sales/m-api/customers/:id/deals` | `{version, requestId, amount, paid?, date?, product?}` | `{deal: {id, amount, paid, date, product}, version, customer: Card}` | 400 参数错误，404 客户不可见或不可写，409 版本、幂等键冲突或未迁移，413 正文超限 |
| `GET /sales/m-api/wecom/jssdk-sign` | `url`，当前企微页面的完整 HTTPS URL，去除片段后作为一个查询参数编码 | `{corpId, agentId, timestamp, nonceStr, signature, agentSignature}` | 400 URL 无效，401/403 会话或绑定无效，409 `SANDBOX_BLOCKED` 沙箱拦截企微读取，502 企微请求失败，503 公开地址未配置 |

### 手机成交登记

先向 `/deals` 登记成交。服务端在同一事务内确认成交、把 crmV2 更新为 `won` 并保存回执。成功即可进入交接草稿，无需再向 `/crm` 传 `dealId`。

- `version` 取客户详情版本。`requestId` 必填，限 1–128 个 ASCII 字母、数字、下划线或短横线。新键遇到旧版本返回 409 `VERSION_CONFLICT`，顶层含当前 `version`。
- `amount` 为正数，单位元。金额与收款均沿用 PC 的小数校验（最多两位），收款不得超过成交金额。`paid` 默认为 0。`date` 省略时取上海当天，显式日期为有效的 `YYYY-MM-DD` 且不得晚于当天。`product` 默认空串，按 PC 规则整理空白并截至 40 个字符。
- 在仍有读写权限的前提下，同一客户、同一键和相同成交字段重试返回首次的成交、客户卡和版本，跨日重试沿用首次成交日期。同键提交不同的有效成交字段返回 409 `DEAL_REQUEST_CONFLICT`。

### 企微 JS-SDK 签名

`url` 必须位于工作台公开 origin 的 `/sales/m` 或其子路径。保留原始查询串的顺序和转义。签名返回的 `timestamp` 以秒为单位，两种签名共用 `timestamp` 和 `nonceStr`。服务端从会话的已核验绑定确定企业、从工作台配置确定应用，获取票据前和返回结果前复核授权。调用者不传 `corpId` 或 `agentId`。无效地址返回 `INVALID_ARGUMENT`，会话错误沿用手机会话码，验权期间撤权返回 `FORBIDDEN`，企微失败返回 `WECOM_UPSTREAM_ERROR`，公开地址缺失返回 `WECOM_UNCONFIGURED`。

## 列表与翻页

证据分页使用独立游标，见下方「证据、截图与红线」。

- `scope` 默认 `mine`，只列本人负责的客户；`scope=all` 列同公司全部客户，他人客户只读。`ownerId`、`wecomAccount`（`corpId:userId`）、`tag`、`targetOnly` 进一步筛选。
- `planBucket` 取 `all / late / today / wait / done / stop`，按跟进计划分组，返回 `planCounts`，卡片另带 `planBucket, planSummary, organization, wecomAccount`。计划冲突按本人全部安排计算，不受搜索和工作号筛选影响。`scope=all` 时，查看他人的计划会留痕。
- `focus=saPipeline` 只给看板会话（`boss_feishu` 且显式配置看板角色），返回在职销售名下的 S/A 重点客户，叠加 `bucket=P1_OVERDUE` 为其中逾期的客户。其他会话返回 403 `MOBILE_BOARD_FORBIDDEN`。`focus` 不能和 `planBucket` 同时用。
- 未迁移的旧客户在普通列表里只读展示，不进计划分组和重点名单。
- `stage` 支持 `new / contacting / proposal / appointed / sleeping / lost / won`。`grade` 支持 `S / A / B / C / pending`，取 `sabcGradeView` 的显示等级，包括 AI 等级的时间衰减。`q` 最长 40 个 Unicode 码点，在客户称呼、企微名称和企微备注中查找子串，忽略空白和大小写。
- `counts` 始终含 `P0_URGENT / P1_OVERDUE / P1_DUE / P2_WAITING / P3_CLOSED` 五个整数，包含零值。`stage / grade / q` 同时影响计数和列表；`bucket` 只筛选列表。空的文本筛选项按未筛选处理。
- `items` 依次按分组、S/A/B/C/pending、连锁优先、业务到期日升序、最近跟进时间（`crmV2.lastTouchAt`）降序、客户 ID 升序排列。日期和跟进时间的空值排在同组有值之后。
- 首次请求省略 `asOf` 和 `cursor`。服务器返回 UTC ISO 时间戳 `asOf`，按该时刻的上海业务日分组。后续请求带回 `nextCursor` 及原筛选条件和页大小，也可原样带回 `asOf`。末页的 `nextCursor` 为 `null`。
- `limit` 默认 20，正整数超过 50 按 50 处理。重复、未知或非法查询参数返回 400。切换员工、企业、筛选条件、页大小或刷新时间时，从第一页重新请求。
- 游标使用工作台数据目录内 SQLite 保存的随机密钥进行 HMAC-SHA256 签名，绑定员工、企业、归一化的查询及末条排序键，自首页 `asOf` 起超过 24 小时失效。分页固定分组和评级使用的时钟，各页仍读取当时有效的权限、聊天和客户状态。

## 客户卡与详情

`Card` 沿用 `crmCardView`，字段包括 `id, name, ownerId, stage, terminalType, terminalReason, wakeAt, nextFollowAt, nextStep, grade, tags, contactRestricted, aiPendingSuggestion, actionBucket`。`grade` 包含展示等级、降级原因、待复核和回流等标记。`actionBucket` 含 `bucket, reason, dueDate, touchedToday, evidenceCoverage`，限制联系时另有 `contactRestricted: true`。完整 reason 和优先级以 `sales-inbox/modules/crm-v2/view.mjs` 为准。列表卡片另带 `version, canEdit, readOnly, access, ownerName, wecomAccountName`。

`Detail` 结构为 `{version, canEdit, readOnly, access, capabilities, portraitSummary, customer, evidenceCoverage}`。`access` 为 `{relation: owner|colleague, readOnlyReason, ownerName, wecomAccountName, actions}`，前端按 `actions` 里的 `quickNote, portrait, crm, uploadScreenshot, confirmScreenshot, uploadRecording, coach, handoffSave` 决定显示哪些操作。`capabilities.quickNoteAction: 1` 表示速记支持 `action: note|attempt|connected` 和 `idempotencyKey`。查看他人客户会写查看记录。`customer` 在卡片字段上增加 `source, enteredAt, wecom: {corpId, externalId}, events`。`events` 取按 `at` 倒序的最近 20 条有效、未撤销时间线，每条仅含 `type, at, text, actor`，文本沿用现有联系方式脱敏规则。`evidenceCoverage` 沿用分组证据口径，有聊天为 `chat`，无聊天为 `none`。

## 写入与错误处理

- 写入使用 `Content-Type: application/json`。请求体上限为 16 KiB（16,384 字节）。`version` 使用详情或最近成功写入返回的整数版本。
- `patch` 支持 `stage, terminalReason, wakeAt, nextFollowAt, nextStep, tags, sabcGrade, gradeReason, dealId`。省略字段保留原值，切换阶段时遵循 CRM 联动规则。传 `null` 可清空计划日期、唤醒日、下一步、结束原因或标签，仍须满足当前阶段约束。日期使用上海业务日 `YYYY-MM-DD`。人工定级只允许 S/A/B/C。设为 `won` 或采纳成交建议时，`dealId` 必须属于当前客户且状态为 `confirmed`。编号缺失、不存在、属于其他客户或已失效均返回 409 `DEAL_REQUIRED`，客户版本和建议保留。
- `decision` 为 `accept` 或 `dismiss`，`signature` 取当前卡片的 `aiPendingSuggestion.signature`。采纳休眠建议可传 `wakeAt`，采纳成交建议需传 `dealId`。忽略建议保留原阶段及计划。
- 通用错误体为 `{error, code?}`。命令有业务码时保留原码；命令只有中文错误说明时读取 `error`。

| HTTP 状态 | 错误码 | 客户端处理 |
|---|---|---|
| 400 | `INVALID_ARGUMENT` 或命令错误说明 | 检查查询、JSON、版本类型或补丁字段 |
| 400 | `CURSOR_INVALID` | 清空游标和 `asOf`，重取首页 |
| 401 / 403 | 手机会话模块的原码 | 登录过期或登出后重新登录；撤权或绑定失效时重新核对授权 |
| 403 | `MOBILE_SCOPE_FORBIDDEN` | 有效的 `boss_feishu` 会话进入客户接口，需要企微销售会话 |
| 403 | `READ_ONLY` | 同事的客户或看板会话，只能查看。响应带 `canEdit, readOnly, access` |
| 403 | `MOBILE_BOARD_FORBIDDEN` | 没有显式看板角色却请求 `focus` |
| 404 | `CUSTOMER_NOT_FOUND` | 客户缺失或超出可见范围时展示同一提示 |
| 405 | `METHOD_NOT_ALLOWED` | 核对请求方法 |
| 409 | `VERSION_CONFLICT` | 另有顶层 `version`。重新读取详情后提示“客户已被更新，已刷新”，由用户确认下一次写入 |
| 409 | `CRM_NOT_MIGRATED / DEAL_REQUIRED / CONTACT_RESTRICTED` | 分别表示客户待迁移、需提供本客户已确认的成交、限制联系不能排计划 |
| 409 | `NO_SUGGESTION / SUGGESTION_CHANGED` | 刷新详情，获取当前建议 |
| 409 | 仅命令错误说明 | 例如已结案客户安排跟进，展示命令返回的 `error` |
| 413 | `BODY_TOO_LARGE` | 缩小请求体 |

## M5 成交交接草稿

| 方法与路径 | 请求 | 成功响应 |
|---|---|---|
| `POST /sales/m-api/customers/:id/handoffs` | JSON 对象 `{customerVersion, idempotencyKey, promises, notes?}`，上限 32 KiB | 首次保存 201，重试命中 200，均直接返回同一个结构 `Packet` |
| `GET /sales/m-api/customers/:id/handoffs` | 无查询参数 | 200 `{items: Packet[]}`，版本倒序，无历史时为空数组 |

- `customerVersion` 为客户详情返回的非负整数，`idempotencyKey` 为 1–64 个 ASCII 字母、数字、下划线或短横线。`promises` 必填，可为空数组，最多 20 条，每条非空且不超过 200 个 Unicode 码点。`notes` 选填，最多 2000 个码点，省略存空字符串。
- 提交时按当前客户负责人核对写权限和企微主体。客户必须处于 `crmV2.terminalType = won`，且客户版本与请求一致。在这些前提内，同一客户重复使用同一键总是返回首次保存的内容；修改草稿需换新键。草稿版本从 1 递增，客户卡版本保持原值。
- `Packet` 含 `id, customerId, version, idempotencyKey, createdBy, createdByName, createdAt, body`。`version` 是该客户的草稿版本，`createdBy` 是提交员工 ID，`createdAt` 是 UTC ISO 时间。新建、幂等重试和历史列表均按 `createdBy` 读取员工目录的当前姓名，返回顶层 `createdByName: string | null`，查不到姓名时为 `null`。`body` 用确定性模板保存提交时的快照：
  - `customerVersion, customerName, owner: {id, name}, tags, grade: {grade, decayed}`。标签与评级沿用 CRM 卡片展示口径。
  - `deals: [{id, product, amount}]` 包含该客户所有已确认成交，金额单位为元。无记录时返回 `deals: [], dealMissing: true`，有记录时为 `false`。
  - `promises, notes, timeline, redlineHits`。时间线沿用客户详情的 `{type, at, text, actor}` 与脱敏规则，只取最近 10 条有效且未撤销的事件。
- 核心默认逐条调用 A 的 `scanTextRedlines`。命中时将 `{index, rule: category, level}` 写入该版草稿的 `redlineHits`，`index` 从 0 开始，P0 映射为 `block`，P1 映射为 `warn`。无命中时为空数组。显式注入的 `config.checkPromises(promises, context)` 优先，可同步或异步返回同样的数组。上下文含 `customerId, customerVersion, ownerId, corpId, actorId`。
- GET 按当前客户读权限和企微主体授权，客户阶段变化后仍可查历史。这是为二期 AM 接收预留的读取口，本期调用仍需销售企微会话。

## M5 朋友圈文案草稿

`POST /sales/m-api/moments/draft` 接受 JSON 对象 `{scene, styles?, productId?, extra?}`，上限 16 KiB。三个 M5 接口均不接受查询参数，POST 仅接受表中约定的 JSON 字段。

| 字段 | 约束 |
|---|---|
| `scene` | 必填，`new_product` 新品介绍、`customer_case` 客户案例、`promotion` 优惠活动、`daily_share` 日常分享、`holiday` 节日问候 |
| `styles` | 最多 3 个风格字符串，每个非空、最多 40 个码点。省略或空数组由模型选择 |
| `productId` | 选填，最多 128 个码点。查到产品时使用业务档案中的产品名检索，否则使用传入值 |
| `extra` | 选填，最多 500 个码点，与产品、场景一起参与知识匹配 |

200 响应示例：

```json
{
  "drafts": [
    {"style":"自然","text":"新版教材附有配套练习，可以边学边练。","refs":["K1"]},
    {"style":"简洁","text":"新教材和配套练习，备课时可以一起用。","refs":["K1"]}
  ],
  "knowledge":[{"ref":"K1","title":"产品卖点与产品介绍","url":"https://example.test/wiki/product#exercise"}],
  "knowledgeStatus":"matched"
}
```

- 每次返回 2–3 条草稿。每条正文非空、最多 800 个码点，风格和正文均检查手机号、带标记的微信号等联系方式。每条草稿的 `refs` 只填实际使用的知识编号，未使用知识时可返回空数组。知识摘要只返回出处。接口只返回草稿，不写朋友圈正文日志，也不触发企微发表。
- `knowledgeStatus` 沿用飞书检索结果：`matched` 命中，`no-match` 已读取但无匹配，`unconfigured` 未配置知识源，`failed` 读取失败。后三种均可生成通用文案，`knowledge` 与每条文案的 `refs` 为空数组。
- 独立服务 JSON 配置项 `mobileAi.enabled` 默认为 `false`，`mobileAi.dailyLimit` 默认为 `30`，接受非负整数，设为 0 表示无人可调用。启用后使用工作台已有模型、密钥和请求通道。
- 同一工作台按员工 ID、上海业务日共用 SQLite 计数，跨日重新计数。取得名额即计一次，超时或输出无效也计数。扣减事务同时删除早于当前上海业务日减 7 天的计数，保留边界日。

### 任务 07 流式调用

`createMobileAiBudget({storage, mobileAi, now})` 返回 `budget`。调用 `budget.run(actor, call, {timeoutMs})` 时，预算模块先检查开关和会话，再提交扣减事务，最后调用 `call(signal)`。因此调用方可以在 `call` 内发送首段输出，此时名额已经扣减。

- 朋友圈沿用默认 30 秒，总时限包含知识检索和模型生成。任务 07 使用 `budget.run(actor, async signal => …, {timeoutMs: 60_000})`，总时限覆盖整个流式调用。
- `call` 负责写出流、将 `AbortSignal` 传给上游并在取消时停止输出。异步回调须等待整个流结束后再返回，`run` 将回调的返回值交给调用方。超时时 `run` 中止信号并抛出 `AI_TIMEOUT`，已发出首段时由调用方按流协议结束响应。

### M5 错误处理

沿用 `{error, code}` 与 `Cache-Control: no-store`，包括重试和错误响应。

| HTTP 状态 | 错误码 | 调用方处理 |
|---|---|---|
| 400 / 413 | `INVALID_ARGUMENT / BODY_TOO_LARGE` | 核对必填字段、类型、字符数和请求字节数 |
| 401 / 403 | 手机会话错误码；老板会话为 `MOBILE_SCOPE_FORBIDDEN` | 使用有效的企微销售会话 |
| 404 / 405 | `CUSTOMER_NOT_FOUND / METHOD_NOT_ALLOWED` | 客户不存在、越权或跨主体时统一 404；检查请求方法 |
| 409 | `NOT_WON / VERSION_CONFLICT` | 仅已成交客户可生成交接；版本冲突另返回顶层 `version`，先刷新客户详情 |
| 429 | `AI_QUOTA_EXCEEDED` | 该员工当日手机 AI 名额已用完 |
| 502 | `AI_OUTPUT_INVALID / AI_UPSTREAM_ERROR` | 文案结构、长度、联系方式或引用校验失败；或模型服务调用失败 |
| 503 | `AI_DISABLED` | 手机 AI 未开启 |
| 504 | `AI_TIMEOUT` | 已达到单次调用时限，本次无草稿 |

已有模型通道的全局限额或暂停也可能返回 `429 MODEL_LIMIT`、`503 MODEL_PAUSED`。这两种状态独立于手机端的人均日配额。

## 证据、截图与红线

以下路径以 `/sales/m-api` 开头，成功均为 HTTP 200。证据与截图使用企微客户卡的规范 `WECOM-…` ID。销售会话的租户和企微绑定、客户卡的企微主体以及当前负责人权限均由服务端核对。

| 方法与路径 | 参数 | 成功响应 |
|---|---|---|
| `GET /customers/:id/evidence` | 可选 `cursor` 和正整数 `limit`，默认 50，上限 200 | `{messages, nextCursor, coverage, latestActive}`。消息按发生时间和 ID 倒序，末页游标为 null。覆盖状态为 `covered / partial / none`，空客户的最新消息为 null |
| `POST /customers/:id/screenshots` | `multipart/form-data`，重复提交带 filename 的图片文件部分。支持 JPEG、PNG、WebP，按文件内容识别。最多 9 张，单张 10 MiB，含 multipart 边界的整包最多 30 MiB | 标题匹配时返回 `{status:"committed", batchId, insertedCount, dedupedCount, mismatchWarning:false, messages}`。需人工确认时返回 `{status:"pending_confirmation", code:"SCREENSHOT_MISMATCH", pendingBatchId, partnerTitle, customerName, mismatchReason, mismatchWarning:true, messages}`。待确认响应带 `confirmationSchema: 2`，`messages[].index` 即确认时提交的 `sourceIndex` |
| `POST /customers/:id/screenshots/confirm` | JSON `{pendingBatchId, messages?, confirmationSchema?, painPoint?}`，最多 16 KiB；使用发起上传的员工和绑定，在 10 分钟内确认。改过行的新客户端传 `confirmationSchema: 2`，每行带原始 `sourceIndex`；`painPoint: true` 记一次「挖出痛点」 | `{status:"committed", batchId, insertedCount, dedupedCount, dedupSkippedCount, customerVersion, coachEligible}`。超时后用相同请求体重试，返回首次结果并带 `replayed: true`；`coachEligible` 为真时才自动触发军师。将此 batchId 传给 coach 的 `batchIds`，服务端按已确认顺序拼接带方向的聊天文本 |
| `GET /redline/alerts` | 可选 `status, limit, level, category, ownerId, customerId, cursor, paged` | 默认返回告警数组。传 `paged=1` 返回 `{items, nextCursor, counts}`。两种模式的告警行字段一致 |
| `POST /redline/alerts/:id/resolve` | JSON `{expectedVersion, expectedEvidenceVersion, action, note?}`，最多 16 KiB。两个版本取告警行，action 为 `confirm / dismiss / remediate` | 更新后的告警行，含递增的 version、处置人、动作、备注和时间 |

核心错误体为 `{error, code}`，A 服务未指定业务码时 code 为 null。会话错误为 401/403。读取缺失、跨主体、跨租户或无读权限的客户统一返回 404 `CUSTOMER_NOT_FOUND`。红线要求 `quality:review`，能看到这个客户且有该权限即可查询和处置，越权返回 403 `FORBIDDEN_SCOPE`。

截图超过张数、单张或整包字节数，核心返回 413 `BODY_TOO_LARGE`。格式不支持为 415，未识别到消息为 422 `EMPTY_EXTRACTION`，频控为 429 `RATE_LIMITED`。确认过期或不存在为 404，确认人或绑定不匹配为 403，同一批用不同内容再次确认为 409 `ALREADY_RESOLVED`。`sourceIndex` 无效为 422 `INVALID_ROW_MAPPING`；旧客户端在多图批次里删行、无法唯一对应原图时为 422 `AMBIGUOUS_ROW_MAPPING`，提示更新客户端。告警处置可能返回 409 `VERSION_CONFLICT`、`EVIDENCE_REVOKED` 或 `ALREADY_RESOLVED`。

### 红线列表与原因

| 查询参数 | 取值与行为 |
|---|---|
| `status` | 默认 `open`，也可选 `confirmed / dismissed / remediated` |
| `limit` | 默认 50，正整数，超过 200 按 200 处理 |
| `level` | `P0 / P1 / P2`，只筛选列表 |
| `category` | 按下表的分类标识精确匹配 |
| `ownerId`、`customerId` | 分别按告警行的负责人和客户 ID 精确匹配，可组合使用。审核人查询范围外的负责人时返回 HTTP 200，列表为空，分页计数均为零 |
| `paged` | 仅 `1` 切换为分页对象，原手机和 PC 调用继续接收数组 |
| `cursor` | 首页省略。续页原样传回上一页的 `nextCursor`，保留原筛选条件。切换查看者或筛选条件时从首页开始 |

列表按 P0、P1、P2 排列，同级按 `createdAt` 降序，同一时间按 `id` 升序。告警行含 `id, customerId, ownerId, ownerName, category, reason, level, quoteRedacted, evidenceId, evidenceVersion, status, version, createdAt` 等字段。`quoteRedacted` 仅含命中片段，手机号和卡号已脱敏。

`items` 为本页可见告警。`nextCursor` 为不透明字符串，末页和空页均为 `null`。`counts` 始终含 `P0, P1, P2` 三个整数。计数使用当前租户、审核权限及 `status, category, ownerId, customerId`，切换 `level` 或翻页均保留这些条件下的各级总数。非法游标返回 HTTP 400 `{"code":"CURSOR_INVALID"}`，非法枚举、非法条数、重复或未知参数返回 HTTP 400 `INVALID_ARGUMENT`，缺少审核权限返回 HTTP 403 `FORBIDDEN_SCOPE`。

| level | category | reason |
|---|---|---|
| P0 | `private_contact` | 引导私下联系 |
| P0 | `private_payment` | 引导向个人账户付款 |
| P0 | `illegal_promise` | 绝对化或违规承诺 |
| P0 | `outcome_promise` | 承诺效果 |
| P1 | `ad_absolute` | 广告法极限词 |
| P1 | `service_attitude` | 辱骂或人身攻击 |

告警沿用现有入档和重新确认扫描时机，仅检查销售发出的有效证据。已保存告警保留原有分类、原因和处置记录。

### 截图模型和文件留存

开启 `mobileAi.enabled` 后，截图识别默认使用工作台现有的 DeepSeek 密钥、当前模型和 chat completions 地址。设置独立截图模型时，需配齐 `screenshotVlm.apiBaseUrl / apiKey / model`，其中 `apiBaseUrl` 为 HTTPS 根地址（如 `https://vision.example/v1`）。仅填写模型名会导致 Core 部署预检失败。请求在同一条用户消息的 `content` 数组内放入文字说明及每张图片的 `image_url.url`，图片值为 `data:<mime>;base64,...`。

默认和覆盖通道均执行工作台沙箱检查、全局额度检查及熔断。截图沿用截图服务的频控，每次模型调用计入全局额度，员工的手机 AI 每日次数不扣减。

| 状态与错误码 | 上传端含义 |
|---|---|
| 503 `AI_DISABLED` | 手机 AI 外发开关关闭，即使已配齐覆盖项也会拒绝上传 |
| 503 `VLM_UNCONFIGURED` | 开关已开启，工作台缺少 DeepSeek 密钥，且没有完整覆盖项 |
| 503 `VLM_CONFIG_INVALID` | 填写了地址或密钥但三项未配齐，或覆盖地址不是有效的 HTTPS 根地址 |
| 409 `SANDBOX_BLOCKED` | 沙箱禁止模型调用 |
| 429 `MODEL_LIMIT` / 503 `MODEL_PAUSED` | 全局模型额度耗尽或模型通道已暂停 |
| 502 `VLM_UPSTREAM_ERROR` / 504 `VLM_TIMEOUT` | 上游请求失败或无法解析响应，或超过 60 秒。客户端取消会传递给上游，核心返回 499 `CLIENT_DISCONNECTED` |

截图识别完成后，服务端在批次写事务内读取最新姓名和备注，并检查同租户、同企微企业的其他正式客户卡。同名返回 HTTP 200、`status: "pending_confirmation"`、`code: "SCREENSHOT_MISMATCH"` 和 `mismatchReason: "ambiguous_name"`。识别期间姓名或备注变化，或识别标题与最新姓名、备注均不匹配，原因是 `title_mismatch`；缺标题为 `missing_title`。待确认响应中的 `customerName` 为当前姓名。前端展示给销售核对后，使用 `pendingBatchId` 调用确认接口。coach 只接受本次销售绑定确认可读的截图，缺回执、员工或绑定不符、客户不符和已撤回均返回 409 `BATCH_NOT_CONFIRMED`。

证据、批次回执和红线告警存入工作台主库。原图位于数据目录下的 `sales-screenshots/`，默认留存 30 天。常规运行时每小时清理过期原图和待确认批次，核心停止时释放清理计时器。
