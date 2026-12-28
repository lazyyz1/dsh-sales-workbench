# 老板大脑与指令接口（M1-4 本地候选）

沿用[公司登录](office-feishu-identity.md)与[销售看板权限](sales-v4-accounts.md)。本契约独立于移动端 `API_CONTRACTS`。旧看板的 `board` 和 `departments` 维持只读。4C 由 Core 保存本人对话，按需调用模型和进程内只读工具。完整看板的电脑及手机浏览器可按授权显示「AI 公司大脑」，未接入指令下发。

## 认证与传输

- Core 使用进程环境变量。大脑要求 `DSH_BOSS_BRAIN=1` 和 `DSH_BOSS_BRAIN_EMPLOYEES`，老板指令另用 `DSH_BOSS_DIRECTIVES=1` 和 `DSH_BOSS_DIRECTIVES_EMPLOYEES`。名单为逗号分隔的工作台员工稳定键。缺失、空、含非法项或本人未命中时返回 404。
- 办公网关和 Core 独占 `DSH_BOSS_BRAIN_PROXY_TOKEN`，仅允许 32 至 256 位字母、数字、下划线或连字符。不得复用销售代理、录音、跟进桥或 Work Pulse 凭据。网关只转发员工 Cookie 和必要的 JSON 类型，另加内部服务头 `x-office-boss-brain-auth`。缺少可用代理配置或连接失败返回 503 `UPSTREAM_UNAVAILABLE`。不走个人 Harness、会话宽限或重定向。销售可信入口在进程内分发。
- 浏览器仅凭唯一有效的 `sales_workbench` 登录，不接受 Authorization。POST、PATCH、DELETE 必须携带与固定 HTTPS 入口一致的原始 Origin，拒绝跨站请求。JSON 正文上限 16 KiB，DELETE 可以无正文。所有响应均为 `Cache-Control: private, no-store` 和 `X-Content-Type-Options: nosniff`。
- Core 逐次核验当前应用、租户、在职状态、销售资格及任期、显式老板配置和两项看板权限的 ALL 范围。拒绝销售视图、仅汇总、已撤权或待重新登录的会话。响应前复核原会话、权限版本、开关和北京时间 22 点业务日。客户端不得指定 `teamId`。

## 接口

下表相对路径统一以 `/api/boss-board/v1` 为前缀。

| 方法 | 路径 | 授权通过后的 M1-4 响应 |
| --- | --- | --- |
| GET | `/brain/meta` | 200，`schemaVersion=1`、`enabled=true`、登录上下文标记 `contextId`、`scopeLevel=ALL`、配置标记 `modelConfigured`、已挂载部门 `departments`、获准工具 `tools` 和 `quickPrompts`。配置标记不表示模型服务可调用 |
| GET | `/brain/conversations` | 200，`schemaVersion=1` 和 `conversations`。本人最近更新的 20 条有效会话，各含 `id,title,updatedAt,turnCount` |
| GET | `/brain/conversations/:id` | 200，`schemaVersion=1`、`conversation` 与按写入顺序排列的 `turns`。每条含 `id,requestId,role,content,createdAt,payload`，助手轮次保留原结构化响应，用户轮次的 payload 为 null |
| DELETE | `/brain/conversations/:id` | 200，`{"ok":true,"deleted":true}`，仅删除本会话、轮次和请求 |
| POST | `/brain/chat` | 200，返回本轮回答与服务端核验的数据，见下文 |
| GET | `/directives` | 503 `UPSTREAM_UNAVAILABLE`，指令服务尚未接入 |
| POST | `/directives/draft`、`/directives/:id/confirm`、`/directives/:id/cancel` | 同上 |
| PATCH | `/directives/:id` | 同上 |

`:id` 为 1 至 128 个字母、数字、下划线或连字符。大脑根路径及未登记子路径返回 404。销售侧 `/sales/m-api/directives` 及子路径仅预留直连边界，未开放业务操作。

参数错误返回 400 `INVALID_ARGUMENT`，登录失效返回 401 `LOGIN_REQUIRED`，权限或来源不符返回 403 `FORBIDDEN_SCOPE`，方法错误返回 405 `METHOD_NOT_ALLOWED`，超限返回 413 `BODY_TOO_LARGE`，格式不支持返回 415 `UNSUPPORTED_MEDIA_TYPE`。

## 对话与幂等

纯汇总入口及 `boardSummaryOnly` 不探测大脑。完整看板只在 meta 返回 200 且明确启用后显示标签。刷新、切换统计周期或从后台恢复时，重新核验后才展示原会话。换人、授权版本改变、进入汇总或收到 401/403 时取消请求，清除本地列表、轮次及草稿。对话内容不写浏览器持久存储。

