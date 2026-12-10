> **⚠️ 历史归档**：本文档为早期过程稿，部分设计与当前线上已不一致。最新真实状态、已下线功能与有效文档入口请统一以 [CURRENT-STATUS.md](CURRENT-STATUS.md) 为准。

# 方案 B → 开发 A：接口对齐清单

> B 线本地进度：任务 01–07 已完成（本地分支 `feat/b-*`，最新为 `feat/b-sidebar-coach@1c4caab`，未推送）。所有测试使用的都是模拟的飞书、DeepSeek 和网关，**真实环境尚未联调**。
> 本文只列需要 A 配合或确认的点，每条都给出 B 侧现状和需要 A 做的事。完整契约见同目录：`sales-v2-mobile-auth.md`、`sales-v2-mobile-api.md`、`sales-v2-sidebar-coach.md`、`sales-v2-crmv2-mapping.md`。
> 请对每条回复 ✔（同意）或意见，「最晚」一栏按开工清单的节奏填写。

## 零、先确认：两处与开工清单不一致

| # | 开工清单原约定 | B 实际实现 | 原因 | 需要 A |
|---|---|---|---|---|
| 0.1 | 手机接口路径 `/sales/m/api/*` | **`/sales/m-api/*`**；页面仍是 `/sales/m/*` | 页面和接口分成两个前缀，网关可以按前缀分别处理：页面走静态/HTML，接口透传 Bearer 和 SSE。这样不会把 Bearer 误带到页面请求上 | 确认接受 `/sales/m-api/`。A 自己的 `jssdk-sign`、`evidence` 两个接口建议也挂到这个前缀下（如 `/sales/m-api/wecom/jssdk-sign`），统一网关规则 |
| 0.2 | 手机会话复用 `sales_session_index` | 会话仍存在 `sales-accounts` 文档里（`$.mobileSessions`），但另建了 **`mobile_session_index`** 表 | PC 索引按 `$.sessions` 建触发器，两类会话混在一起会互相淘汰。离职、移出销售、解绑这三条撤权路径都已接入，行为与原约定一致 | 知悉即可。A 如有直接读 `sales_session_index` 的代码，不会看到手机会话 |

## 一、企微 OAuth 回调（A 负责，B 已提供签发函数）

A 的企微网页授权回调核验完企业和成员身份后，从工作台实例取两个**同步**函数：

```js
core.mobileLogin.issueExchangeCode({ personId, sessionKind: 'sales_wecom', bindingId?, corpId?, userId?, next }) // → code
core.mobileLogin.issueBindTicket({ corpId, userId, next })                                                     // → ticket
import { mobileExchangeLocation } from 'sales-inbox/modules/auth/one-time.mjs';
```

| 情形 | A 调用 | A 的响应 |
|---|---|---|
| 成员已有属于该员工的 `active + verified` 绑定 | `issueExchangeCode(...)`。可传绑定行 `bindingId`，也可传完整的 `corpId + userId`；同时传时必须指向同一行 | `303` 到 `mobileExchangeLocation(next, code)`，带 `Cache-Control: no-store` |
| 企微身份已核实，但还没绑定员工 | `issueBindTicket({ corpId, userId, next })`；格式错误抛 400 `BIND_IDENTITY_INVALID` | `303` 到 `/sales/m/bind-feishu?ticket=<URL 编码>` |

- `code` 和 `ticket` 有效期 60 秒，一次性，存在 SQLite 表 `mobile_one_time`，重启不丢。
- `next` 只允许 `/sales/m/` 开头的站内路径，其他一律回落到 `/sales/m/`，由函数内部处理，A 不用再校验。
- 前端拿到 `code` 后调 `POST /sales/m-api/auth/exchange`，换得 `dsh_m_` 开头的 token（12 小时）。这一步由 B 的前端完成。

**需要 A 确认**：回调路径、员工 `personId` 的查法（按 `corpId + userId` 查 `employee_wecom_accounts`），以及身份被拒时页面怎么提示。

