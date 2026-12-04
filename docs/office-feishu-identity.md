# 公司工作台员工身份后端交接

本轮基于 PR #38 的 `6f4d677`，在本地 `claude/feishu-identity` 工作树验证。具名员工的迁移说明依据运维方提供的生产只读查询，应用权限依据运维方提供的已生效配置。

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
| 崔金秀 | 12 月 4 日的手工停用迁为“已移出销售”，保留原员工 ID。公司应用首次登录后，若全租户姓名唯一且 user_id 与扫码者相同，将原人事管理员 `hr-maintainer` 绑定到她，原有业务归属继续有效。 |
| 袁玉娇 | 按同一规则关联原人事管理员 `hr-a940837b765c455d8de58d976e9a17f5`。如果公司库还没有她的员工行，首次公司扫码会建立 P-ID，原人事业务主键继续使用。 |
| 尚明 | 手工停用迁为“已移出销售”，保留原员工和历史业务数据。公司离职由飞书后续确认。 |
| 鑫世界石头 | 同样迁为“已移出销售”。历史销售操作不授予人事角色；公司状态由飞书事件或对账更新。 |

原名单中已移出的待登录号保留忽略状态。需要恢复再认领。新发现的企微号只进入队列。正常扫码可绑定尚无冲突的新号。带有历史占位客户的号须由管理员指派；客户交接与账号绑定在同一 SQLite 事务中完成。

上述具名结果以已有飞书员工映射为前提。仅有人名且从未取得任何飞书身份的旧停用行保留原 P-ID 和占位状态，系统不凭同名合并两条销售员工记录。原人事账号的关联另行核验全租户中的实名和 user_id。

## 岗位、会话与离职

- 核心复用销售现有的飞书网页授权或设备码配置。大厅通过 `/office-api/*` 直接与核心交互，按岗位说明卡检查授权和下一步。员工会话沿用 `sales_workbench`，访问时读取最新岗位和在职状态。
- 公司 `people.status` 与销售岗位 `sales_removed` 分开保存。销售旧页面的“办理离职”现执行移出销售岗位，撤销销售访问资格和采集设备，解绑企微并交接客户。员工的统一会话可继续用于独立授权的人事、老板等岗位。企微删除成员仅处理相应工作号，并为已确认的飞书离职批次提供继承凭证。迁移时有明确飞书离职来源的历史停用继续有效。
- 人事直接进入 `hr-P-…`。网关用进程内 Ed25519 私钥签发短期、一次性员工身份，绑定员工 ID、租户、飞书 user_id、姓名、会话、请求方法和路径。人事实例持有公钥，验签并核对人事库内的权限和版本。敏感写入和人事 AI 工具还需复验公司核心会话。旧人事 cookie 无法单独授权。
- 原人事库路径由 `HR_WORKBENCH_NODE_DB` 提供，生产路径为 `/var/lib/dsh-sales/hr-data/workbench.sqlite3`。公司核心与人事实例需打开同一份数据库，服务账号对数据库和所在目录需有写权限。首次绑定保留 `access_accounts.actor_id`，通过新映射表写入租户、user_id 和 P-ID。原人事应用 secret 和旧应用绑定均非登录必需。原先单独依赖旧应用凭据的 EHR 或云文档数据连接需独立核对授权。
- 自动迁移只对有未绑定历史账号的同名员工读取公司通讯录。先校验应用租户，再分页读取根部门、全部子部门和成员，按 user_id 去重。姓名全租户唯一、目标员工与本次登录一致且原账号有效时事务写入绑定及审计。重名、找不到、目录范围不足或分页中断时由公司管理员在员工页选择员工和原人事账号。
- 离职先撤销会话和设备、解绑工作号。按飞书直属上级、在职销售超级管理员的顺序选接手人。若飞书暂时无法提供上级，会记录原因并使用可用的接手人。没有合格接手人时，原批次保留在队列，管理员可指定接手人。已有 WebSocket 每 3 秒复核。Work Pulse 独立库的会话、设备和待领取配对通过原有服务桥撤权，失败后会持久重试。
- 企微侧每次最多提交 100 个客户，区分账号、接手号及客户记录提交和轮询结果。默认模式为 `confirm`。本地客户交接先完成，确认企微成员已删除且管理员同意后才发送继承；`auto` 只省去管理员确认。系统不会调用删除企微成员接口。
- 管理员可在七天内重转原始本地批次。企微已经受理的客户按当时的接手号持续查回执，晚到的回执会保留新的本地负责人。若要再次改变已完成的企微侧归属，需要在企微办理在职继承。
- 员工复职时沿用原员工 ID，各次离职分批保存。旧批次保留审计并轮询已提交的企微请求，新任期从独立的客户快照开始。迟到的离职通知不会撤销新任期的设备或会话。

## 上线前配置

