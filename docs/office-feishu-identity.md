# 公司工作台员工身份、岗位与离职

员工身份、岗位授权、离职交接和平台配置的现行规则。客户查看权限见 [sales-sop-rules.md](sales-sop-rules.md) 第七节。

## 销售登录隔离（MVP 步骤 1，已随 14038fd 上线）

选择销售登录、进入销售和销售专属会话时不迁移人事账号、不查人事角色。接待步骤及销售定向回跳的 `/office-api/me` 用 `X-Office-View: sales` 请求收窄的角色集合。该提示不能授予岗位。通用大厅保留已授权入口，显式选择人事时才核验关联；人事不可用不能扩大访问。销售继续支持同人多个在用工作号，不自动启用一人一号，不迁移或改派实际员工、客户及工作号。

## 员工和客户

员工的业务主键仍为原 `people.id`。同一租户中的飞书 `user_id` 确定员工，历史的应用 `open_id` 和受限的 `union_id` 用于匹配。新员工首次登录需要可核验的飞书员工 ID，且所选岗位必须获授权。历史身份冲突会中止迁移或拒绝本次登录，管理员可据实修复。

原名单中已移出的待登录号保留忽略状态。需要恢复再认领。新发现的企微号只进入队列。正常扫码可绑定尚无冲突的新号。V4 中工作号核验和历史客户认领分开进行。管理员预览接待关系后逐户选择，认领写入与回执在同一事务完成。详见[账号与交接契约](sales-v4-accounts.md)。

仅有人名、从未取得任何飞书身份的旧停用行，保留原 P-ID 和占位状态，系统不凭同名合并两条销售员工记录。原人事账号的关联另行核验全租户中的实名和 user_id。

## 岗位、会话与离职

### 2D 部门入口（本地验收）

新媒体服务使用独立工作台和独立业务库。默认不发布入口。员工只能凭本公司当前任期下的有效主部门或独立授权进入。兼职不产生入口权限，示例配置关闭了销售超管的自动准入和跨部门管理。部门资料过期、员工被冻结或复验失败时不能据此新发媒体票据。员工离职事件与本地停用同时入队，服务停用时留存，恢复后按任期补送。接口、子域和回执见[新媒体接入契约](MEDIA-PLUGIN-MOUNT.md)。

人事沿用原账号和实际岗位。办公网关对人事页面及 API 请求实时核验公司登录，核心失联时返回 503，不用历史会话签发新的人事身份。原人事插件继续核对身份、权限版本和导出资格。普通员工的敏感导出请求返回 403，获授权账号仍需明确确认导出。登录时只有同租户通讯录唯一匹配本人、且未关联的人事账号也唯一时，才可按既有流程自动关联。

[独立销售页](sales-v31-harness-navigation.md)沿用公司飞书登录和销售岗位。开启独立入口后，办公网关逐次向内部 `GET /internal/office-session` 核对员工在职状态和销售资格，校验失败不使用缓存放行。缺少有效登录时页面跳转登录，业务请求返回 401。没有销售资格返回 403，暂时无法核对返回 503。老板身份不授予销售资格。

网关通过受服务凭据保护的内部请求指定 `X-Office-Sales-Check: 1`。复用 `/sales/m-api/` 的电脑操作还需传递当前电脑派生票据，由核心校验其来源、父会话、员工和租户。浏览器发来的 `X-Sales-Employee-ID` 仅用于拒绝换人后旧页面的请求，不能指定操作者或扩大权限。客户读写继续由客户访问模块按当次请求判定。

移出销售后，员工公司会话仍可进入其他获准岗位。看板需要重新登录，并按员工编号显式老板身份独立判定。办公网关的可选独立看板使用实时内部会话结果中的 `explicitBoard`，无权或核心验证失败时不能用历史缓存放行。详见[2B、2C 入口说明](sales-v4-accounts.md)。