## 二、销售网关 `sales-team-gateway.mjs`（A 负责，必须改）

我按当前代码核对过，下面几处如果不改，手机端会直接不可用：

| # | 现状（行号为当前 main 附近） | 需要的改动 |
|---|---|---|
| 2.1 | `salesPaths` 是精确匹配（约 241 行），手机路由都没登记，会返回 404 | 增加前缀规则：`/sales/m/*`（GET 页面和静态资源）、`/sales/m-api/*`（接口，方法见下表） |
| 2.2 | 只有 `collector-device` 会转发 `authorization`（约 261 行） | `/sales/m-api/*` 原样转发 `Authorization: Bearer dsh_m_<43 位>`（`Bearer` 大小写不限），和设备令牌的规则分开 |
| 2.3 | Cookie 只放行 `sales_workbench` / `sales_feishu_flow` | 飞书手机流程增加 `sales_mobile_feishu_flow`（`Path=/sales/m-api/auth/feishu`），仅转发到这条路径 |
| 2.4 | POST 默认请求体上限 10000 字节 | 按路由设上限（core 侧也有同样的限制，超限返回 413）：`customers/*` 16 KiB；`handoffs` 32 KiB；`moments/draft` 16 KiB；`sidebar/coach` 64 KiB；`auth/*` 用默认值即可。没有 Content-Length 时要累计实际字节 |
| 2.5 | 响应一律 `await result.arrayBuffer()` 后整体返回（约 327 行） | `text/event-stream` 必须立即发头、逐块透传；关闭缓冲和压缩（Caddy `encode` 排除 `text/event-stream`）；保留 `: heartbeat` 注释行和空行 |
| 2.6 | 上游请求只用 `AbortSignal.timeout(90000)` | 客户端断开时取消上游请求（把 `req` 的 close 合进 signal）；时限要覆盖 coach 的 60 秒预算，空闲超时要长于 15 秒心跳；**不要自动重放 POST** |
| 2.7 | POST 校验 `Origin` 与站点一致 | 保留。需要确认企微内置浏览器和聊天工具栏里发出的 POST 都带同源 Origin；如果不带，需要商量放宽规则 |
| 2.8 | — | 飞书手机登录的 `start` 和 `callback` 必须落到**同一个 core 实例**（流程状态存在进程内存里），并保留公开请求的协议和主机 |

手机接口一览（全部只接受 `Authorization: Bearer`，返回 `Cache-Control: no-store`）：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/sales/m-api/auth/exchange` | 交换码换 token（无需 Bearer） |
| POST | `/sales/m-api/auth/logout` | 登出 |
| GET | `/sales/m-api/auth/feishu/start?purpose=boss\|bind` | 飞书授权发起（无需 Bearer） |
| GET | `/sales/m-api/auth/feishu/callback` | 飞书回调（无需 Bearer） |
| GET | `/sales/m-api/customers`、`/customers/by-external`、`/customers/:id` | 客户列表、按企微外部联系人查、详情 |
| POST | `/sales/m-api/customers/:id/crm`、`/customers/:id/crm/suggestion` | 改状态、处理 AI 建议 |
| GET / POST | `/sales/m-api/customers/:id/handoffs` | 成交交接草稿 |
| POST | `/sales/m-api/moments/draft` | 朋友圈文案草稿 |
| POST | `/sales/m-api/sidebar/coach` | 侧边栏 AI 军师（SSE） |

> 本地 harness 代理 `plugin-proxy.mjs` 已按上述规则处理（Bearer 校验、取消信号）。A 改网关时可以参照。

## 三、A 需要注入的两个回调（B 已预留，默认值安全）

在创建 core 时通过 `config` 传入：

| 配置项 | 签名 | 返回 | 当前默认 |
|---|---|---|---|
| `config.confirmedBatch` | `({ personId, bindingId, customerId, batchId })`，可同步也可返回 Promise | 已确认且可用时返回 `{ text: string }`，否则返回 `null` | 默认读取工作台证据库。批次不可用时 coach 返回 409 `BATCH_NOT_CONFIRMED`，此时不扣 AI 名额 |
| `config.checkPromises` | `(promises: string[], { customerId, customerVersion, ownerId, corpId, actorId })`，可异步 | `[{ index, rule, level }]`：`index` 从 0 开始，`rule`、`level` 为字符串 | 返回 `[]`，即交接草稿不标红线 |

**需要 A 确认**：截图批次的确认流程归谁、`batchId` 的格式，以及红线规则来源和 `level` 的取值（建议 `block / warn`）。

## 四、飞书配置与白名单（A / 飞书管理员）

- 在现有 `feishuOAuth` 配置中新增 `mobileRedirect`，例如 `https://<销售域名>/sales/m-api/auth/feishu/callback`。必须是 HTTPS，不带查询串和片段。
- 把这个地址登记进飞书公司应用的重定向白名单（开工清单第一节第 2 条）。
- App ID、Secret、`tenantKey` 沿用现有网页登录配置，不需要新应用。

