# 公司工作台员工身份后端交接

基于 `claude/feishu-identity` 的 `d74cadf`。本次只在本地工作树实施与验证。生产库中的人员字段、应用授权范围和回调投递情况尚待上线验收。

## 员工和客户

员工的业务主键仍为原 `people.id`。同一租户中的飞书 `user_id` 确定员工，历史的应用 `open_id` 和受限的 `union_id` 用于匹配。新员工首次登录需要可核验的飞书员工 ID，且所选岗位必须获授权。历史身份冲突会中止迁移或拒绝本次登录，管理员可据实修复。

| 人员 | 按提供的线上情况预计的数据变化 |
| --- | --- |
| 李俊恒 | 保留原员工 ID、销售超级管理员权限、客户及历史日报。原有效企微绑定迁为主账号，可继续增加工作号。 |
| 山石 | 保留原员工 ID 和销售超级管理员权限。已有企微绑定按相同规则迁移。 |
| 王硕 | 保留原员工 ID、数据库中的实际岗位和客户。若已有企微绑定，迁为主账号；若尚无绑定，选择销售岗位时进入企微扫码。 |
| 周佳玥 | 保留原员工 ID、数据库中的实际岗位、客户和历史日报，已有企微号迁为主账号。 |
| 段局助理 | 从未取得飞书身份的待登录行变为占位记录，退出员工、日报和看板名单。企微号进入未认领队列。管理员指派时逐客记录原负责人、接手人和“企微号认领”。 |
| 段局教培AI-助理冰心 | 单独保留自己的占位记录和客户。管理员指派前，客户继续挂在原占位 ID。 |
| 已离职 3 人 | 已标为 disabled 的员工逐人保留 ID、停用状态和历史引用，旧企微号登记为已解绑。首次迁移不替他们新建离职批次或发起远端继承；若历史客户尚未交接，可由管理员使用现有批量交接。 |

原名单中已移出的待登录号保留忽略状态。需要恢复再认领。新发现的企微号只进入队列。正常扫码可绑定尚无冲突的新号。带有历史占位客户的号须由管理员指派；客户交接与账号绑定在同一 SQLite 事务中完成。

## 岗位、会话与离职

- 核心复用销售现有的飞书网页授权或设备码配置。大厅通过 `/office-api/*` 直接与核心交互，按岗位说明卡检查授权和下一步。员工会话沿用 `sales_workbench`，访问时读取最新岗位和在职状态。
- 销售、老板等旧角色沿用既有业务权限。已有 `boss` 保留原有的全团队销售访问。只显式指定老板岗位的员工可以看授权看板。独立的公司管理员可从公司管理卡进入。新增岗位可在 `core.json` 的 `office.feishuRoles[tenant][user_id]` 或 `office.employeeRoles[P-id]` 指定；员工 ID 配置优先。例如可给已入职员工设置 `{"hr":"reviewer"}`。
- 人事保留第三步扫码。仓库实际加载的是 `plugins/dsh-hr-workbench`。人事以原应用专属 open_id 识别审核员，敏感操作复验其原生会话。网关启动 `hr-P-…` 实例，只在两次飞书扫码的租户和 user_id 一致时承认第三步。彻底合并时，需要先把人事库已有权限绑定到经核验的租户、user_id，再让人事审核工具接受员工会话。
- 离职先撤销会话和设备、解绑工作号。按飞书直属上级、在职销售超级管理员的顺序选接手人。若飞书暂时无法提供上级，会记录原因并使用可用的接手人。没有合格接手人时，原批次保留在队列，管理员可指定接手人。已有 WebSocket 每 3 秒复核。Work Pulse 独立库的会话、设备和待领取配对通过原有服务桥撤权，失败后会持久重试。
- 企微侧每次最多提交 100 个客户，区分账号、接手号及客户记录提交和轮询结果。默认模式为 `confirm`。本地客户交接先完成，确认企微成员已删除且管理员同意后才发送继承；`auto` 只省去管理员确认。系统不会调用删除企微成员接口。
- 管理员可在七天内重转原始本地批次。企微已经受理的客户按当时的接手号持续查回执，晚到的回执会保留新的本地负责人。若要再次改变已完成的企微侧归属，需要在企微办理在职继承。
- 员工复职时沿用原员工 ID，各次离职分批保存。旧批次保留审计并轮询已提交的企微请求，新任期从独立的客户快照开始。迟到的离职通知不会撤销新任期的设备或会话。

## 上线前配置