启用[一人一号试点](sales-v4-accounts.md)时，销售登录和首次接待号核验分开。继续使用原飞书员工身份。现有超管可预览其他试点员工结束旧接待关系的影响，不能代替员工扫码或自动转走其客户。未完成的交接和历史查询保留。

V4 分级管理按企业和员工稳定身份授权。调出部门只撤销部门来源的资格和相应管理任命。人工停用、移出销售岗位与正式离职分别处理，见[部门授权与会话复核](sales-v4-accounts.md)。

- 核心复用销售现有的飞书网页授权或设备码配置。大厅通过 `/office-api/*` 直接与核心交互，按岗位说明卡检查授权和下一步。员工会话沿用 `sales_workbench`，访问时读取最新岗位和在职状态。
- 公司 `people.status` 与销售岗位 `sales_removed` 分开保存。销售人员管理页的“移出销售岗位”执行岗位移除，撤销销售访问资格和手机会话，解绑企微并交接客户。员工的统一会话可继续用于独立授权的人事、老板等岗位。企微删除成员仅处理相应工作号，并为已确认的飞书离职批次提供继承凭证。迁移时有明确飞书离职来源的历史停用继续有效。
- 人事直接进入 `hr-P-…`。网关用进程内 Ed25519 私钥签发短期、一次性员工身份，绑定员工 ID、租户、飞书 user_id、姓名、会话、请求方法和路径。人事实例持有公钥，验签并核对人事库内的权限和版本。敏感写入和人事 AI 工具还需复验公司核心会话。旧人事 cookie 无法单独授权。
- 原人事库路径由 `HR_WORKBENCH_NODE_DB` 提供，生产路径为 `/var/lib/dsh-sales/hr-data/workbench.sqlite3`。公司核心与人事实例需打开同一份数据库，服务账号对数据库和所在目录需有写权限。首次绑定保留 `access_accounts.actor_id`，通过新映射表写入租户、user_id 和 P-ID。原人事应用 secret 和旧应用绑定均非登录必需。原先单独依赖旧应用凭据的 EHR 或云文档数据连接需独立核对授权。
- 自动迁移只对有未绑定历史账号的同名员工读取公司通讯录。先校验应用租户，再分页读取根部门、全部子部门和成员，按 user_id 去重。姓名全租户唯一、目标员工与本次登录一致且原账号有效时事务写入绑定及审计。重名、找不到、目录范围不足或分页中断时由公司管理员在员工页选择员工和原人事账号。
- 飞书确认离职后撤权并解绑，默认保留可用的公司工作号，按号指定新使用人，扫码后本人确认接管。见[公司工作号接管](sales-v4-accounts.md)。仅未关联工作号的客户和跨号交接按飞书直属上级、在职销售超级管理员的顺序选接手人。若飞书暂时无法提供上级，会记录原因并使用可用的接手人。没有合格接手人时，原批次保留在队列，管理员可指定接手人。已有 WebSocket 每 3 秒复核。Work Pulse 独立库的会话、设备和待领取配对通过原有服务桥撤权，失败后会持久重试。
- 仅跨号继承会向企微提交，每次最多 100 个客户，区分账号、接手号及客户记录提交和轮询结果。默认模式为 `confirm`。本地客户交接先完成，确认企微成员已删除且管理员同意后才发送继承；`auto` 只省去管理员确认。系统不会调用删除企微成员接口。
- 管理员可在七天内调整跨号和未关联工作号的原始本地批次。原号接管工作号按各自进度独立处理。企微已经受理的客户按当时的接手号持续查回执，晚到的回执会保留新的本地负责人。若要再次改变已完成的企微侧归属，需要在企微办理在职继承。
- 员工复职时沿用原员工 ID，各次离职分批保存。旧批次保留审计并轮询已提交的企微请求，新任期从独立的客户快照开始。迟到的离职通知不会撤销新任期的设备或会话。

## 上线前配置