## 五、仍由 A 提供、B 前端要用的接口（开工清单第二节第 1 条）

| 接口 | B 的用处 | 状态 |
|---|---|---|
| `jssdk-sign`（双 ticket，按 corpId 缓存） | 侧边栏取当前外部联系人 `externalId`，再调 `customers/by-external` 和 `sidebar/coach` | 待 A，路径按 0.1 确认 |
| `customers/:id/evidence`（含来源覆盖状态） | 客户详情的证据页；B 目前只返回 `evidenceCoverage: chat / none` | 待 A，路径按 0.1 确认 |

## 六、契约文件与分支

- 本线新增的路径和错误码都已写在上面三份文档里，写入 `modules/shared/contracts.mjs` 之前需要两人确认（开工清单第二节第 9 条）。错误码清单可以直接从文档的错误码表复制。
- 集成分支 `refactor/sales-v2` 远端还没有。B 的 7 条本地分支已合成单条 `feat/b-sales-v2`（见 8.2），A 拉出集成分支后，B 用这一条提一个 PR。
- B 动过的 `core/` 文件（相对 main）：`index.mjs`（挂载手机路由和 AI 配额）、`routes.mjs`（登记路由）、`revocation.mjs`（撤权时一并撤手机会话）、`feishu-oauth.mjs`（抽出公共函数，PC 行为不变）、`analysis.mjs`（写入 AI 待确认建议）。另外 `collector-routes.mjs` 的两个采集修复提交（88c0cd9、c96472b）早于 B 线，已经在 `origin/main` 上，B 线的起点就是 `origin/main@88c0cd9`，不算 B 的改动。如果 A 同期也在改这几个文件，合并时请留意冲突。网关文件 `sales-team-gateway.mjs` B 没有动。

## 七、已知边界（供 A 评估部署）

- 撤权、登出、客户转交时，只有**同一进程**里正在输出的 SSE 会立刻中断；多实例部署时，其他实例要等下一次请求复核时才拦截。
- 飞书手机登录的流程状态存在进程内存里，每个实例最多 64 个，5 分钟过期，重启后需要重新发起。
- 手机端 AI 默认关闭（`mobileAi.enabled=false`，每人每天 30 次），等业务确认数据外发后再打开。

## 八、第二轮补充（回复 A 的追问）

### 8.1 契约文档

随本文一起发送，都在 `docs/` 目录下：`sales-v2-mobile-auth.md`、`sales-v2-mobile-api.md`、`sales-v2-sidebar-coach.md`、`sales-v2-crmv2-mapping.md`。错误码表在前三份文档各自的「错误码」一节，crmV2 字段和命令校验在 mapping 文档的第六、八、九节。

### 8.2 代码分支

7 条本地分支本来就是依次叠加的，已合成单条分支 **`feat/b-sales-v2`**（等于原 `feat/b-sidebar-coach` 加上本文档），起点是 `origin/main@88c0cd9`，共 10 个 B 线提交，再加本文档 1 个提交，没有合并提交。A 可以直接用 `git diff origin/main...feat/b-sales-v2 -- sales-inbox/core/index.mjs sales-inbox/core/routes.mjs sales-inbox/plugin-proxy.mjs` 看冲突面。推送状态以 B 另行通知为准。

