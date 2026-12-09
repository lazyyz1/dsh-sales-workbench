# 销售工作台第 1 批 P0 后端交付报告

分支 `integration/sales-rebuild`，起点 `5331b61`，Node `v24.20.0`，Windows。报告放在仓库现有的 `docs/long-task/` 目录，任务消息中的 `-o` 未附路径。源码与测试保留为工作区改动。全量测试包括同时在该工作区开发的前端代码。

## 验证结果

| 运行环境与版本 | tests | pass | fail | skipped | cancelled |
|---|---:|---:|---:|---:|---:|
| 用户清单 `6622e4f`，按其文件所列 | 1294 | 1260 | 32 | 未列出 | 未列出 |
| 同一沙箱，原始 `5331b61` 源码快照 | 1298 | 1227 | 67 | 4 | 0 |
| 同一沙箱，本次最终工作区 | 1306 | 1245 | 58 | 3 | 0 |
| 六项改动的定向回归 | 17 | 17 | 0 | 0 | 0 |

**按用例名比对**，工作区失败中有 24 个命中用户列出的 32 个，34 个在清单外。相对同沙箱原始 `5331b61`，新增失败 0 个。清单外失败全部在未改动代码上复现。严格按桌面清单验收，当前沙箱仍有清单外失败。

默认隔离模式启动测试进程时返回 `spawn EPERM`。对照与最终全量均使用 `NODE_OPTIONS=--test-isolation=none`，执行 `node --test tests/*.test.mjs`，另加 TAP 输出参数保存证据。该选项允许测试文件在主进程运行，部分测试自身调用 PowerShell、Git、采集器、解码器或其他子进程时仍受限制。另有非隔离模式下的路径错误，例如人事工具测试将通配符传给 `createRequire`。对照从 Git 导出到临时目录，缺少未跟踪的本地运行时依赖，另跳过一项个人 profile 测试。未进行真实平台 OAuth 或生产部署。

**已知清单中未在本次失败列表出现的 8 项**

- `chat and settings can wait for the same identified device receipt`
- `collector requests turn an empty endpoint error into readable feedback`
- `conversation tabs expose review to supervisors and link only attributable portrait evidence`
- `onboarding and the customer banner queue the selected retry without blocking entry`
- `sales settings group connections and notifications under company, team accounts under team and personal accounts under mine`
- `team issues cover permission, late first response, claims, stale collection and missing report with working destinations`
- `temporary sales view scopes an admin session to their own customers and preserves the admin account`
- `the sandbox banner only appears on a sandbox instance`

工作区中并行修改的前端测试已移除 `the sandbox banner only appears on a sandbox instance`，该项没有运行，不能计为修复。其余上列项目的同名用例通过。

**相对同沙箱原始 HEAD 已不再失败的 9 项**

- `the sandbox banner only appears on a sandbox instance`
- `conversation tabs expose review to supervisors and link only attributable portrait evidence`
- `team issues cover permission, late first response, claims, stale collection and missing report with working destinations`
- `sales settings group connections and notifications under company, team accounts under team and personal accounts under mine`
- `onboarding and the customer banner queue the selected retry without blocking entry`
- `collector requests turn an empty endpoint error into readable feedback`
- `chat and settings can wait for the same identified device receipt`
- `company signup, business gate, QR validation, pending merge, collision, administration and disabled sessions`
- `temporary sales view scopes an admin session to their own customers and preserves the admin account`

**桌面清单外本次仍失败的 34 项**

- `early archive exit retries only once and reports the final exit code and only three event names`
- `the retry can recover when its own process becomes healthy`
- `a live archive that misses the readiness deadline reports a timeout without relaunching`
- `a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed`
- `Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI`
- `Windows verifies and expands the next release without selecting it before the startup check`
- `H11: standalone TCP route separates the bridge credential from the web proxy`
- `F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness`
- `PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere`
- `人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除`
- `DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures`
- `HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation`
- `collector independently verifies signed releases and rejects stale or tampered update metadata`
- `Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone`
- `Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback`
- `Windows startup retries collector crashes with increasing backoff and honors exit`
- `Windows uninstaller exits its own installation tree and removes only its recorded shortcuts`
- `scheduler holds its writer lease across separate processes and waits for in-flight work`
- `WAL backup restores encrypted config with exported key, re-seal and environment recovery`
- `--check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令`
- `verified binding uses the migrated alias when the historical record had no WeCom userid`
- `profile preparation is asynchronous and its stamp skips only a current, valid profile`
- `persisted master key encrypts configuration and can be reopened under the service account`
- `start-sandbox copies source including nested and hidden files without modifying originals`
- `validates audio magic, decodes supported formats and bounds chunked uploads before publication`
- `in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer`
- `expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry`
- `versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call`
- `scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated`
- `加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版`
- `Windows deployment scripts parse and accept their parameters with WhatIf`
- `the daemon reuses its PID, restarts once and stops its owned worker`
- `dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency`
- `a failed rename restores every original byte and a killed migration can safely resume from its journal`

