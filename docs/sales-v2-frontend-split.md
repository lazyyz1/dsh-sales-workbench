> **⚠️ 历史归档**：本文档为早期过程稿，部分设计与当前线上已不一致。最新真实状态、已下线功能与有效文档入口请统一以 [CURRENT-STATUS.md](CURRENT-STATUS.md) 为准。

# 方案 B 前端分工与合并计划（交接给开发 A）

> 前提：B 线后端（任务 01–07）已完成，在本地分支 `feat/b-sales-v2`；契约见 `sales-v2-mobile-auth.md`、`sales-v2-mobile-api.md`、`sales-v2-sidebar-coach.md`、`sales-v2-crmv2-mapping.md`，对齐清单见 `sales-v2-dev-a-alignment.md`。
> 前端全部未开始。本文给出分工、相互依赖和合并方式，请 A 对每条回复 ✔ 或意见。

## 一、分工总表

| # | 模块 | 负责 | 估算 | 依赖 |
|---|---|---|---|---|
| F0 | 手机前端底座：构建脚本与预检、页面路由、接口请求与错误码提示、token 保存与过期重登、手机样式 | **B** | 1–1.5 天 | 无 |
| F1 | 登录：交换码登录、飞书绑定页、登出 | **B** | 0.5 天 | A 的企微 OAuth 回调（对齐清单第一节）用于真机联调 |
| F2 | 客户列表：五个待办分组与计数、筛选、翻页 | **B** | 1 天 | 无 |
| F3 | 客户详情与改状态：状态卡、时间线、改阶段 / 计划 / 标签 / 评级、版本冲突刷新、AI 建议采纳或忽略 | **B** | 2 天 | 后端缺口 G1（成交登记） |
| F4 | 成交交接草稿、朋友圈文案 | **B** | 1 天 | 无；红线标注依赖 A 的 `checkPromises` |
| F5 | 企微侧边栏：识别当前客户、客户卡摘要、粘贴文本与选截图、AI 军师流式输出、草稿复制 / 发送 | **B** | 2 天 | A 的 `jssdk-sign`、截图上传与 `confirmedBatch`、网关 SSE 改造 |
| F6 | 侧边栏真机联调（企微测试企业） | **A + B** | 1–2 天 | 企微测试环境、可信域名、聊天工具栏配置 |
| F7 | 老板手机端汇总（`boss_feishu` 会话可看的页面，含后端） | **B** | 1.5 天 | 后端缺口 G2 |
| F8 | PC 老板看板 `boss-board/client-src/sales-view.js` 改为读 crmV2 | **B** | 1 天 | 业务确认旧 PC 显示变化 |
| F9 | 红线处置页面 | **A** | 1–1.5 天 | 后端缺口 G3，由 A 定规则与流程 |

合计约 11–14 人日（含 B 侧补后端约 1.5 天）。B 侧编码由 Codex 执行、B 审计，联调和验收不压缩。

**分工理由：** 手机工作台和侧边栏直接消费 B 定的契约（会话过期、版本冲突、AI 建议签名、SSE 中途断开），由 B 写可以省掉一轮解释和返工；A 已有的网关、企微签名、截图、红线规则都是 A 的模块，A 负责这几项和红线页面，两边几乎不改同一批文件。

## 二、A 需要提供的接口（按需要时间排序）

| 接口 | 用于 | 需要时间 |
|---|---|---|
| 网关放行 `/sales/m/*`（GET/HEAD 页面与静态资源）和 `/sales/m-api/*`（详见对齐清单第二节） | F0 起所有页面的真机访问 | F1 开工时 |
| 企微 OAuth 回调调用 `issueExchangeCode / issueBindTicket` | F1 真机登录 | F1 联调前 |
| `jssdk-sign`（建议路径 `/sales/m-api/wecom/jssdk-sign?url=`，返回企业与应用两套签名） | F5 识别当前外部联系人 | F5 开工时 |
| 截图上传路由（10MB）+ `config.confirmedBatch` | F5 选截图 | F5 开工时 |
| `config.checkPromises` 与红线规则 | F4 标注、F9 | F4 前给出规则格式即可 |
| `customers/:id/evidence` | F3 证据页（没有时 F3 先只显示 `evidenceCoverage`） | 不阻塞 |

## 三、B 侧要先补的后端缺口

