# 手机端客户与草稿接口（M4 / M5）

**只读经营汇总例外**　移出销售后重新登录的显式老板会话带 `boardSummaryOnly: true`。只能查看经营汇总和登出。下文涉及 `boss_feishu` 的客户列表、专用下钻、红线、工作号及雷达操作均不适用于这类会话，服务端统一拒绝。详见[只读经营汇总权限](sales-v2-mobile-auth.md#移出销售后重新登录的只读经营汇总)。

一人一号试点新增手机飞书销售会话 `sales_feishu`。无号或接待冲突时保留本人普通跟进、计划以及既有同公司客户查看范围，按当前销售资格、客户主责和操作逐次判定。此会话不提供工作号证明，不能上传或确认截图、签发企微侧栏签名或使用老板专属能力。原有截图、录音和证据查看权限保持。详见[登录与接待号核验](sales-v2-mobile-auth.md)。

客户列表（含 mine、all、已建档筛选和看板下钻）及跟进计划队列在计数和分页前排除已移出日常跟进的客户。按编号或企微外部联系人查询保留原权限、只读与查看留痕规则。移出不改变历史统计。恢复规则见 [销售业务规则](sales-sop-rules.md)。

> V3.1 Wave 0 冻结的是接口约定。新增能力、校验和退役行为分批实现，部署进度见[线上现状](CURRENT-STATUS.md)。客户军师和通用问答见[军师协议](sales-v2-sidebar-coach.md)。

网关向销售核心透传手机 Bearer、查询串、请求方法和 Content-Type，响应保留状态码与 `Cache-Control: no-store`。Bearer 方案名不区分大小写，之后为一个空格、小写 `dsh_m_` 和 43 个 base64url 字符。企微销售使用 `sales_wecom` 会话，截图与签名的企业身份取自已核验的绑定。客户读写权限逐次核验。红线接口也接受 `boss_feishu`，手机老板雷达仅接受该会话。

工作台当前租户须有效且与员工 `actor.tenantId` 一致。客户卡显式设置的 `tenantKey` 须与工作台一致。历史卡缺少此字段或值为 null 时，服务端按当前负责人 ID 查询人员目录的飞书租户；全范围销售也适用。列表在分组计数和分页前剔除越界及无法证明归属的卡。跨公司、跨租户或无法证明归属的客户，按 ID 或企微号读取、写入、成交、交接和侧边栏军师都返回 404 `CUSTOMER_NOT_FOUND`。同公司同事的客户可以读，写入返回 403 `READ_ONLY`。会话与当前工作台租户不符时，客户入口（含列表、军师）同样返回 404；朋友圈草稿和签名入口返回 403 `MOBILE_SCOPE_FORBIDDEN`。

**企微公司归属校验（V4 第一阶段）**　客户显式租户和已知负责人租户发生冲突时拒绝访问。服务端只给已核验来源的新卡记录公司归属，忽略导入请求自报的租户。同公司待认领新卡可在全部客户中只读查看，不能直接写入。历史卡仅能关联到待认领队列时，离线对账列出候选，线上读取与写入均不接受候选作为授权依据。归属冲突、内部编号和对账理由不通过客户接口返回。详情、证据、原图和录音沿用同一服务端校验和查看审计。

| 方法与路径 | 查询参数或 JSON 请求体 | 200 返回 | 主要错误 |
|---|---|---|---|
| `GET /sales/m-api/customers` | 可选 `scope, planBucket, uploadState, sort, focus, bucket, stage, grade, q, ownerId, wecomAccount, tag, targetOnly, archived, cursor, limit, asOf` | `{asOf, counts, planCounts?, uploadCounts, dispositionCounts?, items: Card[], nextCursor}` | 400 `INVALID_ARGUMENT / CURSOR_INVALID`，403 `MOBILE_BOARD_FORBIDDEN` |
| `GET /sales/m-api/customers/by-external` | 必填 `corpId, externalId`，按 `weComCustomerId` 定位 | `Detail` | 400 `INVALID_ARGUMENT`，404 `CUSTOMER_NOT_FOUND` |
| `GET /sales/m-api/customers/:id` | 路径中的客户 ID | `Detail` | 404 `CUSTOMER_NOT_FOUND` |
| `POST /sales/m-api/customers/:id/crm` | `{version, patch}` | `{version, customer: Card}` | 400 字段或组合无效，404 超出范围，409 版本或业务冲突，413 体积超限 |
| `POST /sales/m-api/customers/:id/crm/suggestion` | `{version, decision, signature, wakeAt?, dealId?}` | `{version, customer: Card}` | 同上，另有 409 `NO_SUGGESTION / SUGGESTION_CHANGED` |
| `POST /sales/m-api/customers/:id/crm/confirm-grade` | `{version}` | `{version, customer: Card}` | 销售「确认等级不变」，S/A/B/C 重新计时。已结案或没有在跟进等级时 409，版本不符 409 `VERSION_CONFLICT` |
| `POST /sales/m-api/customers/:id/crm/regrade` | `{apply: boolean}` | `{id, status}` | 仅 `admin / platform_admin` 角色，且要对该客户有写权限，否则 403。`apply: false` 只预览，`true` 才加入重评队列 |
| `GET /sales/m-api/customers/:id/deals` | 路径中的客户 ID | `{version, canEdit, readOnly, summary, items}` | 404 `CUSTOMER_NOT_FOUND` |
| `POST /sales/m-api/customers/:id/deals` | `{version, requestId, amount, paid?, date?, product?}` | `{deal: {id, amount, paid, date, product}, version, customer: Card, suggestionResolved?}` | 400 参数错误，403 只读，404 客户不可见，409 版本、幂等键冲突或未迁移，413 正文超限 |
| `POST /sales/m-api/customers/:id/deals/revoke` | `{version, requestId, dealId, reason}` | `{deal: {id, status: "revoked", revokedAt}, version, customer, summary}` | 逐笔撤销，错误见下文 |
| `POST /sales/m-api/boss/radar` | `{action, id}` | `{ok: true, count, handled}` | 仅允许显式授权的老板会话处理可见告警 |
| `GET /sales/m-api/wecom/jssdk-sign` | `url`，当前企微页面的完整 HTTPS URL，去除片段后作为一个查询参数编码 | `{corpId, agentId, timestamp, nonceStr, signature, agentSignature}` | 400 URL 无效，401/403 会话或绑定无效，409 `WECOM_BINDING_REQUIRED` 需先绑定工作号或 `SANDBOX_BLOCKED` 沙箱拦截企微读取，502 企微请求失败，503 公开地址未配置 |

### 客户成交查询、登记与撤销（V3.1）

每次请求（含重试）先复核当前身份、租户和客户权限，再检查版本或读取回执。查询接受手机 Bearer，服务端在 `viewSnapshot()` 中复用 `customer-access.mjs` 判权。查看同事客户只读，通过 `recordView()` 留痕，同一资源 5 分钟内只记一次。只有当前负责人本人的销售会话可登记或撤销。

**查询**只返回 `confirmed` 记录，按成交日期、确认时间倒序排列。`latest` 为第一笔明细，金额与收款以整数分求和后换算成元。顶层 `version` 供撤销防冲突，`summary` 为 `{count, amount, paid, latest}`，无成交时 `latest` 为 `null`、`items` 为空数组。每笔包含 `{id, product, amount, paid, date, confirmedAt, ownerName, wecomAccountName, canRevoke}`。客户端按每笔的 `canRevoke` 展示撤销操作。

**登记**仍返回 HTTP 200。服务端在同一事务内确认成交、把 crmV2 更新为 `won` 并保存回执，无需再向 `/crm` 传 `dealId`。

- `version` 取客户详情版本。`requestId` 必填，限 1–128 个 ASCII 字母、数字、下划线或短横线。新键遇到旧版本返回 409 `VERSION_CONFLICT`，顶层含当前 `version`。
- `amount` 为正数，单位元。金额与收款均沿用 PC 的小数校验（最多两位），收款不得超过成交金额。`paid` 默认为 0。`date` 省略时取上海当天，显式日期为有效的 `YYYY-MM-DD` 且不得晚于当天。`product` 默认空串，按 PC 规则整理空白并截至 40 个字符。
- 在仍有读写权限的前提下，同一客户、同一键和相同成交字段重试返回首次的成交、客户卡和版本，跨日重试沿用首次成交日期。同键提交不同的有效成交字段返回 409 `DEAL_REQUEST_CONFLICT`。
- 过渡期保留旧请求的 `suggestionSignature` 和旧回执的 `suggestionResolved` 解析。新入口不传签名，新请求不得采纳历史 `won` 建议。旧日报成交入口与客户卡共用同一业务命令，关闭 `deal-confirm` 和 `deal-dismiss` 建议路径。

**撤销**使用查询返回的 `version` 和所选记录的 `id`（提交为 `dealId`）。每次撤销带独立的 `requestId`，格式同登记。`reason` 去除首尾空白后须为 1–200 个 Unicode 码点。同一客户、同一键、同一成交和相同理由重放首次结果。换成交或理由返回 409 `IDEMPOTENCY_KEY_REUSED`，用新键再次撤销同一笔返回 409 `ALREADY_RESOLVED`。成功时返回已撤销记录、更新后的版本、客户卡和同查询结构的汇总。

| HTTP 状态 | 撤销错误码 |
|---|---|
| 400 | `INVALID_ARGUMENT` |
| 403 | `READ_ONLY` |
| 404 | `CUSTOMER_NOT_FOUND`、`DEAL_NOT_FOUND` |
| 409 | `VERSION_CONFLICT`、`IDEMPOTENCY_KEY_REUSED`、`ALREADY_RESOLVED`、`CRM_NOT_MIGRATED` |

### 团队日报成交明细（V3.1）

`GET /sales/team-api/session-info`、`GET /sales/team-api/customers?view=bootstrap` 和完整客户数据响应保留原字段，统一由服务端计算顶层 `capabilities`。四个布尔字段为 `viewTeamDaily`、`viewTeamDealDetails`、`backfillAllDaily`、`qualityReview`。切换到销售视角后立即重新计算。旧会话收到 `MOBILE_SESSION_VIEW_CHANGED` 时，刷新会话并重新获取当前视角的权限。

唯一明细入口为 `GET /sales/team-api/daily?view=deal-details&date=YYYY-MM-DD&accountId=xxx`。`date` 必填，不能晚于当前业务日。`accountId` 可省略，此时响应中的 `accountId` 为 `null`。服务端每次复核 `viewTeamDealDetails` 和团队成员范围，在授权范围内按工作号筛选后再计算明细与汇总。

- 响应为 `{date, accountId, summary, dealDetails}`。`summary` 含 `{sales, payments, saleAmount, paymentAmount}`，依次为成交单数、收款笔数、成交金额和收款金额。
- `dealDetails` 每笔含 `{dealId, customerId, customerName, product, amount, paid, date, confirmedAt, confirmedOwnerName, currentOwnerName, wecomAccountId, readOnly}`。按确认时的工作号对账，旧记录缺工作号时沿用客户当前号。区分确认时和当前负责人，同事客户只读并按查询成交同一资源留痕。
- 只统计已确认成交。按 `dailyWindow()` 取北京时间前一日 22:00（含）至当日 22:00（不含），用 `dealRegistrationTime` 归日，优先 `confirmedAt`，缺失时手工记录沿用 `createdAt`。金额以整数分汇总对账。

### 手机老板雷达（V3.1）

`POST /sales/m-api/boss/radar` 由网关转发 Bearer，仅接受显式授予 `boss` 角色的 `boss_feishu` 会话。`action` 取 `mark`（标记已处理）或 `unmark`（取消标记）。服务端先核验告警 `id` 属于当前老板可见的雷达集合，拒绝伪造或越权编号。复用既有处理状态持久化逻辑，成功返回 `{ok: true, count, handled}`。

### 企微 JS-SDK 签名

`url` 必须位于工作台公开 origin 的 `/sales/m` 或其子路径。保留原始查询串的顺序和转义。签名返回的 `timestamp` 以秒为单位，两种签名共用 `timestamp` 和 `nonceStr`。服务端从会话的已核验绑定确定企业、从工作台配置确定应用，获取票据前和返回结果前复核授权。调用者不传 `corpId` 或 `agentId`。无效地址返回 `INVALID_ARGUMENT`，会话错误沿用手机会话码，验权期间撤权返回 `FORBIDDEN`，企微失败返回 `WECOM_UPSTREAM_ERROR`，公开地址缺失返回 `WECOM_UNCONFIGURED`。

## 上级交办

M2-2 销售端已部署并启用（`9a15d54`）。电脑端和手机 H5 客户首页静默查询本人交办。404 隐藏入口。投影增加脱敏的下发人 `issuerName`、执行人 `assigneeName`，缺失或已删除返回 null。电脑请求通过 `X-Sales-Employee-ID` 额外核对当前员工。内部核查或全面勿扰只允许内部办理。只有待处理的客户跟进且有匹配的 `actionLinks.customer` 才可打开原客户详情。

电脑使用 `/?directive=<id>` 或 `/sales/team?directive=<id>`，经登录和外壳转到销售工作区。H5 使用 `/sales/m/#directives` 或 `/sales/m/#directives/<id>`。直达仅接受单个符合 `^DIR-[0-9a-f]{24}$` 的编号，不附带客户资料或票据。打开后按当前会话重新获取本人列表，只定位其中的匹配项。接收或完成后重新拉取，办理回执不写浏览器存储。

M2-1 交办接口代码默认关闭，`9a15d54` 已部署并对指定名单启用，限 4 位显式老板发起。销售侧仅检查[交办总开关](boss-brain-api.md#认证与传输)，老板名单仅限制发起端。三条接口均须同租户、在职、当前任期的一线销售会话。办公入口使用唯一父 Cookie 和匹配的电脑 Bearer（sales_pc 或电脑派生的 sales_wecom），手机 H5 用 sales_wecom 或合格的 sales_feishu Bearer。拒绝 boss_feishu。办公入口直连 Core，不使用 Harness 宽限缓存。写入核验原始 Origin，JSON 上限 16 KiB。响应使用 `private, no-store` 和 `nosniff`。

| 接口 | 输入 | 成功响应 |
| --- | --- | --- |
| `GET /sales/m-api/directives` | 可选单值 `id`、`status`，无正文 | 200，`{items}`，仅本人已确认交办，按更新时间倒序 |
| `POST /sales/m-api/directives/:id/accept` | `{expectedVersion, idempotencyKey}` | 200，`{directive}`，dispatched → accepted |
| `POST /sales/m-api/directives/:id/complete` | `{expectedVersion, idempotencyKey, receiptText}` | 200，`{directive}`，dispatched 或 accepted → completed，允许直接完成 |

- 交办编号为 `DIR-` 加 24 位小写十六进制。字段和幂等规则见[交办写入与状态](boss-brain-api.md#交办写入与状态)，销售不返回老板对话编号。领取和完成不接受查询参数。回执去除首尾空白后须为 5–500 字，否则返回 400 `DIRECTIVE_RECEIPT_REQUIRED`。
- 销售只能看到本人 `confirmed_at IS NOT NULL` 的 dispatched、accepted、completed、cancelled 记录。未确认草稿即使已取消也不可见。客户删除、转交、退出跟进池和执行人离职或撤权会取消未完成交办，全面勿扰会取消对客跟进。不得自动改派。关联客户已不可办理时不返回其敏感内容。内部核查不提供对客链接，不增加有效沟通或电话统计。
- 找不到或不属于本人返回 404 `DIRECTIVE_NOT_FOUND`。版本过期、状态不允许、同键异参分别返回 409 `DIRECTIVE_VERSION_CONFLICT`、`DIRECTIVE_INVALID_STATE`、`IDEMPOTENCY_CONFLICT`。执行人或客户失效、禁联和渠道不符分别为 `DIRECTIVE_ASSIGNEE_INVALID`、`DIRECTIVE_CONTEXT_INVALID`、`DIRECTIVE_DND_BLOCKS_FOLLOWUP` 和 `DIRECTIVE_CHANNEL_BLOCKED`。刷新时重新取数，勿沿用旧名单。

## 企微工作号限加登记（V4 第二阶段）

`GET /sales/m-api/wecom-accounts` 的在用已核验账号返回 `canEditRestriction`。通讯录已返回有效名称时可附 `previousNames`（曾用名数组）和 `lastSyncedAt`（最近一次姓名同步时间）。有登记时附带 `restriction`，包含版本、状态、期限、更新时间、展示文案、限加期间是否观察到新增好友和当前有效提醒。无登记时初始版本为 0。提醒仅在工作台内展示，键由企业、工作号、期限版本、提醒类型组成。

`POST /sales/m-api/wecom-accounts/:corpId/:userId` 和同路径 PATCH 接受单独的 `restriction` 对象。本人销售会话或有工作号管理权限的管理员可操作。其他人、看板会话、未核验和失效绑定不可操作。不允许同时更改别名、使用人或客户归属。

```json
{"restriction":{"version":0,"action":"limit","until":"2026-12-22T18:30"}}
```

期限使用北京时间，支持精确到分钟、仅日期和空字符串。仅日期在该日进入到期待核，不推定解封时刻。延期沿用 `limit` 并提交最新版本，确认恢复使用 `restore`。响应为最新 `restriction`。状态包括 `normal`、`undated`、`limited` 和 `due`。同一人重试相同提交返回原结果，旧版本有冲突返回 409 `VERSION_CONFLICT`。非法日期返回 400 `INVALID_ARGUMENT`。限加不改变登录、老客跟进或实际进线记录。

## 电脑销售本人新客待核对（步骤 2 查询与步骤 3 卡片，默认关闭，线上已对 7 个销售账号开放）

A 版顶部横卡只用于电脑客户档案，保留原到期提醒和“我的安排”。先读[电脑派生会话提示](sales-v2-mobile-auth.md)。卡片按当前主责跨工作号展示，默认前三位，在卡内展开。点击时重新读取名单，仍可办理才由原选客逻辑打开，原详情继续复验权限。保留原搜索条件和工作号过滤。只查看不算完成，未接通仍属尝试，不添加手工完成或外发操作。

切换工作号、原卡变更、材料变更、回到页面、手动刷新、返回名单、北京时间 22 点换批时重读。前台可见时每分钟复核，后台隐藏、失权或断网即清空。过期请求不能覆盖新的会话、批次和观察时刻。资料不足或读取失败只显示提示和重试，不以旧数据或零代替。

`GET /sales/m-api/customers/cohort-review/mine` 仅复用移动 API 的 Bearer 传输。请求无正文，不接受任何查询参数。单段 `/customers/cohort-review` 仍按客户编号解析。员工、公司、观察时刻和日期均由服务端确定。

- 必须是电脑父会话派生的 `sales_pc` 或有当前有效绑定的电脑 `sales_wecom`。新旧入口均要求当前电脑登录 Cookie 匹配派生票的父会话。按原会话和客户权限逐次核验，返回前再核对授权。本人按员工主责跨工作号去重，不能从老板身份、手机票或同事详情权限取得名单。不得记录同事查看行为。
- 本人查询独立于老板 4A 开关，默认关闭。启用及试点名单配置见[账号与同批进线契约](sales-v4-accounts.md)。
- 成功返回 200，响应 `Cache-Control: private, no-store`。未登录 401，权限不足 403，关闭、未放行或工作台租户不符 404，携带参数或正文 400 `INVALID_ARGUMENT`，非 GET 拒绝。独立入口无法核实授权返回 503。失权、切换登录或请求失败时清空旧结果，不从缓存恢复。

```json
{"schemaVersion":1,"businessDate":"2026-12-23","asOf":"2026-12-24T01:00:00.000Z","status":"ok","total":5,"followed":1,"actionable":1,"items":[{"customerId":"C002","customerName":"乙","reason":"attemptOnly"}]}
```

`businessDate` 对应 [4A 同批进线](sales-v4-accounts.md) 的 date，asOf 为 UTC。total 是本人当前主责且合法可读的批次户数，含合法可见但不宜联系的历史户。followed 为其中有进线后跟进依据的户数。actionable 等于 items 长度，仅含可办理且适合核对的客户。按进线时间升序，同刻按客户编号升序，不分页、不截断。reason 限 `attemptOnly`（仅有未接通记录）、`noEvidence`（暂未看到进线后的跟进依据）、`verifyTarget`（仅核实事项）。不返回原文、财务字段、工作号、他人身份和管理链接。

只有 status 为 ok 时计数有效。partial 表示覆盖不足，unavailable 表示暂不可用。二者均返回 total、followed、actionable 为 null 且 items 为空数组，不能提示已完成。点击、阅读与计划不计沟通，原卡变更后重新查询。

本人核对成功时可按[处置规则](sales-sop-rules.md)追加三个字段。未启用同批对账或生效规则时全部省略，缺省不表示零。

- `waived` 为本批本人主责范围内当前有效的“本次无需上传”户数，介于 0 与 total 之间，可与各证据状态重叠。
- `actionableRuleVersion` 为 `legacy-v1` 时保留原 actionable 与 items，同时给出 `shadowActionable`，即原名单去掉有效标记后的户数，介于 0 与 actionable 之间。
- `actionableRuleVersion` 为 `disposition-v1` 时 actionable 和 items 已排除有效标记，省略 shadowActionable。两种版本均与老板同批汇总采用相同的逐户判定，名单不带处置原因或备注。

## 4B 电脑管理只读工具（F1–F5 已部署并对指定名单启用）

`3dc45be` 已部署四项工具，代码默认关闭。`9a15d54` 已为 4 位显式老板启用公司范围的四项工具。团队范围（`TEAM`）已部署，默认关闭，线上仍未启用。

采用[电脑派生票与父会话双重核验](sales-v2-mobile-auth.md)。仅下列字面路径可用，均不接受 URL 参数。目录不接收请求体。调用使用 JSON 对象，最多 16384 字节，未声明字段一律拒绝。身份、租户、范围和观察时间由服务端确定。响应一律带 `Cache-Control: private, no-store` 和 `X-Content-Type-Options: nosniff`。

| 方法与路径 | 输入与结果 |
|---|---|
| `GET /sales/m-api/read-tools` | 返回 `schemaVersion: 1` 与已获准的 `tools`，每项含 `id, title, metricVersion, readOnly, modelCalls, inputSchema` |
| `POST /sales/m-api/read-tools/sales.summary.v1` | `range` 可取 `today`（默认）、`week`、`month`。支持分组，另可按 `wecomAccount` 分组 |
| `POST /sales/m-api/read-tools/sales.cohort.v1` | 公司仅可查上个完整业务日。可传 `date`，团队可改传成对的 `from`、`to`，闭区间最多 31 天。日期格式为 `YYYY-MM-DD`，仅限已结束业务日。布尔值 `includeTeamBreakdown` 默认 false，仅团队可开启 |
| `POST /sales/m-api/read-tools/sales.focusCustomers.v1` | 仅支持分组和团队选择，拒绝 `grades` 与 `stages` |
| `POST /sales/m-api/read-tools/sales.workItems.v1` | 支持分组。可传 `categories`，必须是 `materialPending, scheduledPlans, cohortReview, ownershipAndIntake, complianceAndRisk` 的非空无重复子集。团队省略公司归属池 |

支持分组的工具接受 `groupBy` 为 `none`（默认）或 `sales`。四项工具均可选单个 `teamId`，限 1 至 64 位英文字母、数字、下划线或短横线。团队省略 `ownershipAndIntake`，显式请求该分类返回 403。

**范围与开关**　[总开关、显式员工名单和对应单工具开关](../sales-inbox/modules/read-tools/policy.mjs)须同时放行。公司范围限有销售资格及两项全公司看板权限的显式老板。团队范围还须 DSH\_SALES\_READ\_TOOL\_TEAM\_SCOPE 为字符串 `1`，主管只查获准团队。公司同批继承 `bossCohortEnabled`，团队同批继承 `teamCohortEnabled`。工作事项独立检查同批来源审批，不依赖独立同批工具的开关。来源未放行时，独立同批工具不可用，工作事项中请求的 `cohortReview` 为 null，`coverage.cohort` 为 `disabled`。

**统一信封**　调用返回 `schemaVersion: 1`、`tool`、`metricVersion`、UTC 观察时刻 `asOf`、`timezone: Asia/Shanghai`、`status`、`scope`、`coverage`、`semantics` 和 `data`。`scope` 只含 `level`（`ALL` 或 `TEAM`）及不透明的 `scopeVersion`。`semantics` 含 `businessCutoff: 22:00`、`modelCalls: 0`、`noRawContent: true` 与 `caveats`。仅返回聚合，无客户标识、原文、预算或私评。未上传材料不能推断未联系。

`status` 为 `ok`、`partial` 或 `unavailable`。`coverage` 逐来源标记这三态或 `disabled`（未启用或未授权）。只在有依据时返回 0，无法确定的数值为 null。部分覆盖可保留已观察到的分项，不能当作完整总量。

| 工具 | coverage 来源 | data 核心字段与口径 |
|---|---|---|
| 经营汇总 | `acquisitions, communications, calls, deals` | `period.businessWindows` 给出各业务日左闭右开毫秒窗口。`flow` 含 `newCustomers, effectiveComm, phoneCalls, dealsConfirmed, paymentCount, deletedByCustomer, singleDeleteRate`。`currentStock` 含持有、七阶段分布、结案、`saPipeline, saOverdue`。`rollingWindows` 含 `uploadWeekDone, screenshotSuggested7d`。公司另有 `acquisitions`，团队该项为 null。`breakdown` 按销售或工作号分组，工作号仅用 `accountRef` 代称 |
| 同批客资 | `intake, disposition` | 公司 `companyCohort` 含 `date, window, status`、四态和 `first, unknownFirst, restricted, closed, outOfPool, transferred, unassigned, actionable`。团队 `teamCohort.batches[]` 按日返回 `businessDate, window, status, observedAt, batchVersion`、原获客 `acquisitionAttribution`、现处理 `handlingAttribution` 及可选 `byTeam`。先全公司同户去重，再按两种归属统计 |
| 重点客户 | `pipeline, screenshots, materials` | `totalPipeline, byGrade, byStage, signals, bySales`。仅活跃 S/A，阶段无法配平时 `byStage` 为 null。信号含 `screenshotSuggested7d, uploadedMaterialCount, overduePipelineCount, nonManualGradeCount, reviewDueOrDowngradedCount, textOnlyLimitCount` |
| 工作事项 | `materials, callSlots, gradeBlockingLongAudio, plans, cohort, ownership, compliance, accountHealth` | 仅返回所选分类及对应覆盖。材料按元数据统计待核、高风险、识别中截图及多人录音、MD 主讲人待核数。`pendingCallSlots, gradeBlockingLongAudioReviews` 固定为 null，对应来源不可用。计划按户逾期优先，含 `overduePlans, dueTodayPlans`。同批含 `businessDate, status, actionableCount, waivedCount`。公司归属池含 `takeoverHeld, unclaimedHeld, conflictHeld, pendingAcquisitions`。风险含 `redlineOpen, p0RedlineOpen, riskyWecomAccounts`。可按销售返回 `bySales`，不分摊公司归属池 |

**同批重算与降级**　`recomputedFromCurrentEvidence: true` 表示按观察时刻已有证据重算。覆盖完整时 `total = followed + timePending + attemptOnly + noEvidence`。缺检查点、超过 90 秒、回执不连续或窗口覆盖不足时，同批按可见事实降为部分或不可用，工作事项的同批来源非 `ok` 时两项计数均为 null。

- `dispositionMode=off` 沿用原可核数，规则 `actionableRuleVersion=legacy-v1`，不返回处置数。
- `shadow` 保留原可核数和原版本，另报 `waived, shadowActionable`。缺处置表时这两项为 null。
- `apply` 优先于影子模式，规则为 `disposition-v1`，从可核名单排除有效处置，另报 `waived`。缺处置表时 `actionable, waived` 均为 null。两种启用模式缺表时 `coverage.disposition` 为 `unavailable`。

**离线对账**　[核验脚本](../scripts/verify-sales-4b-tools.mjs)只读取独立 SQLite 副本和指定配置。用 `node scripts/verify-sales-4b-tools.mjs --db snapshot.sqlite --config core.json --json`，或以 `--tenant <tenantKey> --office-json <path>` 替代配置。多个合资格老板时指定 `--boss-id`。默认按副本消费状态更新时间观察，无状态时取运行时刻并降级。可用 `--at <ISO>` 指定观察时刻，`--disposition-mode off|shadow|apply` 默认 `apply`。`--allow-readonly-copy` 只豁免文件名标记。公司同批标记 `observationMode: offline_readonly_copy`。退出码 0 表示支持的核心来源对账通过，2 表示覆盖不足，1 表示拒绝或核验失败。离线模拟开关不改变运行配置。

参数错误返回 400 `INVALID_ARGUMENT`，会话失效沿用原 401 或 403，越权或范围变化返回 403 `FORBIDDEN_SCOPE`，未放行或路径不存在返回 404，方法错误返回 405 `METHOD_NOT_ALLOWED`，超限返回 413 `BODY_TOO_LARGE`。授权或数据无法核验时返回脱敏 503。

## 主管历史批次追踪（P2-E 已部署，默认关闭）

`GET /sales/m-api/team-cohort/history` 使用工作台 Bearer，无请求体，响应 `Cache-Control: private, no-store`。`0b13a4b` 已部署，`3dc45be` 仍保持关闭。放行与统计规则见[销售 SOP](sales-sop-rules.md)。独立于原老板汇总和本人名单。

- 可选 `date=YYYY-MM-DD` 查单日，或成对传 `from` 和 `to` 查闭区间，最多 31 个业务日，起日不得晚于止日。两种写法互斥，省略时取上个已结束业务日。拒绝未结束业务日和未来日期。可选单个 `teamId`，限 1 至 64 位英文字母、数字、下划线或短横线。所有参数均不得重复。
- 读前、返回前均核验同租户有效员工、会话、销售资格、显式角色及实时团队。主管 `sales_manager` 仅看当前显式授权团队，空或非法 `teamIds` 拒绝。具备销售资格的 `boss` 或 `admin` 仅看本公司有效团队。不传团队时取获准团队并集。个人销售视图、只读经营汇总、旧管理角色和普通销售均不可查。
- 成功返回 `{ schemaVersion: 1, scopeVersion, batches }`。范围版本由当前授权团队、所选范围及有效成员关系生成。每批按 `businessDate` 升序，含 `window: { start, end }`、`observedAt`、`batchVersion`、`status`、`acquisitionAttribution`、`handlingAttribution`、`byTeam`。窗口为北京时间前日 22 点含至当日 22 点不含，窗口与观察时刻用 UTC ISO 时间。批次版本绑定业务日、消费水位、覆盖、规则、范围与聚合结果。两个版本只用于识别结果变化，均不接受回传。范围变化即丢弃旧数据，禁止跨版本差分。
- `status` 为 `ok` 时可解释零值，`partial` 仅含已观察子集。缺源或覆盖不完整且无可用样本时为 `unavailable`，两项归属均为 null，`byTeam` 为空数组。其余情况下，`byTeam` 按团队编号升序，每项仅含 `teamId` 和同名两项归属。顶层按授权并集同户去重，多组成员可在各组各计一次。
- 两项归属都有 `total = followed + timePending + attemptOnly + noEvidence`，依次表示有依据、时间待核、仅尝试、暂无依据。另含 `first, unknownFirst, restricted, closed, outOfPool, actionable`。启用处置对账时增加 `waived, actionableRuleVersion`，仅影子模式另含 `shadowActionable`，与 4A 一致。
- 获客按原进线获客人分组，另计 `unassigned`、换主责的 `transferredOut`、当前已不在该范围的 `transferredOutOfScope`。处理按现有效主责分组，另计原获客人不同的 `transferredIn` 和原获客人不在该范围的 `transferredInFromOutside`。组内转交也计换人。各组独立判断是否跨组。无公司总计、他组余数、个人或客户明细、私评、处置备注及下钻。
- 关闭或名单未放行返回 404，非法、重复、未知参数或正文返回 400 `INVALID_ARGUMENT`，非 GET 返回 405 `METHOD_NOT_ALLOWED`。越权或范围变化返回 403 `FORBIDDEN_SCOPE`，失效会话和撤权沿用原 401 或 403 错误。目录或服务异常导致无法核验时返回 503，不带批次。

## 手动客资（阶段 1 已部署并启用，`251d5e2`）

| 接口 | 请求 | 成功响应 |
|---|---|---|
| `POST /sales/m-api/customers` | JSON `{name, organization?, contact?, sourceNote?, idempotencyKey?}`，不接受查询参数或其他字段 | 201，`Detail` 另带 `feishuNotice: {queued, chatConfigured}` |
| `DELETE /sales/m-api/customers/:id` | 可无请求体，或传 `?version=N`、JSON `{version}` 二者之一。版本为非负安全整数 | 200，`{deleted: true, id}` |

- 仅同一租户当前有销售读写资格的 `sales_pc`、`sales_wecom`、`sales_feishu` 会话可操作。老板会话不可创建或删除。创建人即初始负责人，编号由服务端生成，为 `MANUAL-` 加 24 位小写十六进制。手动编号不可作为企微外部联系人凭据。
- 称呼必填，去首尾空白后 1–60 个字符。机构、联系方式、来源备注均为可选字符串，去首尾空白后分别最多 80、80、300 个字符。每员工每分钟最多创建 20 户。可选幂等键为 1–128 个字符，同租户同员工重提交相同内容返回同一户，重验权限，不重复创建或播报。响应中 `queued` 仅表示播报已排队，`chatConfigured` 表示有目标群，均不保证飞书已收件。
- 列表和详情客户卡的 `manualEntry` 是布尔值。手动客资按实际填写返回 `organization`、`contact`、`sourceNote`，普通列表和计划列表的 `q` 也匹配这三项。截图上传及确认仍要求有效工作号绑定。
- `access.actions.deleteManualCustomer` 仅在当前本人可编辑且服务端认定为手动客资时为真。同事、老板、未迁移卡、系统客资均为假。服务端在事务中重验主责、来源、成交和版本。删除后详情返回 404，列表不再包含此户，飞书总表删行异步执行。

| 状态 | 错误码 | 说明 |
|---|---|---|
| 400 | `INVALID_ARGUMENT` | 字段、长度或版本格式错误 |
| 403 | `READ_ONLY` / `MOBILE_SESSION_KIND_FORBIDDEN` | 会话或当前写权限不足 |
| 404 | `CUSTOMER_NOT_FOUND` | 客户不存在、越租户、无法证明归属或删除时已撤权。无效票据及过期票据仍按会话契约拒绝 |
| 403 | `MANUAL_CUSTOMER_ONLY` | 仅手动添加的客资支持删除，企微或系统同步客资不可删除 |
| 409 | `ACTIVE_DEAL_BLOCKS_DELETE` | 该客户已有有效成交记录，请先撤销成交后再删除 |
| 409 | `VERSION_CONFLICT` / `IDEMPOTENCY_KEY_REUSED` | 版本不符时附当前版本，或幂等键已用于其他内容 |
| 429 | `RATE_LIMITED` | 创建过于频繁 |

## 列表与翻页

证据分页使用独立游标，见下方「证据、截图与红线」。

- `scope` 默认 `mine`，只列本人负责的客户；`scope=all` 列同公司全部客户，他人客户只读。`ownerId`、`wecomAccount`（`corpId:userId`）、`tag`、`targetOnly` 进一步筛选。
- `archived=1` 只列已在当前飞书档案目录生成客户档案的客户，排序、搜索和分页照常。未配置档案目录时返回空名单。省略或传 `0` 不筛选。电脑端和手机端军师的「选择客户」固定传 `archived=1`。
- `planBucket` 取 `all / late / today / wait / done / stop`，按跟进计划分组，返回 `planCounts`，卡片另带 `planBucket, planSummary, organization, wecomAccount`。计划冲突按本人全部安排计算，不受搜索和工作号筛选影响。`scope=all` 时，查看他人的计划会留痕。
- `uploadState` 取 `all / uploaded / unuploaded`（默认 `all`），按客户是否已有有效上传材料筛选，并返回跨分页精确统计 `uploadCounts: {all, uploaded, unuploaded}`，卡片另带 `uploadState` 与 `hasUploadedMaterial`。有效上传材料包含已确认的聊天截图、未撤销的通话录音、已确认保存的 MD 转录或粘贴聊天（不含仅手写速记、未接通尝试与待确认截图批次）。`uploadState` 纳入翻页游标签名。
- 计划列表的 `enteredAt` 取客户卡原始入池时间，与详情同源。缺失或无效时返回 `null`，电脑端显示“添加时间未记录”。转交、跟进和补录不重置该时间。
- `sort` 仅与 `planBucket` 一起使用。电脑端默认传 `newest`（最新添加优先），另支持 `unuploaded`（未上传优先，组内按添加时间倒序）、`grade`（按 S/A/B/C/待分级从高到低，同级按添加时间倒序）、`oldest`（添加时间升序），军师快捷选客使用 `recentTouch`（按最近跟进时间倒序，未知置后，同一跟进时间按添加时间倒序、客户编号排序），并兼容保留 `uncontacted` 与 `plan`。时间未知排在对应组末尾，同一时刻按客户编号排序。省略参数保留原接口行为。筛选后先排序再分页，切换排序时从第一页重新读取。
- `focus=saPipeline` 只给看板会话（`boss_feishu` 且显式配置看板角色），返回在职销售名下的 S/A 重点客户，叠加 `bucket=P1_OVERDUE` 为其中逾期的客户。其他会话返回 403 `MOBILE_BOARD_FORBIDDEN`。`focus` 不能和 `planBucket` 同时用。
- 未迁移的旧客户在普通列表里只读展示，不进计划分组和重点名单。
- `stage` 支持 `new / contacting / proposal / appointed / sleeping / lost / won`。`grade` 支持 `S / A / B / C / pending`，取 `sabcGradeView` 的显示等级，包括 AI 等级的时间衰减。`q` 最长 40 个 Unicode 码点，在客户称呼、企微名称和企微备注中查找子串，忽略空白和大小写。
- `counts` 始终含 `P0_URGENT / P1_OVERDUE / P1_DUE / P2_WAITING / P3_CLOSED` 五个整数，包含零值。`stage / grade / q` 同时影响计数和列表；`bucket` 只筛选列表。空的文本筛选项按未筛选处理。
- `items` 依次按分组、S/A/B/C/pending、连锁优先、业务到期日升序、最近跟进时间（`crmV2.lastTouchAt`）降序、客户 ID 升序排列。日期和跟进时间的空值排在同组有值之后。
- 首次请求省略 `asOf` 和 `cursor`。服务器返回 UTC ISO 时间戳 `asOf`，按该时刻的上海业务日分组。后续请求带回 `nextCursor` 及原筛选条件和页大小，也可原样带回 `asOf`。末页的 `nextCursor` 为 `null`。
- `limit` 默认 20，正整数超过 50 按 50 处理。重复、未知或非法查询参数返回 400。切换员工、企业、筛选条件、页大小或刷新时间时，从第一页重新请求。
- 游标使用工作台数据目录内 SQLite 保存的随机密钥进行 HMAC-SHA256 签名，绑定员工、企业、归一化的查询及末条排序键，自首页 `asOf` 起超过 24 小时失效。分页固定分组和评级使用的时钟，各页仍读取当时有效的权限、聊天和客户状态。

## 客户卡与详情

入档自动阶段推演已部署并启用（`0b13a4b`）。列表与详情的 `Card` 增加三个只读字段。`stageSource` 取 `auto`（自动）、`manual`（人工）、`deal`（成交单）或 `system`（企微关系）。`stageBasis` 为简短中文依据，不包含客户原话、金额或内部签名。`stageAutoUpdatedAt` 为最近自动更新时间的 ISO 字符串，无记录为 `null`。历史卡按阶段补显示值，不因读取而写回。

V4 第三阶段在已授权的客户详情中增加可选字段 `customer.transfer` 和 `customer.archive`。转接标识为 review（接待关系待核）、waiting（等待企微）、assigned（工作台已交接）或 inherited（已确认接替）。档案返回状态及可选检查项 directory、document、moved、incoming、former，分别表示接手目录、原件、位置、接手人和旧人访问核验。没有字段表示暂无结果。客户端不根据回执推断权限，仍使用每次请求返回的 `canEdit` 和 `access.actions`。

`Card` 沿用 `crmCardView`，字段包括 `id, name, ownerId, stage, terminalType, terminalReason, wakeAt, nextFollowAt, nextStep, grade, tags, contactRestricted, aiPendingSuggestion, actionBucket`。`grade` 包含展示等级、降级原因、待复核和回流等标记。`actionBucket` 含 `bucket, reason, dueDate, touchedToday, evidenceCoverage`，限制联系时另有 `contactRestricted: true`。完整 reason 和优先级以 `sales-inbox/modules/crm-v2/view.mjs` 为准。列表卡片另带 `version, canEdit, readOnly, access, ownerName, wecomAccountName`。

`Detail` 结构为 `{version, canEdit, readOnly, access, capabilities, portraitSummary, customer, evidenceCoverage}`。`access` 为 `{relation: owner|colleague, readOnlyReason, ownerName, wecomAccountName, actions}`，前端按 `actions` 里的 `quickNote, portrait, crm, uploadScreenshot, confirmScreenshot, uploadRecording, coach, handoffSave, deleteManualCustomer` 决定显示哪些操作。`capabilities.quickNoteAction: 1` 表示速记支持 `action: note|attempt|connected` 和 `idempotencyKey`。查看他人客户会写查看记录。`customer` 在卡片字段上增加 `source, enteredAt, wecom: {corpId, externalId}, events`。`events` 取按 `at` 倒序的最近 20 条有效、未撤销时间线，每条仅含 `type, at, text, actor`，文本沿用现有联系方式脱敏规则。`evidenceCoverage` 沿用分组证据口径，有聊天为 `chat`，无聊天为 `none`。

## 本次无需上传（P2-A 已部署并启用）

处置开关在代码中默认关闭。`0b13a4b` 已启用处置及同批统计的生效模式（`apply`）。

`POST /sales/m-api/customers/:id/disposition` 无查询参数，使用 JSON。沿用销售写入鉴权，只有当前负责人本人可办。未开放或无权读取该户返回 404，同事写入返回 403 `READ_ONLY`，老板会话不可写。会话失效、撤权沿用原认证错误。

- 标记传 `{action:"waive", reasonCode, note?, expectedVersion?, idempotencyKey?}`。原因仅限 `wrong_contact`、`non_buyer`、`duplicate_intake`、`no_need_now`。备注最多 500 字符。已结案或勿扰分别返回 409 `CUSTOMER_CLOSED`、`CONTACT_RESTRICTED`。
- 撤销传 `{action:"resume", expectedVersion?, idempotencyKey?}`。无有效标记时不重复写入。成功返回 200 `{status, version, disposition}`，状态为 `waived` 或 `resumed`，当前周期从无处置时为 `null`、版本为 0。版本只属于本次进线及主责关系下的处置，独立于客户版本。
- `expectedVersion` 为可选非负整数，实际变更前检查，冲突返回 409 `VERSION_CONFLICT`。幂等键非空且最多 128 字符，同租户、本人、客户和键在 24 小时内重放同一请求返回原回执，内容不同返回 409 `IDEMPOTENCY_KEY_REUSED`。参数非法返回 400 `INVALID_ARGUMENT`。
- 对已开放的读取人，客户详情的 `customer.disposition` 及列表卡片的 `disposition` 仅展示当前周期、当前主责的有效标记 `{status:"waived", reasonCode, note, markedAt, markedBy, version}`，其余为 `null`。时间为 Unix 毫秒，标记人为员工编号。自动恢复条件见[销售 SOP](sales-sop-rules.md)。
- 已放行的电脑销售票可带 `disposition: true`，只用于界面提示。具备处置写权且未结案、未勿扰的本人详情另带 `customer.dispositionVersion`，从未处置为 0，恢复后仍保留递增版本。电脑端将该值作为 expectedVersion，不能用客户版本代替。每次提交带独立幂等键，重试同一内容复用原键，服务端重新核验权限。
- 对已放行的未迁移客户详情，`capabilities.followups` 为 false，电脑端跳过该户不适用的计划请求。原 CRM 编辑权限不变。
- 列表另带 `dispositionCounts: {waived, pendingUnuploaded}`。普通与计划列表均按原上传计数的跨页范围统计，`waived` 只计未上传中的有效标记，`pendingUnuploaded = uploadCounts.unuploaded - waived`。原上传数、筛选、排序和游标不变。未开放时省略上述新增字段。

## 写入与错误处理

- `POST /sales/m-api/customers/:id/crm` 沿用版本校验和本人写权限。传 `{"version":12,"patch":{"stageMode":"auto"}}` 立即恢复自动推演，与 `patch.stage` 互斥。也可将 `stage`、`stageMode` 或 `gradeMode` 直接与 `version` 同层提交，不可混用两种格式。手动调整阶段仅锁定当前材料，新增有效材料后重新判断。成交、结束和休眠不能借此重开。
- `patch.gradeMode` 仅接受 `"auto"`，解除手动评级并按现有证据重新检查，与 `sabcGrade`、`gradeReason`、`gradeEvidence` 互斥。两种自动模式独立，不改变阶段枚举。

- 写入使用 `Content-Type: application/json`。请求体上限为 16 KiB（16,384 字节）。`version` 使用详情或最近成功写入返回的整数版本。
- `patch` 支持 `stage, terminalReason, wakeAt, nextFollowAt, nextStep, tags, sabcGrade, gradeReason, gradeEvidence, dealId`。省略字段保留原值，切换阶段时遵循 CRM 联动规则。传 `null` 可清空计划日期、唤醒日、下一步、结束原因或标签，仍须满足当前阶段约束。日期使用上海业务日 `YYYY-MM-DD`。设为 `won` 时，`dealId` 必须属于当前客户且状态为 `confirmed`。编号缺失、不存在、属于其他客户或已失效均返回 409 `DEAL_REQUIRED`，客户版本和建议保留。
- V3.1 手动定级只允许 S/A/B/C。`POST /sales/m-api/customers/:id/crm` 增加可选的 `patch.gradeEvidence`，结构为 `{source, evidenceId, quote, recordingId?, transcriptVersion?, segmentId?}`，`source` 取 `screenshot`、`markdown` 或 `recording`。截图用入档消息编号，录音用 `recording:<录音编号>:<从零开始的段序号>`，可附当前转写版本、录音编号及同一段序号。原话须为该条客户本人发言的非空子串。当前客户证据已撤销返回 409 `EVIDENCE_REVOKED`，归属、内容、说话人或版本不符返回 400 `INVALID_ARGUMENT`。
- 定为 S/A/B 必须有客户本人原话。旧客户端省略引用时，服务端优先关联本客户最近的有效截图来信，其次查找人工核验的客户 MD 段和录音段，找不到则拒绝。销售补记、身份不明的录音和内部复盘均不能作为依据。保级继续向 `POST /sales/m-api/customers/:id/crm/confirm-grade` 提交 `{version}`。
- `decision` 为 `accept` 或 `dismiss`，`signature` 取当前卡片的 `aiPendingSuggestion.signature`。采纳休眠建议可传 `wakeAt`。忽略建议保留原阶段及计划。历史 `won` 建议冻结，成交走独立登记。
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

## 朋友圈接口退役（V3.1）

以下五条路径保留在契约和网关白名单中，先执行原有鉴权。未绑定企微的 `sales_pc` 会话仍返回 403。鉴权通过后一律返回 **410 MOMENTS_RETIRED**（HTTP 410 Gone），响应体为 `{"code":"MOMENTS_RETIRED","error":"朋友圈功能已下线。"}`。

- `POST /sales/m-api/moments/draft`
- `GET /sales/m-api/moments/today`
- `POST /sales/m-api/moments/checkin`
- `POST /sales/m-api/moments/checkin/:id/undo`
- `POST /sales/m-api/moments/nurture`

这五个接口不调用模型、不扣额度、不写库，保留 `moments_checkins` 和 `moments_nurture` 历史表。成交交接接口保持原约定。

<details>
<summary>退役前的 M5 朋友圈草稿与额度协议，仅供旧版本核对</summary>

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

- 每次返回 2–3 条草稿。每条正文非空、最多 800 个码点，风格和正文均检查手机号、带标记的微信号等联系方式。每条草稿的 `refs` 只填实际使用的知识编号，未使用知识时可返回空数组。知识摘要只返回出处。含报价的普通文案另附 `priceVerification`（`priceUnverified`、`citations`），只按本条引用中的金额核价。未通过时整条金额替换为 `［待核价］`，暂停快捷复制和制图。案例和养号文案直接过滤含金额的草稿。接口只返回草稿，不写朋友圈正文日志，也不触发企微发表。
- 响应另带 `column`（未传时为 `null`）和 `nurture`（当前是否处于养号期）。`column: "insight"` 在周末生成时另带 `format: "weekend_4part"`，每条正文固定 4 段。养号期内请求 `video_forward`，或生成期间刚开启养号，返回 409 `NURTURE_MODE`；养号期的其他栏目改写成生活化文案，不使用 `productId`。
- `knowledgeStatus` 沿用飞书检索结果：`matched` 命中，`no-match` 已读取但无匹配，`unconfigured` 未配置知识源，`failed` 读取失败。后三种均可生成通用文案，`knowledge` 与每条文案的 `refs` 为空数组。
- 独立服务 JSON 配置项 `mobileAi.enabled` 默认为 `false`，`mobileAi.dailyLimit` 默认为 `30`，接受非负整数，设为 0 表示无人可调用。启用后使用工作台已有模型、密钥和请求通道。
- 同一工作台按员工 ID、上海业务日共用 SQLite 计数，跨日重新计数。取得名额即计一次，超时或输出无效也计数。扣减事务同时删除早于当前上海业务日减 7 天的计数，保留边界日。

</details>

## 军师流式调用

`createMobileAiBudget({storage, mobileAi, now})` 返回 `budget`。调用 `budget.run(actor, call, {timeoutMs})` 时，预算模块先检查开关和会话，再提交扣减事务，最后调用 `call(signal)`。因此调用方可以在 `call` 内发送首段输出，此时名额已经扣减。

- 军师使用 `budget.run(actor, async signal => …, {timeoutMs: 60_000})`，总时限覆盖整个流式调用。
- `call` 负责写出流、将 `AbortSignal` 传给上游并在取消时停止输出。异步回调须等待整个流结束后再返回，`run` 将回调的返回值交给调用方。超时时 `run` 中止信号并抛出 `AI_TIMEOUT`，已发出首段时由调用方按流协议结束响应。

## M5 错误处理

沿用 `{error, code}` 与 `Cache-Control: no-store`，包括重试和错误响应。下表的模型调用错误仅适用于仍使用模型的接口，已退役的朋友圈请求通过鉴权后直接返回 410。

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

## 精选案例审核（P1.5-B 已部署并启用，`0b13a4b`）

官方核价来源隔离和精选案例库在代码中默认关闭，须同时启用。任一关闭返回 404。沿用手机工作台 Bearer 和工作台租户校验，仅同租户有效员工且明确具有 `boss`、`admin`、`platform_admin`、`sales_manager` 之一可办理。配置审核名单时还须在名单内。普通销售、只读汇总身份和跨租户操作均拒绝。响应禁止缓存。

| 方法和路径 | 请求与结果 |
|---|---|
| `GET /sales/m-api/tactics/cases` | 仅接受可选非负整数 `offset`，默认 0。按更新时间倒序、案例编号升序，每页 20 条，返回 `{items,nextOffset}`，末页游标为 null。四态均可查。 |
| `POST /sales/m-api/tactics/cases` | 新建不传编号和版本。整案更新须传 `caseId,expectedVersion`，替换全部来源与招式并退回草稿。 |
| `POST /sales/m-api/tactics/cases/:caseId/approve` | 传 `{expectedVersion}`。仅草稿可通过，重新核验所有原件、客户归属及脱敏内容。每租户最多 100 个已审案例。 |
| `POST /sales/m-api/tactics/cases/:caseId/revoke` | 传 `{expectedVersion,reason?}`，可选脱敏原因 1 至 200 字。同步下架所有招式。已撤销案例不可修改或重审。 |

- 写入使用 JSON，不接受查询参数或调用方指定的身份、租户、审核状态。成功返回 `{caseId,version,status}`。编号由服务端生成，初始版本为 1。状态为 `draft`、`approved`、`stale`、`revoked`。列表另含 `updatedAt,staleReason`，有效且脱敏通过时附摘要、场景标签和带 `tacticId` 的招式。列表不含原件、客户与成交引用或操作人。
- 保存须传 `redactedSummary`（1 至 1000 字）、`atoms`（1 至 10 条）。可传 `scenarioTags`（最多 16 个）、`sourceCustomerRef`、`sourceDealRef`、`sourceVersion` 及 `sources: [{sourceType,sourceId,sourceVersion?}]`。客户与成交引用自动纳入来源，同一案例限一户、至多一笔成交，合计 1 至 32 个来源。类型为 `customer`、`deal`、`screenshot_batch`、`evidence_message`、`recording`、`speaker_review`、`paste_note`。粘贴事件须能从同案来源定位客户。原件版本可省略，服务端按来源类型取当前版本。
- 每条招式须有 `tacticText`（1 至 600 字），可传 `productId,actorTier,objectionTag,scenarioTag,forbiddenUse,manualRank`。产品默认通用，层级默认 `all`，标签和产品编号各最多 64 字，禁用说明最多 300 字，人工序号为 0 至 10000 的整数，默认 100。禁止姓名、联系方式、标识、价格、未经核准承诺与最高级别红线话术。
- 无效会话 401 或 403，权限或来源归属不符 403 `FORBIDDEN_SCOPE`，参数或脱敏不合格 400 `INVALID_ARGUMENT`，版本冲突、状态不允许、审批来源失效或容量已满 409 `VERSION_CONFLICT`。没有对外召回或发布接口。

## 电脑销售本人隔夜重点复盘（P1-E 已部署并启用，`0b13a4b`）

隔夜卡开关在代码中默认关闭。`GET /sales/m-api/overnight-card/mine` 无查询参数、无正文，响应 `Cache-Control: no-store`。只接受电脑登录 Cookie 及同一父会话派生的 `sales_pc` 或有效绑定的 `sales_wecom` Bearer。读前及返回前复验本人、父会话、租户、读写资格和[隔夜卡放行条件](sales-sop-rules.md)。只读本人当前可编辑客户的快照，不留同事查看记录，不调模型、不生成或更新私评。

成功返回 `{ schemaVersion: 1, businessDate, windowLabel, asOf, disclaimer, counts: { total, withReview }, items }`。按北京时间 22:00 切日，`businessDate` 是上个完整业务日，`windowLabel` 表示左闭右开的入档窗口。`total` 等于返回条数，最多 3 位，`withReview` 仅统计其中有效私评。当前业务日截至 `asOf` 有新入档、上期材料已全部撤销或不再符合跟进条件时隐藏。

每项含 `customerId, customerName, grade, reason, uploadedAt, actualOccurredAt, historicalBackfill, materialCount, review, drafts`。时间使用 ISO 格式。最新入档对应的实际沟通时间不明为 null，早于窗口标记历史补传。私评为空时 `review: null`、`drafts: []`。有效时 `review` 仅含 `summary, nextFocus, materialAsOf, disclaimer, drafts`，话术同项内 `drafts`，每条含 `id, text, priceVerification, copyAllowed`。只允许复制已获许可且不含未核价标记的文字。发送前须核对企微最新聊天。

非 GET 返回 405 `METHOD_NOT_ALLOWED`，带参数或正文返回 400 `INVALID_ARGUMENT`。手机、老板、父票或本人不符返回 403 `MOBILE_SCOPE_FORBIDDEN`，未放行返回 404 `CUSTOMER_NOT_FOUND`。无效票沿用会话错误。

## 电脑销售本人私人复盘（P1-B 至 P1-D 已部署并启用，`0b13a4b`）

私人复盘、生成及参考话术三个开关在代码中默认关闭，线上已全部启用。`GET /sales/m-api/customers/:id/private-review` 只接受无查询参数、无正文的请求，响应 `Cache-Control: no-store`。须同时携带当前电脑登录 Cookie 与该父会话派生的 `sales_pc` 或有效绑定的 `sales_wecom` Bearer。按[私人复盘规则](sales-sop-rules.md)在读取和返回时核验本人主责、任期、公司、编辑资格、绑定与材料版本。无同事查看留痕，不触发生成或公共档案发布。

成功返回 `{ schemaVersion: 1, status }`。状态为 `none`、`queued`、`running`、`ready` 或 `insufficient`，仅后两种带 `payload`。无有效版本、材料撤销、任务过时或失败时只返回 `none`，不回退到旧正文。不返回依赖、租约、内部错误和他人身份。

| payload 字段 | 含义 |
|---|---|
| `status`、`summary`、`nextFocus` | 与外层一致的状态、本次客观摘要（最多 140 字）、下一步关注点（最多 120 字，不创建任务） |
| `observations` | 1 至 3 条 `{ text, backgroundOnly? }`。背景材料不能当客户原话。材料不足仅 1 条 |
| `priceVerification` | 正文的核价结果，`priceUnverified` 表示含待核报价 |
| `draftsEnabled`、`drafts` | 话术功能是否启用及最多两条参考话术。关闭、材料不足或不许主动联系时返回空数组 |
| `materialAsOf`、`latestOccurredAt`、`generatedAt` | ISO 时间，分别为最新入档、最近实际沟通（未知为 null）、本次生成。历史补传不代表刚发生沟通 |
| `disclaimer` | 以北京时间提示材料截止时刻，发送前须核对企微最新聊天 |

每条话术为 `{ id, text, refs, priceVerification: { priceUnverified, citations }, copyAllowed }`。每条最多两句、合计不超过 180 字，引用编号仅来自官方知识，核价依据由服务端核定。只有 `copyAllowed` 为真、未标记待核价且文字不含「［待核价］」时才允许复制到剪贴板。无自动发送操作。话术模式切换或有效未来计划变更会使旧版本失效。

参数或正文返回 400 `INVALID_ARGUMENT`，非 GET 返回 405 `METHOD_NOT_ALLOWED`。手机、老板、父会话不符或同事访问返回 403 `MOBILE_SCOPE_FORBIDDEN`，勿扰返回 409 `CONTACT_RESTRICTED`。开关关闭或不在名单内返回 404 `CUSTOMER_NOT_FOUND`。失效票据沿用会话错误。

## 电脑销售本人今日材料待核（P1-A 已部署并启用，`0b13a4b`）

今日材料待核开关在代码中默认关闭。`GET /sales/m-api/material-focus/mine` 无参数、无正文，响应 `Cache-Control: no-store`。仅限当前电脑父会话派生的 `sales_pc` 或有效绑定的 `sales_wecom`。请求与返回时复验本人、父会话、租户、客户读写资格和[材料开关](sales-sop-rules.md)。只读同一快照中本人当前主责且可编辑的客户，不产生同事查看记录，不调用模型。

成功返回 `{ schemaVersion: 1, asOf, counts: { total, screenshots, pendingCalls, speakerReviews, recognizing }, items }`。时间为 ISO 字符串。按 `at` 从新到旧稳定排列。前三类待核数之和为 `total`，等于名单长度。识别中只计 `recognizing`。各项仅含 `kind, id, customerId, customerName, at, reason` 和下列分类字段，不含正文、预算、媒体链接及他人身份。

| kind | id 和时间 | 分类字段 |
| --- | --- | --- |
| `screenshot` | 待核批次编号、上传时间 | `status: pending_confirmation`、`sameBinding`、`highRisk`。异号不可直接办理，无绑定不返回截图 |
| `pending_call` | 通话位置编号、位置时间 | `slotStatus` 为 `pending / later / failed`，按客户与位置去重 |
| `speaker_review` | 材料编号、上传或导入时间 | `materialKind` 为 `audio` 或 `markdown`。每户只列最近一份高优录音，另列未指定客户本人发言的 MD |

非法参数或正文返回 400 `INVALID_ARGUMENT`，未登录 401，非本人电脑销售会话 403 `MOBILE_SCOPE_FORBIDDEN`，撤权沿用会话错误码，未开启或未放行 404，非 GET 拒绝。客户办理沿用原详情和核对权限。

## 证据、截图与红线

以下路径以 `/sales/m-api` 开头，异步上传按识别状态返回 HTTP 200 或 202，其余成功为 HTTP 200。证据与截图使用企微客户卡的规范 `WECOM-…` ID。销售会话的租户和企微绑定、客户卡的企微主体以及当前负责人权限均由服务端核对。

| 方法与路径 | 参数 | 成功响应 |
|---|---|---|
| `GET /customers/:id/evidence` | 可选 `cursor` 和正整数 `limit`，默认 50，上限 200 | `{messages, nextCursor, coverage, latestActive}`。消息按发生时间和 ID 倒序，末页游标为 null。覆盖状态为 `covered / partial / none`，空客户的最新消息为 null |
| `POST /customers/:id/screenshots` | `multipart/form-data`，原图最多 9 张，每图可另附 1–8 段。JPEG、PNG、WebP 按文件内容识别。每文件 10 MiB，原图合计 30 MiB，含段和 multipart 边界的整包最多 64 MiB | 新页面带 `?async=1`，按下表处理复用和识别批次。旧页面不传参数，同步等待 200 的 `pending_confirmation`。新识别内容均需人工确认 |
| `GET /customers/:id/screenshots/pending` | 可选 `batchId` | `{items}`，本客户当前员工和绑定的识别中、待核对和失败批次。待核对项含消息和按上传顺序排列的 `originalUrls`。开启上传终态回执后可另返 `terminal` |
| `GET /screenshot-jobs` | 无 | `{items}`，本人仍可写的客户中所有进行中和待核对批次，只返回摘要。开启上传终态回执后增加 `uploadFeedback: true` |
| `POST /customers/:id/screenshots/discard` | JSON `{pendingBatchId}`，最多 16 KiB | `{status:"discarded"}`，可放弃排队、运行、退避、失败、待核对批次。已确认的批次不可放弃 |
| `POST /customers/:id/screenshots/confirm` | JSON `{pendingBatchId, messages?, confirmationSchema?, painPoint?, highRiskConfirmed?, riskVersion?}`，最多 5 MiB。由上传员工使用原绑定在识别完成后 24 小时内确认。编辑消息或确认高风险批次须传 `confirmationSchema: 2`，每行带原始 `sourceIndex`。`painPoint: true` 记一次「挖出痛点」 | `{status:"committed", batchId, insertedCount, dedupedCount, dedupSkippedCount, customerVersion, coachEligible}`。仅 `coachEligible` 为真时自动触发军师，传 `batchId` 到 `batchIds`。超时后以相同请求体重试，有效回执返回首次结果并带 `replayed: true` |
| `GET /redline/alerts` | 可选 `status, limit, level, category, ownerId, customerId, cursor, paged` | 默认返回告警数组。传 `paged=1` 返回 `{items, nextCursor, counts}`。两种模式的告警行字段一致 |
| `POST /redline/alerts/:id/resolve` | JSON `{expectedVersion, expectedEvidenceVersion, action, note?}`，最多 16 KiB。两个版本取告警行，action 为 `confirm / dismiss / remediate` | 更新后的告警行，含递增的 version、处置人、动作、备注和时间 |

核心错误体为 `{error, code}`，A 服务未指定业务码时 code 为 null。会话错误为 401/403。读取缺失、跨主体、跨租户或无读权限的客户统一返回 404 `CUSTOMER_NOT_FOUND`。红线要求 `quality:review`，能看到这个客户且有该权限即可查询和处置，越权返回 403 `FORBIDDEN_SCOPE`。

截图超过张数、单张或整包字节数，核心返回 413 `BODY_TOO_LARGE`。格式不支持为 415，未识别到消息为 422 `EMPTY_EXTRACTION`，频控为 429 `RATE_LIMITED`。确认过期或不存在为 404，确认人或绑定不匹配为 403，同一批用不同内容再次确认为 409 `ALREADY_RESOLVED`。`sourceIndex` 无效为 422 `INVALID_ROW_MAPPING`；旧客户端在多图批次里删行、无法唯一对应原图时为 422 `AMBIGUOUS_ROW_MAPPING`，提示更新客户端。告警处置可能返回 409 `VERSION_CONFLICT`、`EVIDENCE_REVOKED` 或 `ALREADY_RESOLVED`。

### 截图后台识别

启用[电脑端材料核对](sales-sop-rules.md)时，电脑销售读取待核对批次详情，拼接后仍疑似截断且保留了识别标记的消息可带 `cut: true`。该提示不参与确认请求，缺少标记也不能据此认定内容完整。

新页面提交 `POST /sales/m-api/customers/:id/screenshots?async=1`。同一个 FormData 内原图按选择顺序重复传 `images`，段的文件字段名为 `segment.<image>.<part>.<parts>.<top>.<height>`。所有文件均带 filename，二进制直传。下面的例子可直接使用浏览器切图结果。

```js
const form = new FormData();
for (const original of originals) form.append('images', original, original.name);
for (const { file, image, part, parts, top, height } of slices) {
  form.append(['segment', image, part, parts, top, height].join('.'), file, file.name);
}
```

- 五个数字均为十进制整数。原图序号 `image` 按去重前的原图文件顺序，段号 `part` 按从上到下的顺序，都从 0 开始。例 `segment.0.1.3.1800.2000` 是首图共 3 段中的第二段，覆盖上传原图的纵向像素 [1800, 3800)。段可乱序提交。
- 同图分段要传齐 `0..parts-1`，总数一致，首段从 0 开始，上下边界逐段递增，相邻段可重叠或正好相接，不能留空隙。缺段、重复段号、越界原图序号或错误坐标返回 400 `INVALID_ARGUMENT`。超量或超大返回 413 `BODY_TOO_LARGE`。不传段的原图独立识别一次，可与切段原图混传。旧页面的原图字段名仍可用，保留 `segment` 和 `segment.` 前缀给分段协议。
- 原图按文件字节去重，保留第一次出现的原图和它的分段方案，忽略重复原图的段。分段只用于识别，原图序号、查看原图、`duplicateImages`、`alreadyUploaded` 和确认入档均以原图为准。

#### 逐图前置查重（V3.1）

同一 multipart 请求可增加两个文本字段。`rawHashes` 为 JSON 数组，长度和顺序与上传原图一致，每项为小写十六进制 SHA-256 或 `null`。仅用于提示，不能凭它跳过识别或跨客户查重。`forceRecognize` 仅允许字符串 `"1"`，强制识别仍计入频控并执行高风险核对。

服务端依次验权、检查格式与大小、按原图频控（滚动 1 分钟 10 批、24 小时 200 张，重复图照计），再用服务端强哈希逐图查重并原子预占，防止并发重复识别。只对仍需识别的图检查 VLM 和队列容量。落盘和识别在事务外执行，`stage()` 写入待核对批次时复核归属和风险，最后由销售确认。

| HTTP | `status` | 条件 |
|---|---|---|
| 200 | `all_reused` | 全部为仍有效的已确认图，队列已满也能返回 |
| 202 | `recognizing` | 有新图需识别，或命中识别中任务 |
| 200 | `pending_confirmation` | 没有识别中任务，仍有批次待核对 |

保留单值 `pendingBatchId` 兼容旧客户端。新客户端读取 `pendingBatchIds: string[]` 和按原图逐项返回的 `items[]`。每项含 `{originalIndex, dedupeState, crossCustomerWarning, confirmedBatchId?, pendingBatchId?, sameBinding}`，`originalIndex` 从 0 开始。顶层 `coachReuseEligible` 只表示历史复用资格，与确认回执的 `coachEligible` 独立。可供军师复核的 `coachContextBatchIds[]` 传入 `contextBatchIds`。

- `confirmed_duplicate` 表示已确认。须通过 `evidence_ids_json` 和 `imageSlots` 核实该图仍有有效消息，不能只凭旧回执复用。`inflight_duplicate`、`pending_duplicate` 分别关联识别中和待核对批次，`new` 表示新图。
- 同一员工使用不同绑定时，返回 `sameBinding: false` 和只读提示，引导切回原绑定，不返回正文或原图，不自动复用。跨客户检索仅限同租户、当前会话可读的已确认图，默认只给 `crossCustomerWarning` 风险提示，不泄露其他客户信息。
- 混合批次 `[A, B, C]` 跳过 B 时，`mergeSegments()` 必须在 B 处断开，禁止把 A 和 C 当作相邻原图做接缝去重。

例如，第一张已确认，第二张刚入队，返回 HTTP 202。

```json
{
  "status":"recognizing","phase":"queued","pendingBatchId":"b2","pendingBatchIds":["b2"],
  "originalCount":2,"progress":{"total":1,"completed":0},"duplicateImages":[],
  "items":[
    {"originalIndex":0,"dedupeState":"confirmed_duplicate","crossCustomerWarning":false,"confirmedBatchId":"b1","sameBinding":true},
    {"originalIndex":1,"dedupeState":"new","crossCustomerWarning":false,"pendingBatchId":"b2","sameBinding":true}
  ],
  "coachReuseEligible":true,"coachContextBatchIds":["b1"]
}
```

#### 异步恢复与高风险确认（V3.1）

服务端随批次持久化 `highRisk`、`riskVersion` 和 `riskReasons[]`。`GET /sales/m-api/customers/:id/screenshots/pending` 与 `GET /sales/m-api/screenshot-jobs` 均按批次返回这三个字段，刷新或重连后仍按最新风险版本核对。

上传终态回执代码默认关闭，线上已随 `0b13a4b` 启用，开关见 [销售 SOP](sales-sop-rules.md)。无论开关是否开启，`pending` 只接受一个可选的 `batchId`，值须匹配 `^[A-Za-z0-9_-]{1,128}$`。空值、格式非法、重复或未知参数均返回 400 `INVALID_ARGUMENT`。关闭时省略或传入合法的 `batchId` 都只返回 `{items}`，不输出 `terminal`。开启时省略该参数或批次仍在 `items` 内也不输出 `terminal`。

批次退出列表后，在同一读快照中按当前租户、企业、可写客户、本人和有效绑定核对。仅 `terminal` 的 `pendingBatchId`、`customerId` 都与请求相符且 `status` 为 `committed` 才表示入档，附 `filing`、`insertedCount`、`dedupedCount`、`customerVersion` 和 `committedAt`。待核记录清理后，仍须有未撤销的确认记录，缺少原回执时方式默认 `manual`、两项计数默认 0、客户版本为 null。已撤销或已确认但确认记录缺失为 `revoked`，放弃中为 `discarded`，已过期为 `expired`，无匹配记录统一为 `missing`。这四种结果只含两个编号和状态。

`POST /sales/m-api/customers/:id/screenshots/confirm` 由服务端判定风险。`highRisk === true` 时须提交 `highRiskConfirmed: true`、匹配的 `riskVersion`、`confirmationSchema: 2` 和核对后的完整 `messages`，禁止省略消息快捷确认。缺少确认、版本过期或未按要求提交消息时返回 409 `HIGH_RISK_REVIEW_REQUIRED`，重新拉取批次核对。消息方向未明确时返回 422 `DIRECTION_REQUIRED`。重放已撤销批次的旧回执返回 409 `EVIDENCE_REVOKED`。

- 同一批次始终使用同一个 `pendingBatchId`。收到 202 后可以切走、刷新、关页。连接在收到响应前中断时先查客户批次，避免重复上传。图片还没有传完整时无法保证入队。除 `async=1` 外不接受任何查询参数。
- 回执、摘要和待核对详情中的 `originalCount` 按提交的整图计数，含重复图。每张图的分段数不影响原图号。客户端保留 multipart 开销余量，超出整包或单段预算时该图只上传完整图，不提交残缺的分段组。
- 客户待核对详情的 `originalUrls` 仅指向上传后留存的完整图，使用同一会话的 Bearer 访问现有 `GET /customers/:id/screenshot-media`。重复图复用首次出现的链接，旧批次无法确定原图时该位置为 null，其他图序号不移动。摘要不下发原图地址。每次要求本人、原企微绑定、同租户、同客户和仍有写入资格，确认、放弃、过期和转交后不得用旧链接查看。签名时效最长 5 分钟，过期时仅从同一客户的待核对列表续取同一资源一次。已确认原图继续使用原证据权限。
- 两个列表均按上传时间倒序，空列表为 `{"items":[]}`。每项含 `pendingBatchId, customerId, customerName, uploadedAt, sameBinding, status, progress`。时间均为 ISO 8601。202 和两个列表的 `progress:{completed,total}` 均按去重后实际识别的段计数，未切原图算 1 段。每成功一段加 1，含有效空段，重试不重复计数。可直接显示「已识别 3/7 段」。是否可核对以 `status=pending_confirmation` 为准，整批全空时进度也会到达总数。旧草稿回退到原图数。
- 入口可每 3 秒刷新摘要，有任务消失时按需查客户批次以区分失败、放弃和已确认。摘要跨本人仍有效的企微绑定，`sameBinding:false` 需切回上传绑定才能查看内容、确认或放弃。接口只给有权限的销售会话，客户易主、绑定失效或撤权后不可继续查原批次。不会返回内部路径或模型原始响应。
- `recognizing` 有 `phase`（`queued` 排队、`running` 至少一段在运行或正在合并、`retrying` 余段均在退避）、`attempts`（本批单段已开始尝试次数的最大值）。退避时还有最早的 `retryAt`。
- `pending_confirmation` 有 `expiresAt`。客户接口附带原同步协议的 `confirmationSchema:2, partnerTitle, customerName, mismatchWarning, mismatchReason, duplicateImages, alreadyUploaded, messages`，有名称风险时带 `code:"SCREENSHOT_MISMATCH"`。客户核对名为识别完成时的姓名。每条消息含 `index, direction, content, msgType, imageIndex, occurredAt, timeText, timeEstimated, confidence`，已传过的图可有 `alreadyUploaded:true`。图片与重复图下标从 0 开始，按上传原顺序。修改或删除部分消息后仍用原始 `index` 提交 `sourceIndex`。部署前的旧草稿无法还原批内重复图清单时返回空数组。
- `failed` 仅在客户接口显示，带 `code, attempts, expiresAt` 和最后的进度，保留 24 小时供查看。永久错误或单段重试耗尽后整批终止，不生成缺段的草稿，销售可重新上传。模型输出格式错误为 `AI_OUTPUT_INVALID`，仅整批合并后仍无有效文字消息才返回 `EMPTY_EXTRACTION`。原图或段不可用为 `MEDIA_NOT_FOUND`，模型错误码见下表。放弃、确认或过期后不再列出。仅上传及识别均不入证据、不触发军师、不计有效沟通。确认有新增聊天后按该批上传时间计有效沟通，不需要勾选痛点。与速记、粘贴、录音和核实的通话转录按同客户同业务日去重。截图不计电话。
- 需要新任务且队列已满时返回 429 `SCREENSHOT_QUEUE_FULL`。原有上传频控仍返回 429 `RATE_LIMITED`。参数错误为 400 `INVALID_ARGUMENT`。他人客户的未确认批次不可读写，返回 403 `READ_ONLY`。未进入待核对阶段时确认返回 404。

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

开启 `mobileAi.enabled` 后，截图识别默认使用工作台现有的 DeepSeek 密钥、当前模型和 chat completions 地址。设置独立截图模型时，需配齐 `screenshotVlm.apiBaseUrl / apiKey / model`，其中 `apiBaseUrl` 为 HTTPS 根地址（如 `https://vision.example/v1`）。只填模型名时沿用工作台地址和密钥。每次请求只含文字说明和一段图片的 `image_url.url`（`data:<mime>;base64,...`）。有段时不额外识别原图。

默认和覆盖通道均服从沙箱、全局暂停、全局熔断与额度。每段每次实际准入计 1 次全局模型调用，重试同计。截图调用单独结算，不改变全局连续失败数，不扣员工的手机 AI 每日次数。员工截图频控仍按滚动 1 分钟 10 批和 24 小时 200 张上传原图（含重复原图）计算，分段和重试均不增加员工用量。

`screenshotVlm` 可设置下列正整数，同步和后台共用上限。按在途调用数少的销售优先，同数轮转。单人多批也优先照顾在途段少的批次。

| 作用 | 全局默认 | 每人默认 |
|---|---|---|
| 同时执行的批次 | `concurrency=4` | `perPersonConcurrency=2` |
| 同时执行的段调用 | `segmentConcurrency=8` | `perPersonSegmentConcurrency=6` |
| 排队、运行及退避中的总批次 | `queueLimit=200` | `perPersonQueueLimit=10` |

后台只重试出错段。超时、网络瞬断、408、429、5xx 最多重试两次。因模型输出格式错误（`AI_OUTPUT_INVALID`）每段最多重试一次，和网络错误共用每段最多 3 次尝试的上限。按尝试顺序默认退避 1 秒和 2 秒，按上游 Retry-After 可延长到 5 分钟。退避不占调用名额。重试重新验权、准入和计费，已落库的成功段与格式重试记录跨重启保留。额度不足、暂停和其他永久错误不重试。旧同步请求沿用首次错误直接返回的行为。

只有图片、表情包、时间分隔线或空白时，模型可返回 `{"t":"可见标题","m":[]}`，也兼容旧格式 `{"messages":[]}`。有效空段不重试，保留标题参与归属复核，不补造消息，不跨过空段去重。下一条无时标消息继续沿用前一条有效时间。模型内容 JSON 损坏、被截断、缺少消息数组或行字段非法都按格式错误处理。同步模式下格式错误和整批全空均为 422，按错误码区分。

识别结果按原图顺序和段号合并，再统一生成行号和时间。仅比对相邻段或相邻原图的尾部与头部各最多 8 条。同图在空白处切开且下一段 `top` 等于上一段 `top + height` 时，接缝两侧全部保留。硬切重叠（如 240 像素）才比对同图接缝。方向须相同且明确，双方可见的时间和标题不能冲突。单条完整文本至少 8 字才独立去重，纯短句至少连续匹配 3 条且不能全是同一句。首尾裁断有足够的前后缀证据时保留完整气泡及对应原图，无法确定则都保留。段内共享同一时间分隔线的消息复用该时标。下一段开头缺时间的消息沿用前一条时间并标记估算，全批开头缺时标则用首个可读时标或上传时间。

新草稿确认时不再重复执行旧版的批内首尾去重，跨批证据复用规则不变。`confirmationSchema:2` 可核对超过 200 行的大批次，须保留唯一、有效的 `sourceIndex`，最多提交原草稿的行数。旧版无原始行号的编辑仍限 200 条。确认整包仍限 5 MiB。

| 状态与错误码 | 上传端含义 |
|---|---|
| 503 `AI_DISABLED` | 手机 AI 外发开关关闭，即使已配齐覆盖项也会拒绝新的识别任务 |
| 503 `VLM_UNCONFIGURED` | 开关已开启，工作台缺少 DeepSeek 密钥，且没有完整覆盖项 |
| 503 `VLM_CONFIG_INVALID` | 填写了地址或密钥但三项未配齐，或覆盖地址不是有效的 HTTPS 根地址 |
| 409 `SANDBOX_BLOCKED` | 沙箱禁止模型调用 |
| 429 `MODEL_LIMIT` / 503 `MODEL_PAUSED` | 全局模型额度耗尽或模型通道已暂停 |
| 502 `VLM_UPSTREAM_ERROR` / 504 `VLM_TIMEOUT` | 上游请求失败或无法解析响应，或超过 60 秒。仅旧同步请求的客户端取消会传递给上游，核心返回 499 `CLIENT_DISCONNECTED` |

截图识别完成后，服务端在批次写事务内读取最新姓名和备注，并检查同租户、同企微企业的其他正式客户卡。同名的待核对批次返回 `status: "pending_confirmation"`、`code: "SCREENSHOT_MISMATCH"` 和 `mismatchReason: "ambiguous_name"`。识别期间姓名或备注变化，或识别标题与最新姓名、备注均不匹配，原因是 `title_mismatch`；缺标题为 `missing_title`。待确认响应中的 `customerName` 为当前姓名。前端展示给销售核对后，使用 `pendingBatchId` 调用确认接口。coach 只接受本次销售绑定确认可读的截图，缺回执、员工或绑定不符、客户不符和已撤回均返回 409 `BATCH_NOT_CONFIRMED`。

按规范化后的非空标题计票，同票取阅读顺序最早的一项。多种非空标题冲突时即便多数标题与客户匹配，仍提示 `title_mismatch`。全部缺失才按缺标题处理。同名客户提醒仍优先。

证据、批次回执和红线告警存入工作台主库。原图位于数据目录下的 `sales-screenshots/`，默认留存 30 天。临时段以服务端生成的 `segment-序号.tmp` 放在批次私有目录内，不签发媒体链接。写入待核对草稿前删除段，放弃或终止时清理本批文件。每小时清理过期原图、待确认批次以及无活动任务且超过 1 小时的孤立段，核心停止时释放清理计时器。

## 通话补录与对话位置

- `GET /sales/m-api/customers/:id/evidence` 有通话时附带客户范围的 `positions`。每项有 `id, version, anchor, side, at, estimated, channel, recordingIds, disposition, status, note`，截图项另有可为空的秒数 `seconds`。按证据 ID 定位，`at` 是聊天位置参考时间。录音本身保留实际通话时间和入档时间。关联的录音只在该位置展开一次，附件仍保留。
- 截图确认若识别到通话，回执含 `callAnchors:[{index,anchor}]`，下标按本次实际提交的行序计算，去重时沿用原证据编号。请求可加 `includeAnchors:true`，回执附加同顺序的 `messageAnchors`，供核对时手动插入电话。原图确认成功之后才上传暂选音频并保存关联。两步独立，录音关联失败可从附件重新关联。
- `GET /sales/m-api/pending-calls` 只返回本人可编辑客户的待补、稍后补和转写失败项 `{items:[{customerId,name,...position}]}`。没有音频地址。
- `POST /sales/m-api/customers/:id/call-positions` 使用销售会话。只允许当前负责人写，提交前重新核验客户、租户、消息、录音和版本。请求体包含 `action, version`，更新时带 `id`。新建手动占位省略 id，版本 0，传 `anchor`（同客户有效消息 ID）、`side`（before 或 after）、`channel`（手机通话、座机通话、线下沟通、其他录音）。截图通话使用服务端返回的 id 和 side=at，不能移动。成功返回 `{id,version}`。
- 操作支持 `pending/later/none`、`note`（note 最多 1000 字，空串清除）、`link/unlink`（recordingId，关联时可一并填写 note）、`move`（anchor、side）、`remove`（无录音的手动项）。一通可依次关联多段，一段只能归属一个有效位置。解绑保留原录音。过期版本或已关联返回 409 `CALL_CHANGED`。历史变更仅在服务端保留，原始证据撤销后对应位置失效。
- 状态为 pending、later、none、noted、processing、review（多人身份待核对）、ready、failed。转写、撤销和关联变化会刷新跟进详情的 mediaRevision，按现有授权和调度更新客户分析与一户一档。通话标记和位置速记仅作背景，不增加有效沟通，不修改日报切日、实际业绩归属和已确认的等级。

## 多人转写与发言人核对

电脑、手机和企微侧栏共用 `POST /sales/m-api/customers/:id/speaker-review`。仅当前负责人在销售会话中可预览和提交。请求为 JSON，整个请求最多 3 MiB。复用现有身份校验、AI 配额和客户查看审计。

- `action=preview` 传 `markdown` 原文或已有的 `recordingId`，二选一。支持 UTF-8 MD，文件最多 1 MiB，最多 20,000 段、150 个原始标签，每段最多 12,000 字。支持标题、日期及加粗人名分段或逐行「姓名：正文」。无有效发言或编码错误返回 422 `TRANSCRIPT_FORMAT`。只抽取文本，保留原文和原标签，不执行嵌入指令或加载外部链接。
- 预览返回 `token,version,recordingId?,document,title,occurredAt,mode,lines,contacts,duplicate`。mode 为 model、rules 或 confirmed。新材料优先按上下文初判，模型不可用时按原标签预分组并提示核实。核对过的材料复用人工版本。每段包含 label、text、name、side、job、primary、scene，以及可用的时间、判断理由或疑点。用户可以选用本次或同客户已有的身份，手填姓名和职务也可。未能确认的人允许保留待确认。
- `action=confirm` 带上原预览的 token、version、原材料（新文档的 markdown 或已有材料的 recordingId）、`choices` 和 `indices`。choices 每项依次为姓名、所属方、场景、是否客户本人、职务。所属方只认我方、客户方、第三方、待确认。场景为客户沟通、内部复盘、无关内容。indices 按原文次序逐段引用 choices 的零起始下标。服务端重新解析原文，禁止把客户端编辑内容当原话。新文档须明确带时区的 occurredAt，时间不明时由销售核对。
- 新文档可附加 `position`，指定已有通话的 id、version，或手动位置的 anchor、side、channel 和 version=0。关联与入档在同一事务内完成。冲突时整体回滚。跨客户拒绝，过期版本返回 409 `TRANSCRIPT_CHANGED`。回执含 recordingId、version、document 和 turns。
- MD 直接进入确认流程，不新建录音文件或 ASR 任务，预览用 `possibleCall` 提示电话或双向语音通话，确认回执及证据列表的 `phoneTranscript` 表示符合通话条件，实际次数按业务日去重。服务端只采用模型对原文的判断和核对后的双方对话，不接收客户端自报通话资格。已核对的客户本人原话可用于 S/A/B，使用 `source=markdown` 和 `recording:md-文档编号:段序号`。同一客户同文档复用材料编号。证据列表用 `kind=markdown` 表示文档，不返回音频地址。新录音识别到三个以上独立说话人编号时，返回 `speakerReviewPending`，核对前暂不将该段转写作为客户分析依据。已有录音可从转写窗口发起核对，原音和时间轴保留。核对历史及人工修正按版本保存。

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

**速记（V3.1）**

- `text` 去掉首尾空白后最多 2000 个码点，可以为空，但这时至少要带一个标签。`quickTags` 只能取 `已核规模 / 挖出痛点 / 已约时间 / 未接通 / 已接通 / 嫌贵 / 需商量`。`source` 取 `note`（默认）或 `paste`。
- `POST /sales/m-api/customers/:id/quick-note` 省略 `action` 时，带「未接通」推为 `attempt`，其余推为 `note`。服务端按推定或显式动作先校验组合，非法组合统一返回 400 `INVALID_ARGUMENT`。
- `attempt` 自动补「未接通」，禁止携带「挖出痛点」「已接通」或任何 `nextFollowAt`（含 `null`）。只记一次联系尝试（`crmV2.lastAttemptAt`），不算首联、不推进阶段、不改最近跟进时间。日报的 `effectiveCommunications()` 也排除 `event.type === 'attempt'`，不重算历史日报。
- `note` 和 `connected` 均禁止带「未接通」。`connected` 自动补「已接通」，`note` 兼容显式「已接通」。两者按跟进记录处理。
- 仅合法跟进动作可带 `nextFollowAt`，取今天或以后的业务日。排期时已结案客户返回 409 `CUSTOMER_CLOSED`，勿扰客户返回 409 `CONTACT_RESTRICTED`。不排期时仍可写速记。
- `idempotencyKey` 最长 128 个码点，回执保留 24 小时。同一个键、内容相同时返回首次结果；内容不同返回 409 `IDEMPOTENCY_KEY_REUSED`。版本不符返回 409 `VERSION_CONFLICT`，客户未迁移返回 409 `CRM_NOT_MIGRATED`。每人每分钟最多 20 条，超出返回 429 `RATE_LIMITED`。

**画像**

- `fields` 固定 6 个键：`city` 所在城市、`subject` 经营科目、`scale` 校区与学员规模、`needDirection` 核心需求方向、`blocker` 未转化卡点、`decision` 决策人关系。每项含 `label, value, state, manual, quote, at, candidates`，`needDirection` 另带 `category`。`summary` 由城市、科目、规模拼成。
- 修改时 `version` 取读到的画像版本（字符串）。`changes` 的每一项是 `{value}`（最多 60 个码点）或 `{restore: true}`（恢复成 AI 值）。版本不符返回 409 `VERSION_CONFLICT`。客户档案未启用返回 404 `DOSSIER_DISABLED`。每人每分钟最多改 30 次，超出返回 429 `RATE_LIMITED`。

**录音**

- 请求体是音频原始字节，`Content-Type` 为 `audio/*`、`application/octet-stream` 或 `application/ogg`，不接受 HTTP Content-Encoding 压缩。`extension` 取 `mp3 / wav / m4a / ogg / aac / amr`，服务端会核对文件内容，格式不支持返回 415。单个请求最大 100 MiB，录音最多 4 小时。电脑、手机和企微侧栏允许选择 300 MiB 以内的文件，30 MiB 以内直接上传，较大文件在支持的浏览器中本地转码，目标码率 48 kbps，保留单声道或双声道。原本码率较低、不支持本地转码或转码未减小体积时，允许直接上传 100 MiB 以内的原件。上传超时 600 秒，收到入档回执前请勿离开当前客户页。回听和服务端去重使用实际上传的文件，原始文件留在设备上。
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
| `GET /customers/:id/followups/transcript` | `recordingId`，可选 `offset, version` | `{recordingId, state, version, occurredAt, duration, lines, total, nextOffset, pageSize, pageStarts, asrConfigured, canRetry}`，`duration` 为录音秒数，未知时为 null |
| `POST /customers/:id/followups/transcript` | `{recordingId, version, action: "retry"}` | 重新排队后的录音状态 |

#### MVP 步骤 1 · 计划联系许可（已随 14038fd 上线）

- 在原 `POST /customers/:id/followups` 的 create、edit、accept、retry 请求中增加可选 `purchaseId`（本客户事项编号或 null）、`actionType`（internal_verify 或 outreach）、`channel`（phone、wecom_text 或 null）。仍保留四个 kind。内部核实仅用 check 和空渠道，不能在标题中夹带推介或回电。不以此绕过全面勿扰。补录已发生事实仍用原跟进记录入口。
- GET 单户详情只向有写权的本人返回多事项的 `purchases:[{id,name}]` 和 `activePurchaseId`。兼容未传新字段的客户端，先保留已有计划目标或取有效已选事项、唯一事项。多事项未选禁止具体主动联系。无购买记录的普通客户仍按现有计划处理。保存时记录服务端判定的目标、动作、渠道和 permissionVersion。选择事项不改变客户全局主事项或评级。
- 409 `PURCHASE_SELECTION_REQUIRED` 请先确认本次要跟进的购买事项。409 `PURCHASE_TARGET_MISMATCH` 计划内容与所选事项不符，请核对。409 `CONTACT_CHANNEL_BLOCKED` 客户未允许这种联系方式，请核实渠道。原有勿扰或限制沿用 `CONTACT_RESTRICTED`。非法枚举 400 `INVALID_ARGUMENT`。同键更改任一字段仍拒绝，所有权和授权始终优先复核。
- 已存计划动态重判。新拒绝使相应项目暂停，禁止提醒及直接恢复，保留取消和历史记录。解除限制仍需有效的客户本人依据，限定许可须匹配事项、日期和渠道。不改 22 点、有效沟通、未接通和电话数规则。

- **队列**：`bucket` 默认 `active`，另可取 `conflict` 或单个分组 `late / soon / later / free / review / retry / future / hold / done`。`kind` 取 `call / paper / message / check`。`limit` 为 1–50，默认 20。`q` 最多 40 个码点。`wecomAccount` 是 `corpId:userId`。`time` 只能和 `bucket=active` 一起用，按今天某个开始时间筛选。`visible` 是逗号分隔的客户 ID（最多 50 个），传了以后额外返回 `summaryByCustomer`。计划的顺序或版本变化后，旧游标返回 400 `CURSOR_INVALID`，从第一页重读。
- **写入**：`action` 取 `create / edit / accept / ignore / cancel / result / retry / pause / resume`，`requestId` 为 1–128 个字母、数字、下划线或短横线。除 `create` 外都要带计划的 `id` 和 `version`。`create / edit / accept / retry` 可带 `kind, title, day, start, end, leadMinutes`：`title` 最多 120 个码点，`day` 不能早于今天，`leadMinutes` 为 0–1440。`result` 带 `result`，可选值随 `kind` 变化：`call` 取 `talked / miss / partial`，`paper` 和 `message` 取 `sent / partial`，`check` 取 `checked / partial`。可选 `reason` 最多 240 个码点。同一个 `requestId` 内容不同返回 409 `IDEMPOTENCY_KEY_REUSED`。
- **识别**：`sentence` 识别一句话（最多 2000 个码点），`recent` 识别最近 14 天的沟通。客户暂停主动跟进时返回 409 `CONTACT_RESTRICTED`。识别期间沟通材料或计划有变化、或者跨了日，返回 409，前端要提示重新识别。识别结果只是候选，要销售核对后再用 `create` 或 `accept` 写入。
- **时段冲突**：只给负责人本人。`day` 是业务日，`start`、`end` 是 `HH:MM`，`end` 要晚于 `start`。`exclude` 是改期时要排除的计划 ID。
- **转写**：每页 24 行，`offset` 最大 20000，翻页时要带 `version`。转写版本变化返回 409 `TRANSCRIPT_CHANGED`。每行含 `index, text, truncated, speaker, startSec, endSec`，起止秒数缺失时为 null。`pageStarts` 按页提供第一行的起始秒数，拖动音频时可按页序号乘 `pageSize` 直接请求对应页。跨页仍复验客户权限。`speaker` 兼容原有客户、销售及待核对展示。已核对的转写额外返回 name、side、job、primary、scene 和 label。canReview 标记负责人可核对。文档没有音频播放器，不推算逐句时间。只有失败的录音可以重试。读取会写查看记录。

<details>
<summary>退役前的朋友圈排期，仅供旧版本核对。V3.1 鉴权通过后统一返回 410 MOMENTS_RETIRED</summary>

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

</details>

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

### 客户档案进度（2026-12-21 已部署）

客户详情沿用原有读取权限和留痕。在 customer.archive 中保留 status 作为绑定与权限状态。新增可选 progress 表示 pending（已保存待整理）、transcribing（录音转写中）、publishing（待发布）、synced（已同步）、failed（处理失败）、review（待核）。at 表示待处理起点或成功核验时间。仅当前版本发布回执已核验且权限无待核项时可返回飞书 url。不能凭绑定成功推断最新版已同步。重放同一提交复用回执，进度以刷新详情为准。

### 客户事实画像（后端灰度）

以下路径相对于 `/sales/m-api`。仅 `customerFacts.mode=on` 且负责人在启用范围时提供。空 `owners` 代表全部。关闭、只整理、未命中范围、跨租户及客户不可见时不提供画像，返回 404 `CUSTOMER_NOT_FOUND`。已撤销的会话沿用登录错误。查询不触发模型。

| 方法和路径 | 请求 | 成功结果 |
|---|---|---|
| `GET /customers/:id/profile` | 可选 `evidenceId,version,offset` | 200，当前画像，查看同事客户按详情留痕 |
| `POST /customers/:id/profile/review` | `{version,id,decision,requestId}` | 200，操作后的当前画像 |

`version` 是画像版本字符串，与客户卡整数版本分开。带 evidenceId 查询时须附 version，offset 为 5 的整数倍，默认 0。返回 rows（speaker、text、at、hit）、before、after 及可选 audio（id、url、start、end）。在当前位置展示上下文，原音使用现有短期授权链接。POST 的 `id` 是依据编号。仅当前负责人销售会话允许处理，`decision` 为 `accept` 或 `reject`。修正单条时传 `correct` 和 `value`（最多 240 字，空串删除该条），保留该项其余已确认值并形成字段级人工覆盖。联系限制、到访、撤回和旧画像沿用原有核验入口。每次操作生成唯一 `requestId`，上限 128 字符。同客户同操作者重放相同请求返回当前投影，不重复操作。服务端在写入事务重查权限、材料版本、说话人和原话。只读返回 403 `READ_ONLY`。版本变化、候选已失效或请求号与原操作不符返回 409 `VERSION_CONFLICT`，刷新后重新核对。参数错误返回 400 `INVALID_ARGUMENT`。

响应含 `id,version,groups,progress,changes,grade`。四组均为字段键到字段对象的映射。

| 分组 | 字段 |
|---|---|
| `identity` 他是谁 | customerName、role、company、region、business、scale、annualRevenue |
| `needs` 他要什么 | needs、focus、inquiry、material、purchaseClue |
| `obstacles` 卡在哪 | concerns、budget、decision、competitor |
| `followup` 怎么跟 | contact、agreement、salesAction、customerAction、missing |

- 字段沿用 `label,value,state,manual,source,items,candidates`，状态为 value、unknown、cleared。人工值和人工清空优先。items 为已确认依据，candidates 为待核依据。同值可有多条来源。撤回可见于 withdrawn。
- 当 `progress.complete=false` 且该字段没有有效新结论时，可沿用有原始依据的旧画像，字段和对应出处标记 `legacy:true`，六项画像和最新速览卡使用同一取值。已撤销、已否定或有冲突待核的相同依据不用于回退。整理完成后缺失的字段保持 unknown。旧画像不会被写回新事实或用于新增定级。
- 新事实的 assertion 记录断言类别。statement 为本人陈述，qualified 为带保留的陈述，question 为客户问题，goal 为目标计划。缺失或不可靠的类别只进待核。明确改期或取消到访时，agreement 依据可带 `visit=confirmed|cancelled`。`contact` 的 other 和待核项不自动触发联系限制。
- 依据含 `id,field,value,excerpt,actor,at,origin,sourceId,evidenceId,version,sourceVersion,location,state,eligible`。excerpt 是逐字原话。origin 为 chat、recording、markdown 或 note。定位使用 messageId、recordingId 和从 0 开始的 turnIndex（如有则含 startSec、endSec），或 eventId。offset 是句内 UTF-16 偏移。state 为 confirmed 或 candidate。采纳转述不改变原说话人或定级资格。inquiry 有 answered，可带 answerId 和 answerQuote。联系限制依据的 restriction 可为 stop、allowContact、textOnly、allowCall 或 other。
- progress 含 total、done、pending、failed（段数，未完成转写按份计）、review（重点待核条数）、reviewMore（前三条以外的待核条数）和 complete。candidates 每条附 group（重复说法同组）和 minor（是否默认收起），审核一条会处理同组全部待核。priority 为核实顺序，tentative 表示仅作待证实线索，question 和 options 可用于身份及决策核实，interpretation 为有依据的语境说明。未完成时不能显示整理完毕，待核与机器整理进度分开。changes 记录最近一版的字段和依据变化，before、after 为确认状态或 null，人工修改时为字段状态并带 manual 标记。grade 沿用评级视图，矛盾时附一条 reviewHint，含 label、reason 和 evidenceId。
- 预算和年流水始终按当前主责和显式老板权限过滤。不可见字段返回 `{"restricted":true}`，受影响的响应标注 `restricted: {budget:true,annualRevenue:true}`。列表、标签、候选、理由、变化和错误不能借此还原值。原始证据的访问和查看审计按原契约。短数字仅在财务语境或匹配完整金额时遮挡，保留无关日期、人数和普通描述。

#### 指定客户补跑

Core 配置 `customerFacts.backfill` 默认为 `{"customers":[],"perDay":0}`。仅在 on 或 shadow、命中负责人范围、且允许调用模型时，已有客户分析队列按白名单补跑。customers 使用完整工作台客户 ID 数组，支持标准 WECOM 编号和 local-wecom 编号，重复项只记一次。perDay 是每租户北京时间自然日首次入队的客户数上限，须为正安全整数。名单缺失、为空、包含无效编号，或限额为零、负数、小数、字符串时均不跑。配置不增加 HTTP 入口。

入队记录与任务同时落库。重启沿用原任务，跨日续做不重复占用新名额。关闭或移出范围后停止领取，正常新提交不占补跑名额。补跑复用分段租约与重试规则，不触发旧综合分析、自动重评或飞书发布，日志仅记本轮入队数量。

### 2026-12-25 截图与录音自动整理
启用服务端截图自动入档开关后，新 async=1 截图仍返回 202，满足 SOP 的批次可以从 recognizing 直接入档并退出任务列表。服务端内部回执 filing 为 automatic-double-read。任务消失本身不代表成功，可刷新客户证据核实。同步入口及高风险确认契约不变。启用服务端录音自动整理开关后，画像的 actor 可为“客户方（录音自动整理）”，eligible 为 false。两个开关在代码中默认关闭，`0b13a4b` 已对指定的 7 个既有飞书账号启用。录音按原始上传时间判断，不回跑历史录音，详见[销售 SOP](sales-sop-rules.md)。
