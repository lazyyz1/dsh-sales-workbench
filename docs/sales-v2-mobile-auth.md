# M3 手机会话与撤权

任务 03 提供手机会话服务，任务 04 在销售 core 装配 HTTP 登录路由。时间字段均为 Unix 毫秒时间戳。

## 电脑端待核对卡片的开关提示（步骤 3，已对本次 7 个销售账号开放）

沿用 `POST /sales/team-api/pc-mobile-session`。仅当签发电脑销售会话且员工命中[本人查询开关及名单](sales-v4-accounts.md)时，响应附带可选字段 `cohortReviewFor`，值为本次登录的工作台员工编号。老板会话、关闭和未放行时省略。提示仅用于控制渲染和发起查询，不能作为授权。未返回或与当前页面身份不一致时隐藏卡片，不请求名单。续票再次核对，当前登录与父会话不一致时不得重用旧名单。不会向查询传入员工编号。

以下五项开关在代码中默认关闭，线上已随 `0b13a4b` 启用。服务端仍按各项权限分别签发提示。

独立的[电脑端材料核对](sales-sop-rules.md)开启时，同一接口仅对 `sales_pc`、`sales_wecom` 附加 `materialReviewUi: true`。关闭或签发老板会话时省略。客户端按最新票据刷新提示，登出、撤权或重置时清除。该字段不授予读写权限。

同一签发接口仅在[多份 MD 顺序核对](sales-sop-rules.md)开启时给 `sales_pc`、`sales_wecom` 附加 `mdBatch: true`。关闭或老板会话省略该字段。此提示独立于 `cohortReviewFor` 和 `materialReviewUi`，不授予权限。续票以新值为准，登出、撤权或重置会话时清除并中止本批。每份文档仍独立走[发言人核对](sales-v2-mobile-api.md)的预览与人工确认。

同一签发接口仅对获准使用[今日材料待核](sales-sop-rules.md)的电脑销售会话（`sales_pc` 或已绑定的 `sales_wecom`）附带 `materialFocus: true`。未放行或老板会话省略。该提示独立于 `cohortReviewFor`、`materialReviewUi` 和 `mdBatch`，仅控制入口和查询。服务端逐次复验。切换账号、登出、撤权或重置时清空旧名单，续票以新提示为准。

`issuePcSession` 仅对获准使用[私人复盘](sales-sop-rules.md)的 `sales_pc` 或已绑定的电脑 `sales_wecom` 附带 `privateReview: true`。老板或未放行会话省略。提示独立于上述四项，仅允许客户端尝试查询本人可写客户。服务端仍核对父会话、派生票和当前主责。切换客户、只读、撤权、换号、登出、续票关闭和离页时清空私评并中止请求，不缓存正文。

同一 `issuePcSession` 仅为获准使用[隔夜重点复盘](sales-sop-rules.md)的电脑销售派生票（`sales_pc` 或有效绑定的 `sales_wecom`）附带可选提示 `overnightCard: true`。老板及未放行会话省略。该提示独立于私人复盘等其他提示，只控制入口及查询。读前和返回前复验父会话、本人、租户及销售读写资格。切号、失权、重置、登出、离页或续票关闭即丢弃旧结果和在途响应。

## 手机 HTTP 契约

认证路由均返回 `Cache-Control: no-store`。企微和飞书授权失败时返回中文 HTML，CSP 为 `default-src 'none'; base-uri 'none'; frame-ancestors 'none'`。企微应用变更和沙箱拦截会在错误页显示业务码。交换与登出的业务错误返回 JSON，包含 `error`，有业务错误码时同时包含 `code`。

