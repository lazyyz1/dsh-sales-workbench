# M3 手机会话与撤权

任务 03 交付同步的 Node ESM 服务。开发 A 可按下表对接，OAuth 身份交换与 HTTP 登录路由在任务 04 装配。时间字段均为 Unix 毫秒时间戳。

## 会话接口

从 `sales-inbox/modules/auth/mobile-sessions.mjs` 导入 `createMobileSessions({ storage, accounts, now = Date.now, ttlMs = 43200000 })`。`accounts` 使用同一工作台的 `createSalesAccounts` 实例，沿用该实例的 Office 岗位配置。`ttlMs` 是正整数毫秒数。

| 方法 | 参数和返回值 |
| --- | --- |
| `issue(personId, options)` | 返回 `{ token, expiresAt }`。调用方先完成平台身份核验，服务再在写事务内核对当前人员、授权和绑定。 |
| `verify(token)` | 输入原始 token，返回 `{ person, session, actor }`。每次请求调用。返回值供服务端使用。 |
| `revoke(token)` | 主动登出，仅撤销这个 token，返回 `undefined`。未知、过期或重复登出均可安全处理。 |
| `revokePerson(personId, { bindingId } = {})` | 省略绑定时撤销该员工全部手机会话；指定正整数绑定 ID 时只撤销该绑定。返回 `undefined`。 |

企微签发传 `{ sessionKind: 'sales_wecom', bindingId?, corpId?, userId? }`。可传绑定行 ID，也可传一对完整的企业 ID 和成员 ID。传入的每个字段都要与同一条有效绑定相符。飞书看板签发传 `{ sessionKind: 'boss_feishu' }`。

后续路由根据 `session.sessionKind` 限定入口，再用 `canReadOwner(actor, ownerId)` 或 `canWriteOwner(actor, ownerId)` 核对目标。Actor 由现有 `actorContext` 创建，含员工、租户、角色、权限、数据范围、团队和 `assertCurrent()`。异步操作恢复后可再次调用 `actor.assertCurrent()`，使用 `withBrowserWrite` 时存储层在写事务内自动调用它。看板入口按 PC 看板的岗位映射计算 actor。

## 存储与实时校验

| 位置 | 内容与生命周期 |
| --- | --- |
| `documents('sales-accounts', personId).body.mobileSessions[]` | 每条包含 `tokenHash, sessionKind, bindingId, corpId, userId, salesEpoch, credentialEpoch, issuedAt, expiresAt`。飞书会话的三个绑定字段为 `null`。每人两类合计最多 8 条，签发会清理已过期的记录，再按签发顺序淘汰最早的会话。 |
| 同文档的 `sessions[]` | PC 会话。两端在事务内更新各自字段。 |
| `mobile_session_index(token_hash, person_id, binding_id)` | `token_hash` 主键，另按 `person_id` 建索引。迁移 `mobile-session-index-v1` 回填历史文档并安装 INSERT、UPDATE、DELETE 触发器。PC 索引继续读取 `$.sessions`。 |
| `mobile_session_denials(token_hash, expires_at, code)` | 撤权后删除会话和索引，同时留下原哈希、原到期时间和拒绝原因，以便降权后仍返回 403。到期后查询即忽略，下一次签发清理；主动登出也会清理该哈希。 |

Token 由 `dsh_m_` 加 32 个随机字节的 base64url 编码组成。签发只返回一次原串，数据库仅保存其 SHA-256 十六进制摘要。默认有效期 12 小时，校验不续期。

1. 校验 token 格式，通过手机索引定位员工，并在同一 SQLite 快照内核对文档记录。到达 `expiresAt` 即过期。
2. 两类会话都要求人员在职、`sales_removed=0`，且签发时的 `salesEpoch` 和 `credentialEpoch` 与当前手机授权版本一致。
3. 企微必须匹配签发时的绑定行 ID、员工 ID、企业 ID、成员 ID，行状态须为 `active` 且核验状态为 `verified`。同一企微号解绑后重新绑定会获得新的绑定行 ID。
4. 飞书看板使用 PC 的有效看板角色和 `can(actor, 'sales:board:read')`。老板及具备销售看板权限的主管可登录，仅有人事看板权限的人员无法签发。
5. 管理员单号解绑、换绑、最后一个未验证号重选会使原有 PC 凭据版本递增。新审计事件以 `mobileBindingOnly: true` 标记该范围。`accounts.credentialEpoch(id)` 沿用 PC 语义，`accounts.credentialEpoch(id, { mobile: true })` 只计员工级凭据撤销。其他已验证绑定继续使用签发时的原始版本。