TAP 原始输出在本机临时目录。分别见 [最终全量](<C:/Users/19075/AppData/Local/Temp/sales-p0-acceptance.tap>)、[原始 HEAD 对照](<C:/Users/19075/AppData/Local/Temp/sales-p0-base5331.tap>)、[定向回归](<C:/Users/19075/AppData/Local/Temp/sales-p0-target-verified.tap>)。

## 逐项交付

### ① 按岗位进入工作台

销售岗位卡、办公登录回执和 `/office-api/me` 已取消企微必经步骤。网关按岗位放行销售首页、旧入口、iframe 和 WebSocket。即便上游仍报告旧的 `pendingSteps: ['wecom']`，也能进入。`?bind=1` 继续主动打开绑定页，大厅同时提供“绑定企微”和“进入销售工作台”。

桌面客户入口、个人或团队数据范围、质检入口和入职引导改按真实权限判断。离职、`sales_removed`、`salesEpoch` 和租户检查继续生效。JS-SDK、按外部联系人定位及显式扫码确认在缺少企微身份时返回模块级错误。已授权的质检主管即使没有销售看板权限，也可以用 PC 会话按其团队范围处理红线。普通销售仍须具备 `quality:review` 才能处置红线。

- 实现文件为 `deploy/linux/office-gateway.mjs`、`deploy/linux/office-lobby.html`、`sales-inbox/plugins-registry.mjs`、`sales-inbox/core/office-api.mjs`、`sales-inbox/core/r4-routes.mjs`、`sales-inbox/sales-accounts.mjs`、`sales-inbox/sales-wecom-login.mjs`，以及 `sales-inbox/modules/` 下的 `auth/mobile-auth-routes.mjs`、`auth/mobile-sessions.mjs`、`merge/wecom-routes.mjs`、`mobile-api/customers-routes.mjs`、`shared/contracts.mjs`。
- 新增用例 `未绑企微的质检主管可进入红线，企微身份仅在对应模块提示绑定`。更新岗位用例为 `未绑定员工按岗位进入工作台，销售保留个人范围`，并保留未绑定管理员实际处置红线的既有用例。
- 联动更新 `tests/` 下的 `boss-onboarding-and-radar.test.mjs`、`f1-onboarding.test.mjs`、`office-api.test.mjs`、`office-gateway.test.mjs`、`office-lobby.test.mjs`、`pc-mobile-session.test.mjs`、`people-identity.test.mjs`、`r4-setup.test.mjs`、`sales-v2-contracts.test.mjs`、`standalone-workbench.test.mjs`。

### ② PC 标签页共用凭证

每次兑换先在同一 SQLite 写事务中复核父登录、人员、岗位和绑定，再按父会话、视角、会话类型、绑定身份、`salesEpoch`、`credentialEpoch` 查找未过期授权。命中时返回同一个 token 和原 `expiresAt`，不会续长寿命。每人每小时 30 次的计数也保存在同一事务中，只在新签时增加。不同父登录仍独立签发，PC 最多保留两张，手机最多八张。

PC token 用 HMAC-SHA-256 派生。HMAC 密钥取自请求中已经验证的随机 HttpOnly 父会话 Cookie，消息包含固定用途前缀和新授权的 256 位随机 nonce。数据库保存父 Cookie 的哈希、nonce 和子 token 的哈希。读取数据库无法据此重建两种明文凭证。新进程可用同一父 Cookie 恢复相同子票。升级前的 PC 授权没有 nonce，仍按原规则续验，首次兑换新版凭证时会新签。

- 实现文件为 `sales-inbox/sales-accounts.mjs`、`sales-inbox/modules/auth/mobile-auth-routes.mjs`、`sales-inbox/modules/auth/mobile-sessions.mjs`。
- `tests/pc-mobile-session.test.mjs` 新增 `同一电脑会话并发及多标签复用凭证，过期后才重新签发`，覆盖并发、35 次复用、重新创建服务、过期换签及流状态。原有淘汰和限流测试改用不同父会话产生真正的新票。

### ③ 切视角即时撤销

生产入口启用管理员视角切换。实际切换时，在写入视角的同一事务里移除该父会话全部 PC 授权。提交后按被删凭证的哈希中断在途流，原 Bearer 再访问返回 401。回滚时原票和流继续有效。重复选择当前视角会保留凭证。销售视角只使用销售角色，PC 看板入口也复核视角。

- 实现文件为 `sales-inbox/core/index.mjs`、`sales-inbox/sales-accounts.mjs`、`sales-inbox/modules/auth/mobile-sessions.mjs`、`sales-inbox/modules/auth/mobile-auth-routes.mjs`、`sales-inbox/modules/shared/contracts.mjs`。
- `tests/pc-mobile-session.test.mjs` 新增 `切视角提交后仅作废同一父会话的凭证和流，新销售视角限制到本人`，覆盖回滚、正常提交、重复操作、切回管理员，以及其他浏览器和手机会话的隔离。

### ④ 成交与建议采纳同事务完成