| 方法与路径 | 输入 | 成功 | 拒绝 |
| --- | --- | --- | --- |
| `POST /sales/m-api/auth/exchange` | JSON `{ code }` | 200 `{ token, expiresAt, sessionKind, person: { id, name } }` | 401 `EXCHANGE_CODE_INVALID`（错误、过期、已消费或传入绑定票），身份复核失败见文末 403 错误码，JSON 损坏 400，正文过长 413 |
| `POST /sales/m-api/auth/logout` | `Authorization: Bearer dsh_m_…` | 204 空正文；提交后按 token 哈希断流，重复登出幂等 | 缺少或格式错误的 Bearer 为 401 `MOBILE_SESSION_INVALID` |
| `GET /sales/m-api/auth/feishu/start` | `purpose=workbench&next=…`、`purpose=boss&next=…` 或 `purpose=bind&ticket=…` | 302 到飞书授权页，同时设置流程 Cookie | 400 非法 purpose，401 绑定票无效，429 流程已满，503 配置缺失、回调地址无效或存储只读 |
| `GET /sales/m-api/auth/feishu/callback` | 飞书的 `state`、授权 `code` 和发起浏览器的流程 Cookie | 303 到站内 `next` 并写入一次性交换码 `code`，服务端按入口和有效岗位签发对应会话 | 400 流程无效、过期、重复或用户取消，401 绑定票失效，403 租户、人员或岗位核验失败，409 绑定冲突，410 等待飞书期间流程过期，502 飞书接口失败，500 内部异常 |

### 一人一号试点与手机首次核验

试点由 `office.singleReception` 控制，默认关闭，仅对分级管理租户内明确列入的员工生效。飞书登录与工作号身份独立判断。普通浏览器和飞书内可选飞书工作台登录，企微原登录和侧栏保留。

- `purpose=workbench` 先判断销售岗位。已核验唯一接待号签发 `sales_wecom`。需要首次核验或旧关系冲突的试点销售签发 `sales_feishu`，保留授权内原目标。该会话仅用于手机，绑定字段为空，不能签企微 JS-SDK、发起截图任务或访问老板专用接口。本人已有客户的普通跟进和计划沿用当前客户权限判定。电脑无号销售继续使用 `sales_pc`。
- `purpose=boss` 只校验看板授权。免接待的无号双岗超管仍走原看板分支，未获授权不能签发看板票。非试点员工沿用原分流。试点工作台销售换码响应增加 `receptionState`，取值为 `missing`、`conflict`、`ready`，不作为服务端授权依据。
- 企微旧入口 `purpose=bind` 对非试点员工保持兼容。对试点人员只完成飞书身份确认，不能直接用旧绑定票写入关系，接待号不一致时拒绝。未核验员工可稍后办理，冲突时由现有销售管理员核实。回退时若 `enabled=false` 且 `guardOnly=true`，保护名单内员工不能从旧入口写入新绑定，未完成的核验票也不可继续提交。

| 手机核验请求 | 要求 | 结果 |
| --- | --- | --- |
| `POST /sales/m-api/auth/wecom/start?next=…` | 登录本人的 `sales_feishu` Bearer，接待状态必须为 `missing`，同源请求接受流程 Cookie | 200 JSON `{ url }`。只跳转到企微授权页，5 分钟内从原浏览器返回 |
| `GET /sales/m-api/auth/wecom/callback` | 原流程 Cookie、state、企微 code、当前企业与应用匹配，企微成员已激活 | 303 到 `/sales/m/bind-feishu?verify=…`。此时没有写入绑定，也不会换到其他人的会话 |
| `POST /sales/m-api/auth/wecom/verify` | 原发起 Bearer 和 JSON `{ ticket }`，ticket 为回跳 verify 值 | 200 JSON `{ session, next }`。同一事务内核验并绑定，签发新的 `sales_wecom`，注销原发起票，返回原站内地址 |

核验票以摘要保存到 `mobile_one_time`，独立类型 `reception`，有效 60 秒。客户端先从地址栏清掉核验票。完成时复核原 token 摘要、员工、公司、企微企业、应用、公开地址、接待变更版本及当前任职和销售凭据。过期、错票或换会话返回 401，撤权或错误入口返回 403，身份冲突返回 409。没有成功绑定时不转移存量客户。成功后只从当前生效时间开始记录。手机无法回到原浏览器时，回工作台继续使用已有权限，或在电脑端完成本人企微扫码后，再从手机飞书重新登录。