| # | 缺口 | 处理 |
|---|---|---|
| G1 | 手机端标「已成交」必须带已登记的 `dealId`，但没有手机端成交登记接口 | B 新增 `POST /sales/m-api/customers/:id/deals`，复用现有成交登记 |
| G2 | `boss_feishu` 会话目前没有可用的接口 | B 新增老板汇总接口，复用 PC 老板看板同一口径（开工清单第二节第 1 条） |
| G3 | 红线只保存命中结果 `redlineHits`，没有处置状态 | **A** 定处置流程和状态后，A 或 B 补接口（A 定稿后再分） |

新增接口路径与错误码进 `contracts.mjs` 前会先发给 A 确认。

## 四、前端技术方案（不用 Vite）

仓库没有 npm 依赖。手机端照 boss-board 的做法：原生 JS + ES 模块源码，零依赖的拼接构建脚本，构建产物提交进仓库，部署只做核对。这样不需要联网安装依赖，也不改部署流程。

| 项 | 方案 |
|---|---|
| 源码 | `mobile-client/src/` |
| 产物 | `mobile-client/dist/`（提交进仓库） |
| 构建与预检 | `scripts/build-mobile-client.mjs`，`--check` 接入 `deploy/linux/preflight.sh` |
| 页面入口 | `GET /sales/m/*` 返回同一个 `index.html`，`Cache-Control: no-store` |
| 静态资源 | `/sales/m/assets/<带哈希文件名>`，长缓存 |
| 侧边栏 | 同一套代码，入口 `/sales/m/sidebar`，在企微聊天工具栏中打开 |

> 这一节取代对齐清单 8.4 中的 Vite 方案。

## 五、设计稿

手机端已按 Harness 原生风格统一。客户列表和详情对照 `docs/design/screenshots/Main.png`、`Detail.png` 和同名 `.dc.html`，窄屏返回入口对照 `Mobile.png`。F9 红线页与 F5 侧边栏共用下列样式。

### Harness 风格规范（手机端）

令牌定义在 `mobile-client/src/app.css` 的 `:root`，取值与 PC 的 `sales-inbox/client-src/styles.js` 对齐。组件使用语义令牌，由宿主别名和 `color-scheme: light dark` 决定明暗。独立打开时，暗色底和文字回退到系统颜色。正文使用系统字体，14px / 1.5，页面标题 18–20px、区块标题 16px，字重均为 500。

| 令牌 | 用途 |
|---|---|
| `--ink`、`--muted`、`--subtle` | 正文、12–13px 次要文字、禁用文字 |
| `--paper`、`--soft`、`--hover` | 页面和输入框、浅底卡片、行悬停 |
| `--line`、`--line-strong` | 行分隔线、控件及头像边框 |
| `--accent`、`--accent-soft` | 输入焦点、AI 标签文字和浅底 |
| `--primary-bg`、`--primary-ink` | 主按钮与选中胶囊的底色和文字 |
| `--green`、`--orange`、`--red` 及各自的 `-soft` | 成功、提醒、阻断及其浅底 |
| `--c-s`、`--c-a`、`--c-b`、`--c-c` 及各自的 `-soft`、`-line` | S/A/B/C 标签文字、底色和描边 |
| `--surface`、`--secondary`、`--accent-deep`、`--accent-ink` | 旧页面别名，分别指向 `--paper`、`--muted`、`--ink`、`--primary-ink` |
| `--page-back-gap` | 标题上方返回入口的间距，默认 4px |

| 组件 | 类名和用法 |
|---|---|
| 按钮与导航 | `.action` 普通按钮，`.action.primary` 主按钮。按钮最小视觉高度 32px，上下预留触控空间，总点击高度至少 40px。底部轻导航用 `.action.nav-link`。返回按钮用 `pageBack(label, back)` 放在标题上方，生成 `.action.page-back`。 |
| 筛选胶囊 | `.bucket-tabs` 可横向滚动，内部用 `button.action.filter-pill` 包含名称和数量 `span`，`aria-pressed="true"` 表示选中。 |
| 客户行 | `a.customer-card` 包含 `.customer-avatar`、`.customer-summary` 和 `.customer-aside`。等我回加 `.awaiting-reply`。评级用 `gradeBadge(grade)`，状态用 `statusBadge(bucket)`，均来自 `customer-presentation.js`。 |
| 详情行 | 在 `dl` 内调用 `detailRow(label, value, action?)`（`ui.js`）。生成的 `.detail-row` 左侧是 `dt`，右侧 `dd` 放值和可选按钮。可编辑行给「改」设置具体的无障碍名称，沿用同一编辑器及禁用条件。 |
| 卡片与红线 | `.detail-card` 提供区块间距，叠加 `.soft-card` 得到浅底、16px 圆角卡。AI 用 `.suggestion-card`、`.ai-label`，证据放 `blockquote`。F9 在承诺行使用 `.hit-block` 或 `.hit-warn`，逐条规则用 `.rule-block` 或 `.rule-warn` 并写明「阻断」或「提醒」。 |
| 对话框与表单 | 原生 `dialog.customer-editor` 使用 16px 圆角、20px 内边距，标题用 `h2`。操作放 `.editor-actions`，先取消、后主按钮。页内表单用 `.draft-form`，单行输入及选择框高 36px，多行输入随内容换行。 |