### 8.3 crmV2 写入入口（没有 `applyCustomerCrmCommand`，对应的是下面这个）

代码里不存在名为 `applyCustomerCrmCommand` 的函数。状态写入的统一命令是：

```js
import { createCrmCommand, CrmCommandError } from './sales-inbox/modules/crm-v2/command.mjs';

const crm = createCrmCommand({ storage, deals, now });   // storage 为工作台存储实例

crm.apply({ id, expectedVersion, actor: { id, name }, authorize, patch });
// → { id, version, crmV2 }
// patch 只允许 stage / terminalReason / wakeAt / nextFollowAt / nextStep / sabcGrade / gradeReason / tags / dealId

crm.resolveSuggestion({ id, expectedVersion, actor, authorize, decision: 'accept' | 'dismiss', signature, wakeAt?, dealId? });
```

- `expectedVersion` 必填，版本不符时存储层抛 `WorkbenchStorageError(409)`。业务拒绝抛 `CrmCommandError`，带 `status` 和 `code`：`DEAL_REQUIRED`、`CONTACT_RESTRICTED`、`CRM_NOT_MIGRATED`、`NO_SUGGESTION`、`SUGGESTION_CHANGED`。
- `authorize(lead)` 可选，在写事务内调用，抛错即整笔回滚。
- 改成 `won` 必须带已登记的 `dealId`；改成 `lost` 必须带结束原因；已结案客户不能排计划。

**M1 进客消费者回写主库时，建议不要调用这个命令。** 这个命令用于人的状态决定（带 actor 和版本）。消费者回写的是事实，按下面的方式写，就能保护「已成交 / 人工终态」：

1. 通过 `storage.updateCustomer(id, mutate)` 或 `storage.insertCustomer(body)` 写入。所有写入都会经过 crmV2 写入钩子，由钩子根据旧字段的变化同步 crmV2。
2. `mutate` **不要改 `crmV2`**。旧入口按写前快照推导变化。CRM 命令通过存储写入选项声明已完成同步。
3. **不要改 `queueOverride`、`stage`、`nextAt`、`nextStep`、`grade`**。特别是把 `queueOverride` 从 `closed` 改成其他值，钩子会把已成交或已结束的客户**重开**（这是旧 PC「恢复跟进」的语义）。
4. 只写事实字段（企微资料、消息、来源等）时，钩子会保证：
   - 客户删好友不会关闭已成交客户；
   - 旧 PC 的「结束」不会覆盖已有终态；
   - 成交只认成交记录（`applyDealState`）。
5. 新客在迁移 `crm-v2-v1` 完成后插入，钩子会自动初始化 crmV2。
6. AI 推断出的结案或成交，只能生成 `aiPendingSuggestion`，由销售在手机端确认，不能直接写终态（与开工清单第二节第 3 条一致）。

如果 M1 确实需要由系统改状态，请先说明场景，再商量用什么 actor（命令要求 `actor.id`，并且会写进审计）。

### 8.4 手机端 Vite 前端（`/sales/m/*`）

**还没开始做。已改为不用 Vite，分工、技术方案和合并计划见 `sales-v2-frontend-split.md`，下表作废。**

| 项 | 方案（待定稿） |
|---|---|
| 源码 | `mobile-client/src/`（新目录，Vite + 原生 JS，不引入框架） |
| 产物目录 | 提交进仓库的 `mobile-client/dist/`。参照 boss-board（`client-src/` 构建为已提交的 `client.js`）：部署时不跑 npm，只核对产物 |
| 入口 | `GET /sales/m/*` 一律返回 `index.html`（前端路由），`Cache-Control: no-store` |
| 静态资源 | `/sales/m/assets/<带哈希的文件名>`，`Cache-Control: public, max-age=31536000, immutable` |
| 预检 | 新增 `scripts/build-mobile-client.mjs --check`，接入 `deploy/linux/preflight.sh`，产物与源码不一致时失败 |
| 网关 | 第二节 2.1 中的 `/sales/m/*` 只放行 GET/HEAD，不转发 Bearer |

