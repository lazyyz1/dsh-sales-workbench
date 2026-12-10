> **⚠️ 历史归档**：本文档为早期过程稿，部分设计与当前线上已不一致。最新真实状态、已下线功能与有效文档入口请统一以 [CURRENT-STATUS.md](CURRENT-STATUS.md) 为准。

# 销售插件重构（方案 B）开工确认清单

基于终版规格书（Codex 审计修订版）与 `main@9234b74` 代码核对。此前已发的 6 条问题一并汇总在第二节。**请在 Day 1 契约会上逐条给出结论（同意默认建议直接打 ✔），全部有结论后 B 线开工。**

## 一、需要他人配合的事项（请指定负责人和完成时间）

| # | 事项 | 需要谁 | 最晚 |
|---|---|---|---|
| 1 | **企微测试环境**：测试自建应用、可信域名（销售域名根目录放 `WW_verify_*.txt`，Caddy 已支持）、网页授权和 JS-SDK、「客户联系」权限、配置到「聊天工具栏」（外部单聊）、可见范围加入 A、B | 企微管理员 | Day 1 结束 |
| 2 | **飞书**：公司应用回调地址白名单加入手机端地址；知识库空间把应用加为只读成员 | 飞书管理员 | Day 1 结束 |
| 3 | **Staging**：`sales-dev` 子域名、Caddy 站点、独立 systemd 单元和数据目录，测试飞书表和测试群 | A / 运维 | Day 1 结束 |
| 4 | **试点范围告知业务**：本期员工绑定、手机端、侧边栏只在现有企微主体可用（规格书 P0-4），其他主体的销售暂不可用 | 方案负责人 → 业务 | 开工前 |
| 5 | **AI 数据外发知情**：侧边栏会把客户聊天片段发给 DeepSeek；确认可以，并约定每人每天调用上限 | 业务 / 老板 | Day 3 前 |
| 6 | **桌面采集停用时机**（见第二节第 4 条） | 业务 / 老板 | 开工前 |

## 二、开工前必须锁定的点（附默认建议）

1. **接口清单和负责人**：新版规格书删去了旧版的接口契约，需要补回来。建议：
   | 接口 | 负责 | 需要时间 |
   |---|---|---|
   | `GET /sales/m/api/wecom/jssdk-sign?url=`（双 ticket，按 corpId 缓存 7200s，提前 300s 刷新） | A | Day 3 结束（B 的 Day 4 侧边栏要用） |
   | 企微和飞书 OAuth 一次性交换码 → 短会话 token | A（网关） + B（签发与校验） | Day 2 |
   | `GET /sales/m/api/customers/:id/evidence`（含来源覆盖状态） | A | Day 3 |
   | 老板手机端汇总：复用同一销售 provider，不另开口径 | B | Day 3 |
   其余接口按「谁的模块谁提供」，契约写进 `modules/shared/contracts.mjs`。

2. **移动端路径和网关**：定为 `/sales/m/*`。Caddy 的 `/sales/*` 已放行，但销售网关 `salesPaths` 是精确匹配（`sales-team-gateway.mjs:241`），需要加 `/sales/m/` 前缀规则，并且：
   - 透传手机 Bearer token，和设备令牌分开；
   - SSE 直接流式转发，不走 `arrayBuffer()` 缓冲；
   - Caddy 的 `encode` 不压缩 `text/event-stream`；
   - 截图上传单独开一条路由，请求体上限 10MB（`/sales/*` 现在是 1MB）。

   负责：A（Day 2）。

3. **旧代码的写入路径**：双向兼容只覆盖了新命令。以下三处会绕过新命令，直接改旧字段：
   - `core/leads.mjs:169`：自动结果覆盖 `queueStatus`；
   - chat-grading 的 `applyChatGrade`：覆盖评级；
   - AI 推断 `outcome=closed`：自动结案。

   **建议**：这三处都改为走同一个业务命令；AI 推断只生成「待确认」，不再直接结案。负责：B（Day 1–2）。

4. **桌面采集停用时机**：会话存档放到二期后，关掉采集，日报、评级和 P0「等我回」就没有聊天数据了。**建议**：二期新证据来源上线前**不关**采集，只按开关预留。

5. **手机会话与撤权**：**建议**不新建独立的 `mobile_sessions` 表，复用现有 `sales-accounts` 会话存储（新增 `method: 'wecom-mobile' | 'feishu-mobile'`，走 `sales_session_index`）。这样离职、移出销售、解绑时 `core/revocation.mjs` 的 `sessions.delete(person.id)` 会自动清掉手机会话。请求时另外复核：
   - 人员 `active`；
   - `sales_removed=0`；
   - `sales_epoch`、`credentialEpoch`；
   - 绑定行 `status='active' AND binding_status='verified'`。

   正在输出的 SSE 每段输出前复核一次，失败就中断。token 有效期 12 小时。负责：B。

6. **文档基准**：以 01 规格书为准，03 侧边栏文档仅作参考（其中的 FTS5 检索和会话存档路径本期不做）。旧版 01 第六节（环境隔离、分支规范、灰度回滚）**建议继续沿用**，请确认。

7. **Vite 应用的构建和部署**：现有部署只检查已提交的构建产物（`deploy/linux/preflight.sh`），没有 npm 构建步骤。**建议**：手机端的构建产物 `dist` 提交进仓库，新增 `scripts/build-mobile-client.mjs --check` 并接入 preflight，和 boss-board 的做法一致。

8. **企微定时提醒**：旧版 B 的 Day 2 有「每天 9:30 / 16:00 提醒待办」，新版没写，也没列进二期。**建议**：B 的 Day 5 有余力就补（复用 `wecom-notify.mjs` 的应用消息），否则明确放进二期。

9. **分支**：A 从 `main` 拉 `refactor/sales-v2`（远端还没有），B 在 `feat/b-*` 上开发，每天 17:00 合并。各文件归属：
   - `sales-team-gateway.mjs` 归 A；
   - B 的路由写在新文件里，`core/index.mjs` 只加一行挂载；
   - `contracts.mjs` 的改动需要两人确认。

## 三、B 线自己的实现约定（供知悉，不需要拍板）

- 「今日到期」和「已逾期」统一用 `business-clock.mjs`（Asia/Shanghai）计算，不用服务器本地日期。
- 侧边栏做成单页、不切路由。JS-SDK 签名在 iOS 上用进入页面时的地址，Android 用当前地址，失败时两种地址各试一次。
- 乐观锁冲突时，手机端提示「客户已被更新，已刷新」，不静默覆盖。
- AI 流式输出前先读完数据，不在数据库事务里等模型返回。
- 跑 `crmV2` 迁移前先备份 SQLite。只要旧字段一直同步写，就能回滚到旧版本。手机入口带开关，出问题能马上关掉。
- 本地和 Staging 不使用生产数据。

## 四、开工判定

第二节 1、2、3、5 有结论，第一节 1–3 有负责人和时间，B 即开工 Day 1：先做权限矩阵和手机会话，再做 `crmV2` 迁移和兼容写入命令，最后搭 Vite 骨架。