| 位置 | 需要操作的项目 |
| --- | --- |
| 飞书开放平台 · 登录 | 使用当前租户核准的公司工作台飞书应用，应用编号从受控配置读取。设备码和网页授权请求已开通的用户身份权限 `contact:user.base:readonly` 和 `contact:user.employee_id:readonly`。网页授权继续使用原 `/sales/feishu-return` 地址。 |
| 飞书开放平台 · 通讯录 | 按已开通的应用身份通讯录和企业信息权限读取。按姓名迁移需要通讯录数据范围覆盖全部成员，包括对根部门的读取；只授权部分部门时可由公司管理员手工选择历史账号。 |
| 飞书开放平台 · 事件 | 保持长连接模式，在公司应用的同一订阅中勾选并发布 `contact.user.deleted_v3`、`contact.user.updated_v3`，保留 `im.message.receive_v1`。销售核心的 `sales-inbox/feishu-ws.mjs` 发现并连接飞书 WSS，`core/feishu-bot.mjs` 将两类事件分发给 `offboarding.feishuEvent`。独立签名 HTTP 入口保留兼容；此次部署的通讯录事件使用长连接。 |
| 企业微信后台 · 网页登录 | 自建应用配置网页授权和可信域名、AgentId、成员可见范围。既有网页扫码回调为 `https://<企微可信回调域>/sales/wecom-return`。办公域和回调域可不同，Core 和网关需要配置同一个办公 HTTPS 源。 |
| 企业微信后台 · 企业微信授权登录 | Web 网页的授权回调域须与销售网关主机名一致。单独核对该设置和网页授权及 JS-SDK 可信域。扫码页可能以 HTTP 200 返回错误，需核实应用和二维码实际可用。 |
| 企业微信后台 · 通讯录和客户联系 | 配置成员读取、接收通讯录变更 `change_contact`（含 `delete_user`），消息接收地址 `https://<销售公开域>/sales/callback/wecom`，复用既有 Token 和 EncodingAESKey。客户联系中将自建应用加入可调用应用、配置可信 IP 和可见范围；接手人须具备客户联系资格并有已验证的主企微号。 |
| 核心、办公网关、Work Pulse | 保持现有员工会话代理和服务桥配置。可在 `core.json` 配 `{"offboarding":{"wecomInherit":"confirm"}}`，管理页已保存的设置优先。独立 Work Pulse 网关在其 `gateway.env` 配置 `DSH_OFFICE_PUBLIC_ORIGIN=https://<办公域>`，办公网关配置已有 Work Pulse 会话交换，销售核心配置 `WORK_PULSE_CORE_URL` 和现有销售服务桥令牌。 |