`contextId` 为会话与授权版本的不可逆摘要（64 位小写十六进制）。看板在后续历史、删除及问答请求中用 `X-Boss-Brain-Context` 回传，网关透传。Core 在原鉴权基础上比对，标记不符返回 403，避免另一标签页换号后提交旧草稿。该请求头仅作附加前置条件，不能替代登录凭据。既有未携带标记的调用仍须完成全部鉴权。

4C 接口不接受查询参数。`POST /brain/chat` 只接受 JSON 对象，必填非空字符串 `message`（1 至 1000 字）与 `idempotencyKey`（8 至 128 字）。续聊另传 `conversationId`，规则同路径编号。一次成功写入一对用户和助手轮次，时间字段 `createdAt,updatedAt` 使用 Unix 毫秒。没有已完成轮次的会话不出现在列表。

返回字段为 `schemaVersion=1, conversationId, turnId, requestId, answer, degraded, dataAsOf, toolTraces, cards, drilldowns, draftDirectives`。其中 `turnId` 为助手轮次编号，`draftDirectives` 固定为空数组。

- `answer` 仅作文本展示，不解释为 HTML 或可执行链接。经营数字以 `cards[].data` 为准。每张卡含工具编号、标题、状态、覆盖情况、观察时间和口径提示，未知保留 null。`toolTraces` 记录本轮成功取得数据的工具及指标版本。`dataAsOf` 为最后一项真数的 ISO 时间，无数据为 null。
- 每个 `toolTraces[]` 项包含 `toolId, department, title, status, asOf, metricVersion, coverage`，部门与工具标题取自只读注册表。
- 正常与降级回答使用同一投影。`sales.customers.search.v1` 卡片的 `data` 含 `totalMatched, returnedCount, truncated, items`。每行仅含 `customerId, displayName, organization, grade, stage, ownerName, uploadStatus, overdue, contactRestricted, fullDnd`。文本沿用工具脱敏，含标记或可疑指令的姓名用星号遮蔽。未知上传状态保留 null，截断时显示总数和实际返回数。
- `drilldowns` 仅含服务端校验并去重的 `target, webHref, harnessHash, label` 和客户目标的 `ref`。客户来自检索实际返回项，标签取「查看客户：」加脱敏显示名和已有评级，待评省略等级。汇总对应「查看团队日报」，同批对应「查看销售团队」。模型文案不参与生成。客户端只允许三种目标及与之匹配的同源路径和 Harness 哈希，下钻入口独立复验。
- 模型故障且已有本轮真数时，复验通过才返回 200 和 `degraded=true`，显示“AI 总结暂时繁忙，已为你拉出本轮实时只读数据”。失权或跨北京时间 22 点一律中止，返回 403 `FORBIDDEN_SCOPE`，不返回数据卡。
- 历史按租户、本人、销售任期与授权版本隔离。Core 另从服务配置文件核实显式老板角色，文件无法核实时拒绝。会话不存在、已过期、属于他人或授权版本不匹配返回 404 `NOT_FOUND`。停用、换租户、离职或删除人员时清除三表对应数据。最后成功对话后保留 30 天，启动及每小时分批清理。
- 同一老板跨会话仅允许一条进行中请求，冲突返回 409 `BOSS_BRAIN_BUSY`。租约 45 秒，认领前及定时清理时回收，旧令牌无法写回。同一请求键更换消息或会话返回 409 `IDEMPOTENCY_CONFLICT`。同参成功响应仅在同一业务日、同一授权下重放，不重复计费。切日后旧键返回 403，需重新提问。

## 模型与限额

进程环境按 `DSH_BOSS_BRAIN_MODEL`、`DSH_OFFICE_DEFAULT_MODEL`、当前工作台模型、`deepseek-flash` 顺序选择，跳过停用型号。非流式请求最多 4 轮、8 次工具调用，每条工具消息上限 24 KiB，携带同一业务日最近 6 条历史。每次上游请求 JSON 上限 96 KiB，输出上限 2048 token，整轮共用 35 秒截止信号。

每老板每上海业务日默认 120 次提问，使用 `DSH_BOSS_BRAIN_DAILY_LIMIT` 设置非负整数。删除历史不返还额度。每次模型往返独立计入 Core 全局用量和熔断，不扣手机销售额度。额度耗尽返回 429 `BOSS_BRAIN_RATE_LIMITED`。暂停、沙箱及熔断返回 503 `BOSS_BRAIN_PAUSED`。模型未配置或模型失败且无可用数据时返回 503 `BOSS_BRAIN_UNAVAILABLE`。

## 进程内只读工具

`/brain/meta` 不执行查询。当前挂载 `sales`，每项公开 `id`、`modelToolName`、`department`、`title`、`description`、`kind`、`permission`、`scopes`、`sensitivity`、`metricVersion`。六项均为 `read`、`sales:board:read`、`["ALL"]`。同批未获批时只列五项。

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
