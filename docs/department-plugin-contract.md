# Boss Board v1 部门插件接入

人事插件运行在独立的进程，管理自己的数据库。销售工作台向配置好的部门地址发起快照读取。双方使用同一个租户下的人员 ID `personId` 对齐出勤。请在 HR 数据库中维护 `tenantId + personId` 的映射，并在查询时同时约束租户和人员范围。

## HTTP 请求

`POST /internal/boss-board/v1/departments/hr/snapshot`

工作台发送 `Authorization: Bearer <JWT>`、`Content-Type: application/json`、`Accept: application/json` 和 `X-Request-Id`。请求体只包含以下字段。部门可用请求 ID 关联服务日志。

```json
{
  "schemaVersion": 1,
  "tenantId": "tenant_demo",
  "range": "week",
  "timezone": "Asia/Shanghai",
  "from": "2026-11-23",
  "to": "2026-11-27",
  "asOf": "2026-11-27T08:00:00.000Z",
  "scope": "ALL",
  "personIds": ["P-demo-01", "P-demo-02"]
}
```

| 字段 | 约束 |
| --- | --- |
| `schemaVersion` | 数字 `1` |
| `tenantId` | 工作台从登录身份取得的租户标识，最长 128 字符 |
| `range` | `today`、`week` 或 `month`。区间起点分别是今天、本周一、本月第一天 |
| `timezone` | 业务时区，例如 `Asia/Shanghai`，最长 80 字符 |
| `from`、`to` | 业务日，格式为 `YYYY-MM-DD`。区间包含两端 |
| `asOf` | 快照截止时刻。ISO 日期时间，带时区 |
| `scope` | `SELF`、`TEAM` 或 `ALL` |
| `personIds` | 已授权人员 ID，按字典序排列并去重。每项最长 128 字符，最多 5,000 项 |

请求体上限为 512 KiB。即使范围为 `ALL`，查询仍须限于这次传入的 `personIds`。用部门自己的有效凭证访问数据库。工作台发送的数据只有业务范围与人员 ID。

## 验证调用方

工作台用 Ed25519 私钥签发 JWT。头部使用 `alg: "EdDSA"` 和 `kid`，声明包括 `iss`、`aud`、`iat`、`exp`、`tenantId`、`permission`、`department`、`bodySha256`。`permission` 固定为 `boss-board:snapshot:read`，`department` 固定为接收方的注册 ID。有效期最长 60 秒。按租户和签发方配置可信公钥，`kid` 用于选取该租户的公钥。服务端应同步时钟。

接收方可复用工作台导出的验证函数。读取最多 512 KiB 的原始请求字节，保留为 `Buffer`，验证通过后使用函数返回的 `query`。摘要是原始字节的 SHA-256 小写十六进制值，包含原始 JSON 的空白和字段顺序。

```js
import { verifyDepartmentSnapshotRequest } from 'dsh-sales-inbox/department-http-provider';

function authenticate(request, rawBody, deployment) {
  return verifyDepartmentSnapshotRequest({
    authorization: request.headers.get('authorization'),
    body: rawBody,
    issuer: deployment.workbenchIssuer,
    audience: deployment.hrAudience,
    tenantId: deployment.tenantId,
    department: 'hr',
    keyFor: kid => deployment.trustedPublicKeys.get(kid),
  }).query;
}
```

凭证、签名、租户或正文校验失败时返回 HTTP 401。调用方身份有效但服务端权限策略拒绝时返回 HTTP 403。多租户部署需要从服务端可信配置选择租户、签发方和公钥，再验证签名与正文。密钥轮转时可短时保留旧 `kid` 的公钥，等待已签发的令牌到期。

## HTTP 响应

成功处理请求时返回 HTTP 200 和 `Content-Type: application/json`。以下七个顶层字段必填。每层对象都采用封闭字段集合，额外属性会使工作台拒绝整份快照。