保护性回退期间，名单内冲突账号不再签发或接受旧企微主号票。未核验或冲突的销售从手机工作台入口登录返回 403，不自动转成老板会话。显式看板入口仍独立校验资格，电脑端仍可按原销售资格进入。

### 企微网页授权（B 已接入 core）

| 方法与路径 | 输入 | 成功响应 | 错误页 |
| --- | --- | --- | --- |
| `GET /sales/m-api/auth/wecom/start` | 可选 `next`，默认 `/sales/m/` | 302 到企微授权页并设置流程 Cookie | 400 参数错误，503 公开地址、应用配置缺失或存储只读 |
| `GET /sales/m-api/auth/wecom/callback` | 企微返回的 `state`、`code` 和发起浏览器的流程 Cookie | 303 并清除 Cookie。已核验员工到 `next`，查询串含一次性交换码 `code`。其他企微成员到 `/sales/m/bind-feishu?ticket=…` | 400 流程错配、过期、已消费或授权取消，403 授权变化，409 `SANDBOX_BLOCKED` 沙箱禁读，410 交换身份期间过期，500 存储异常，502 企微请求失败，503 服务未配置或只读 |

公开 HTTPS 地址沿用工作台的 `workbenchOrigin()`，依次取网关公开 origin、`config.publicOrigin`、飞书配置的 `publicOrigin`。回调为该地址加 `/sales/m-api/auth/wecom/callback`。企业 ID 来自工作台企微同步配置的 `corpId`。同一企业的网页授权与 JS-SDK 优先使用成对的 `wecom.sidebarAgentId / sidebarAgentSecret`，缺省时回退到 `login.agentId / login.agentSecret`。

流程 Cookie 为 `sales_mobile_wecom_flow`，属性为 `Path=/sales/m-api/auth/wecom; HttpOnly; SameSite=Lax; Max-Age=300`，HTTPS 时附加 `Secure`。服务端把 Cookie 摘要及流程写入 SQLite 的 `mobile_one_time` 表（`kind=wecom_flow`）。回调在换取企微身份前按 Cookie、state、公开地址及有效期原子消费。共用同一工作台数据库的实例可以分别处理 start 和 callback。网关需在企微授权路径放行请求 Cookie、响应 Set-Cookie（包括清除）以及 302/303 Location。

按 `corpId + userId` 定位绑定行，只有 `active + verified` 才签发销售交换码。手机端用 `POST /sales/m-api/auth/exchange` 换 token。尚无有效绑定时，前端把 ticket 交给飞书的 `start?purpose=bind&ticket=…`。绑定流程从票内读取身份和落地页。`next` 仅允许安全的 `/sales/m/` 站内地址，保留查询串及片段，非法值回落到首页。

一次性流程保存授权链接实际使用的 `agentId`。领取流程时和签发交换码或绑定票前均核对当前应用。应用更换或旧流程缺少 `agentId` 时，回调返回 403 `WECOM_AGENT_CHANGED`，须重新从 start 发起授权。该码及 409 `SANDBOX_BLOCKED` 均显示在中文 HTML 错误页正文。JS-SDK 签名接口的拦截码位于 JSON 的 `code` 字段。

`code` 和 `ticket` 均为 32 字节随机数的 base64url 串，有效期 60 秒。SQLite 表 `mobile_one_time` 以 SHA-256 摘要为主键，存类型、到期时间和载荷。工作台重启后仍可在原期限内使用。消费用带类型和截止时间条件的 `DELETE … RETURNING`，新发凭据时清理过期行。

发码时保存确切绑定行及销售、员工凭据两个代次。员工级撤权和单号解绑同时标记相应的待换码。换码时在同一写事务中消费、复核并签发，身份被拒返回对应 403 并作废该码。绑定回调在同一事务中消费票、调用 `directory.bind(..., { bindingStatus: 'verified' })`、按企业和成员定位已核验行并发码。账号占用等冲突使事务回滚，原票在剩余有效期内可重新发起授权。绑定票在 start 仅作校验。服务层将无效票据标记为 `BIND_TICKET_INVALID`，飞书 HTTP 入口对浏览器仅显示通用错误页。