| 位置 | 需要操作的项目 |
| --- | --- |
| 飞书开放平台 · 登录 | 将既有销售登录应用用作“公司工作台”，使用现有 App ID、App Secret 和公司租户。开通 `auth:user.id:read` 及员工 user_id 字段权限 `contact:user.employee_id:readonly`。使用网页授权时，重定向 URL 精确登记为 `https://<原销售授权域>/sales/feishu-return`。 |
| 飞书开放平台 · 通讯录 | 工作台应用申请通讯录基础信息 `contact:contact.base:readonly`、用户受雇信息 `contact:user.employee:readonly`、用户组织架构信息 `contact:user.department:readonly`、企业信息 `tenant:tenant:readonly`。读取部门中文名可开通 `contact:department.base:readonly`，或在 `office.departments` 配置部门 ID 到名称的映射。授权范围应覆盖员工和直属上级，并发布生效。 |
| 飞书开放平台 · 人事第三步 | 原人事应用保留设备码登录及原人事白名单。同样需要 `auth:user.id:read` 和 `contact:user.employee_id:readonly`，以便将扫码结果与工作台员工核对。 |
| 飞书开放平台 · 事件 | 订阅 `contact.user.deleted_v3`、`contact.user.updated_v3`。对外请求地址为 `https://<销售公开域>/sales/callback/feishu-directory`。使用工作台应用已有的 Encrypt Key 和 Verification Token，可放在加密配置 `loginFeishu.callback` 或同一应用的 `feishuOAuth.callback`，字段为 `encryptKey` 和 `verificationToken`。若与原机器人共用应用，可复用已有签名事件配置；两个应用不同则分别填写各自已有的回调凭据。 |
| 企业微信后台 · 网页登录 | 自建应用配置网页授权和可信域名、AgentId、成员可见范围。既有网页扫码回调为 `https://<企微可信回调域>/sales/wecom-return`。办公域和回调域可不同，Core 和网关需要配置同一个办公 HTTPS 源。 |
| 企业微信后台 · 通讯录和客户联系 | 配置成员读取、接收通讯录变更 `change_contact`（含 `delete_user`），消息接收地址 `https://<销售公开域>/sales/callback/wecom`，复用既有 Token 和 EncodingAESKey。客户联系中将自建应用加入可调用应用、配置可信 IP 和可见范围；接手人须具备客户联系资格并有已验证的主企微号。 |
| 核心、办公网关、Work Pulse | 保持现有员工会话代理和服务桥配置。可在 `core.json` 配 `{"offboarding":{"wecomInherit":"confirm"}}`，管理页已保存的设置优先。独立 Work Pulse 网关在其 `gateway.env` 配置 `DSH_OFFICE_PUBLIC_ORIGIN=https://<办公域>`，办公网关配置已有 Work Pulse 会话交换，销售核心配置 `WORK_PULSE_CORE_URL` 和现有销售服务桥令牌。 |

