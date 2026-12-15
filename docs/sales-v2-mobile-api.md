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
| `POST /sales/m-api/customers/:id/crm/confirm-grade` | `{version}` | `{version, customer: Card}` | 销售「确认等级不变」，S/A/B/C 重新计时。已结案或没有在跟进等级时 409，版本不符 409 `VERSION_CONFLICT` |
| `POST /sales/m-api/customers/:id/crm/regrade` | `{apply: boolean}` | `{id, status}` | 仅 `admin / platform_admin` 角色，且要对该客户有写权限，否则 403。`apply: false` 只预览，`true` 才加入重评队列 |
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

> 三端的销售交接入口目前都已隐藏，旧链接 `/sales/m/c/:id/handoff` 会跳回客户页（`mobile-client/src/main.js`）。接口保留，等独立交接（生成后推送核准的飞书目标）验收后再决定复用还是替换。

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

`POST /sales/m-api/moments/draft` 接受 JSON 对象 `{column?, scene?, styles?, productId?, extra?}`，上限 16 KiB。三个 M5 接口均不接受查询参数，POST 仅接受表中约定的 JSON 字段。

| 字段 | 约束 |
|---|---|
| `column` | 现行朋友圈页面使用的栏目：`video_forward` 视频号转发导语、`case` 脱敏客户案例、`insight` AI+教育干货、`daily` 真实工作日常。传了 `column` 时以它为准，`scene` 可省略 |
| `scene` | 旧客户端字段，未传 `column` 时必填：`new_product` 新品介绍、`customer_case` 客户案例、`promotion` 优惠活动、`daily_share` 日常分享、`holiday` 节日问候。`customer_case` 等同 `column: "case"`，走同一套案例脱敏 |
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
- 响应另带 `column`（未传时为 `null`）和 `nurture`（当前是否处于养号期）。`column: "insight"` 在周末生成时另带 `format: "weekend_4part"`，每条正文固定 4 段。养号期内请求 `video_forward`，或生成期间刚开启养号，返回 409 `NURTURE_MODE`；养号期的其他栏目改写成生活化文案，不使用 `productId`。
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

以下路径以 `/sales/m-api` 开头，异步上传成功为 HTTP 202，其余成功为 HTTP 200。证据与截图使用企微客户卡的规范 `WECOM-…` ID。销售会话的租户和企微绑定、客户卡的企微主体以及当前负责人权限均由服务端核对。

| 方法与路径 | 参数 | 成功响应 |
|---|---|---|
| `GET /customers/:id/evidence` | 可选 `cursor` 和正整数 `limit`，默认 50，上限 200 | `{messages, nextCursor, coverage, latestActive}`。消息按发生时间和 ID 倒序，末页游标为 null。覆盖状态为 `covered / partial / none`，空客户的最新消息为 null |
| `POST /customers/:id/screenshots` | `multipart/form-data`，重复提交带 filename 的图片文件部分。支持 JPEG、PNG、WebP，按文件内容识别。最多 9 张，单张 10 MiB，含 multipart 边界的整包最多 30 MiB | 新页面在 URL 带 `?async=1`，202 返回识别批次。旧页面不传参数，同步等待 200 的 `pending_confirmation`。两种模式均需人工确认 |
| `GET /customers/:id/screenshots/pending` | 无 | `{items}`，本客户当前员工和绑定的识别中、待核对和失败批次，含待核对消息 |
| `GET /screenshot-jobs` | 无 | `{items}`，本人仍可写的客户中所有进行中和待核对批次，只返回摘要 |
| `POST /customers/:id/screenshots/discard` | JSON `{pendingBatchId}`，最多 16 KiB | `{status:"discarded"}`，可放弃排队、运行、退避、失败、待核对批次。已确认的批次不可放弃 |
| `POST /customers/:id/screenshots/confirm` | JSON `{pendingBatchId, messages?, confirmationSchema?, painPoint?}`，最多 5 MiB。使用发起上传的员工和绑定，在识别完成后 24 小时内确认。改过行的新客户端传 `confirmationSchema: 2`，每行带原始 `sourceIndex`；`painPoint: true` 记一次「挖出痛点」 | `{status:"committed", batchId, insertedCount, dedupedCount, dedupSkippedCount, customerVersion, coachEligible}`。超时后用相同请求体重试，返回首次结果并带 `replayed: true`；`coachEligible` 为真时才自动触发军师。将此 batchId 传给 coach 的 `batchIds`，服务端按已确认顺序拼接带方向的聊天文本 |
| `GET /redline/alerts` | 可选 `status, limit, level, category, ownerId, customerId, cursor, paged` | 默认返回告警数组。传 `paged=1` 返回 `{items, nextCursor, counts}`。两种模式的告警行字段一致 |
| `POST /redline/alerts/:id/resolve` | JSON `{expectedVersion, expectedEvidenceVersion, action, note?}`，最多 16 KiB。两个版本取告警行，action 为 `confirm / dismiss / remediate` | 更新后的告警行，含递增的 version、处置人、动作、备注和时间 |