## 六、顺序

1. **第一批（立即）**：G1、F0–F4。不依赖 A，可以先在本地跑通。
2. **第二批（A 的网关、签名、截图就绪后）**：F5，然后 F6 真机联调。
3. **第三批**：G2 + F7、F8；A 并行 G3 + F9。

## 七、合并计划

**后端现在就合进集成分支，前端按批次再提 PR；合进 `main` 和上线等联调通过后再统一安排。**

现在合并后端，对线上没有影响，原因如下：

- 新接口全在 `/sales/m-api/*`。现网网关的路径是精确匹配，没有放行这些路径，外部请求不到。
- crmV2 的同步钩子、AI 待确认建议、成交同步都以客户卡上已有 `crmV2` 为前提。迁移脚本 `scripts/migrate-crm-v2.mjs` 需要手动执行，不执行就不生效。旧 PC 的显示和行为保持不变。
- 启动时自动执行的数据库迁移只新增表和索引：手机会话索引、一次性凭据、交接草稿、跟进日索引。
- 手机端 AI 默认关闭。
- 改到旧代码的地方只有撤权链路（多撤一次手机会话）和 PC 会话写入改为合并写入，都已有测试覆盖。

早合的好处：

- A 改网关、写 `contracts.mjs` 时能直接对着真实代码；
- 冲突面现在最小（`core/index.mjs`、`core/routes.mjs`、`plugin-proxy.mjs`），拖得越久越大；
- 前端只新增目录，后面每批都是小 PR，审起来快。

需要 A 配合：

1. 从 `main` 拉出 `refactor/sales-v2`。
2. B 用单分支 `feat/b-sales-v2` 提一个 PR 合进去。B 负责解决冲突。
3. 生产环境执行迁移脚本的时间，等前端和联调通过后，由双方一起定。

## F0/F1 实现说明

### 目录与核对

- `mobile-client/src/main.js` 装配路由、会话、API 请求与页面。`router.js` 管理 History API 和 OAuth 跳转，`session.js` 处理会话与换码，`api.js` 和 `errors.js` 处理请求与业务错误，`ui.js` 提供通用组件。`app.css` 沿用 PC 配色，`index.html` 是页面模板。
- 构建从 `main.js` 递归读取同目录命名导入。每条导入在文件开头单独占一行，例如 `import { createApi } from './api.js';`。模块顶层声明使用不同的名称，以便按依赖顺序拼成一个 IIFE。
- 在仓库根目录执行 `node scripts/build-mobile-client.mjs`，生成 LF 换行的 `mobile-client/dist/index.html` 和 `dist/assets/app-<hash>.js|css`。JS 和 CSS 各取自身 SHA-256 的前八位。产物随源码入库，`node scripts/build-mobile-client.mjs --check` 按字节核对，不一致退出 1。Linux preflight 执行同一核对。专项测试命令为 `node --test tests/mobile-client.test.mjs`。
- `sales-inbox/modules/mobile-web/spa-handler.mjs` 在 core 装配时读取一次产物；注入的 `config.mobileSpaHandler` 优先。更新产物后重启 core。缺少产物时入口返回 503。

### 页面与登录

| 页面 | 行为 |
|---|---|
| `/sales/m`、`/sales/m/` | 已登录时显示姓名和登出按钮；老板会话显示汇总占位（F1 阶段，F7 起为销售汇总）。未登录时把原路径、查询串、片段放入登录页的 `next`。 |
| `/sales/m/login?next=…` | 企微浏览器自动进入企微 OAuth；其他浏览器显示企微和老板飞书两个入口。`next` 限于站内手机路径，默认回首页。 |
| `/sales/m/bind-feishu?ticket=…` | 引导员工用飞书确认身份，将 ticket 原值作为单个参数交给飞书绑定入口。缺票时提示重新从企微进入。 |
| 其他手机路径 | 显示“页面不存在”和回首页按钮。 |