飞书的人员状态、上级和部门字段受不同字段权限约束。权限不足、接口限流和租户不符会进入重试或保留缓存。历史 open_id 查询遇到含义不唯一的错误会保留在职状态。[查询员工](https://open.feishu.cn/document/server-docs/contact-v3/user/get.md) · [员工离职事件](https://open.feishu.cn/document/server-docs/contact-v3/user/events/deleted.md) · [飞书错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code.md)

企微只有在原成员已离职时才受理离职继承；接手人资格和可见范围会影响每个客户的接替结果。[分配离职成员的客户](https://developer.work.weixin.qq.com/document/path/94081) · [查询客户接替状态](https://developer.work.weixin.qq.com/document/path/94082)

## 前端接口

约定的接口、方法、响应字段和页面路由均已提供。人事返回约定的 `hr-scan`。旧销售登录接口继续提供。企微回调在跨域时会经过一次 `GET /office-api/wecom/finish` 核验发起浏览器，再跳到约定的 `/office-login?step=wecom&result=…`；前端不需要调用中间接口。未认领列表支持可选的 `?includeIgnored=1` 查询，带出忽略状态以供恢复。管理接口使用销售超级管理员或公司管理员授权。

销售、HR、老板看板与 Work Pulse 的真实租户权限、回调域白名单和平台接替结果需在部署环境确认。本次未读取任何生产数据，也未向真实外部联系人发起转交。

## 文件清单

下表列出本次的后端、运维与测试文件。交接报告为 `docs/office-feishu-identity.md`。两个办公页由并行前端工作修改。

| 目录 | 文件 |
| --- | --- |
| `deploy/linux/` | `office-gateway.mjs`、`work-pulse-routes.mjs` |
| `deploy/linux/systemd/` | `dsh-work-pulse-gateway.service` |
| `integrations/work-pulse/` | `adapter.mjs` |
| `plugins/dsh-hr-workbench/` | `feishu-login.mjs`、`index.js` |
| `plugins/dsh-work-pulse/service/` | `auth.mjs`、`db.mjs`、`index.mjs` |
| `sales-inbox/` | `collector-devices.mjs`、`customer-transfers.mjs`、`employee-wecom-accounts.mjs`、`first-backfill.mjs`、`local-wecom-chats.mjs`、`node-http.mjs`、`people.mjs`、`plugins-registry.mjs`、`sales-accounts.mjs`、`sales-feishu-login.mjs`、`sales-team-gateway.mjs`、`sales-wecom-login.mjs`、`server.mjs`、`service-config.mjs`、`wecom-contact-api.mjs`、`wecom-leads.mjs`、`wecom-sync.mjs` |
| `sales-inbox/core/` | `accounts.mjs`、`collector-routes.mjs`、`customer-handoff.mjs`、`feishu-bot.mjs`、`feishu-oauth.mjs`、`harness-admin.mjs`、`index.mjs`、`intake.mjs`、`leads.mjs`、`notifications.mjs`、`offboarding.mjs`、`office-api.mjs`、`r4-routes.mjs`、`reports.mjs`、`revocation.mjs`、`setup.mjs`、`staff-qr.mjs`、`team.mjs`、`wecom-api-sync.mjs` |
| `sales-inbox/work-pulse-bridge/` | `revoke.mjs` |
| `scripts/` | `migrate-feishu-app-identities.mjs`、`migrate-people.mjs`、`seed-wecom-member-names.mjs` |
| `tests/` | `boss-onboarding-and-radar.test.mjs`、`employee-wecom-accounts.test.mjs`、`f1-onboarding.test.mjs`、`feishu-bot.test.mjs`、`feishu-team-app-migration.test.mjs`、`first-backfill.test.mjs`、`harness-admin-gate.test.mjs`、`intake-new-table.test.mjs`、`office-api.test.mjs`、`office-gateway.test.mjs`、`office-offboarding.test.mjs`、`people-identity.test.mjs`、`perf-optimizations.test.mjs`、`r2-intake.test.mjs`、`standalone-workbench.test.mjs`、`wecom-sync.test.mjs`、`wp-core.test.mjs`、`wp-integration.test.mjs` |
| `tests/fixtures/` | `feishu-bot-offline.mjs` |

## 测试与基线对比

Windows，Node.js v24.18.0。开工先运行仓库全量 Node 测试，原命令在既有的撤权并发用例中持续等待。为了获得完整清单，用 Git 固定同一份 `d74cadf` 源码，在基线与最终工作树上分别运行 `node --test --test-timeout=120000 --test-reporter=tap tests/*.test.mjs`。该超时只用于本次测试运行。

| 全量 Node 测试 | 总数 | 通过 | 失败 | 超时取消 | 跳过 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `d74cadf` 基线 | 769 | 720 | 44 | 1 | 4 |
| 最终工作树 | 794 | 746 | 43 | 1 | 4 |

最终的 43 个失败及 1 个取消均能匹配到同名、同失败类型的基线用例。新增失败为 0。企微回调与同步器合并同一客户并重试总表写入的用例已恢复。人员身份、离职、网关、两个扫码模式和管理接口均有本地测试覆盖；网关至核心还使用真实回环 HTTP 验证了员工会话、独立老板岗位的看板访问、销售访问拒绝及退出。两种长度的 PNG 二维码均与独立二维码实现逐模块相符。

人事历史 Python 归档另行在基线与工作树运行。使用本机缓存的 `cryptography` 后，两边均有 6 项通过，其余 6 个模块因本机缺少 `fastapi` 而未加载。实际运行的人事 Node 插件测试已包含在上表。

### 逐项核对

| 基线测试文件 | 基线未通过用例的原名 | 最终结果 |
| --- | --- | --- |
| `automatic-collection.test.mjs` | shares the manual lock in both directions and reports automatic collection to the disabled manual button | 同名、同失败类型 |
| `collector-r3.test.mjs` | Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI | 同名、同失败类型 |
| `customer-followup.test.mjs` | H11: standalone TCP route separates the bridge credential from the web proxy | 同名、同失败类型 |
| `followup-recommendation.test.mjs` | concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence | 同名、同失败类型 |
| `followup-recommendation.test.mjs` | multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS | 同名、同失败类型 |
| `followup-recommendation.test.mjs` | media replies and newer phone records prevent a false silence classification | 同名、同失败类型 |
| `followup-test-publication.test.mjs` | an administrator can publish only the current customer version to the pinned test table and reuse the original document | 同名、同失败类型 |
| `frontend-shell.test.mjs` | the sandbox banner only appears on a sandbox instance | 同名、同失败类型 |
| `frontend-shell.test.mjs` | conversation tabs expose review to supervisors and link only attributable portrait evidence | 同名、同失败类型 |
| `frontend-shell.test.mjs` | team issues cover permission, late first response, claims, stale collection and missing report with working destinations | 同名、同失败类型 |
| `frontend-shell.test.mjs` | sales settings group connections and notifications under company, team accounts under team and personal accounts under mine | 同名、同失败类型 |
| `frontend-shell.test.mjs` | onboarding and the customer banner queue the selected retry without blocking entry | 同名、同失败类型 |
| `frontend-shell.test.mjs` | collector requests turn an empty endpoint error into readable feedback | 同名、同失败类型 |
| `frontend-shell.test.mjs` | chat and settings can wait for the same identified device receipt | 同名、同失败类型 |
| `linux-config-migration.test.mjs` | Linux graphics produce structured specs and an explicit fallback without launching a renderer | 同名、同失败类型 |
| `m1a-security.test.mjs` | DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures | 同名、同失败类型 |
| `m1a-security.test.mjs` | team passes real actors and blocks cross-owner reads and management for sales | 同名、同失败类型 |
| `m1a-security.test.mjs` | revocation rolls back on audit failure, rejects in-flight device and browser writes, and rehire cannot revive credentials | 同一用例超时取消 |
| `m3-collector.test.mjs` | Windows startup retries collector crashes with increasing backoff and honors exit | 同名、同失败类型 |
| `m3-collector.test.mjs` | Windows uninstaller exits its own installation tree and removes only its recorded shortcuts | 同名、同失败类型 |
| `m3-platform.test.mjs` | WAL backup restores encrypted config with exported key, re-seal and environment recovery | 同名、同失败类型 |
| `m5-business.test.mjs` | M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions | 同名、同失败类型 |
| `notification-mutes.test.mjs` | feishu marks future retry rows while muted, preserves timeout facts and resumes with zero backlog | 同名、同失败类型 |
| `notification-mutes.test.mjs` | wecom marks future retry rows while muted, preserves timeout facts and resumes with zero backlog | 同名、同失败类型 |
| `notification-mutes.test.mjs` | Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh | 同名、同失败类型 |
| `notification-mutes.test.mjs` | manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor | 同名、同失败类型 |
| `notification-mutes.test.mjs` | assigned and daily cards still send and a sent timeout card still patches green during mute | 同名、同失败类型 |
| `notification-mutes.test.mjs` | first collection suppresses historical first-response and follow-up cards, then admits a new round | 同名、同失败类型 |
| `people-identity.test.mjs` | company signup, business gate, QR validation, pending merge, collision, administration and disabled sessions | 同名、同失败类型 |
| `people-identity.test.mjs` | people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs | 同名、同失败类型 |
| `people-identity.test.mjs` | verified binding uses the migrated alias when the historical record had no WeCom userid | 同名、同失败类型 |
| `purchase-grading.test.mjs` | G02 人工 B 与 AI S 各有来源 | 同名、同失败类型 |
| `purchase-grading.test.mjs` | G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期 | 同名、同失败类型 |
| `purchase-grading.test.mjs` | G23 拒绝电话保留评级和文字渠道 | 同名、同失败类型 |
| `purchase-grading.test.mjs` | G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库 | 同名、同失败类型 |
| `purchase-grading.test.mjs` | G25 after a stop, only a specific new incoming question permits drafting a contextual answer | 同名、同失败类型 |
| `r2-intake.test.mjs` | callback and worker converge on one customer and immediately try the master row, with durable retry | 已通过 |
| `r4-setup.test.mjs` | temporary sales view scopes an admin session to their own customers and preserves the admin account | 同名、同失败类型 |
| `r4-setup.test.mjs` | R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces | 同名、同失败类型 |
| `r4-setup.test.mjs` | persisted master key encrypts configuration and can be reopened under the service account | 同名、同失败类型 |
| `r4-upgrade-sandbox.test.mjs` | managed sync child uses the same sandbox log and local schedulers stay available | 同名、同失败类型 |
| `recordings-m4b.test.mjs` | in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer | 同名、同失败类型 |
| `recordings-m4b.test.mjs` | standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart | 同名、同失败类型 |
| `recordings-m4b.test.mjs` | scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated | 同名、同失败类型 |
| `sandbox-login.test.mjs` | identity login exists only on a local sandbox instance and issues a working session | 同名、同失败类型 |