核心错误体为 `{error, code}`，A 服务未指定业务码时 code 为 null。会话错误为 401/403。读取缺失、跨主体、跨租户或无读权限的客户统一返回 404 `CUSTOMER_NOT_FOUND`。红线要求 `quality:review`，能看到这个客户且有该权限即可查询和处置，越权返回 403 `FORBIDDEN_SCOPE`。

截图超过张数、单张或整包字节数，核心返回 413 `BODY_TOO_LARGE`。格式不支持为 415，未识别到消息为 422 `EMPTY_EXTRACTION`，频控为 429 `RATE_LIMITED`。确认过期或不存在为 404，确认人或绑定不匹配为 403，同一批用不同内容再次确认为 409 `ALREADY_RESOLVED`。`sourceIndex` 无效为 422 `INVALID_ROW_MAPPING`；旧客户端在多图批次里删行、无法唯一对应原图时为 422 `AMBIGUOUS_ROW_MAPPING`，提示更新客户端。告警处置可能返回 409 `VERSION_CONFLICT`、`EVIDENCE_REVOKED` 或 `ALREADY_RESOLVED`。

### 截图后台识别

新页面提交 `POST /sales/m-api/customers/:id/screenshots?async=1`，沿用原来的 multipart 文件字段。图片落盘且任务写入主库后即返回，例如

```json
{"status":"recognizing","phase":"queued","pendingBatchId":"批次ID","progress":{"total":2,"completed":0},"duplicateImages":[1]}
```

- 同一批次始终使用同一个 `pendingBatchId`。收到 202 后可以切走、刷新、关页。连接在收到响应前中断时先查客户批次，避免重复上传。图片还没有传完整时无法保证入队。除 `async=1` 外不接受任何查询参数。
- 两个列表均按上传时间倒序，空列表为 `{"items":[]}`。每项含 `pendingBatchId, customerId, customerName, uploadedAt, sameBinding, status, progress`。时间均为 ISO 8601。进度以去重后的图片数为单位，第一期整批调用，`completed` 在待核对时从 0 变为 `total`，不估算中间百分比。
- 入口可每 3 秒刷新摘要，有任务消失时按需查客户批次以区分失败、放弃和已确认。摘要跨本人仍有效的企微绑定，`sameBinding:false` 需切回上传绑定才能查看内容、确认或放弃。接口只给有权限的销售会话，客户易主、绑定失效或撤权后不可继续查原批次。不会返回内部路径或模型原始响应。
- `recognizing` 有 `phase`（`queued` 排队、`running` 调用中、`retrying` 等待重试）、`attempts`（已开始尝试次数）。退避时还有 `retryAt`。202 接收回执只含上例字段。
- `pending_confirmation` 有 `expiresAt`。客户接口附带原同步协议的 `confirmationSchema:2, partnerTitle, customerName, mismatchWarning, mismatchReason, duplicateImages, alreadyUploaded, messages`，有名称风险时带 `code:"SCREENSHOT_MISMATCH"`。客户核对名为识别完成时的姓名。每条消息含 `index, direction, content, msgType, imageIndex, occurredAt, timeText, timeEstimated, confidence`，已传过的图可有 `alreadyUploaded:true`。图片与重复图下标从 0 开始，按上传原顺序。修改或删除部分消息后仍用原始 `index` 提交 `sourceIndex`。部署前的旧草稿无法还原批内重复图清单时返回空数组。
- `failed` 仅在客户接口显示，带 `code, attempts, expiresAt`，保留 24 小时供查看。失败后重新上传。格式错误或没有有效消息为 `AI_OUTPUT_INVALID` 或 `EMPTY_EXTRACTION`，原图不可用为 `MEDIA_NOT_FOUND`，模型错误码见下表。放弃、确认或过期后不再列出。仅上传及识别均不入证据、不触发军师、不计有效沟通。
- 排队或执行的批次数达到上限返回 429 `SCREENSHOT_QUEUE_FULL`。原有上传频控仍返回 429 `RATE_LIMITED`。参数错误为 400 `INVALID_ARGUMENT`。他人客户的未确认批次不可读写，返回 403 `READ_ONLY`。未进入待核对阶段时确认返回 404。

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

