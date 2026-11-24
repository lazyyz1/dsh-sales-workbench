# R4 前后端接口约定（前端由 Claude 实现，后端由 Codex 实现）

所有接口返回 JSON，`cache-control: no-store`。团队页路径前缀 `/sales/team-api/`（需团队会话）；Harness 内管理页用同名的 `/api/sales/<name>`（沿用现有 connection.fetch 注册方式，身份为 manager）。下文写团队页路径，Harness 侧同名。除特别说明，**只有 admin 可调用**，其他角色返回 403 `{ error, code: 'ADMIN_ONLY' }`。错误统一 `{ error: '中文说明', code: 'UPPER_SNAKE' }`。

## 1. 会话信息（所有登录用户）
团队页 `GET customers`（团队页启动和刷新时调用）的返回体增加下面三个字段：
```json
{ "sandbox": true, "role": "admin|sales|manager", "setupComplete": false }
```
Harness 侧新增 `GET /api/sales/session-info` 返回同样三个字段。

## 2. 设置向导
### `GET setup`
```json
{
  "overall": "ok|warn|error|todo",
  "sandbox": false,
  "steps": [
    {
      "id": "feishu|wecom|tables|notify|model|staff",
      "title": "公司飞书",
      "status": "ok|warn|error|todo",
      "summary": "一句话状态",
      "fields": [
        { "key": "appId", "label": "App ID", "type": "text|secret|select|time|number|toggle",
          "value": "明文值；secret 类型永远是 { \"set\": true|false }",
          "options": [{ "value": "", "label": "" }], "help": "大白话说明", "required": true }
      ],
      "copy": [{ "label": "登录回调地址", "value": "https://..." }],
      "checks": [
        { "id": "token", "label": "能取到访问凭证", "status": "ok|warn|error|todo",
          "message": "结果说明", "fix": "怎么处理（可选，可含后台菜单路径）" }
      ],
      "actions": [{ "id": "provision-tables", "label": "自动创建表格" }]
    }
  ]
}
```
步骤内容（字段 key 由后端定，前端只按 `fields` 渲染）：
- `feishu`：应用凭据；checks：取 token、本公司租户、登录回调可用；copy：登录回调地址。
- `wecom`：corpId、客户联系 secret、自建应用 agentId/secret（可选）；checks：token、可信 IP、成员客户联系权限（`message` 列出无权限成员姓名，`fix` 给企微后台路径）；copy：当前出口 IP、回调地址（上云后用）。
- `tables`：checks：客户主表、人员日报表、首响字段是否存在且字段齐全；actions：`provision-tables`。
- `notify`：工作时段、梯度分钟、通知开关、播报群；actions：`list-groups`；checks：机器人在群里、发消息权限。
- `model`：API key、模型名；checks：一次测试调用。
- `staff`：无字段；copy：员工登录链接；`qr`：登录链接二维码的 SVG 字符串（字段名 `qr`，放在 step 顶层）。

### `POST setup`
请求体：
- `{ "action": "save", "step": "feishu", "values": { "appId": "...", "appSecret": "..." } }`：secret 字段传空字符串或不传表示不修改。返回更新后的单个 step。
- `{ "action": "check", "step": "wecom" }`：执行检测，返回更新后的单个 step（checks 已刷新）。
- `{ "action": "provision-tables" }`：返回 `tables` step。
- `{ "action": "list-groups" }`：返回 `{ "groups": [{ "chatId": "oc_...", "name": "..." }] }`。
- `{ "action": "select-group", "chatId": "oc_..." }`：返回 `notify` step。
检测类动作可能耗时，最长 20 秒；超时返回 step，对应 check 为 `error` 且 message 为「检测超时，请重试」。

## 3. 测试实例
### `GET sandbox-log?limit=50&before=<id>`
```json
{ "enabled": true, "allowReads": false, "allowModel": true,
  "entries": [{ "id": "num", "at": "ISO", "target": "feishu|wecom|model",
                "action": "发消息|写表格|...", "summary": "一句话", "payload": {} }],
  "next": "id 或 null" }
```
未开启测试实例时 `enabled: false, entries: []`。

## 4. AI 影子模式
### `GET ai-shadow`
```json
{ "mode": "shadow|auto", "since": "ISO", "autoEnableThreshold": 0.9, "autoEnable": false,
  "stats": {
    "communication": { "judged": 0, "reviewed": 0, "agreed": 0, "rate": null },
    "appointment":   { "judged": 0, "reviewed": 0, "agreed": 0, "rate": null },
    "diagnosis":     { "judged": 0, "reviewed": 0, "agreed": 0, "rate": null },
    "grade":         { "judged": 0, "reviewed": 0, "agreed": 0, "rate": null }
  },
  "daily": { "limit": 500, "used": 0, "paused": false, "pausedUntil": null } }
```
`rate = agreed / reviewed`，`reviewed` 为 0 时为 null。
### `POST ai-shadow`
`{ "action": "set-mode", "mode": "auto|shadow" }`、`{ "action": "set-auto-enable", "enabled": true, "threshold": 0.9 }`，返回同 GET。

## 5. 日报和客户卡里的 AI 建议（所有有权限的人）
**沿用现有字段，不新增平行结构**：日报核对项（沟通 / 预约 / 诊断）现在已有 `suggestion`（AI 结果，含 status / reason / evidence），客户卡等级已有 `automaticGrade`。改动只有：
- `suggestion` 增加 `confidence`（`high` / `medium` / `low`）；客户卡的 `automaticGrade` 同样增加 `confidence`。
- 每个核对项增加 `source`：`ai-shadow`（影子模式下的 AI 建议，未写入业务事实）/ `system`（自动写入的系统判定）/ `manual`（人工确认）/ `pending`（无结果）。
- 影子模式下，统一分析产出的建议直接出现在 `suggestion` 里，前端不需要再点「AI 核对」。
- 确认请求（现有 `communication-confirm` / `appointment-confirm` / `diagnosis-confirm` 及等级确认）增加可选字段 `aiVerdict: 'adopt' | 'override'`。**现有的 `decision` 字段继续表示确认的结果值，不要改它的含义。** 不传 `aiVerdict` 时，后端按「提交值是否等于 `suggestion.status`」自动判断，用于一致率统计。

## 6. 员工引导状态（所有登录用户）
### `GET onboarding`
```json
{ "steps": [
  { "id": "feishu",    "status": "done" },
  { "id": "wecom",     "status": "done|todo|error", "message": "" },
  { "id": "collector", "status": "done|todo|error", "message": "", "download": "/sales/team-api/collector?download=1" },
  { "id": "ready",     "status": "done|todo" } ] }
```
`collector` 的状态来自 R3 的设备与采集状态（有已配对且最近 10 分钟成功上报的设备即为 done）。