目录名和路径确定后，会同步更新本节。

### 8.5 PC 老板看板与红线处置页面

**都还没做，在排期中。** 任务 01–07 没有改过 `boss-board/client-src/sales-view.js`。红线处置页面目前也没有 UI：后端只预留了交接草稿里的 `redlineHits`（依赖 A 注入的 `checkPromises`）。这两项排在手机端前端之后，开工前会把排期和接口单独发给 A。

### 8.6 配置默认值（待 B 方负责人拍板，结论另行通知）

| 项 | B 当前实现 | 总纲 | 说明 |
|---|---|---|---|
| 手机 token 有效期 | 12 小时（`ttlMs = 43200000`，可配置） | 7 天 | 改动只涉及一个默认值，不影响契约 |
| 手机 AI 每人每天上限 | 30 次，默认关闭（`mobileAi.dailyLimit`） | 50 次 | 朋友圈文案和 AI 军师共用同一个计数 |

### 8.7 飞书白名单

请飞书管理员按第四节，在飞书后台把 `https://<销售域名>/sales/m-api/auth/feishu/callback` 加进公司应用的重定向白名单。

## 合流定稿

任务 08、09 落定以下接口，以本节及《手机端客户与草稿接口》的当前契约为准。

- 网关、Harness 代理和手机认证统一使用 `MOBILE_BEARER_PATTERN`。方案名大小写均可，空格恰好一个，`dsh_m_` 必须小写，后接 43 个 base64url 字符。
- 企微 start/callback 双向透传 `sales_mobile_wecom_flow`，Cookie Path 为 `/sales/m-api/auth/wecom`。飞书流程只透传自己的流程 Cookie 和既有公共白名单。企微网页授权与 JS-SDK 签名优先使用成对配置的 `wecom.sidebarAgentId / sidebarAgentSecret`，未配齐时使用 `login.agentId / agentSecret`。
- 截图上传有独立 multipart 规格，整包 30 MiB、单张 10 MiB、最多 9 张。确认接口使用 16 KiB JSON。公开地址、租户、企业与绑定均由服务端确定。已登记的具体接口优先于手机前缀兜底。
- 核心对超限统一返回 413 `BODY_TOO_LARGE`。网关在读取 Content-Length 或流式累计字节时直接拒绝超大截图，两处分支目前返回 413 和 `error`，缺少 `code`。公网客户端需按 HTTP 状态处理，网关错误体待 A 对齐。
- 工作台主库提供同一原生 SQLite 连接。证据分页、上传和确认、红线列表和处置共五个 HTTP 接口已接入。截图上传受 `mobileAi.enabled` 控制，默认使用工作台的 DeepSeek 密钥和当前模型。可用 `screenshotVlm.model` 单独指定模型，或配齐 `apiBaseUrl / apiKey / model` 切换整个接口。两种通道共用沙箱、全局额度和熔断，截图频控由截图服务负责，不扣员工的手机 AI 每日次数。原图按期从数据目录的 `sales-screenshots` 清理。DeepSeek 看图的请求格式待真实联调确认。
- 默认 `confirmedBatch` 从本租户、客户卡企微主体下的已确认批次读取文本；显式注入仍优先。交接承诺默认扫描红线。新提交的截图消息提交后按 A 的规则扫描我方发言。红线审核复用 `quality:review` 与团队范围，销售企微会话和老板飞书会话都须经过同一权限校验。
- 手机成交一次登记后自动更新 crmV2 为 won。老板销售看板可直接复用 B 的飞书会话。其余接口输入、响应及错误码见 `sales-v2-mobile-api.md` 和 `sales-v2-mobile-auth.md`。

### PR #43 审查修复