开启 `mobileAi.enabled` 后，截图识别默认使用工作台现有的 DeepSeek 密钥、当前模型和 chat completions 地址。设置独立截图模型时，需配齐 `screenshotVlm.apiBaseUrl / apiKey / model`，其中 `apiBaseUrl` 为 HTTPS 根地址（如 `https://vision.example/v1`）。只填模型名时沿用工作台地址和密钥。请求在同一条用户消息的 `content` 数组内放入文字说明及每张图片的 `image_url.url`，图片值为 `data:<mime>;base64,...`。

默认和覆盖通道均服从沙箱、全局暂停、全局熔断与额度。截图调用单独结算，不改变全局连续失败数。每次尝试计入全局额度，员工的手机 AI 每日次数不扣减。

`screenshotVlm` 可单独设置正整数 `concurrency`（默认全局 4）、`perPersonConcurrency`（默认每人 2）、`queueLimit`（默认全局 200）和 `perPersonQueueLimit`（默认每人 10）。容量含排队、运行及退避批次。旧页面同步与新任务共用上限。后台遇超时、网络瞬断、408、429、5xx 最多重试两次，默认退避 1 秒和 2 秒，按上游 Retry-After 可延长到 5 分钟。格式错误、空结果、额度不足、暂停和其他永久错误不重试。

| 状态与错误码 | 上传端含义 |
|---|---|
| 503 `AI_DISABLED` | 手机 AI 外发开关关闭，即使已配齐覆盖项也会拒绝上传 |
| 503 `VLM_UNCONFIGURED` | 开关已开启，工作台缺少 DeepSeek 密钥，且没有完整覆盖项 |
| 503 `VLM_CONFIG_INVALID` | 填写了地址或密钥但三项未配齐，或覆盖地址不是有效的 HTTPS 根地址 |
| 409 `SANDBOX_BLOCKED` | 沙箱禁止模型调用 |
| 429 `MODEL_LIMIT` / 503 `MODEL_PAUSED` | 全局模型额度耗尽或模型通道已暂停 |
| 502 `VLM_UPSTREAM_ERROR` / 504 `VLM_TIMEOUT` | 上游请求失败或无法解析响应，或超过 60 秒。仅旧同步请求的客户端取消会传递给上游，核心返回 499 `CLIENT_DISCONNECTED` |

截图识别完成后，服务端在批次写事务内读取最新姓名和备注，并检查同租户、同企微企业的其他正式客户卡。同名的待核对批次返回 `status: "pending_confirmation"`、`code: "SCREENSHOT_MISMATCH"` 和 `mismatchReason: "ambiguous_name"`。识别期间姓名或备注变化，或识别标题与最新姓名、备注均不匹配，原因是 `title_mismatch`；缺标题为 `missing_title`。待确认响应中的 `customerName` 为当前姓名。前端展示给销售核对后，使用 `pendingBatchId` 调用确认接口。coach 只接受本次销售绑定确认可读的截图，缺回执、员工或绑定不符、客户不符和已撤回均返回 409 `BATCH_NOT_CONFIRMED`。