任一落地页带 `code` 时优先 POST JSON 到 `/sales/m-api/auth/exchange`。成功后存会话，使用 `history.replaceState` 移除一次性码，保留其他查询参数和片段。失败时显示原因及重新登录按钮。站内页面链接和浏览器后退都由 History API 处理。

### 会话与错误

- 同一 origin 的 `localStorage['dsh-sales-m:session']` 保存一条 JSON 记录，包含 `token, expiresAt, sessionKind, person: { id, name }`。时间单位为 Unix 毫秒，到达截止时间或记录损坏就清除。已打开的首页也在到期时返回登录页。API 通过 Authorization Bearer 传 token。主动登出调用 `POST /sales/m-api/auth/logout`，清除本机会话；服务端登出未确认时给出提示。
- 401 的 `MOBILE_SESSION_*` 和 403 的员工、凭据、绑定、岗位、看板撤权会清会话并回到登录页，`next` 保留原页面。功能或数据范围受限（如 `MOBILE_SCOPE_FORBIDDEN`、`FORBIDDEN_SCOPE`）保留会话。
- 换码失败留在错误页，由用户重新发起授权。交换码在请求前就从地址栏去掉，刷新不会重复提交；失败时不动已保存的会话（可能是另一个标签页用同一链接刚登录的）。换码期间忽略其他标签页的 `storage` 事件，避免中途取消已被服务端消费的换码。
- 退出登录以 JSON 空体 `POST /auth/logout`（网关只接受 JSON 的 POST），并绑定本页所属会话的令牌：另一页已换成别的账号时只重绘，不撤销对方的令牌。
- 浏览器禁用或收回本地存储时显示「无法保存登录状态」，不白屏；页面里的退出、问军师等动作遇到存储失效也换成这一页。
- API 优先按 `code` 显示中文提示，无已知业务码时使用服务端 `error`。网络故障、默认 20 秒的请求超时和离开页面的取消分别处理。页面切换中止旧请求，避免旧响应覆盖当前页面。

### 与网关对齐

页面 GET/HEAD 返回 HTML、`Cache-Control: no-store` 和 `Referrer-Policy: no-referrer`。哈希资源的 200/304 都带 `Cache-Control: public, max-age=31536000, immutable`、弱 ETag 和 `Vary: Accept-Encoding`；压缩与未压缩表示共用该弱 ETag。网关与代理需转发 `If-None-Match`，保留状态码和这些响应头。上线前从公开入口复核 gzip、HEAD、304 与首页刷新。

本地 HTTP 入口在构造 Fetch Request 前检查手机路径。公网网关独立解析原始地址，需由 A 在 URL 归一化前拒绝含 `..`、反斜杠或编码分隔符的手机路径，否则 core 只能看到折叠后的地址。OAuth 还依赖同一公开主机的流程 Cookie、Set-Cookie 和 302/303 Location 透传，飞书 start 与 callback 需落在同一 core 实例。

## F2/F3 实现说明

### 页面与列表恢复

| 页面 | 销售企微会话 |
|---|---|
| `/sales/m/`（兼容 `/sales/m`） | 客户列表。按等我回、已逾期、今天跟进、等客户、已结案展示五组及各组计数，支持搜索、阶段和评级筛选。 |
| `/sales/m/c/:id` | 客户状态、最近 20 条动态、AI 建议及底部客户操作。客户不存在或不可见时提供回列表按钮。 |

两个页面都沿用 F1 的登录入口。`boss_feishu` 显示老板汇总占位（F2/F3 阶段，F7 起为销售汇总），直接打开客户详情也不会发起客户请求。

