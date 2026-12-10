> **⚠️ 历史归档**：本文档为早期过程稿，部分设计与当前线上已不一致。最新真实状态、已下线功能与有效文档入口请统一以 [CURRENT-STATUS.md](CURRENT-STATUS.md) 为准。

# 登录入口修复与旧登录页清理方案（待审计）

基于 origin/main `ca4c93c`（PR #38 已上线）。目标：员工只用一个入口 `https://office.ipcontenthub.com/office-login`，选岗位 → 飞书扫码 →（销售）绑企微 → 进入对应工作台。删除或下线其余旧登录页面和旧登录接口，旧地址统一跳到新入口，不出现 404 或旧页面。

## 一、线上问题（2026-12-04 13:40 实测）

- 扫码成功，`/office-api/me` 返回 200（李俊恒，roles: sales admin / boss / work-pulse / company），但登录后跳到 `/sales/team`，页面返回 **403 `{"error":"仅可在本机工作台操作"}`**（来自 `sales-inbox/node-http.mjs:41`）。
- 同一会话下：`/` → 200 DeepSeek Harness；`/boss-board` → 200；`/office-admin` → 200；`/work-pulse` → 200 页面但网关对插件返回 503「工作脉搏核心服务尚未配置」；`/hr-archive/` → 403 PLUGIN_DENIED（李俊恒无人事岗位，符合预期）。
- 原因：`sales-inbox/plugins-registry.mjs` 把销售 `entry` 设为 `/sales/team`。这是旧的独立销售页（销售域名 + sales-team-gateway 用），在 office 域名下经网关进入员工 Harness 实例，再由插件代理到核心，被核心的本机限制拒绝。Harness 里销售工作台的正确入口是 `/?sales-entry=workbench`（见 `core/team.mjs` 的 `harnessTeamRedirect`），人事是 `/?panel=hr-workbench`（人事插件 `/hr-workbench` 会 302 到这里）。

## 二、P0 修复：登录后能进入工作台

1. `plugins-registry.mjs`：
   - sales.entry 改为 `/?sales-entry=workbench`；
   - hr.entry 改为 `/?panel=hr-workbench`；
   - boss 保持 `/boss-board`；company 保持 `/office-admin`。
   - work-pulse：核心服务未配置时 `status` 返回 `soon`（或不在岗位列表出现），避免员工选了进不去。
2. 网关 `office-gateway.mjs`：office 域名下 `GET /sales/team`（HTML 请求）统一 302 到 `/?sales-entry=workbench`（保留 `customer`、`quality` 参数，与 `harnessTeamRedirect` 一致），不再进入 Harness 实例或核心。待绑企微时仍按现有逻辑跳 `/office-login?step=wecom`。
3. 大厅 `office-lobby.html` 的 `enter()` 与 `/office-api/login/poll`、`/office-api/enter` 返回的 `next.entry` 一致使用新入口；`next` 参数若是 `/sales/team` 也改写为新入口。
4. 端到端测试：模拟「扫码成功 → poll ok → 浏览器按 entry 导航」，断言销售、人事、老板、公司管理四个岗位最终都是 200 页面，不是 403/404。

## 三、P1 旧登录页面和接口清单（拟删除或改为跳转）