证据、批次回执和红线告警存入工作台主库。原图位于数据目录下的 `sales-screenshots/`，默认留存 30 天。常规运行时每小时清理过期原图和待确认批次，核心停止时释放清理计时器。

## 速记、画像、录音与媒体

以下路径以 `/sales/m-api/customers/:id` 开头，都不接受查询参数（媒体链接除外）。写操作只给负责人本人的销售会话，同事的客户返回 403 `READ_ONLY`，读取他人客户会写查看记录（5 分钟内同一资源只记一次）。

| 方法与路径 | 请求 | 成功响应 |
|---|---|---|
| `POST …/quick-note` | `{version, text, quickTags?, source?, action?, nextFollowAt?, idempotencyKey?}` | 200，返回与客户详情相同的 `Detail` |
| `GET …/portrait` | 无 | 200 `{version, fields, summary}` |
| `POST …/portrait` | `{version, changes}` | 200，修改后的同一结构 |
| `POST …/recordings` | 音频原始字节，查询参数 `extension`、可选 `occurredAt`、`callId` | 首次 202、同一文件重复上传 200，均为 `{recording: {recordingId, state, occurredAt, duration}, version}` |
| `GET …/recording-media` | `recordingId, expires, sig` | 录音文件，支持 HTTP Range |
| `GET …/screenshot-media` | `ref, expires, sig` | 截图原图 |

**速记**

- `text` 去掉首尾空白后最多 2000 个码点，可以为空，但这时至少要带一个标签。`quickTags` 只能取 `已核规模 / 挖出痛点 / 已约时间 / 未接通 / 已接通 / 嫌贵 / 需商量`。`source` 取 `note`（默认）或 `paste`。
- `action` 取 `note / attempt / connected`。省略时，带「未接通」标签按 `attempt` 处理，其余按 `note`。`attempt` 自动补「未接通」，`connected` 自动补「已接通」，两个标签不能同时出现。
- `attempt` 只记一次联系尝试（`crmV2.lastAttemptAt`）：不算首次联系，不推进阶段，也不改最近跟进时间。`note` 和 `connected` 按跟进记录处理。
- `nextFollowAt` 是今天或以后的业务日。已结案客户返回 409 `CUSTOMER_CLOSED`，勿扰客户返回 409 `CONTACT_RESTRICTED`；这两种情况下速记本身仍可以写，只是不能排期。
- `idempotencyKey` 最长 128 个码点，回执保留 24 小时。同一个键、内容相同时返回首次结果；内容不同返回 409 `IDEMPOTENCY_KEY_REUSED`。版本不符返回 409 `VERSION_CONFLICT`，客户未迁移返回 409 `CRM_NOT_MIGRATED`。每人每分钟最多 20 条，超出返回 429 `RATE_LIMITED`。

**画像**

- `fields` 固定 6 个键：`city` 所在城市、`subject` 经营科目、`scale` 校区与学员规模、`needDirection` 核心需求方向、`blocker` 未转化卡点、`decision` 决策人关系。每项含 `label, value, state, manual, quote, at, candidates`，`needDirection` 另带 `category`。`summary` 由城市、科目、规模拼成。
- 修改时 `version` 取读到的画像版本（字符串）。`changes` 的每一项是 `{value}`（最多 60 个码点）或 `{restore: true}`（恢复成 AI 值）。版本不符返回 409 `VERSION_CONFLICT`。客户档案未启用返回 404 `DOSSIER_DISABLED`。每人每分钟最多改 30 次，超出返回 429 `RATE_LIMITED`。

**录音**

- 请求体是音频原始字节，`Content-Type` 为 `audio/*`、`application/octet-stream` 或 `application/ogg`，不能压缩。`extension` 取 `mp3 / wav / m4a / ogg / aac / amr`，服务端会核对文件内容，格式不支持返回 415。单个文件最大 50 MiB，时长最多 4 小时。
- `occurredAt` 是带时区的实际通话时间，不能晚于当前时间 2 分钟以上，省略时取上传时刻。可选请求头 `X-Sales-Recording-Metadata` 是 URL 编码的 JSON `{note?, participants?}`：`note` 最多 500 字，`participants` 是逗号分隔的名单，最多 12 人。
- 同一客户、同一文件按内容哈希去重。重复上传返回原记录；原记录已撤销时返回 409。每人每分钟最多传 6 个，超出返回 429 `RATE_LIMITED`。上传成功只表示已入队，转写进度从 `GET /customers/:id/followups/transcript` 读取。