```json
{
  "schemaVersion": 1,
  "department": "hr",
  "status": "ok",
  "watermark": "2026-11-27T07:58:00.000Z",
  "coverage": { "sampleSize": 2 },
  "metrics": [
    {
      "metricId": "hr.present",
      "value": 1,
      "label": "已出勤",
      "unit": "人",
      "sampleSize": 2,
      "definition": "截至快照时已出勤的人数",
      "note": "",
      "tone": "good"
    }
  ],
  "members": [
    { "personId": "P-demo-01", "attendance": "present" },
    { "personId": "P-demo-02", "attendance": "leave" }
  ]
}
```

- `department` 必须等于注册 ID。 `status` 可为 `ok`、`delayed`、`unconfigured` 或 `forbidden`。
- `watermark` 表示数据覆盖到的时刻，须为带时区的 ISO 日期时间或 `null`，时间不得晚于 `asOf`。 `coverage.sampleSize` 为非负安全整数。
- `metrics` 最多 100 项。必填 `metricId` 和 `value`。ID 唯一，匹配 `^[a-z][a-z0-9_.-]{0,59}$`。值为有限数字或 `null`。 `label`、`unit`、`definition`、`note` 可选，各最多 120 字符。 `sampleSize` 可选，为非负安全整数。 `tone` 可选，可为 `neutral`、`good`、`warning`、`danger`。
- `members` 最多 5,000 项。每项只含 `personId` 和 `attendance`。ID 唯一且必须来自本次请求。出勤状态可为 `present`、`late`、`absent`、`leave`、`off-duty` 或 `unknown`。
- `unconfigured` 和 `forbidden` 推荐直接返回空数组、`watermark: null` 和 `coverage: { "sampleSize": 0 }`。工作台会将这两类响应规范化为空卡片。

`members[].attendance` 始终表示业务时区下 **`to` 当天截至 `asOf`** 的结果。周报和月报可以在 `metrics` 汇总整个区间，但成员行仍使用 `to` 当天的出勤。缺失或未匹配人员显示 `unknown`。工作台按 ID 合并，并且只更新销售成员行的 `attendance` 字段。

## 超时、缓存和降级

- 部门 HTTP 读取与响应解析共用 800 毫秒预算，平台还有 1,500 毫秒上限。工作台拒绝重定向。
- 服务端按租户、部门、版本、时区、周期、日期窗口、规范化人员名单和权限版本隔离缓存。授权发生在缓存读取前。快照生成时刻和水位必须早于或等于本次 `asOf`。
- 30 秒内复用新鲜结果。同键并发读取共享进行中的请求。限流、服务端错误、超时、网络或结构校验失败时，最近 5 分钟内仍可用的快照显示 `delayed` 并保留原水位。没有快照时显示空的 `delayed` 卡片。HTTP 401/403 会清掉相关缓存并显示 `forbidden`。
- 销售专属接口 `GET /api/boss-board/v1/departments/sales` 和 `GET /sales/team-api/boss-board-sales` 只算销售。出勤来自相同租户、权限范围、人员名单和 **`to` 业务日** 的 HR 缓存。缓存未命中时立即显示 `unknown`。完整看板请求会填充 HR 缓存。

## 工作台配置与联调

在测试实例的服务端配置添加 `departmentHttp`。配置固定的完整 HTTPS 地址和工作台进程中的私钥环境变量名。环境变量值为完整 PKCS#8 PEM。程序化注册也可调用 `createHttpDepartmentManifest(settings, options)`，传入私钥对象，并把返回的 manifest 加入 `departmentManifests`。

```json
{
  "departmentHttp": [
    {
      "id": "hr",
      "name": "人事",
      "url": "https://hr.office.example/internal/boss-board/v1/departments/hr/snapshot",
      "permission": "hr:board:read",
      "issuer": "sales-workbench-dev",
      "audience": "hr-snapshot-dev",
      "kid": "dev-2026-11",
      "privateKeyEnv": "DSH_HR_SNAPSHOT_PRIVATE_KEY"
    }
  ]
}
```

