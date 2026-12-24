# 新媒体外部插件接入契约

本契约只覆盖办公平台。独立媒体服务不加载任何销售代码、工作台数据库或销售凭据。未启用时不发布媒体岗位、不启动投递循环、不创建新表。生产入口需要独立 HTTPS 来源、持久状态文件、Caddy 的逐请求鉴权和媒体服务自身的权限校验。域名与岗位示例不代表正式授权。

## 会话与导航

1. 已登录办公员工的浏览器使用 GET /office-api/media-entry。成功只返回 `{"visible":true}` 或 `{"visible":false}`。未登录 401，停用 404。个人 Harness 的身份键只含原有岗位。侧栏加载时、重新聚焦及可见时每 30 秒复核，路由即时独立复核。纯媒体员工不启动个人 Harness。原销售会话的短时容错不用于媒体鉴权。
2. 办公域 GET /media 复查飞书会话与资格。主部门必须属于核准范围、任期一致且未过期，媒体登录须通过通讯录刷新。兼职部门不放行。销售超管入口与媒体管理分开，默认不发 access_admin、不授予任何资金权限。旧的同域转发仅供兼容性测试。生产不得省略 OFFICE_MEDIA_STATE_FILE 或 OFFICE_MEDIA_PUBLIC_ORIGIN。
3. 网关向媒体 POST /internal/media/v1/session-exchange。沿用已签名的 v1 主体。媒体返回 token、expiresAt（毫秒）和 ssoTicket。网关只在内存中按摘要保存相应会话索引及短票索引，各限 4096 条。浏览器通过一次性 302 跳转消费短票。媒体 Cookie 限媒体主机。禁止记录票据、Cookie、身份断言和密钥。
4. 媒体子域由 Caddy 先向办公网关发起回环鉴权，成功才把原请求送到媒体 API。网关经 Core 验证当前在职状态、办公登录、任期、授权版本、会话版本、角色及启用批次。仅身份检查经过 Core，媒体正文与视频不经过销售服务。会话检查并发上限 24，超出或上游失败拒绝媒体请求。无效会话的 HTML 导航重新进入办公登录，接口返回 401。关闭返回 503。网关重启或索引被淘汰时重新换票。
5. 媒体方仍负责直接会话失效、停流及内部操作权限。网关检查不能代替媒体库自身撤权、撤销正在运行的任务和已建立的长流。

## 新媒体组需要接入的接口

**主动复核和返回菜单。** 媒体 API 用已有服务身份 POST /internal/office/v1/media/session-check。仅本机服务通道，Content-Type 为 application/json，x-office-service 为 media-api，Authorization 为 Bearer 加独立 API 凭据，禁止携带浏览器 Cookie、Origin 或业务代理头。请求取自已验签的换票主体，字段必须完整。

```json
{"tenantId":"example","personId":"P-example","employmentEpoch":0,"grantVersion":1,"sessionId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","sessionVersion":1}
```

有效返回 `{"status":"VALID","navigation":{"sales":true,"boss":false}}`。只显示值为 true 的入口。销售使用办公域 /?sales-entry=workbench，看板使用办公域 /boss-board。看板仅认同公司且 employeeRoles 明确授予的 boss。不得根据媒体岗位推断。INVALID、UNAVAILABLE、超时或其他异常均不放行。不传原始办公登录信息。原 /internal/office/v1/authority-check 仍用于操作授权，不能据此替代当前会话检查。

**异步失效事件。** 媒体实现后单独启用 OFFICE_MEDIA_SESSION_EVENTS。Core 向 /internal/media/v1/session-revocations 以现有独立事件签名和 x-office-assertion 发送以下正文。只撤销对应会话，不修改雇佣关系、业务岗位或其他设备。签名绑定方法、路径、主体、受众、正文摘要、时间及唯一请求标识。

```json
{"schemaVersion":1,"eventType":"office.session-revoked","eventId":"example-uuid","tenantId":"example","personId":"P-example","employmentEpoch":0,"occurredAt":"2026-12-23T01:00:00.000Z","pluginId":"media","sessionId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","sessionVersion":1}
```

按 eventId 幂等，HTTP 200 回执中 eventId、employmentEpoch 必须原样返回，status 使用 applied、already_converged 或 ignored_stale_epoch。失败退避重试，冲突转人工。办公退出不等待远端。停用期间仍在本地保存离职撤权，暂停外发，恢复后补送。过期、挤出及其他注销由会话复核立即拒绝，后台每秒最多核查 32 个上次检查超过 30 秒的会话。未启用异步通知期间仍必须使用入口复核。

## 管理与隔离

持久开关模式默认不显示手工授权按钮。只有另行启用 OFFICE_MEDIA_MANUAL_GRANTS 且具有销售超管管理会话时，才可在原员工管理接口读写媒体授权，详见 [办公身份契约](office-feishu-identity.md)。媒体服务的默认业务岗位和金额权限须另行核准。

## 本地只读摘要与待办

独立媒体端提供 `GET /media/api/v1/workbench/brief`，只查询当前员工可见范围。办公侧 `registerMediaBrief` 只用于已绑定当前会话的工具宿主。默认不注册，独立开关关闭后拒绝在途结果。宿主需提供按当前会话取得的服务端绑定，负责实时复核和同源读取。禁止给模型提供票据、员工参数、任意 URL 或写操作。

只读结果只保留版本、统计时间、本人范围、状态、作品和待办总数、固定入口及最多 20 条授权作品的编号、版本、播放量与待办类型。未授权、失联、会话变化或字段不合规时拒绝返回。此工具不将老板岗位映射为媒体阅读权限，不在销售个人实例自动加载。单独关闭工具不影响媒体业务。

本地组合测试需要将 `MEDIA_TEST_ROOT` 指向兼容的媒体端隔离目录。基础联调使用 `tests/office-media-joint.mjs`，摘要验证使用 `tests/office-media-brief-joint.mjs`，后者需要已安装的本地 Harness 工具库和支持上述摘要接口的媒体版本。示例配置未挂入生产反向代理，也没有启用服务或授予正式岗位。