| 位置 | 需要操作的项目 |
| --- | --- |
| 飞书开放平台 · 登录 | 使用公司工作台 `cli_ab82bf3fddb85bf4`。设备码和网页授权请求已开通的用户身份权限 `contact:user.base:readonly` 和 `contact:user.employee_id:readonly`。网页授权继续使用原 `/sales/feishu-return` 地址。 |
| 飞书开放平台 · 通讯录 | 按已开通的应用身份通讯录和企业信息权限读取。按姓名迁移需要通讯录数据范围覆盖全部成员，包括对根部门的读取；只授权部分部门时可由公司管理员手工选择历史账号。 |
| 飞书开放平台 · 事件 | 保持长连接模式，在公司应用的同一订阅中勾选并发布 `contact.user.deleted_v3`、`contact.user.updated_v3`，保留 `im.message.receive_v1`。销售核心的 `sales-inbox/feishu-ws.mjs` 发现并连接飞书 WSS，`core/feishu-bot.mjs` 将两类事件分发给 `offboarding.feishuEvent`。独立签名 HTTP 入口保留兼容；此次部署的通讯录事件使用长连接。 |
| 企业微信后台 · 网页登录 | 自建应用配置网页授权和可信域名、AgentId、成员可见范围。既有网页扫码回调为 `https://<企微可信回调域>/sales/wecom-return`。办公域和回调域可不同，Core 和网关需要配置同一个办公 HTTPS 源。 |
| 企业微信后台 · 通讯录和客户联系 | 配置成员读取、接收通讯录变更 `change_contact`（含 `delete_user`），消息接收地址 `https://<销售公开域>/sales/callback/wecom`，复用既有 Token 和 EncodingAESKey。客户联系中将自建应用加入可调用应用、配置可信 IP 和可见范围；接手人须具备客户联系资格并有已验证的主企微号。 |
| 核心、办公网关、Work Pulse | 保持现有员工会话代理和服务桥配置。可在 `core.json` 配 `{"offboarding":{"wecomInherit":"confirm"}}`，管理页已保存的设置优先。独立 Work Pulse 网关在其 `gateway.env` 配置 `DSH_OFFICE_PUBLIC_ORIGIN=https://<办公域>`，办公网关配置已有 Work Pulse 会话交换，销售核心配置 `WORK_PULSE_CORE_URL` 和现有销售服务桥令牌。 |

