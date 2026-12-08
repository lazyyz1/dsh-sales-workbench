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

`docs/design` 里没有新版手机端和侧边栏的设计稿（只有旧版聊天页截图和 Harness 侧栏）。B 先按接口做一版简洁的线框交互，由方案负责人认可后再细化样式。A 做红线页面时可以沿用 F0 的样式。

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
| `/sales/m`、`/sales/m/` | 已登录时显示姓名和登出按钮；老板会话显示汇总占位。未登录时把原路径、查询串、片段放入登录页的 `next`。 |
| `/sales/m/login?next=…` | 企微浏览器自动进入企微 OAuth；其他浏览器显示企微和老板飞书两个入口。`next` 限于站内手机路径，默认回首页。 |
| `/sales/m/bind-feishu?ticket=…` | 引导员工用飞书确认身份，将 ticket 原值作为单个参数交给飞书绑定入口。缺票时提示重新从企微进入。 |
| 其他手机路径 | 显示“页面不存在”和回首页按钮。 |

任一落地页带 `code` 时优先 POST JSON 到 `/sales/m-api/auth/exchange`。成功后存会话，使用 `history.replaceState` 移除一次性码，保留其他查询参数和片段。失败时显示原因及重新登录按钮。站内页面链接和浏览器后退都由 History API 处理。

### 会话与错误

- 同一 origin 的 `localStorage['dsh-sales-m:session']` 保存一条 JSON 记录，包含 `token, expiresAt, sessionKind, person: { id, name }`。时间单位为 Unix 毫秒，到达截止时间或记录损坏就清除。已打开的首页也在到期时返回登录页。API 通过 Authorization Bearer 传 token。主动登出调用 `POST /sales/m-api/auth/logout`，清除本机会话；服务端登出未确认时给出提示。
- 401 的 `MOBILE_SESSION_*` 和 403 的员工、凭据、绑定、岗位、看板撤权会清会话并回到登录页，`next` 保留原页面。功能或数据范围受限（如 `MOBILE_SCOPE_FORBIDDEN`、`FORBIDDEN_SCOPE`）保留会话。换码失败留在错误页，由用户重新发起授权。
- API 优先按 `code` 显示中文提示，无已知业务码时使用服务端 `error`。网络故障、默认 20 秒的请求超时和离开页面的取消分别处理。页面切换中止旧请求，避免旧响应覆盖当前页面。

### 与网关对齐

页面 GET/HEAD 返回 HTML、`Cache-Control: no-store` 和 `Referrer-Policy: no-referrer`。哈希资源的 200/304 都带 `Cache-Control: public, max-age=31536000, immutable`、弱 ETag 和 `Vary: Accept-Encoding`；压缩与未压缩表示共用该弱 ETag。网关与代理需转发 `If-None-Match`，保留状态码和这些响应头。上线前从公开入口复核 gzip、HEAD、304 与首页刷新。

本地 HTTP 入口在构造 Fetch Request 前检查手机路径。公网网关独立解析原始地址，需由 A 在 URL 归一化前拒绝含 `..`、反斜杠或编码分隔符的手机路径，否则 core 只能看到折叠后的地址。OAuth 还依赖同一公开主机的流程 Cookie、Set-Cookie 和 302/303 Location 透传，飞书 start 与 callback 需落在同一 core 实例。