**媒体链接**

- 证据、详情时间线和录音列表里的 `imageUrl`、`mediaUrl` 都是服务端签好的地址，有效期 5 分钟，并且不会晚于当前会话的到期时间。签名绑定租户、会话 token、客户和资源。请求时仍要带同一个手机会话的 Bearer。
- 签名无效或过期返回 403 `MEDIA_LINK_INVALID`；没有读权限返回 404 `CUSTOMER_NOT_FOUND`。成功打开会写查看记录。响应头 `X-Customer-Read-Only`、`X-Customer-Can-Edit` 告诉前端当前是否只读。

## 跟进计划

计划只属于客户负责人。同公司的同事可以读（只读、留痕），只有本人可以写。

| 方法与路径 | 请求 | 成功响应 |
|---|---|---|
| `GET /customers/followups` | 可选 `bucket, q, kind, limit, cursor, visible, wecomAccount, time` | `{items, nextCursor, counts, serverNow, today, …}`，本人全部客户的计划队列 |
| `GET /customers/:id/followups` | 无 | 单客计划：`{items, restriction, restrictionSource, canEdit, customerVersion, mediaRevision, interactionDays, …}` |
| `POST /customers/:id/followups` | `{action, requestId, …}` | 同上，另带 `changedId, replayed` |
| `POST /customers/:id/followups/recognize` | `{mode: "sentence", text}` 或 `{mode: "recent"}` | 识别出的候选计划，另带 `serverNow`，不写入 |
| `GET /customers/:id/followups/availability` | `day, start`，可选 `end, exclude` | 本人在该时段的冲突情况 |
| `POST /customers/:id/followups/profile` | `{version, field, value}` 或 `{version, field, restore: true}` | 修改后的工作台画像 |
| `GET /customers/:id/followups/transcript` | `recordingId`，可选 `offset, version` | `{recordingId, state, version, occurredAt, lines, total, nextOffset, pageSize, pageStarts, asrConfigured, canRetry}` |
| `POST /customers/:id/followups/transcript` | `{recordingId, version, action: "retry"}` | 重新排队后的录音状态 |

- **队列**：`bucket` 默认 `active`，另可取 `conflict` 或单个分组 `late / soon / later / free / review / retry / future / hold / done`。`kind` 取 `call / paper / message / check`。`limit` 为 1–50，默认 20。`q` 最多 40 个码点。`wecomAccount` 是 `corpId:userId`。`time` 只能和 `bucket=active` 一起用，按今天某个开始时间筛选。`visible` 是逗号分隔的客户 ID（最多 50 个），传了以后额外返回 `summaryByCustomer`。计划的顺序或版本变化后，旧游标返回 400 `CURSOR_INVALID`，从第一页重读。
- **写入**：`action` 取 `create / edit / accept / ignore / cancel / result / retry / pause / resume`，`requestId` 为 1–128 个字母、数字、下划线或短横线。除 `create` 外都要带计划的 `id` 和 `version`。`create / edit / accept / retry` 可带 `kind, title, day, start, end, leadMinutes`：`title` 最多 120 个码点，`day` 不能早于今天，`leadMinutes` 为 0–1440。`result` 带 `result`，可选值随 `kind` 变化：`call` 取 `talked / miss / partial`，`paper` 和 `message` 取 `sent / partial`，`check` 取 `checked / partial`。可选 `reason` 最多 240 个码点。同一个 `requestId` 内容不同返回 409 `IDEMPOTENCY_KEY_REUSED`。
- **识别**：`sentence` 识别一句话（最多 2000 个码点），`recent` 识别最近 14 天的沟通。客户暂停主动跟进时返回 409 `CONTACT_RESTRICTED`。识别期间沟通材料或计划有变化、或者跨了日，返回 409，前端要提示重新识别。识别结果只是候选，要销售核对后再用 `create` 或 `accept` 写入。
- **时段冲突**：只给负责人本人。`day` 是业务日，`start`、`end` 是 `HH:MM`，`end` 要晚于 `start`。`exclude` 是改期时要排除的计划 ID。
- **转写**：每页 24 行，`offset` 最大 20000，翻页时要带 `version`。转写版本变化返回 409 `TRANSCRIPT_CHANGED`。每行含 `index, text, truncated, speaker, startSec, endSec`，起止秒数缺失时为 null。`pageStarts` 按页提供第一行的起始秒数，拖动音频时可按页序号乘 `pageSize` 直接请求对应页。跨页仍复验客户权限。`speaker` 只有「客户」「销售」两种，分不清时显示「说话人待核对」。只有失败的录音可以重试。读取会写查看记录。

