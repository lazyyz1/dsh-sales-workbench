# 企微侧边栏 AI 军师

`POST /sales/m-api/sidebar/coach` 接受 `Content-Type: application/json` 和 `Authorization: Bearer <手机会话 token>`。请求体上限为 **65,536 字节**，不接受查询参数。成功时返回 HTTP 200 和 UTF-8 SSE。客户端应使用支持 POST、Bearer 和流式读取的 fetch。

## 多人转写

军师按姓名、所属方和身份区分多位发言人。MD 导入只作背景，客户方其他人、第三方和待确认发言均不能当作客户本人原话。人工标记的内部复盘及无关内容保留在原始转写查看页，从军师和一户一档的分析输入中排除。新录音有三个以上独立说话人编号时，在核对前不引用转写内容。人工修改引起转写版本变化后，旧建议失效并重新进入档案分析队列。

## 请求

| 字段 | 约定 |
| --- | --- |
| `customerId` | 正式客户 ID。也可以省略，用 `corpId + externalId` 定位 |
| `corpId, externalId` | 企业 ID 必须与会话的已核验绑定相同。按外部联系人定位时两个字段都要传。与客户 ID 一起传时也会核对 |
| `pastedText` | 可选字符串，最多 6000 个 Unicode 码点 |
| `batchIds` | 可选数组，可为空。每项须为非空字符串，指向当前员工可用的当前客户已确认截图批次 |
| `question` | 可选字符串，最多 300 个 Unicode 码点 |

只接受 `sales_wecom` 会话。与手机客户详情共用正式客户、crmV2、企微主体和 `canReadOwner` 校验。客户缺失、企微联系人已删除、未迁移、跨主体或超出可读范围均返回同一个 404。

开发 A 在创建 core 时提供 **函数** `config.confirmedBatch({ personId, bindingId, customerId, batchId })`，支持同步返回或 Promise。服务端在同一读快照核对员工、绑定行、客户及该批次的有效确认回执，命中时返回 `{ text: string }`，其他情况返回 `null`。默认实现读取工作台证据库。历史回执缺少员工或绑定行、没有回执或批次已撤回时返回 `null`。任一批次不可用时整次请求返回 409，此时还未扣减手机 AI 名额。

## SSE 事件

响应头含 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-store`、`X-Accel-Buffering: no`。每个事件由一行 `event`、一行 JSON `data` 和一个空行组成。每 15 秒发送注释心跳 `: heartbeat`，客户端忽略注释。HTTP 分块和 UTF-8 字符、SSE 事件之间均无边界对应关系。

| 顺序 | event | data 和消费方式 |
| --- | --- | --- |
| 1 | `meta` | `{customerId, knowledge:[{ref,title,url}], evidenceCoverage, knowledgeStatus}`。引用 URL 保留原段落锚点 |
| 2 | `section` | `{"name":"diagnosis"}`，开始诊断 |
| 3 | `delta` | `{"text":"…"}`，按收到顺序追加到诊断 |
| 4 | `section` | `{"name":"approach"}`，开始跟进做法 |
| 5 | `delta` | `{"text":"…"}`，按收到顺序追加到做法 |
| 6 | `drafts` | `{items:[{id,text,refs,priceVerification}]}`，一次发出 2–3 条完整草稿。本次响应内的 ID 为 `D1` 起的顺序编号。`priceVerification` 为 `{priceUnverified, citations}`：金额在引用的知识原文里出现过才保留，否则替换为 `［待核价］` 并标 `priceUnverified: true`，这类草稿不能一键复制或直接发送 |
| 7 | `done` | `{}`，成功结束 |
| 异常终点 | `error` | `{code,message}`，随后关闭流。已断开的连接可能收不到该事件 |

诊断和做法的 `delta` 由服务端按句核对金额后再发出，跨分块的金额也会替换为 `［待核价］`。勿扰客户（标了勿扰，或说过别联系且之后没有明确同意再联系）在调用模型前直接返回 409 `CONTACT_RESTRICTED`；同事的客户只读，返回 403 `READ_ONLY`。

每段至少一条非空内容。草稿正文每条最多 500 个 Unicode 码点，检查电话、微信、邮箱、链接等联系方式。任何一条不合格会使整组草稿失效。每条 `refs` 是本次 `meta.knowledge` 中已使用的编号数组，可为空。

通话按销售确认的聊天位置放入上下文，最近 30 条之外另外选取至多 3 次较早的通话及前后各 2 条消息。已关联录音不再作为独立的最近录音重复提供。语音摘录保留说话人，销售速记、未知说话人和缺失内容都不能作为客户原话。缺少通话原话时，SSE 的 `meta.missingCalls` 提示本次参考范围内的缺口数。修改关联或转写后，旧草稿随材料版本变化失效。

模型上下文包括客户卡投影、按对话位置排列的最近 30 条记录、已确认截图文字、粘贴文本、问题和匹配段落。知识检索使用最近聊天、粘贴文本和问题，沿用飞书分词和段落匹配，最多返回 K1–K5。知识状态为 `matched / no-match / unconfigured / failed`。读取失败仍可生成通用建议，此时知识列表为空。`evidenceCoverage` 与客户卡一致，`chat` 表示有归档或导入的聊天，`none` 表示无此类证据。另行粘贴或选择截图不会改变这一字段。

## 配置、隐私与断流

- 沿用 `mobileAi.enabled`（默认 false）和 `mobileAi.dailyLimit`（默认每人 30 次）。朋友圈与军师共享员工在上海业务日的同一计数。获得名额后，取消、模型失败和超时均已计次。
- 使用工作台的 DeepSeek 密钥、模型配置、沙箱模型开关、全局模型限额和熔断状态。单次流只发起一个上游请求。读取请求并确定客户后，从批次校验开始，知识读取与整段模型生成共用 **60 秒**预算。数据准备和网络等待均在写事务之外。
- 会话通过登记的员工、token 哈希、绑定和客户定位活动流。客户端断开、取消读取、会话到期、登出、撤权、解绑或超时会取消上游请求。客户负责人变化或 `wecom.removed` 变为 `true` 时，在最外层事务提交成功后中止该客户的流。回滚会丢弃回调。
- 每次发送分段或增量、交付草稿前都会重新 verify 手机会话并按最新客户负责人检查读权限。进程内的提交后通知可以主动取消正在等待的流；其他进程的变更在下一次复核时生效。
- 粘贴文本、截图文字和模型输出仅在本次请求内使用。军师请求日志字段为 `customerId, charCount, elapsedMs, code`。字数统计问题、粘贴及已取到的截图文字。模型调用统计沿用既有配额回执。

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

## 开发 A 网关对接

Harness 代理会对所有 `/sales/m-api/` 路径传递客户端取消信号。非 manager 请求的手机 Bearer 必须以 `dsh_m_` 开头，后接 43 个 ASCII 字母、数字、下划线或短横线。`Bearer` 大小写不限，token 原样转发。

1. 将上述 POST 路径、Bearer、JSON 类型和请求体传给同一工作台。网关与 core 均按字节限制在 64 KiB，超出返回 413。无 Content-Length 时也要累计实际字节。
2. 原样转发前置 HTTP 状态和错误 JSON。对于 SSE，立即发送响应头并逐块透传正文；关闭代理缓冲、缓存与 `text/event-stream` 压缩。保留注释心跳和空行。
3. 将客户端断开和取消读取传给 core 的 Request.signal 或上游 HTTP 连接。网关响应时限应覆盖完整 60 秒预算，空闲时限要长于 15 秒心跳间隔。不要自动重放 POST。