### 飞书配置和移动端鉴权

办公大厅在手机上也复用已登记的 `GET /sales/m-api/auth/feishu/callback`。仅匹配有效办公 state 时，回调才会 303 返回原办公域的 `/office-login?step=feishu`，一次性回执放在网址片段中。办公流程只在办公域核对原浏览器 Cookie 并领取员工会话，详见[手机办公登录](office-feishu-identity.md#手机浏览器和微信内的办公登录)。原销售 H5 仍按 state 和手机流程 Cookie 完成校验，并使用 `/sales/m-api/auth/exchange` 换取手机会话。

手机端优先读取 `core.json` 的 `mobileFeishu.redirect`，省略时沿用 `feishuOAuth.mobileRedirect`。只配置 `mobileFeishu.redirect` 时，PC 仍使用扫码登录。回调地址示例为 `https://sales.example.com/sales/m-api/auth/feishu/callback`。它必须使用 HTTPS，路径为表中的 callback，且不带查询、片段或用户信息。配置了 `gateway` 时，回调须与 `gateway.origin` 同源。将该地址登记到飞书应用重定向白名单，并从同一公开主机发起登录。手机端优先使用扫码登录应用的凭据，取不到时沿用 `feishuOAuth` 的 App ID 和 Secret，两种方式都使用公司的 `tenantKey`。

每个 core 实例最多保留 64 个飞书流程，5 分钟到期自动清理，重启后须重新 start。网关需让同一流程的 start 和 callback 到达同一实例，并保留公开请求的协议和主机。流程 Cookie 为 `sales_mobile_feishu_flow`，属性为 `Path=/sales/m-api/auth/feishu; HttpOnly; SameSite=Lax`，HTTPS 请求附加 `Secure`。回调同时匹配 state 和 Cookie，并校验 S256 PKCE、应用、公司租户及已有员工身份。网络换取身份完成后才进入写事务。看板授权沿用任务 03 的 `sales:board:read` 判断。

后续接口调用已绑定工作台实例的 `core.mobileAuth(request, { sessionKind } = {})`，返回 `{ person, session, actor, workspaceTenant, ownerTenantFor }`。`workspaceTenant()` 读取工作台当前租户，`ownerTenantFor(ownerId)` 从人员目录读取负责人的飞书租户。独立装配时可从 `mobile-auth-routes.mjs` 导入 `mobileAuth(request, { sessions, sessionKind, companyIdentity, ownerTenantFor })`。缺少负责人租户证明的无租户卡不可访问。该入口只读 Authorization 头，每次调用 `verify`。省略 `sessionKind` 时业务入口再按操作校验会话。指定类型与当前会话不符时抛 403 `MOBILE_SESSION_KIND_FORBIDDEN`。

销售业务入口在访问客户或检索知识前核对当前租户。租户缺失或与员工租户不符，客户资源和军师返回 404 `CUSTOMER_NOT_FOUND`，朋友圈草稿和企微签名返回 403 `MOBILE_SCOPE_FORBIDDEN`。

## 会话接口

`GET /api/boss-board/v1/departments/sales` 支持 B 签发的 `boss_feishu` Bearer。核心按当前公司租户复核员工身份、会话和 `boss:board`、`sales:board:read` 两项权限。无效会话返回 401，岗位或权限被撤销返回 403。显式配置的 `resolveMobileActor` 优先。

### 移出销售后重新登录的只读经营汇总

- 适用于同一公司仍在职、已移出销售且在 `office.employeeRoles` 中按内部员工 ID 单独授权 `boss` 的员工。旧岗位、兼容的飞书映射、仅人事授权、跨公司、离职、占位及移除名单的身份均不能据此获得汇总权限。未移出销售的原看板身份沿用原有范围。
- 移出销售时旧销售票、老板票、尚未兑换的交换码和电脑派生票全部失效。移出前发起的飞书回调、移出前的电脑父会话不可签出新看板票。重新通过飞书 `purpose=boss` 或 `purpose=workbench` 登录只返回 `/sales/m/boss`，忽略原客户链接和筛选。企微绑定回调不适用。
- 换码响应和电脑派生响应均为 `sessionKind: "boss_feishu"`，新增 `boardSummaryOnly: true`。服务端在签发、换码、每次验票及异步复验时重新检查岗位、版本与原始范围。电脑派生票还须校验父会话。客户端不能通过移除标记扩权。恢复销售岗位后，汇总票也不得直接升级。
- 此票仅允许读取 `GET /api/boss-board/v1/departments/sales` 和 `GET /sales/m-api/boss/board` 的经营指标，以及主动登出。汇总接口只接受单个 `range=today|week|month` 参数，缺省为今天。返回白名单数字、固定指标文案和时间范围，不含成员明细、客户、提醒、原件、企微号、个体出勤和处理回执。
- 客户列表（含 `focus=saPipeline`）、客户明细、录音、截图、军师、红线、工作号、雷达写入和其他业务请求均拒绝。企微和手机飞书销售会话仍要求当前销售资格。通过旧链接打开手机端时，只读票仅进入汇总页面。

从 `sales-inbox/modules/auth/mobile-sessions.mjs` 导入 `createMobileSessions({ storage, accounts, now = Date.now, ttlMs = 43200000 })`。`accounts` 使用同一工作台的 `createSalesAccounts` 实例，沿用该实例的 Office 岗位配置。`ttlMs` 是正整数毫秒数。

| 方法 | 参数和返回值 |
| --- | --- |
| `issue(personId, options)` | 返回 `{ token, expiresAt }`。调用方先完成平台身份核验，服务再在写事务内核对当前人员、授权和绑定。 |
| `verify(token)` | 输入原始 token，返回 `{ person, session, actor }`。每次请求调用。返回值供服务端使用。 |
| `revoke(token)` | 主动登出，仅撤销这个 token，返回 `undefined`。未知、过期或重复登出均可安全处理。 |
| `revokePerson(personId, { bindingId } = {})` | 省略绑定时撤销该员工全部手机会话；指定正整数绑定 ID 时只撤销该绑定。返回 `undefined`。 |

企微签发传 `{ sessionKind: 'sales_wecom', bindingId?, corpId?, userId? }`。可传绑定行 ID，也可传一对完整的企业 ID 和成员 ID。传入的每个字段都要与同一条有效绑定相符。企微发码、签发、换码、每次 `verify` 及飞书绑定均按 PC 销售插件的有效岗位核验。保留历史企微绑定的员工失去销售岗位后，签发、换码及下一次验票返回 403 `MOBILE_SALES_REVOKED`。绑定回调返回 403 HTML 错误页，事务内不会新增绑定。

飞书看板签发传 `{ sessionKind: 'boss_feishu' }`。

后续路由根据 `session.sessionKind` 限定入口，再用 `canReadOwner(actor, ownerId)` 或 `canWriteOwner(actor, ownerId)` 核对目标。Actor 由现有 `actorContext` 创建，含员工、租户、角色、权限、数据范围、团队和 `assertCurrent()`。异步操作恢复后可再次调用 `actor.assertCurrent()`，使用 `withBrowserWrite` 时存储层在写事务内自动调用它。看板入口按 PC 看板的岗位映射计算 actor。

## 4B 电脑管理只读工具（F1 已部署并对指定名单启用）

据[线上现状](CURRENT-STATUS.md)，4B 四项只读工具随 `3dc45be` 部署，代码默认关闭。`9a15d54` 已对名单内 4 位显式老板启用公司范围查询。团队范围（`TEAM`）已部署，默认关闭，线上仍未启用。

仅适用于[五条查询路径](sales-v2-mobile-api.md)。办公网关灰度预检、独立销售代理、电脑父会话检查和 Core 均只读核验同一个 `sales_workbench` Cookie，不续期。重复 Cookie 拒绝。原登录入口和其他业务请求仍按原规则续期。

- 总开关、显式有效员工名单、单工具和相应来源审批必须同时生效。目录按实际权限筛选。只接受电脑派生 Bearer 和当前父 Cookie，核对人员、父会话键、应用、租户、任期、销售资格和有效绑定。单独 Cookie、手机票、侧栏票、个人销售视图及只读经营汇总票均不能使用。
- 公司范围要求显式老板、有效销售资格及两项看板权限均为全公司。已绑定老板保留原 `sales_wecom` 票，授权仅用于聚合，不增加客户下钻权。团队模式须另开开关。显式 `sales_manager` 仅能查当前获准的有效团队，兼有旧管理员角色也不扩大范围。普通销售、旧管理角色或部门管理资格本身均不授权。
- 查询前核验，独立只读快照内核对范围并完成投影，退出快照后重新认证。人员、团队、绑定、主责、开关、名单或业务日变化时丢弃结果。服务审计仅记录请求标识、工具、员工假名、范围级别、判定、状态、耗时和模型调用次数，不写客户查看记录。

## 存储与实时校验

| 位置 | 内容与生命周期 |
| --- | --- |
| `documents('sales-accounts', personId).body.mobileSessions[]` | 每条包含 `tokenHash, sessionKind, bindingId, corpId, userId, salesEpoch, credentialEpoch, issuedAt, expiresAt`。飞书会话的三个绑定字段为 `null`。每人两类合计最多 8 条，签发会清理已过期的记录，再按签发顺序淘汰最早的会话。 |
| 同文档的 `sessions[]` | PC 会话。两端在事务内更新各自字段。 |
| `mobile_session_index(token_hash, person_id, binding_id)` | `token_hash` 主键，另按 `person_id` 建索引。迁移 `mobile-session-index-v1` 回填历史文档并安装 INSERT、UPDATE、DELETE 触发器。PC 索引继续读取 `$.sessions`。 |
| `mobile_session_denials(token_hash, expires_at, code)` | 撤权后删除会话和索引，同时留下原哈希、原到期时间和拒绝原因，以便降权后仍返回 403。到期后查询即忽略，下一次签发清理；主动登出也会清理该哈希。 |

Token 由 `dsh_m_` 加 32 个随机字节的 base64url 编码组成。签发只返回一次原串，数据库仅保存其 SHA-256 十六进制摘要。默认有效期 12 小时，校验不续期。

1. 校验 token 格式，通过手机索引定位员工，并在同一 SQLite 快照内核对文档记录。到达 `expiresAt` 即过期。
2. 均要求人员在职，签发时的 `salesEpoch` 和 `credentialEpoch` 与当前手机授权版本一致。除上述重新登录的只读经营汇总票外，均要求 `sales_removed=0`。汇总标记与当前授权范围不再匹配时拒绝请求。
3. 企微必须匹配签发时的绑定行 ID、员工 ID、企业 ID、成员 ID，行状态须为 `active` 且核验状态为 `verified`。同一企微号解绑后重新绑定会获得新的绑定行 ID。
4. 飞书看板只认 `core.json` 里 `office.employeeRoles` 显式配置的 `boss` 角色，每次请求都复核。旧的 admin、manager、owner 角色不会自动获得看板，撤销配置后旧会话即时失效（403 `MOBILE_BOARD_FORBIDDEN`）。
5. 管理员单号解绑、换绑、最后一个未验证号重选会使原有 PC 凭据版本递增。新审计事件以 `mobileBindingOnly: true` 标记该范围。`accounts.credentialEpoch(id)` 沿用 PC 语义，`accounts.credentialEpoch(id, { mobile: true })` 只计员工级凭据撤销。其他已验证绑定继续使用签发时的原始版本。

## 撤权路径

| 入口或事件 | 手机会话与流 | PC 会话 |
| --- | --- | --- |
| 飞书确认离职，员工级 `revocation.revoke`（包括角色、权限、停用等类型） | 全部撤销 | 沿用员工级凭据清除 |
| `salesRole.remove` 移出销售 | 全部旧票撤销，包括手机看板。当前显式老板可重新登录只读汇总 | 保留其他独立岗位，原销售及老板派生权限失效，看板须重新登录 |
| 普通角色实际变更、首次设团队管理员 | 全部撤销 | 沿用原角色校验；从显式授权角色重设时仍清除 PC 会话 |
| 自助单号解绑、通讯录删除、释放非唯一未验证号、核验降级 | 只撤销对应绑定 | 保留 |
| 管理员解绑或换绑主号、最后一个未验证号重选 | 只撤销释放的绑定，保留其他有效绑定和飞书手机看板 | 依原行为清除该员工 PC 会话 |
| `revokePerson` | 按员工或员工加绑定撤销 | 保留 |
| 手机主动登出、数量上限淘汰 | 只撤销对应 token | 保留 |
| 手机会话到期 | 后续校验返回 401，有截止时间的流到时中断，下一次该员工签发时清理过期会话 | 保留 |
| PC 主动登出、续期、切换销售视图 | 保留 | 只更新对应 PC 会话 |

### 提交后断流

从 `sales-inbox/modules/auth/active-streams.mjs` 导入 `activeStreamsFor(storage)`。同一数据库的服务实例共享进程内注册表。直接用刚通过校验的会话登记，避免在校验和登记之间等待异步工作。

```js
const { person, session, actor } = mobile.verify(token);
const { signal, release } = streams.register({
  personId: person.id, tokenHash: session.tokenHash, bindingId: session.bindingId,
  customerId, expiresAt: session.expiresAt,
});
try {
  await serveStream({ actor, signal });
} finally {
  release();
}
```

`register` 返回 AbortSignal 和幂等的 `release()`。省略 `expiresAt` 时从当前会话读取到期时间。`abort(filter, reason)` 对 `personId, tokenHash, bindingId, customerId` 中给出的字段做交集匹配，拒绝空筛选条件。客户转交可在后续任务中按 `customerId` 登记提交后回调。主动断流限当前进程，多进程间的下一次请求通过 SQLite 实时校验。

`storage.afterCommit(fn)` 接受同步回调。在 `storage.transaction` 内登记的回调按登记顺序于最外层 COMMIT 成功后执行；外层回滚时全部丢弃。嵌套事务共用同一事务，没有独立回滚点。若内层抛错但被外层捕获，最终以外层提交结果为准。事务外登记会立即执行。由外部自行控制 COMMIT 的原始 SQLite 事务通过 `runOn` 接入时，不支持登记此回调。提交后回调抛错时，由可注入的 `log` 记录错误，默认用 `console.error`。其余回调继续执行，事务正常返回原结果。

## 错误契约

签发及校验的业务拒绝抛出 `RequestError`，开发 A 可读取 `status`、`code` 和中文 `message`。

| status | code | 条件 |
| --- | --- | --- |
| 400 | `MOBILE_SESSION_ARGUMENT` | 签发的员工 ID、类型或飞书看板绑定参数不合法 |
| 401 | `MOBILE_SESSION_INVALID` | token 缺失、格式错误、未知、已登出，或记录已被淘汰或清理 |
| 401 | `MOBILE_SESSION_EXPIRED` | 找到会话，但已到期 |
| 403 | `MOBILE_PERSON_INACTIVE` | 员工不存在、非在职或已停用 |
| 403 | `MOBILE_SALES_REVOKED` | 销售插件岗位已失效、已移出销售岗位或销售授权版本改变 |
| 403 | `MOBILE_CREDENTIAL_REVOKED` | 员工级凭据版本改变 |
| 403 | `MOBILE_BINDING_REVOKED` | 绑定缺失、归属或账号不符、解绑或核验状态失效 |
| 403 | `MOBILE_BOARD_FORBIDDEN` | 实时核对未取得销售看板权限 |
| 403 | `MOBILE_ACCESS_REVOKED` | 角色管理或显式员工撤权已撤销会话，或之前取得的 actor 授权已变化 |