## 撤权路径

| 入口或事件 | 手机会话与流 | PC 会话 |
| --- | --- | --- |
| 飞书确认离职，员工级 `revocation.revoke`（包括角色、权限、停用等类型） | 全部撤销 | 沿用员工级凭据清除 |
| `salesRole.remove` 移出销售 | 全部撤销，包括飞书手机看板 | 保留公司会话，销售权限按原版本校验 |
| 普通角色实际变更、首次设团队管理员 | 全部撤销 | 沿用原角色校验；从显式授权角色重设时仍清除 PC 会话 |
| 自助单号解绑、通讯录删除、释放非唯一未验证号、核验降级 | 只撤销对应绑定 | 保留 |
| 管理员解绑或换绑主号、最后一个未验证号重选 | 只撤销释放的绑定，保留其他有效绑定和飞书手机看板 | 依原行为清除该员工 PC 会话 |
| `revokePerson` | 按员工或员工加绑定撤销 | 保留 |
| 手机主动登出、数量上限淘汰 | 只撤销对应 token | 保留 |
| 手机会话到期 | 后续校验返回 401，有截止时间的流到时中断，下一次该员工签发时清理过期会话 | 保留 |
| PC 主动登出、续期、切换销售视图 | 保留 | 只更新对应 PC 会话 |

### 提交后断流

从 `sales-inbox/modules/auth/active-streams.mjs` 导入 `activeStreamsFor(storage)`。同一数据库的服务实例共享进程内注册表。直接用刚通过校验的会话登记，避免在校验和登记之间等待异步工作。

```js
const { person, session, actor } = mobile.verify(token);
const { signal, release } = streams.register({
  personId: person.id, tokenHash: session.tokenHash, bindingId: session.bindingId,
  customerId, expiresAt: session.expiresAt,
});
try {
  await serveStream({ actor, signal });
} finally {
  release();
}
```

`register` 返回 AbortSignal 和幂等的 `release()`。省略 `expiresAt` 时从当前会话读取到期时间。`abort(filter, reason)` 对 `personId, tokenHash, bindingId, customerId` 中给出的字段做交集匹配，拒绝空筛选条件。客户转交可在后续任务中按 `customerId` 登记提交后回调。主动断流限当前进程，多进程间的下一次请求通过 SQLite 实时校验。

`storage.afterCommit(fn)` 接受同步回调。在 `storage.transaction` 内登记的回调按登记顺序于最外层 COMMIT 成功后执行；外层回滚时全部丢弃。嵌套事务共用同一事务，没有独立回滚点。若内层抛错但被外层捕获，最终以外层提交结果为准。事务外登记会立即执行。由外部自行控制 COMMIT 的原始 SQLite 事务通过 `runOn` 接入时，不支持登记此回调。提交后回调抛错时，由可注入的 `log` 记录错误，默认用 `console.error`。其余回调继续执行，事务正常返回原结果。

## 错误契约

签发及校验的业务拒绝抛出 `RequestError`，开发 A 可读取 `status`、`code` 和中文 `message`。

| status | code | 条件 |
| --- | --- | --- |
| 400 | `MOBILE_SESSION_ARGUMENT` | 签发的员工 ID、类型或飞书看板绑定参数不合法 |
| 401 | `MOBILE_SESSION_INVALID` | token 缺失、格式错误、未知、已登出，或记录已被淘汰或清理 |
| 401 | `MOBILE_SESSION_EXPIRED` | 找到会话，但已到期 |
| 403 | `MOBILE_PERSON_INACTIVE` | 员工不存在、非在职或已停用 |
| 403 | `MOBILE_SALES_REVOKED` | 移出销售岗位或销售授权版本改变 |
| 403 | `MOBILE_CREDENTIAL_REVOKED` | 员工级凭据版本改变 |
| 403 | `MOBILE_BINDING_REVOKED` | 绑定缺失、归属或账号不符、解绑或核验状态失效 |
| 403 | `MOBILE_BOARD_FORBIDDEN` | 实时核对未取得销售看板权限 |
| 403 | `MOBILE_ACCESS_REVOKED` | 角色管理或显式员工撤权已撤销会话，或之前取得的 actor 授权已变化 |