注册函数自动填入 `storageScope: "hr"`、`compatPlatformVersion: "1.0.0"` 和 `bossBoardProvider.schemaVersion: 1`。本机联调可在该项显式设 `allowLoopbackHttp: true`，并使用 `http://127.0.0.1:<端口>/internal/boss-board/v1/departments/hr/snapshot`。部署时使用工作台信任其证书的 HTTPS 服务，将 Ed25519 公钥配置在 HR 服务端。

用独立测试租户和 Ed25519 测试密钥联调。先调用销售专属看板，检查成员出勤为 `unknown` 且 HR 请求计数为零。再请求完整看板 `?range=week`，核对请求签名、人员范围和 `to`，随后请求销售专属月看板验证缓存融合。测试过期签名、改动正文、额外响应字段、超时、HTTP 503 和 HTTP 403。仓库回归测试可运行 `node --test --test-isolation=none tests/department-http-provider.test.mjs`。


---

## 独立「老板看板」插件（`dsh-boss-board`）扩展能力

老板看板已独立拆分为 Harness 侧栏插件 `dsh-boss-board`，提供统一的顶部部门切换外壳与健康查询接口，同时支持各部门业务负责人**完全自主设计自己部门的前端看板页面**。

### 1. 部门接入健康清单（不触发快照扇出）

- `GET /api/boss-board/v1/departments`
- 返回当前账号可见的部门清单及其运行状态：

```json
{
  "schemaVersion": 1,
  "asOf": "2026-11-27T09:00:00.000Z",
  "departments": [
    { "id": "sales", "label": "销售", "status": "ok", "latencyMs": 148, "watermark": "2026-11-27T08:58:00.000Z", "cacheAgeMs": 3200 },
    { "id": "hr", "label": "人事", "status": "unconfigured", "latencyMs": null, "watermark": null, "cacheAgeMs": null }
  ]
}
```

### 2. 前端部门视图插槽（由部门负责人自由定制页面）

如果只接入后端快照接口，老板看板会自动使用内置的默认指标与成员视图渲染。当部门业务负责人希望按本部门信息层级自由设计专属前端页面时，只需在自己插件的前端脚本中注册自定义视图：

```js
// 方式一：调用全局注册器（支持早于或晚于 dsh-boss-board 加载）
window.__DSH_BOSS_BOARD__?.registerDepartmentView('hr', {
  label: '人事',
  order: 20,
  render({ range, period, timezone, data, board, loading, refresh, onNavigate }) {
    // 返回 React Element，100% 自主控制布局、图表、筛选与交互
    // 顶部「今天 / 本周 / 本月」切换与部门切换条由老板看板外壳统一提供
  },
});

// 方式二：派发自定义事件（无加载顺序依赖）
window.dispatchEvent(new CustomEvent('dsh-boss-board:register-view', {
  detail: { id: 'hr', label: '人事', render(props) { /* ... */ } },
}));
```

- 每个自定义部门视图均由外壳包裹独立的 React `ErrorBoundary`：**人事/拍剪等前端异常不会影响销售看板或其他部门**，用户可一键退回默认视图。
- 跨插件跳转请使用结构化白名单钻取（`onNavigate({ target: 'sales.customer', ref: '...' })`），禁止直接拼装任意外部 URL。

### 3. HR 只读人员映射导出（`GET /sales/team-api/hr-people-map`）

用于 HR 服务同步 `boss_board_person_links(tenant_id, person_id, employee_id)`，避免手工按姓名对照：

- **鉴权**：仅允许已登录且具备 `hr:people:read`（`hr_admin`）或 `people:manage`（`boss` / `admin`）权限的账号调用；普通销售、销售主管返回 `403`，未登录返回 `401`，非 `GET` 返回 `405`。不需要绑定企业微信销售账号。
- **数据最小化与租户隔离**：仅返回当前同一飞书企业租户下 `status = 'active'` 的最小字段，不返回 `open_id`、企微账号或任何销售客户数据。

```json
{
  "tenantId": "194626b1f988dcaf",
  "people": [
    {
      "personId": "P-bc9421a0-cbd8-4a46-9081-2770fde09e47",
      "feishuUserId": "af672c9g",
      "feishuUnionId": "on_9705371497a61195877976febea65294",
      "status": "active"
    }
  ]
}
```