飞书的人员状态、上级和部门字段受不同字段权限约束。权限不足、接口限流和租户不符会进入重试或保留缓存。历史 open_id 查询遇到含义不唯一的错误会保留在职状态。[查询员工](https://open.feishu.cn/document/server-docs/contact-v3/user/get.md) · [员工离职事件](https://open.feishu.cn/document/server-docs/contact-v3/user/events/deleted.md) · [飞书错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code.md)

企微只有在原成员已离职时才受理离职继承；接手人资格和可见范围会影响每个客户的接替结果。[分配离职成员的客户](https://developer.work.weixin.qq.com/document/path/94081) · [查询客户接替状态](https://developer.work.weixin.qq.com/document/path/94082)

## 前端接口

电脑扫码可复用同企业的侧栏自建应用。在独立 Core 的 `wecom` 中显式设置 `useSidebarForWebLogin: true`，并指定与客户联系配置一致的 `corpId`。沿用现有的 `sidebarAgentId`、`sidebarAgentSecret`，回调按已校验的 HTTPS 网关生成。仅在没有独立 `login` 配置时生效，已有独立配置（含未配完整的配置）保留优先级。复用不要求所有员工绑定，不变更飞书登录、企微主号、客户归属或通知通道。关闭开关并重启 Core 可停用复用。

### 手机浏览器和微信内的办公登录

用户从办公域打开大厅，选择岗位后点「用飞书登录」。手机默认在当前窗口打开飞书网页授权，返回后进入所选岗位。手机也可以选择「飞书扫码登录」。电脑沿用原扫码流程。

1. 大厅向 `POST /office-api/login/start` 提交 `{ plugin, mobile: true }`。若当前 HTTPS 办公域已配置在 Core 的公开域名中，并且有 `mobileFeishu.redirect` 或 `feishuOAuth.mobileRedirect`，接口返回 `{ mode: "redirect", url }`，同时写入原浏览器专用的 `office_login` Cookie（HttpOnly、Secure、SameSite=Strict、Path=/office-api/login）。流程有效期 5 分钟。缺少回调或未启用同页授权时，仍返回原扫码响应 `{ flow, qr, url, interval }`。
2. 使用公司登录应用已登记的 `https://<销售域>/sales/m-api/auth/feishu/callback`，发起和回调须到达同一个 Core 实例。服务端按一次性 state 区分办公流程和销售 H5 流程。办公流程将授权码保留在服务端，通过 303 跳回发起时已核验的办公域 `/office-login?step=feishu#<一次性回执>`。回执最多有效 60 秒，且不会超过原流程期限。该回调不发员工会话。
3. 大厅清除网址片段，用 `POST /office-api/login/poll` 提交 `{ flow: 回执 }`。原办公域、发起浏览器的 Cookie 和回执必须同时匹配。服务端用 PKCE 换取身份，再按原有规则核对租户、在职状态与岗位。成功时返回 `{ state: "ok", employee, plugin, next }` 并写入办公会话。只在原链接与本次岗位一致时恢复书签，无法读取浏览器临时存储时进入岗位首页。
4. 授权取消、超时或岗位未授权时，页面显示原因和「返回登录」。若授权时切换到了另一个浏览器，回到最初的浏览器重新发起。不要转发授权页或回执链接。

### 岗位和人员管理

- 人事岗位卡返回 `steps: []`，扫码成功返回 `next: {"step":null,"entry":"/hr-workbench"}`。已经登录的员工可从大厅调用 `POST /office-api/enter {"plugin":"hr"}` 沿用当前会话。销售的企微绑定和旧销售登录接口保留。
- `POST /office-api/admin/roles` 需要独立公司管理权限（`platform_admin`、`super_admin`，或 `office.employeeRoles[P-id].company="admin"` 等明确公司授权）。仅有销售超级管理员权限者仍可在管理页处理销售业务，接口将其标为 `roles.company="sales_admin"`。请求为 `{"employeeId":"P-…","plugin":"hr","role":"reviewer","actorId":"hr-…"}`。角色支持 `admin`、`reviewer`、`staff` 和 `null`（撤权）。`actorId` 可选，人工区分多条原人事账号时指定；无对应原账号的新分配会生成新的业务主键。返回 HTTP 200 及 `{"employeeId":"P-…","plugin":"hr","role":"reviewer","actorId":"hr-…"}`。错误按 `{error,code}` 返回，未登录 401、无权限 403、绑定冲突 409。
- `GET /office-api/admin/employees` 的 `status` 是公司状态，`roles` 保留原有有效角色字符串，新增 `pluginStates` 区分 `active / removed / unassigned / disabled`，每项含 `role`。同一响应中的 `unboundHrAccounts` 供管理员选择旧账号。
- `core.json` 可设置 `offboarding.reconcileAt`，默认 `02:30`，按工作台业务时区执行。管理员可用 `POST /office-api/admin/settings {"reconcileAt":"03:15"}` 修改，已保存值优先；企微继承模式可单独修改。离职页签展示上次成功时间。其数据来自 `GET /office-api/admin/offboarding` 的 `settings.reconcileAt`、`settings.timezone`、`lastReconciledAt`、`lastAttemptAt` 和 `reconcileStatus`。未记录成功时返回 null，失败后保留上次成功时间并按原机制重试。

销售、HR、老板看板与 Work Pulse 的真实租户权限、回调域白名单和平台接替结果需在部署环境确认。