- `bucket, stage, grade, q` 写入列表 URL。首次进入和更换筛选条件时，按服务端 `counts` 选择第一组非零待办，全零时选等我回。直接打开带分组的 URL 时保留该选择，包括数量为零的分组。
- 首页请求省略 `asOf` 和 `cursor`。翻页使用相同筛选条件和服务端返回的 `asOf, nextCursor`。滚到底部或点“加载更多”均可翻页。下拉、点“刷新”及收到 `CURSOR_INVALID` 都从第一页重新读取。
- 浏览器历史记录保存已读页数与滚动位置。刷新或从详情返回时重新按权限拉取所需页，随后恢复位置。客户卡片和时间线只保存在当前页面内存。
- 源码位于 `mobile-client/src/pages/customers.js`、`customer.js`、`customer-forms.js` 和 `mobile-client/src/customer-logic.js`。构建支持页面子目录中的相对导入，并允许复用 `sales-inbox/business-clock.mjs`。日期和“今天”均按上海业务日计算，休眠的最早唤醒日为上海明天。

### 写入与冲突

- 所有 POST 使用详情或最近成功回执的整数 `version`。保存期间禁用提交。成功后立即合并回执的 `customer`、更新版本，再 GET 详情补齐时间线。跟进计划在终态或限制联系时禁用，已有计划可在允许编辑时清空。
- 409 `VERSION_CONFLICT` 只重新 GET 详情，成功后提示“客户已被更新，已刷新”。`NO_SUGGESTION`、`SUGGESTION_CHANGED` 同样重新读取详情并显示相应提示。三种情况都不自动重放写入。其他业务拒绝使用服务端业务码对应的中文提示，404 显示“客户不存在或无权查看”。
- 选择已成交打开登记表单。每次开表时生成一个 `requestId`，同一表单遇到超时或网络故障时沿用原编号重试。采纳成交建议先登记，再用回执的 `deal.id`、新版本和原建议签名提交采纳。成交登记可能已经清掉建议；页面保留已成功登记的结果，并提示建议处理状态。后续建议请求失败不会重放成交登记。
- 可新增的标签 kind 暂定为 `need`（需求）、`budget`（预算）、`decision`（决策人）、`other`（其他），集中在 `customer-logic.js` 的 `tagKinds`。编辑时保留用户未移除的历史标签，包括已有渠道和产品标签。

仍使用 `node scripts/build-mobile-client.mjs` 构建、`node scripts/build-mobile-client.mjs --check` 核对；专项测试为 `node --test tests/mobile-client.test.mjs`。

## F4 实现说明

| 页面 | 入口与用途 |
|---|---|
| `/sales/m/c/:id/handoff` | 客户详情仅在 `terminalType === 'won'` 时显示“成交交接”。页面同时读取客户详情和交接历史。客户后续离开成交阶段，仍有读权限的销售可通过原地址查阅历史。 |
| `/sales/m/moments` | 销售首页的“朋友圈文案”入口（F4 阶段在底栏，现已移到列表工具行，见「功能入口」）。打开页面只显示表单，点击生成才发请求。 |

两个页面沿用销售企微会话。老板飞书会话直接打开上述地址时回到老板首页。

### 成交交接

- 历史列表按草稿版本倒序展示。展开可查保存当时的客户版本、负责人、标签、评级、成交记录、承诺、备注和时间线。每条红线的 `index` 对应快照承诺数组的零基下标，同一条承诺可命中多项规则。`block` 和 `warn` 分别标注阻断和提醒，同时命中时优先显示阻断色。
- 新建表单使用详情返回的 `version` 作为 `customerVersion`。承诺最多 20 条，每条非空且最多 200 个 Unicode 码点，可移除所有行提交空数组。备注最多 2000 个码点。
- 每次打开新表单生成一个 `idempotencyKey`。超时或网络故障导致保存结果不确定时，保留原键和内容供手动重试。成功后先展开回执中的版本，再重新 GET 历史列表。有阻断命中时弹窗逐条列出承诺和规则。列表刷新失败只重试读取。
- 409 `NOT_WON` 提示“仅已成交客户可生成交接”并回详情。409 `VERSION_CONFLICT` 单独 GET 客户详情，保留表单并提示“客户已更新，请确认后再提交”。只有用户再次提交才发第二次 POST；详情刷新失败时先提供读操作重试。

### 朋友圈草稿

