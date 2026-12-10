# Batch 1 第二项 · 快速补记 / 粘贴入跟进

本地联调基线为 `integration/sales-rebuild` 的 `dfb85cb` 加本次工作区修改。接口已接入移动网关和客户详情后端。服务器部署及线上联调待后续执行。

## 请求

`POST /sales/m-api/customers/:id/quick-note` 使用与客户详情相同的移动 Bearer 会话，提交 `application/json`。移动端和 PC 侧边栏共用此入口，PC 沿用现有换票流程。请求体上限为 16 KiB。

| 字段 | 类型 | 约定 |
| --- | --- | --- |
| `version` | 必填整数 | 取自最新客户详情，与标签写入共用客户版本。 |
| `text` | 必填字符串 | NFKC 归一化、去首尾空白后，最多 2000 个 Unicode 码点。纯标签补记传空字符串，至少选一个标签。 |
| `quickTags` | 可选字符串数组 | 可选值为「已核规模」「挖出痛点」「已约时间」「未接通」「嫌贵」「需商量」。按首次出现的顺序去重，默认空数组。标签保存在本次跟进事件上。 |
| `nextFollowAt` | 可选日期字符串 | 严格使用 `YYYY-MM-DD`。按上海时区判断今天，日期须为今天或以后的销售工作日。沿用 `DSH_SALES_WORKDAYS` 的配置，默认周一至周五。省略时保留现有计划。 |
| `source` | 可选枚举 | 速记传 `note`（默认），粘贴传 `paste`。时间线对应显示「速记」「粘贴」。 |

粘贴聊天并约定下次跟进的示例（假设上海业务日期为 2026-12-10）：

```json
{
  "version": 7,
  "text": "客户希望下周一下午再看演示。",
  "quickTags": ["已约时间"],
  "nextFollowAt": "2026-12-14",
  "source": "paste"
}
```

只记一次未接通可提交 `{"version":7,"text":"","quickTags":["未接通"]}`。记录人和时间由服务端根据当前会话生成。

## 给前端 A

- 成功返回 `200`，结构与 `GET /sales/m-api/customers/:id` 一致，包含 `{version, customer, evidenceCoverage}`。直接用返回值替换详情状态，下次提交使用返回的 `version`。上例若从版本 7 成功写入，顶层及 `customer.version` 均为 8。
- 从 `customer.events` 展示最近跟进。补记的 `type` 为 `follow`，另带 `source`、`channel`、`employeeId`、`quickTags` 和 `nextAt`。正文仍走原时间线脱敏规则，支持回显长粘贴。纯标签事件可直接展示 `quickTags`。本次约期看事件的 `nextAt`（省略时为空串），当前计划看 `customer.nextFollowAt`。
- `403 READ_ONLY` 时关闭编辑入口。老板和查看非本人客户的会话不能代写。勿扰客户的「记录」入口仍可用。跨租户、跨企微企业或客户不存在返回 `404 CUSTOMER_NOT_FOUND`。
- `409 VERSION_CONFLICT` 含服务端当前 `version`。保留草稿，刷新详情，核对时间线后再提交。若提交结果因断网而不明，同样先查时间线，避免重复记一条。
- `400 INVALID_ARGUMENT` 表示字段、枚举、长度、日期或版本格式有误。`413 BODY_TOO_LARGE` 表示超过请求体上限。`429 RATE_LIMITED` 时保留草稿，稍后重试。每人滚动 60 秒最多成功 20 次，各客户、会话及两种来源共用额度。

## 首联、待办与评级

一次成功提交在同一个 SQLite 写事务里追加跟进、更新 CRM、累计频控并排入一户一档。事件沿用 `at / occurredAt / recordedAt`，记录当前登录销售的姓名和人员 ID。

| 原有状态或操作 | 提交后的效果 |
| --- | --- |
| 阶段为 `new` | 推进为 `contacting`，缺少 `crmV2.firstContactAt` 时填入本次时间。纯标签补记（含「未接通」）同样计首联。已经记过的首联时间保留。旧卡即使阶段仍是 `new`，已有首联时间也会退出 `never_contacted`。 |
| 任意成功补记 | 写入 `crmV2.lastTouchAt` 和 `lastTouchSource: "quick-note"`。当天到期的客户仍可命中 `follow_due`。按「今日已跟进」移出待办由 Batch 1 第五项实现。 |
| 已锁定勿扰 | 允许记录，保留勿扰标志；补记操作本身不会发起触达。 |
| SABC 与证据 | 独立 SABC 从聊天及录音取证。旧评级建议和统一分析原先还会读取普通 `follow`，现已在评级输入处过滤两种补记，包括消息、上下文和输入签名。原有普通跟进的规则继续生效。补记进入档案活动，不写 `evidence_messages`，不调用重评入口。 |

## 离线验证

新增 `tests/b1-quick-note.test.mjs` 使用临时 SQLite 和真实的本地 core 路由、移动会话。覆盖归一化和长度边界、纯标签、日期与上海午夜、详情回读、记录人、版本互斥、租户和企业范围、只读、勿扰、首联、待办、档案排队、评级输入和频控。另更新后端的精确路由契约测试，登记新 POST 路径。

补记和契约定向测试共 16 项全部通过。另用临时库验证两个同版本请求并发提交，一次成功、一次冲突。注入档案队列写入故障后，接口返回 500，回读的客户版本、事件、频控额度和队列代数全部回滚。

Windows 沙箱、Node v24.20.0 下，指定命令 `node --test tests/*.test.mjs` 在启动文件级子进程时遇到 `spawn EPERM`，修改前 135 个文件、修改后 136 个文件均在该步骤被拦截。改用 `node --test --test-isolation=none tests/*.test.mjs` 执行全部用例，结果如下。

| 同环境全量对照 | 用例 | 通过 | 失败 | 跳过 | 取消 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 修改前 | 1192 | 1150 | 39 | 3 | 0 |
| 本次工作区 | 1198 | 1156 | 39 | 3 | 0 |

逐项比较测试文件和失败用例名称，39 项完全一致，新增失败 0。移动网关契约回归通过。前端现有失败在 `tests/mobile-client.test.mjs` 的构建产物 `--check` 用例，启动 Node 子进程时返回 `spawnSync EPERM`。本次未改前端及其测试。`git diff --check` 通过。
