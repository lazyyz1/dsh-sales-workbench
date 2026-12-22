# 客户军师与通用知识问答

> V3.1 Wave 0 冻结多轮对话和独立通用问答协议。实现和上线进度见[线上现状](CURRENT-STATUS.md)。两个入口的会话上下文和事件类型分别处理。

## 客户军师

`POST /sales/m-api/sidebar/coach` 接受 `Content-Type: application/json` 和 `Authorization: Bearer <手机会话 token>`。请求体上限为 **65,536 字节**，不接受查询参数。成功时返回 HTTP 200 和 UTF-8 SSE。客户端应使用支持 POST、Bearer 和流式读取的 fetch。

### 多人转写

军师按姓名、所属方和身份区分多位发言人。MD 导入只作背景，客户方其他人、第三方和待确认发言均不能当作客户本人原话。人工标记的内部复盘及无关内容保留在原始转写查看页，从军师和一户一档的分析输入中排除。新录音有三个以上独立说话人编号时，在核对前不引用转写内容。人工修改引起转写版本变化后，旧建议失效并重新进入档案分析队列。

### 请求

| 字段 | 约定 |
| --- | --- |
| `customerId` | 正式客户 ID。也可以省略，用 `corpId + externalId` 定位 |
| `corpId, externalId` | 企业 ID 必须与会话的已核验绑定相同。按外部联系人定位时两个字段都要传。与客户 ID 一起传时也会核对 |
| `pastedText` | 可选字符串，最多 6000 个 Unicode 码点 |
| `batchIds` | 可选数组，可为空。每项须为非空字符串，指向当前员工可用的当前客户已确认截图批次 |
| `question` | 可选字符串，最多 300 个 Unicode 码点 |
| `conversationId` | 可选。首轮可省略，追问带回上一轮 `meta.conversationId` |
| `requestId` | 每轮请求的幂等键，新客户端必填，旧客户端兼容省略。重试沿用原键，新问题换新键 |
| `generation` | 可选。客户端发起请求时的代次，随 `meta` 回传，供切客或切换会话后丢弃迟到响应 |
| `contextBatchIds` | 可选。来自截图上传回执的 `coachContextBatchIds`，仅接受服务端复核通过的历史复用批次 |

允许 `sales_wecom` 和明确具备销售资格的 `sales_pc` 会话使用客户军师，禁止老板会话。服务端复用 `customer-access.mjs` 检查当前租户、客户和负责人。客户缺失、企微联系人已删除、未迁移、跨主体或超出可读范围均返回同一个 404。同事客户只读，返回 403 `READ_ONLY`。勿扰客户在模型调用前返回 409 `CONTACT_RESTRICTED`，客户端禁止自动转调通用问答。

截图仍需有效企微绑定。`batchIds` 和 `contextBatchIds` 都须核对员工、当前绑定、客户、有效确认回执及未撤销证据，合并时按证据 ID 去重。同一批次不同绑定不可复用。任一批次不可用时整次请求在扣减名额前返回 409 `BATCH_NOT_CONFIRMED`。录音沿用客户证据和通话位置，不接受直传 `recordingId`。

现有 `config.confirmedBatch({ personId, bindingId, customerId, batchId })` 支持同步返回或 Promise。默认实现读取工作台证据库，在同一读快照内核对，命中时返回 `{ text: string }`，历史回执缺少员工或绑定行、没有回执或批次已撤回时返回 `null`。

### 多轮隔离与幂等

每轮先复核身份、客户权限、勿扰状态、绑定和上下文有效性，再判断能否复用会话或回执。跨客户、跨绑定的请求直接拒绝，不透露旧内容。证据撤销、通话关联或转写变化时，旧版本的上下文和草稿失效。客户端用 `conversationId`、`contextVersion`、`requestId` 和 `generation` 核对响应，收到 `invalidatedReason` 时停止使用失效内容。

| 同一身份下的 `requestId` | 处理 |
|---|---|
| 同键同内容，已完成且结果仍有效 | 重放复核后的结果，不重复调用模型或扣费 |
| 同键同内容，仍在执行 | HTTP 409 `COACH_REQUEST_IN_PROGRESS` |
| 同键不同内容 | HTTP 409 `IDEMPOTENCY_KEY_REUSED` |

### 客户军师 SSE 事件