- 场景采用接口定义的五项。风格是可选字符串，没有固定枚举；页面提供文档示例“自然”“简洁”，支持自定义，合计最多 3 种、每种最多 40 个码点。产品编号最多 128 个码点，补充说明最多 500 个码点。
- 服务端生成时限为 30 秒，此请求客户端超时设为 35 秒，为错误回执留出时间。生成期间禁用表单，离页中止客户端请求。取得名额后服务端已计次，重试由用户发起。
- 结果按文案分卡，每张卡只关联自身 `refs` 引用的知识条目，并显示编号和标题。有效 HTTP(S) 地址可打开；无匹配、未配置和读取失败都显示通用版本提示。复制只取正文，剪贴板不可用或拒绝写入时选中原文，供用户手动复制。
- `AI_DISABLED` 禁用当前页生成按钮；`AI_QUOTA_EXCEEDED` 提示上海业务日次日再试。`MODEL_LIMIT` 提示全局额度耗尽，`MODEL_PAUSED` 提示模型服务暂停。`AI_TIMEOUT` 和 HTTP 502 错误保留原因并提供手动重试。文案仅保存在当前页面，不触发朋友圈发表。

### 走查修复

- 客户详情用中文展示来源，`wecom` 显示“企业微信”，未收录的来源保留原值，空来源显示“未记录”。
- 列表在姓名下展示分组原因和已有的下一步，右侧有日期才显示“下次 M/D”。详情保留下一步和下次跟进日，空时显示“未安排”。其余普通空值显示“—”。
- 交接和朋友圈页的顶部返回按钮共用新增类 `.page-back`。在已有 `.action` 按钮上加此类即可获得与客户详情相同的标题间距，由 `--page-back-gap` 控制。
- 交接版本显示 `createdByName`。缺少姓名时，比对 `createdBy` 与当前会话的 `person.id`，本人显示“我”，其他人显示“同事”。
- 承诺旁的红线标注和阻断弹窗共用规则中文名，遇到新规则时原样展示代码。

## F5 实现说明（企微侧边栏）

**入口与识别**
- 页面 `/sales/m/sidebar`，与手机工作台同一份产物；登录沿用企微 OAuth，`next` 回到侧边栏。
- 企微内（UA 含 `wxwork`）加载官方 JS-SDK `wecom-jssdk-2.4.0.js`（`wwcdn.weixin.qq.com`，网关 CSP 已放行），用 `GET /wecom/jssdk-sign` 的结果调用 `ww.register`，同时提供企业签名和应用签名（`getConfigSignature` / `getAgentConfigSignature`，同一地址只签一次）。
- `ww.getContext` 的入口须为 `single_chat_tools`、`contact_profile` 或 `single_kf_tools`；群聊工具栏提示「请在单聊里打开」。随后 `ww.getCurExternalContact` 取 `userId`，再 `GET /customers/by-external?corpId&externalId` 取客户详情。
- 浏览器里调试可带 `?corpId=&externalId=`，此时没有「发到聊天」按钮。服务端照常按会话核对主体和读权限。

**页面结构**（参照 PC 回复面板 `WorkspaceReply.png`）
- 顶部复用客户列表的客户行（`customerCard`，已导出），点击进入客户详情；无聊天证据时提示粘贴或选截图。
- 「问 AI 军师」卡片：粘贴聊天（≤6000 字）、选截图（≤9 张、单张 10 MB、合计 30 MB，JPG / PNG / WebP）、问题（≤300 字），字数按码点计数。
- 截图上传 `POST /customers/:id/screenshots`（multipart）；返回 `pending_confirmation` 时弹窗显示截图对象与当前客户，确认后调 `/screenshots/confirm`。已确认的批次以胶囊列出，可移除，提交时作为 `batchIds`。
- 回答区：「诊断」「跟进做法」流式追加，正在输出的段落带光标；草稿卡片带参考资料胶囊、「发到聊天」（`ww.sendChatMessage` 文本消息，进入输入框后由销售确认发送）和「复制」。

**流式与错误**
- `api.js` 新增 `createEventStream`：POST + Bearer 读取 SSE，40 秒内无任何数据（含 15 秒心跳）视为断流；离开页面或点「停止」会取消上游。`request` 新增可选 `body`（FormData），不设置 content-type。
- `coach-logic.js`：SSE 逐块解析（块边界、跨块 CRLF、注释、多行 data）、事件归并、收尾判定（没有 `done` / `error` 即「回答中断」）。
- 前置拒绝：`AI_DISABLED / SANDBOX_BLOCKED` 锁住按钮；`BATCH_NOT_CONFIRMED` 清空已选截图；其余显示中文原因，可重新生成。流内 `error` 事件同样显示在回答区。

