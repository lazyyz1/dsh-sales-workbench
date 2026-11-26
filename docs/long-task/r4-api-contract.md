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
  { "id": "installer", "status": "done|todo|error", "availability": "not-published", "action": null },
  { "id": "collector", "status": "done|todo|error", "message": "", "action": null },
  { "id": "ready",     "status": "done|todo" } ] }
```
开通进度使用当前确认设备的首次同步回执。设备是否离线由设备管理单独展示。

## F1 补充

以下字段用于 F2 更新人员、设置向导和员工引导。登录、企微选择和「确认这台电脑」由团队入口页面处理。

| 接口 | F1 字段与行为 |
| --- | --- |
| `GET /sales/team-api/wecom-status` | `enabled` 表示可扫码。`selectionEnabled` 表示已配置企微客户联系凭据。`bindingStatus` 为 `todo`、`pending-verify`、`verified` 或 `mismatch`，附 `message`。`linked` 在已选择、待核验或核验不一致时也为 true。`wecomName` 是绑定的企微成员名称。配置扫码时优先显示扫码，同时允许选择。 |
| `GET /sales/team-api/wecom-members` | `{ members: [{ userId, name, selectable }] }`。需要本公司飞书会话，限未绑定或核验不一致时读取。企微成员清单和姓名缓存 10 分钟，每次读取实时计算占用状态。未登录占位人员对应的成员可选。 |
| `POST /sales/team-api/wecom-select` | `{ userId }` → `{ ok: true, bindingStatus: 'pending-verify' }`。账号已被他人绑定返回 409。错选后可选同一成员重新核验，或选择其他成员。改选时旧成员的客户仍归旧人员记录，设备恢复到待核验。 |
| `GET /sales/team-api/customers` | 增加 `wecomBindingStatus` 和可选的 `wecomMessage`。未绑定返回 409。已选、待核验及核验不一致的员工可打开工作台，客户数据与业务写入在核验通过后开放，受限接口返回 403 `WECOM_VERIFICATION_REQUIRED`。 |
| `GET /sales/team-api/people` | 每个人员增加 `wecomUserId`（字符串或 null）、可选 `wecomName`、`wecomBindingStatus`、可选 `wecomMessage`。 |
| `POST /sales/team-api/people` | 管理员可提交 `{ action: 'confirm-wecom', id }`，人工核验直接标记为 `verified` 并记审计。沿用 `{ action: 'rebind', id, userId }` 和 `{ action: 'unbind', id }`。改绑为 `verified`，解绑为 `todo`。 |
| `GET /sales/team-api/customers`、`GET /api/sales/session-info` | `setupComplete` 需要公司飞书、企业微信、飞书表格的对应检测都为 `ok`，且采集助手有可用的安装入口。通知和模型是选做项。必做项配置变化或同步器报告可信 IP 拒绝时重新判定。 |
| `GET setup`、`POST setup` | `staff.copy` 提供「员工安装链接」「办公室根证书指纹」「安装文件 SHA-256」。`staff.qr` 对应 HTTP 安装链接。`staff.checks` 含 `installer`、`package`。`wecom.checks` 的 `ip` 会实时显示同步器的 60020 拒绝状态与后台路径，`wecom.copy` 的「当前出口 IP」可复制识别到的地址。 |
| `GET /sales/team-api/notification-status` | 既有通知台账增加 `type: 'trusted-ip-changed'`，对应管理员飞书通知，`lead` 为 IP，`batch` 为变化事件 ID。`channel` 为 `feishu`，通知关闭时为 `dry-run`。 |

`GET onboarding` 仍返回 `{ steps }`，每步都有 `id`、`status`、`message` 和 `action`。完成、等待自动核验或没有可用操作时 `action` 为 null。安装步骤额外返回 `availability`。下载动作含格式、文件名、版本、发布包大小及同源 URL。浏览器直接访问该地址，服务端只在安装包通过校验后发送附件响应头。

| 步骤 | 状态 | 可能的 `action.type` |
| --- | --- | --- |
| `feishu` | `done / todo` | `login` |
| `wecom` | `todo / pending-verify / verified / mismatch` | `choose-wecom`，跳转后按配置显示扫码或选择 |
| `installer` | `done / todo / error` | `prepare-install` 准备本次会话的单文件 CMD，`download` 下载 CMD 或 ZIP，`navigate` 打开内网安装说明 |
| `collector` | `done / todo / error` | `pair` 或 `choose-wecom` |
| `ready` | `done / todo` | null |

带 `?collectorPair=<id>` 可检测配对请求并给出 `pair` 动作。确认后浏览器保存这台电脑的标识，并用 `?device=<id>` 读取属于当前员工的设备状态。开通需要企微绑定为 `verified` 和这台电脑的首次成功回执，有效读取得到零条新增消息也算成功。其他设备的回执不会完成当前浏览器的首次开通。短时离线在「设备管理」展示，已完成的开通状态保留。`GET collector` 返回当前员工自己的设备与安装就绪状态，`POST collector { action: 'revoke', id }` 仅能解除当前员工名下设备。

支持同页安装的发布包在清单中标记 `inlineInstaller: 1`。`POST collector { action: 'prepare-install' }` 返回当前飞书会话专用的安装标识和同源 CMD 下载地址。原页面以 `onboarding?install=<id>` 轮询进度。采集助手启动后报告电脑名，页面提交原有 `pair` 动作确认本机，收到首次成功同步的回执后进入工作台。安装等待和确认限发起安装的同一登录会话，仍保留 ZIP 下载入口。

员工开通直接核对本机与工作台的企微身份。能识别到一致的企业成员 ID 时直接验证。只能识别显示名时，助手上报姓名、公司及本机账号指纹，员工核对后通过 `POST collector { action: 'confirm-account', id, challenge }` 确认该来源。设备所属员工、来源和确认记录均匹配后才允许同步。管理员日常通过「人员离职」停用账号，工作台撤回该员工的会话和设备权限，并保留原客户档案供交接。

「采集本机企微」通过 `POST collector { action: 'request-sync', id }` 向当前员工指定的在线设备派发请求。页面从设备状态读取这次请求的排队、运行和结果。只有该设备实际开始采集并上报核验后的成功回执，页面才显示本次同步完成。

安装页为同网段独立 HTTP 入口，仅接受 `GET/HEAD /install` 和 `GET/HEAD /install/download`，响应无 Cookie。新安装包使用 `collector-device` 的 `begin`，体为 `{ action: 'begin', nonce, name }`。返回一次配对 ID。浏览器登录、绑定企微后沿用 `GET collector?pair=<id>` 与 `POST collector { action: 'pair', id }` 确认。助手凭本地保存的 nonce 调用 `claim` 取得既有格式的设备令牌，配对请求有效期 15 分钟。旧包带配对码的调用方式继续有效。