响应头含 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-store`、`X-Accel-Buffering: no`。每个事件由一行 `event`、一行 JSON `data` 和一个空行组成。每 15 秒发送注释心跳 `: heartbeat`，客户端忽略注释。HTTP 分块和 UTF-8 字符、SSE 事件之间均无边界对应关系。

| 顺序 | event | data 和消费方式 |
| --- | --- | --- |
| 1 | `meta` | 保留 `{customerId, knowledge:[{ref,title,url}], evidenceCoverage, knowledgeStatus, missingCalls?}`，增加 `{conversationId, contextVersion, requestId, generation, invalidatedReason?}`。引用 URL 保留原段落锚点 |
| 2 | `section` | `{"name":"diagnosis"}`，开始诊断 |
| 3 | `delta` | `{"text":"…"}`，按收到顺序追加到诊断 |
| 4 | `section` | `{"name":"approach"}`，开始跟进做法 |
| 5 | `delta` | `{"text":"…"}`，按收到顺序追加到做法 |
| 6 | `drafts` | `{items:[{id,text,refs,priceVerification}]}`，一次发出 2–3 条完整草稿。本次响应内的 ID 为 `D1` 起的顺序编号。`priceVerification` 为 `{priceUnverified, citations}`：金额在引用的知识原文里出现过才保留，否则替换为 `［待核价］` 并标 `priceUnverified: true`，这类草稿不能一键复制或直接发送 |
| 7 | `done` | `{}`，成功结束 |
| 异常终点 | `error` | `{code,message}`，随后关闭流。已断开的连接可能收不到该事件 |

诊断和做法的 `delta` 由服务端按句核对金额后再发出，跨分块的未核实金额也会替换为 `［待核价］`。核价使用命中段落的正文、产品归属、标题路径与版本。混合数字按完整金额识别，粉丝、人数和课时等数量不能作为报价依据。存在明确产品时须匹配产品，归属冲突或不明的金额不能放行。草稿只核对自身引用，任一金额未通过则遮住该条全部金额。

每段至少一条非空内容。草稿正文每条最多 500 个 Unicode 码点，检查电话、微信、邮箱、链接等联系方式。任何一条不合格会使整组草稿失效。每条 `refs` 是本次 `meta.knowledge` 中已使用的编号数组，可为空。

通话按销售确认的聊天位置放入上下文，最近 30 条之外另外选取至多 3 次较早的通话及前后各 2 条消息。已关联录音不再作为独立的最近录音重复提供。语音摘录保留说话人，销售速记、未知说话人和缺失内容都不能作为客户原话。缺少通话原话时，SSE 的 `meta.missingCalls` 提示本次参考范围内的缺口数。修改关联或转写后，旧草稿随材料版本变化失效。

模型上下文包括客户卡投影、按对话位置排列的最近 30 条记录、已确认截图文字、粘贴文本、问题和匹配段落。知识检索使用最近聊天、粘贴文本和问题，沿用飞书分词和段落匹配，最多返回 K1–K5。知识状态为 `matched / no-match / unconfigured / failed`。读取失败仍可生成通用建议，此时知识列表为空。`evidenceCoverage` 与客户卡一致，`chat` 表示有归档或导入的聊天，`none` 表示无此类证据。另行粘贴或选择截图不会改变这一字段。

## 无客户通用知识问答（V3.1）

`POST /sales/m-api/coach/general` 声明 `sales_wecom` 鉴权，使用 Bearer 和 `Content-Type: application/json`，成功返回 HTTP 200 和独立的 UTF-8 `text/event-stream`。请求体上限 64 KiB，仅允许 `{question, conversationId?, requestId}`。问题和本轮请求编号必填，追问可带通用问答自己的会话编号。任何额外字段均返回 400 `INVALID_ARGUMENT`，包括客户标识、批次、录音、粘贴内容及 `generation`。

通用模式只使用通用会话和知识库，不读取客户上下文，不返回客户 `drafts`，不提供客户写入动作。只有用户主动选择通用问答时才进入该模式。客户军师返回 409 `CONTACT_RESTRICTED` 后不得自动切换。

| 顺序 | event | data 和消费方式 |
|---|---|---|
| 1 | `meta` | `{mode: "general", conversationId, contextVersion, requestId, knowledge, knowledgeStatus}` |
| 2 | `delta` | `{text}`，按到达顺序追加回答片段 |
| 3 | `answer` | `{text, refs, priceVerification}`，完整答案、引用及核价结果 |
| 4 | `done` | `{}`，成功结束 |
| 异常终点 | `error` | `{code, message}`，随后关闭流 |

增量和最终答案都按知识库引用核价。未核实的金额替换为 `［待核价］`。客户端按 `answer` 展示完整答案，不把它再次追加到 `delta` 后。

## 配置、隐私与断流

- 沿用 `mobileAi.enabled`（默认 false）和 `mobileAi.dailyLimit`（默认每人 30 次），按员工和上海业务日计数。获得名额后，取消、模型失败和超时均已计次。幂等重放不再扣减，朋友圈退役后不消耗名额。
- 使用工作台的 DeepSeek 密钥、模型配置、沙箱模型开关、全局模型限额和熔断状态。每次生成只发起一个上游请求。知识读取与整段模型生成共用 **60 秒**预算，客户军师从批次校验开始计时。数据准备和网络等待均在写事务之外。
- 客户流通过登记的员工、token 哈希、绑定和客户定位。客户端断开、取消读取、会话到期、登出、撤权、解绑或超时会取消上游请求。客户负责人变化或 `wecom.removed` 变为 `true` 时，在最外层事务提交成功后中止该客户的流。回滚会丢弃回调。
- 每次发送分段或增量、交付草稿或答案前重新核验会话。客户军师还要按最新负责人复核权限。进程内的提交后通知可以主动取消正在等待的流，其他进程的变更在下一次复核时生效。
- 粘贴文本、截图文字和模型输出不得写入请求日志。客户军师请求日志字段为 `customerId, charCount, elapsedMs, code`。字数统计问题、粘贴及已取到的截图文字。模型调用统计沿用既有配额回执。

## 错误处理

首个事件之前的拒绝为 HTTP JSON `{error,code}` 并带 `Cache-Control: no-store`。已经收到 HTTP 200 后按 SSE 的 `error` 或 `done` 判定结果；提前 EOF 也应视为未完成。

| HTTP / 阶段 | 错误码 | 含义 |
| --- | --- | --- |
| 400 / 405 / 413 | `INVALID_ARGUMENT / METHOD_NOT_ALLOWED / BODY_TOO_LARGE` | 字段、JSON 类型或长度无效，方法错误，或字节数超限 |
| 401 / 403 | 手机会话核验原码、`MOBILE_SCOPE_FORBIDDEN` | 无有效会话、已撤权，或使用老板飞书会话 |
| 404 | `CUSTOMER_NOT_FOUND` | 找不到可读的该主体客户 |
| 409 | `BATCH_NOT_CONFIRMED / SANDBOX_BLOCKED` | 批次未经确认或沙箱禁止模型调用 |
| 429 / 503 | `AI_QUOTA_EXCEEDED / AI_DISABLED` | 人均日额度耗尽或手机 AI 关闭 |
| 429 / 503 | `MODEL_LIMIT / MODEL_PAUSED` | 全局模型额度或暂停状态拒绝调用 |
| 502 或流内 | `AI_UPSTREAM_ERROR` | 模型通道不可用 |
| 499 或流内 | `CLIENT_DISCONNECTED` | 客户端在准备或输出期间已断开 |
| 504 或流内 | `AI_TIMEOUT` | 总时限到期 |
| 流内 | `AI_OUTPUT_INVALID` | 输出截断、分段错误、草稿数量、内容、长度或引用校验失败 |
| 撤销或断开 | `CLIENT_DISCONNECTED / CUSTOMER_ACCESS_REVOKED` 或手机撤销原码 | 常见手机码有 `MOBILE_LOGOUT / MOBILE_BINDING_REVOKED / MOBILE_ACCESS_REVOKED / MOBILE_SALES_REVOKED / MOBILE_SESSION_EXPIRED`。连接尚可写时发送终止原因 |

## 网关与核心服务对接

Harness 代理会对所有 `/sales/m-api/` 路径传递客户端取消信号。非 manager 请求的手机 Bearer 必须以 `dsh_m_` 开头，后接 43 个 ASCII 字母、数字、下划线或短横线。`Bearer` 大小写不限，token 原样转发。

1. 两个 POST 入口都须在 `contracts.mjs`、`core/routes.mjs`、`core/index.mjs` 和 `sales-team-gateway.mjs` 中对齐。网关转发 Bearer、JSON 类型和请求体。网关与 core 均按实际字节限制在 64 KiB，超出返回 413，无 Content-Length 时也要累计实际字节。
2. 原样转发前置 HTTP 状态和错误 JSON。对于 SSE，立即发送响应头并逐块透传正文，关闭代理缓冲及缓存，保留注释心跳和空行。`deploy/linux/caddy/Caddyfile` 须对 `/sales/m-api/sidebar/coach` 和 `/sales/m-api/coach/general` 同时排除 gzip 和 zstd 压缩。
3. 将客户端断开和取消读取传给 core 的 Request.signal 或上游 HTTP 连接。两个入口均使用 75 秒 SSE 网关时限，覆盖完整 60 秒预算，空闲时限要长于 15 秒心跳间隔。不要自动重放 POST。