**企微后台需要的配置（F6 真机联调时由 A 确认）**
- 自建应用开通客户联系权限，可见范围包含销售。
- 可信域名为工作台公开域名；聊天工具栏（单聊）配置页面 `https://<公开域名>/sales/m/sidebar`。
- 工作台能取到公开地址（团队网关的 origin，或 `publicOrigin` 配置），否则签名接口返回 503 `WECOM_UNCONFIGURED`。

**新增样式类**：`.sidebar-page / .sidebar-customer / .sidebar-ask / .field-count / .screenshot-row / .screenshot-batches / .chip-remove / .sidebar-answer / .coach-section / .typing / .draft-card / .pre-line / .coverage.danger / .sr-only`，全局补了 `[hidden] { display: none !important; }`。

## F7 实现说明（老板手机端汇总）

- **入口**：老板用飞书登录手机端（`boss_feishu` 会话）后，首页 `/sales/m/` 就是销售汇总；其他手机端路由一律回到首页。时间范围写在地址栏 `?range=week|month`，不带为今天。
- **飞书内自动登录**：飞书或 Lark 内置浏览器（UA 带 `Lark/版本` 或 `Feishu/版本`）打开登录页时，直接跳到 `auth/feishu/start?purpose=boss`，不需要手点按钮。主动退出后不再自动跳转，改为显示「重新用飞书登录」。后端用 `core.json` 的 `mobileFeishu.redirect` 单独配置手机回调，PC 继续扫码。
- **接口**：沿用 G2，`GET /api/boss-board/v1/departments/sales?range=today|week|month`，带手机端 `Authorization: Bearer dsh_m_…`，与 PC 老板看板同一口径（`boss:board` + `sales:board:read`，`personIds` 与团队范围取交集，红线条数另需 `quality:review`）。范围只接受 `today|week|month`，与 `sales-inbox/platform/boss-board.mjs` 一致，**不是** `7d/30d`（A 已确认 `7d/30d` 是笔误，两边都按 `today|week|month`）。
- **v2 指标的数据来源**：已接通。`refactor/sales-v2`（a81abac）的 `core/index.mjs` 用 `collectSalesBoardV2Signals`（`sales-inbox/platform/boss-board-v2-signals.mjs`）采集 `v2Signals` 并传入 `salesBoardProjection`，接口返回 8 项 `v2_*` 指标和 `v2Summary`。本分支已合入，`tests/mobile-boss.test.mjs` 用真实投影核对映射。
- **请求层**：`createApi({ base: '/api/boss-board/v1', revokeOn401: true })`。
  - 这个接口的 401（`UNAUTHORIZED` / `INVALID_BEARER`）一律清会话并回登录页。
  - 403 分两种：`MOBILE_BOARD_FORBIDDEN`（看板撤权）与其他手机端撤权码一样清会话回登录页；`FORBIDDEN_SCOPE` 等范围受限保留会话，显示「没有销售看板权限」。
- **显示**：
  - 指标卡优先显示 crmV2 指标，顺序为：需要立即联系、逾期跟进、待处置红线、风险企微账号、新增客户、客户单删数、客户单删率、跟进中 S/A。其中前四项与单删数大于 0 时标成提醒色，单删率按百分比显示。
  - 接口没有 `v2_*` 指标时（未配置 crmV2 的环境），退回旧看板的新增线索、成交、付款、平均回复、S/A 重点。
  - 提醒列表未处理在前，按紧急、关注、提示排序；PC 上已标记处理的显示「已处理」并置灰。
  - 团队列表显示出勤、设备离线、新客、跟进、电话、日报状态。
  - `status: delayed` 且有 `watermark` 时顶部提示同步人数。
  - **没有 `watermark`**：若成员、提醒都为空且指标全是 0 或空（投影读取失败的空快照），不显示数字，显示「销售数据暂不可用」、时间范围和重试；若有真实 CRM 指标、提醒或成员（只是人员采集还没有水位），照常显示并提示「人员数据还没开始同步」。
  - `unconfigured` / `forbidden` 显示阻断说明和重试。
  - 「更新时间」只取 `watermark`（不用请求时刻 `asOf`），按北京时间显示，手机在其他时区也一致。
- **只读**：手机端不提供标记处理或下钻，页尾提示到电脑端处理。
- **纯逻辑与测试**：`mobile-client/src/boss-logic.js`，`tests/mobile-boss.test.mjs`。

## 客户详情：聊天记录（证据列表）