| 编号 | 联调口径 |
|---|---|
| P0-1 | 普通客户读写及 coach 核对工作台租户、员工租户和客户显式租户。越界返回 404 `CUSTOMER_NOT_FOUND`，列表在计数和分页前过滤。 |
| P0-2 | `sales_wecom` 的发码、签发、换码、续验和飞书绑定均使用当前销售插件岗位。岗位失效返回 403 `MOBILE_SALES_REVOKED`，飞书回调展示 403 错误页。 |
| P0-3 | 自动提交和人工确认的回执均保存上传员工及绑定行。默认 coach 读取在同一快照校验租户、企微主体、客户、员工、绑定行和未撤回批次。自定义 `confirmedBatch` 应接收会话提供的 `bindingId`，执行相同校验。缺回执或缺身份的旧批次返回 `null`。 |
| P0-4 | Node HTTP 入口和 Harness 代理使用响应生命周期判断断连。正常 POST 可读完 JSON 或 SSE 的 `done`，中途断开会取消上游请求。 |
| P0-5 | CRM 命令注入 `deals`。手动设为 won 和采纳成交建议均在客户写事务内通过 `deals.get(dealId)` 核对本客户的 confirmed 成交。 |
| 核心 P1 | `storeLead` 和旧 PC 写入按写前快照同步。命令写入选项 `crmV2Written` 仅在该次写入生效。 |
| F1 | 飞书 start/callback 经 Harness 转发后沿用公开 HTTPS origin；独立服务按受信公开来源核对。 |
| F5 同名 | 同租户同企微企业的另一张正式客户卡有相同姓名或备注时，截图转人工确认，原因 `ambiguous_name`。 |
| F5 沙箱 | 允许外部读取时放行企微公司 JS ticket 和 `type=agent_config` 的应用 ticket GET。 |
| F5 模型 | 全量覆盖需要 HTTPS 地址、密钥和模型名。单配模型名沿用 DeepSeek，其余不完整覆盖返回 503 `VLM_CONFIG_INVALID`。 |
| 迁移 | CLI 试运行以只读连接生成报告。正式迁移先生成 `<db>.bak-<时间戳>`，再初始化核心。已登记且未指定 `--force` 时直接返回。 |

#### 第二轮收尾

| 项 | 处理结果与联调口径 |
|---|---|
| 1. 租户边界 | 客户、成交、交接和军师核对工作台与销售会话租户，越界返回 404 `CUSTOMER_NOT_FOUND`。朋友圈草稿及企微签名的租户不符返回 403 `MOBILE_SCOPE_FORBIDDEN`。历史无租户卡通过当前负责人目录验证归属，无法验证时在列表分组和分页前剔除。 |
| 2. 企微转交 | 保留负责人变更与交接事件。旧写入同步后的停联客户、已赢单及已输单客户均保持 `nextFollowAt: null` 和 `nextStep: ""`，转交生成的问候计划不会重新排入当天跟进。 |
| 3. 迁移报告 | 只读预览按客户和租户读取既有电话转写，缺录音表按空记录处理。报告路径预检后独占新建。若提交后报告写入失败，CLI 以非零状态退出，stderr 说明“数据库迁移已提交”并给出本次备份路径。 |
| 4. 企微签名与授权 | 沙箱禁读返回 409 `SANDBOX_BLOCKED`。OAuth 流程绑定发起时的应用 ID，领取流程和签票前复核，变更返回 403 `WECOM_AGENT_CHANGED`。签名读 JSON 错误码，授权回调读 HTML 错误页并重新发起授权。 |
| 5. 截图确认 | B 向 `screenshots.upload` 提供可选的同步回调 `reviewCustomer()`，返回 `{name, remark, titlesChanged, ambiguousName}`。A 的服务在批次写事务内调用。规范化后的姓名、企微名或备注有变化、识别标题不符或同租户同企业重名时，返回 HTTP 200 和 `pending_confirmation`。由销售通过既有确认接口提交批次。事务内同名复核改为在 SQL 中按企微企业过滤，只取判定所需字段，以缩短写锁持有时间，接口契约不变。 |
