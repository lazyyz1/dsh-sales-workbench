# 手机端客户接口（M4）

开发 A 的网关应将下表路径和 `Authorization: Bearer <token>` 转发给销售核心，并保留查询串、请求方法、JSON 类型、响应状态码和 `Cache-Control: no-store`。客户接口使用任务 03/04 签发的 `sales_wecom` 会话，企业身份取自已核验的绑定。五个接口均返回 JSON。

| 方法与路径 | 查询参数或 JSON 请求体 | 200 返回 | 主要错误 |
|---|---|---|---|
| `GET /sales/m-api/customers` | 可选 `bucket, stage, grade, q, cursor, limit, asOf` | `{asOf, counts, items: Card[], nextCursor}` | 400 `INVALID_ARGUMENT / CURSOR_INVALID` |
| `GET /sales/m-api/customers/by-external` | 必填 `corpId, externalId`，按 `weComCustomerId` 定位 | `Detail` | 400 `INVALID_ARGUMENT`，404 `CUSTOMER_NOT_FOUND` |
| `GET /sales/m-api/customers/:id` | 路径中的客户 ID | `Detail` | 404 `CUSTOMER_NOT_FOUND` |
| `POST /sales/m-api/customers/:id/crm` | `{version, patch}` | `{version, customer: Card}` | 400 字段或组合无效，404 超出范围，409 版本或业务冲突，413 体积超限 |
| `POST /sales/m-api/customers/:id/crm/suggestion` | `{version, decision, signature, wakeAt?, dealId?}` | `{version, customer: Card}` | 同上，另有 409 `NO_SUGGESTION / SUGGESTION_CHANGED` |

## 列表与翻页

- 列表取同一企微主体下已迁移的正式客户，按现有负责人读取权限过滤。销售查看本人客户，具有团队权限的主管可查看本团队客户。缺少企微主体、尚未迁移的客户均从列表排除。
- `stage` 支持 `new / contacting / proposal / appointed / sleeping / lost / won`。`grade` 支持 `S / A / B / C / pending`，取 `sabcGradeView` 的显示等级，包括 AI 等级的时间衰减。`q` 最长 40 个 Unicode 码点，在客户称呼、企微名称和企微备注中查找子串，忽略空白和大小写。
- `counts` 始终含 `P0_URGENT / P1_OVERDUE / P1_DUE / P2_WAITING / P3_CLOSED` 五个整数，包含零值。`stage / grade / q` 同时影响计数和列表；`bucket` 只筛选列表。空的文本筛选项按未筛选处理。
- `items` 依次按上述分组顺序、业务到期日升序、最近来信时间降序、客户 ID 升序排列。日期和来信时间的空值排在同组有值之后。
- 首次请求省略 `asOf` 和 `cursor`。服务器返回 UTC ISO 时间戳 `asOf`，按该时刻的上海业务日分组。后续请求带回 `nextCursor` 及原筛选条件和页大小，也可原样带回 `asOf`。末页的 `nextCursor` 为 `null`。
- `limit` 默认 20，正整数超过 50 按 50 处理。重复、未知或非法查询参数返回 400。切换员工、企业、筛选条件、页大小或刷新时间时，从第一页重新请求。
- 游标使用工作台数据目录内 SQLite 保存的随机密钥进行 HMAC-SHA256 签名，绑定员工、企业、归一化的查询及末条排序键，自首页 `asOf` 起超过 24 小时失效。分页固定分组和评级使用的时钟，各页仍读取当时有效的权限、聊天和客户状态。

## 客户卡与详情

`Card` 沿用 `crmCardView`，字段为 `id, name, ownerId, stage, terminalType, terminalReason, wakeAt, nextFollowAt, nextStep, grade, tags, contactRestricted, aiPendingSuggestion, actionBucket`。`grade` 是 `{grade, decayed}`。`actionBucket` 含 `bucket, reason, dueDate, evidenceCoverage`，限制联系时另有 `contactRestricted: true`。

`Detail` 结构为 `{version, customer, evidenceCoverage}`。`customer` 在卡片字段上增加 `source, enteredAt, wecom: {corpId, externalId}, events`。`events` 取按 `at` 倒序的最近 20 条有效、未撤销时间线，每条仅含 `type, at, text, actor`，文本沿用现有联系方式脱敏规则。`evidenceCoverage` 沿用分组证据口径，有聊天为 `chat`，无聊天为 `none`。

## 写入与错误处理

- 写入使用 `Content-Type: application/json`。请求体上限为 16 KiB（16,384 字节）。`version` 使用详情或最近成功写入返回的整数版本。
- `patch` 支持 `stage, terminalReason, wakeAt, nextFollowAt, nextStep, tags, sabcGrade, gradeReason, dealId`。省略字段保留原值，切换阶段时遵循 CRM 联动规则。传 `null` 可清空计划日期、唤醒日、下一步、结束原因或标签，仍须满足当前阶段约束。日期使用上海业务日 `YYYY-MM-DD`。人工定级只允许 S/A/B/C。成交传非空的已登记 `dealId`。
- `decision` 为 `accept` 或 `dismiss`，`signature` 取当前卡片的 `aiPendingSuggestion.signature`。采纳休眠建议可传 `wakeAt`，采纳成交建议需传 `dealId`。忽略建议保留原阶段及计划。
- 通用错误体为 `{error, code?}`。命令有业务码时保留原码；命令只有中文错误说明时读取 `error`。

| HTTP 状态 | 错误码 | 客户端处理 |
|---|---|---|
| 400 | `INVALID_ARGUMENT` 或命令错误说明 | 检查查询、JSON、版本类型或补丁字段 |
| 400 | `CURSOR_INVALID` | 清空游标和 `asOf`，重取首页 |
| 401 / 403 | 手机会话模块的原码 | 登录过期或登出后重新登录；撤权或绑定失效时重新核对授权 |
| 403 | `MOBILE_SCOPE_FORBIDDEN` | 有效的 `boss_feishu` 会话进入客户接口，需要企微销售会话 |
| 404 | `CUSTOMER_NOT_FOUND` | 客户缺失或超出可见范围时展示同一提示 |
| 405 | `METHOD_NOT_ALLOWED` | 核对请求方法 |
| 409 | `VERSION_CONFLICT` | 另有顶层 `version`。重新读取详情后提示“客户已被更新，已刷新”，由用户确认下一次写入 |
| 409 | `CRM_NOT_MIGRATED / DEAL_REQUIRED / CONTACT_RESTRICTED` | 分别表示客户待迁移、需先登记成交、限制联系不能排计划 |
| 409 | `NO_SUGGESTION / SUGGESTION_CHANGED` | 刷新详情，获取当前建议 |
| 409 | 仅命令错误说明 | 例如已结案客户安排跟进，展示命令返回的 `error` |
| 413 | `BODY_TOO_LARGE` | 缩小请求体 |