- **位置**：客户详情页「最近动态」下方的「聊天记录」，默认收起，展开时才请求，避免每次进详情都多一次查询。
- **接口**：`GET /sales/m-api/customers/:id/evidence?limit=30&cursor=`。
  - 接口按时间倒序返回，页面按时间正序显示：客户在左，销售在右，方向未知的居中。
  - 「更早的记录」按 `nextCursor` 往前补，并保持当前阅读位置；同一条消息只显示一次，`nextCursor` 为 null 后不再显示按钮。
- **显示**：
  - 每条消息下方标时间和来源（会话存档、截图识别、电话转写）。没有文字的图片、语音等显示类型占位。
  - 覆盖状态取第一页：`covered` 已接入会话存档；`partial` 用橙色提示「只有截图或电话转写，记录可能不完整」；`none` 提示上传的截图识别后会出现在这里，粘贴的聊天只用于当次提问、不会保存。
- **状态保持**：编辑客户后详情重绘时，已加载的记录和展开状态保留，不重新拉取；加载中途重绘，结果画进新面板（共用同一次请求）。读取失败时显示原因和「重试」，已加载的记录不受影响。
- **客户不可见**：读取返回 `CUSTOMER_NOT_FOUND` / `CUSTOMER_ACCESS_REVOKED` 时整页换成「客户不存在或无权查看」。这是本页的终止状态：打开的编辑框关闭，在途读取和保存取消，迟到的回调不再重绘旧资料。
- **只对企微客户显示**：客户 ID 不是 `WECOM-` + 24 位十六进制（与后端 `isWeComCustomerId` 一致）时，不显示聊天记录。「问 AI 军师」仍显示，但军师页不出现选截图，只能粘贴聊天提问（截图和证据只挂企微客户，军师接口接受普通客户 ID）。
- **纯逻辑与测试**：`mobile-client/src/evidence-logic.js`，`tests/mobile-evidence.test.mjs`。

## 功能入口（手机端）

对照需求走查后补了两个入口，后端接口不变。

| 功能 | 入口 |
|---|---|
| 客户列表、筛选、分组 | 手机端首页 `/sales/m/` |
| 客户详情、改状态、AI 建议、登记成交、聊天记录 | 列表点客户；底部「客户操作」；页底「聊天记录」 |
| 成交交接草稿 | 已成交客户详情底部「成交交接」 |
| **朋友圈文案** | **客户列表工具行「朋友圈文案」**（原先只在底栏放了一个灰色文字链接，容易漏看） |
| **AI 军师：粘贴聊天、上传截图分析、回复草稿** | ① 企微单聊工具栏「销售工作台」→ `/sales/m/sidebar`（自动识别当前客户，草稿可「发到聊天」）<br>② **客户详情底部「问 AI 军师」** → `/sales/m/c/:id/coach`（新增，按客户 ID 定位，不依赖企微工具栏，草稿用「复制」） |
| 老板手机端汇总 | 老板飞书登录后的首页 |

- 两种入口是同一个页面组件 `sidebarPage`：传 `customerId` 和 `back` 时走客户 ID，读 `GET /customers/:id`，页面顶部显示「回客户详情」。
- 调用的接口与侧边栏相同（`/customers/:id/screenshots`、`/screenshots/confirm`、`/sidebar/coach`），权限同样要求 `sales_wecom` 会话。
- 从详情进入时，路由记录 `fromCustomerDetail`，返回用 `history.back()`；点击时把详情的滚动位置记在历史记录里，返回后回到原处。
- 军师流里的 `error` 事件也可能是撤权（HTTP 已是 200）：收到即停止读流，不等服务端关流。会话级撤权码清会话回登录页（发流和比对用同一个令牌，只在它仍是当前会话时）；`CUSTOMER_ACCESS_REVOKED` / `CUSTOMER_NOT_FOUND` 终止本页（关闭复核框、停止上传和生成），只留说明。
- 截图识别期间「问军师」不可点；截图对象不一致的确认框挂在 `body` 上，离开页面时一并关闭。
- 军师流首字节前最多等 75 秒（服务端要先读客户、检索知识库），之后 40 秒没有任何数据（含心跳）判为断流。
- 截图 MIME 为空时放行，由服务端按文件头识别；整包按「文件 + 每张 1 KB 分隔开销」计算，与服务端 30 MB 请求上限一致。
- PC 销售插件（`sales-inbox/client.js`）不在方案 B 范围内，没有截图上传和朋友圈文案。