飞书的人员状态、上级和部门字段受不同字段权限约束。权限不足、接口限流和租户不符会进入重试或保留缓存。历史 open_id 查询遇到含义不唯一的错误会保留在职状态。[查询员工](https://open.feishu.cn/document/server-docs/contact-v3/user/get.md) · [员工离职事件](https://open.feishu.cn/document/server-docs/contact-v3/user/events/deleted.md) · [飞书错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code.md)

企微只有在原成员已离职时才受理离职继承；接手人资格和可见范围会影响每个客户的接替结果。[分配离职成员的客户](https://developer.work.weixin.qq.com/document/path/94081) · [查询客户接替状态](https://developer.work.weixin.qq.com/document/path/94082)

## 前端接口

- 人事岗位卡返回 `steps: []`，扫码成功返回 `next: {"step":null,"entry":"/hr-workbench"}`。已经登录的员工可从大厅调用 `POST /office-api/enter {"plugin":"hr"}` 沿用当前会话。销售的企微绑定和旧销售登录接口保留。
- `POST /office-api/admin/roles` 需要独立公司管理权限（`platform_admin`、`super_admin`，或 `office.employeeRoles[P-id].company="admin"` 等明确公司授权）。仅有销售超级管理员权限者仍可在管理页处理销售业务，接口将其标为 `roles.company="sales_admin"`。请求为 `{"employeeId":"P-…","plugin":"hr","role":"reviewer","actorId":"hr-…"}`。角色支持 `admin`、`reviewer`、`staff` 和 `null`（撤权）。`actorId` 可选，人工区分多条原人事账号时指定；无对应原账号的新分配会生成新的业务主键。返回 HTTP 200 及 `{"employeeId":"P-…","plugin":"hr","role":"reviewer","actorId":"hr-…"}`。错误按 `{error,code}` 返回，未登录 401、无权限 403、绑定冲突 409。
- `GET /office-api/admin/employees` 的 `status` 是公司状态，`roles` 保留原有有效角色字符串，新增 `pluginStates` 区分 `active / removed / unassigned / disabled`，每项含 `role`。同一响应中的 `unboundHrAccounts` 供管理员选择旧账号。
- `core.json` 可设置 `offboarding.reconcileAt`，默认 `02:30`，按工作台业务时区执行。管理员可用 `POST /office-api/admin/settings {"reconcileAt":"03:15"}` 修改，已保存值优先；企微继承模式可单独修改。离职页签展示上次成功时间。其数据来自 `GET /office-api/admin/offboarding` 的 `settings.reconcileAt`、`settings.timezone`、`lastReconciledAt`、`lastAttemptAt` 和 `reconcileStatus`。未记录成功时返回 null，失败后保留上次成功时间并按原机制重试。

销售、HR、老板看板与 Work Pulse 的真实租户权限、回调域白名单和平台接替结果需在部署环境确认。本次未读取任何生产数据，也未向真实外部联系人发起转交。

## PR #38 原始交接记录

下表及其后面的测试数据记录上一轮从 `d74cadf` 升级到 PR #38 的变更。本轮结果见文末。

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

### 上一轮测试与基线对比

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

## 本轮文件清单

| 目录 | 文件 |
| --- | --- |
| `deploy/linux/` | `office-admin.html`、`office-gateway.mjs`、`office-lobby.html` |
| `deploy/linux/config/` | `core.env.example` |
| `docs/` | `linux-cloud-deploy.md`、`office-feishu-identity.md` |
| `integrations/hr-workbench/` | `roles.mjs` |
| `plugins/dsh-hr-workbench/` | `README.md`、`cordis.patch.yml`、`feishu-login.mjs`、`identity.mjs`、`index.js`、`office-accounts.mjs`、`office-proof.mjs`、`review-tools.mjs`、`tasks.mjs` |
| `sales-inbox/` | `business-clock.mjs`、`employee-wecom-accounts.mjs`、`feishu-event-callback.mjs`、`people.mjs`、`plugins-registry.mjs`、`sales-accounts.mjs`、`sales-feishu-login.mjs`、`sales-role.mjs`、`server.mjs`、`service-config.mjs` |
| `sales-inbox/core/` | `accounts.mjs`、`feishu-bot-actions.mjs`、`feishu-bot.mjs`、`feishu-oauth.mjs`、`harness-admin.mjs`、`index.mjs`、`leads.mjs`、`notifications.mjs`、`offboarding.mjs`、`office-api.mjs`、`revocation.mjs` |
| `tests/` | `collector-r3.test.mjs`、`employee-wecom-accounts.test.mjs`、`hr-office-roles.test.mjs`、`hr-office-sso.test.mjs`、`hr-tool-scope.test.mjs`、`m1a-security.test.mjs`、`m3-platform.test.mjs`、`office-api.test.mjs`、`office-gateway.test.mjs`、`office-offboarding.test.mjs`、`people-identity.test.mjs`、`r2-intake.test.mjs`、`sales-role-status.test.mjs`、`standalone-workbench.test.mjs` |

## 本轮验收（基于 6f4d677）

Windows，Node.js v24.18.0。开工时工作树干净，基线从相同提交固定到临时目录。基线和最终代码均执行 `node --test --test-timeout=120000 --test-reporter=tap tests/*.test.mjs`。

| 全量 Node 测试 | 总数 | 通过 | 失败 | 超时取消 | 跳过 |
| --- | ---: | ---: | ---: | ---: | ---: |
| PR #38 基线 | 794 | 746 | 43 | 1 | 4 |
| 本轮工作树 | 816 | 769 | 43 | 0 | 4 |

逐项核对测试文件、用例名和失败类型，新增失败为 0。原有一项并发撤权测试曾因采集协议夹具过期一直等待。夹具改用当前协议后，现已实际执行并通过事务回滚、在途写入和旧凭据失效断言。

真实本机网关与原生人事插件在临时 SQLite v36 上验证了免二次扫码访问、伪造或重放声明被拒，以及敏感操作中的撤权。飞书身份、通讯录和长连接消息使用模拟响应。Playwright 用本机 Chromium 打开了原管理页面，验证设置人事角色、保存对账时间，以及有销售待绑定步骤时直接进入人事的交互。Python 历史归档在基线与本轮均有 6 项通过，另外 6 个测试模块因本机缺少 FastAPI 未能加载。

| 基线测试文件 | 基线未通过的原用例名 | 本轮结果 |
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
| `m1a-security.test.mjs` | revocation rolls back on audit failure, rejects in-flight device and browser writes, and rehire cannot revive credentials | 已通过 |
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
| `r4-setup.test.mjs` | temporary sales view scopes an admin session to their own customers and preserves the admin account | 同名、同失败类型 |
| `r4-setup.test.mjs` | R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces | 同名、同失败类型 |
| `r4-setup.test.mjs` | persisted master key encrypts configuration and can be reopened under the service account | 同名、同失败类型 |
| `r4-upgrade-sandbox.test.mjs` | managed sync child uses the same sandbox log and local schedulers stay available | 同名、同失败类型 |
| `recordings-m4b.test.mjs` | in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer | 同名、同失败类型 |
| `recordings-m4b.test.mjs` | standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart | 同名、同失败类型 |
| `recordings-m4b.test.mjs` | scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated | 同名、同失败类型 |
| `sandbox-login.test.mjs` | identity login exists only on a local sandbox instance and issues a working session | 同名、同失败类型 |