成交接口接受可选字符串 `suggestionSignature`。匹配时调用现有 `resolveSuggestion`，使用登录员工身份和已确认的成交 ID，审计保留 `source`、`actorId`、`decision`、`signature`、`dealId` 与字段变更。签名不匹配或建议不存在时照常登记。结果与客户卡版本一起写入首次登记回执。写权限、客户版本和金额校验继续生效。

旧客户端分两次提交时，后端通过该客户的成交回执和成交审计识别被清除的建议。补调可使用成交后的版本或紧邻的登记前版本。已经采纳的同签名重试直接返回客户卡，不重复登记、采纳或增加版本。另用隔离数据库逐字段比较了合并接口与单独 resolveSuggestion 的完整采纳审计，并验证升级前未存新字段的历史回执可使用原版本补调。

- 实现文件为 `sales-inbox/modules/mobile-api/deals-route.mjs`、`sales-inbox/modules/mobile-api/customers-routes.mjs`、`sales-inbox/modules/crm-v2/command.mjs`。
- `tests/mobile-customers-api.test.mjs` 新增 `成交登记按当前签名采纳并只写一次审计，旧客户端两次调用也可重试`、`成交回执落库失败时，成交、客户推进和采纳审计一起回滚`。

### ⑤ 交接幂等键绑定原始输入

`handoff_packets` 增加可空 `input_hash`。新记录对已校验、去除首尾空白的 `promises`、`notes` 和整数 `customerVersion` 按固定字段顺序做 JSON 序列化并计算 SHA-256。未传备注与空备注等价，承诺列表保留顺序。历史记录直接从保存的快照重建同口径摘要。两个检查点分别位于异步红线核对前和最终写事务内，均先验写权限，再查幂等键，首次写入才校验成交状态和版本。

- 实现文件为 `sales-inbox/store/schema.mjs`、`sales-inbox/modules/mobile-api/handoffs.mjs`，错误码登记在 `sales-inbox/modules/shared/contracts.mjs`。
- `tests/mobile-drafts.test.mjs` 新增 `交接按规范化承诺、备注和客户版本比对摘要，兼容老库记录`、`并发交接同键不同内容仅一个提交，另一请求在事务内返回冲突`。迁移用例实际移除新列、运行建库迁移，再重试历史交接。

### ⑥ 手机飞书工作台入口

`purpose=workbench` 复用现有 state、流程 Cookie、PKCE、租户及在职复核、一次性换码和 `safeMobileNext`。在回调事务中，已核验企微且有销售岗位的员工获得 `sales_wecom`，返回安全的 `next`。多个已核验账号按已核验主账号选择，归属不明确时提示先选主账号。其余员工由实际看板权限决定是否获得 `boss_feishu`。无权者收到含退出链接的终态错误页。

- 实现文件为 `sales-inbox/modules/auth/mobile-auth-routes.mjs`。
- `tests/mobile-auth-routes.test.mjs` 新增 `飞书 workbench 按已核验销售、看板、无授权分流，安全回跳且失败可退出`，覆盖客户深链接、安全回退、待核验绑定、无权限终态及换码后的真实会话类别。飞书和企微测试使用模拟平台响应。

## 前端接口对接

1. 进入权限以岗位和 `salesAccess`、`qualityReview` 为准。销售岗位登录成功后的 `next.step` 为 `null`，`pendingSteps` 不再包含 `wecom`。可通过 `/?sales-entry=workbench&bind=1` 主动绑定。模块收到 HTTP 409 `WECOM_BINDING_REQUIRED` 时在当前功能提示。
2. `POST /sales/team-api/pc-mobile-session` 仍返回 `token`、`sessionKind`、`expiresAt`。已绑定销售和有看板权限的原有分支分别为 `sales_wecom` 和 `boss_feishu`。有销售岗位、缺少已核验绑定且当前视角无看板权限时，新增 PC 专用 `sales_pc`，红线接口继续核对 `quality:review`。该凭证不代表已验证的企微身份。手机 OAuth 不签发这一类型。
3. `POST /sales/team-api/view-mode` 成功切换后，其他标签旧 Bearer 得到 HTTP 401 `MOBILE_SESSION_INVALID`。流中断原因是 `MOBILE_SESSION_VIEW_CHANGED`。按当前父登录重新兑换凭证即可获得新视角。
4. `POST /sales/m-api/customers/:id/deals` 可传 `suggestionSignature`，新回执含布尔 `suggestionResolved`。为 `true` 表示已完成采纳，为 `false` 表示本次仅登记成交。用同一个 `requestId` 重试可取得首次回执。升级前已保存的回执可能缺少新字段。
5. `POST /sales/m-api/customers/:id/handoffs` 首次成功为 201，相同输入重试为 200。相同键遇到不同承诺、备注或客户版本返回 HTTP 409 `IDEMPOTENCY_KEY_REUSED`。修改后重新提交通常应使用新的幂等键。
6. 手机统一入口使用 `GET /sales/m-api/auth/feishu/start?purpose=workbench&next=...`。客户深链接降级为看板会话时，回到 `/sales/m/?notice=boss-only&code=...`。继续使用现有一次性 `code` 换票。无销售和看板授权的错误页提供 `/sales/m/login?logged_out=1` 退出链接。