## 朋友圈排期

都只接受销售会话，不接受查询参数，成功返回 200。

| 方法与路径 | 请求 | 成功响应 |
|---|---|---|
| `GET /sales/m-api/moments/today` | 无 | `{slots, warnings, ratio, nurture, checkins}` |
| `POST /sales/m-api/moments/checkin` | `{column, postedAt?}` | 打卡后的 `today` 结构 |
| `POST /sales/m-api/moments/checkin/:id/undo` | 无请求体 | 撤销后的 `today` 结构 |
| `POST /sales/m-api/moments/nurture` | `{active: boolean}` | `{nurture: {active, since, until}}` |

- `column` 取值和朋友圈草稿相同。`postedAt` 省略时取当前时间，必须是今天且不晚于现在。前后一分钟内已经打过卡，返回 409 `DUPLICATE_CHECKIN`。
- 只能撤销本人今天的有效打卡，找不到时返回 404 `CHECKIN_NOT_FOUND`。
- `warnings[]` 每项含 `code` 和中文 `message`，只作提醒，不拦截：今天除「日常」以外的栏目（含案例）合计超过 2 条，或者距上次发圈不足 2 小时。`ratio` 统计最近 10 条的栏目配比，目标是推广 4、日常 4、案例 2。
- 开启养号期持续 14 天，期间不出视频号转发导语，见上面的朋友圈草稿。关闭后立即结束。

## 工作号、标签与查看记录

| 方法与路径 | 请求 | 成功响应 |
|---|---|---|
| `GET /sales/m-api/wecom-accounts` | 无 | `{accounts: Account[]}` |
| `PATCH` 或 `POST /sales/m-api/wecom-accounts/:corpId/:userId` | `{displayName}` | `{account: Account}` |
| `GET /sales/m-api/tags/suggestions` | 无 | `{customHot: [{tag, count}], productTags}` |
| `GET /sales/m-api/view-audit` | 可选 `customerId, viewerId, limit` | `{items}` |

- **工作号**：有 `settings:manage` 权限，或者数据范围是全部或团队的人，看全公司的工作号；普通销售只看自己名下的。`Account` 含 `corpId, userId, name, displayName, ownerId, ownerName, isPrimary, bindingStatus, status, customerCount`。`deputy`、`healthStatus` 固定为 `null`：代管已经下线，健康度没有启用。
- **改显示名**：只有 `settings:manage` 可以改，最多 20 个码点，传 `null` 或空串恢复企微原名。看板会话改返回 403 `READ_ONLY`，没有权限返回 403 `MOBILE_SCOPE_FORBIDDEN`，找不到工作号返回 404 `WECOM_ACCOUNT_NOT_FOUND`。请求里带非空的 `deputy` 一律返回 400。
- **标签建议**：`customHot` 是本公司近 90 天自定义标签的使用次数，取前 30 个；`productTags` 是业务档案里的产品名。
- **查看记录**：只给有 `settings:manage` 权限的人，否则返回 403 `FORBIDDEN`。按时间倒序返回，`limit` 默认 50、最多 200。每条含 `id, tenantKey, viewerId, sessionKind, customerId, resourceType, resourceId, at`。记录保留 180 天。