| # | 位置 | 现状 | 拟处理 |
|---|---|---|---|
| 1 | `sales-inbox/sales-team.html` 的 `<template id="sales-login-template">`（HARNESS × 飞书扫码卡片、企微登录、沙箱登录按钮）以及 `sales-inbox/sales-team.js`、`client-src` 里渲染登录屏、调用 `feishu-start` / `feishu-poll` 的逻辑 | 旧销售独立登录页 | 删除登录模板和登录屏逻辑。未登录访问销售页时直接跳 `https://<office>/office-login?next=...`。保留已登录后的工作台渲染。 |
| 2 | 公开接口 `POST /sales/team-api/feishu-start`、`/feishu-poll` | 网关 `FEISHU_AUTH_PATHS`、`sales-team-gateway.mjs` 的 `salesPaths`、`core/team.mjs` 白名单、`sales-accounts.mjs:307` 都还开放 | 从公开路由移除（返回 410 + 「请从公司工作台登录」）。核心内部的飞书登录函数保留，`/office-api/login/*` 继续内部调用。 |
| 3 | 销售域名 `sales.ipcontenthub.com` | Caddy 已把 `/`、`/sales`、`/sales/team` 302 到 office；`sales-team-gateway.mjs:236` 仍有 `/` → `/sales/team` | 网关里改成 302 到 office 登录页；销售域名只保留采集助手、回调、录音上传、WW_verify 等机器接口。 |
| 4 | 人事旧登录：网关 `HR_AUTH`（`/hr-archive/api/workbench/auth/feishu/{login,start,poll,logout,activity}`）经 lobby 实例代理、`hr_feishu_scan` cookie；人事插件 `feishu-login.mjs` 设备码登录、`/auth/feishu/login` 跳转 | PR #38 后已不需要（人事走公司会话） | 删除网关 HR_AUTH 路由与 lobby 实例中转；人事插件删除设备码登录及 `auth/feishu/*` 路由（`logout` 由 `/office-api/logout` 统一处理）。旧地址返回 302 到 `/office-login`。 |
| 5 | 大厅里的 `hrScan` 兼容代码、`next.step='hr-scan'` | 已不会出现 | 删除死代码。 |
| 6 | `office-gateway` 的 lobby 实例（`personId: 'lobby'`，只为人事旧登录启动） | 只服务第 4 项 | 第 4 项删除后移除 lobby 实例相关代码，减少一个常驻 Harness 进程。 |
| 7 | `sales-inbox/setup/employee-harness/bridge.mjs` 白名单里的 `feishu-start` / `feishu-poll` | 员工本机 Harness 方案的遗留 | 审计确认是否还有在用（本机部署、桌面安装包）；不用则一并删除，在用则保留并说明。 |
| 8 | Work Pulse 独立登录 `/work-pulse/auth/start`、`/auth/callback` | 网关已把这些 302 到 office 的 `/work-pulse` | 审计是否仍有独立飞书登录；若有，改为只认公司会话，或在核心服务未配置时整体隐藏。 |
| 9 | 线上配置 `/etc/dsh-sales/core.env` 的 `HR_LOGIN_FEISHU_APP_SECRET`、`HR_WORKBENCH_IDENTITY_MAP`、`HR_CLOUD_USE_HR_LOGIN_APP`；`/var/lib/dsh-sales/hr-data/identities.json` | 旧人事应用凭据和身份映射 | 代码不再读取后，从 core.env 删除这三项（运维步骤，先备份）；`identities.json` 移到 `/backup/manual` 存档，不直接删。**`HR_WORKBENCH_KEY_FILE`/`login.key` 是人事库加密密钥，必须保留。** |
| 10 | 测试 | 有断言旧登录模板/接口的用例 | 改为断言新入口和 410/302 行为。 |

不在本次范围：Harness 自带的管理员初始化/管理接口闸门（`core/harness-admin.mjs`）、采集助手配对与设备接口、飞书/企微回调。

## 四、上线步骤

1. 备份 `workbench.sqlite`、`hr-data/workbench.sqlite3`、`core.env`、`core.json`、`identities.json`。
2. 部署代码，重启 `dsh-sales-core`（网关随之重启）。
3. 删除 core.env 中第 9 项的三个旧变量，再重启一次。
4. 验收：销售、老板、公司管理用李俊恒扫码进入；人事请崔金秀或袁玉娇扫码进入；访问旧地址（`sales.ipcontenthub.com/`、`/sales/team`、`/hr-workbench`、`/hr-archive/api/workbench/auth/feishu/login`）都跳到新入口。

## 五、请审计的问题

1. P0 的根因判断是否正确？`/sales/team` 在 office 域名下为什么没有走到 `harnessTeamRedirect`（是 `sec-fetch-dest` 被网关或插件代理丢了，还是网关现在直接把 `/sales/` 转给核心）？新入口是否在所有路径（直接导航、`location.replace`、`next` 参数、企微绑定后回跳）都正确？
2. 第 1–8 项删除后，是否还有任何调用方会坏：采集助手、员工本机 Harness、Work Pulse、老板看板、飞书机器人卡片里的链接、通知/日报消息里的 `/sales/team?...` 深链接、旧书签？哪些必须改为跳转而不是 410？
3. 人事插件删掉设备码登录后，人事云文档、花名册、EHR 附件等是否还有依赖旧登录应用凭据的代码路径会在启动时报错？
4. lobby 实例移除是否影响其他功能？
5. 有没有遗漏的旧登录入口（例如 Harness 原生登录页、`/office-login` 之外的其它登录页、`boss-board` 独立登录）？
6. 上线步骤、配置删除顺序是否安全，回滚怎么做？
