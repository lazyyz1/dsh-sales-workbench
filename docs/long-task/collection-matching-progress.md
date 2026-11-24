# 任务 A 验收记录

分支 `codex/workbench-phases-3-5`，基线 `a828420`。使用 Node 24、临时合成 SQLite、替代通知和同步接口，以及本机临时网关端口完成验收。

## 身份匹配

| 验收项 | 自动化用例 | 结果 |
| --- | --- | --- |
| 唯一手机号、重复手机号、规范化及跨负责人 | `conversation-matcher.test.mjs` · `matches a normalized mobile only when exactly one owner-scoped customer has it` | 通过 |
| 名称唯一且相差不超过 48 小时或公司一致，添加消息可作时间佐证 | `conversation-matcher.test.mjs` · `binds one exact normalized name with a 48-hour time match or the same organization` | 通过 |
| 无佐证及多个候选，最多三位并按得分排序，附中文理由 | `conversation-matcher.test.mjs` · `suggests unique uncorroborated names and ranks at most three ambiguous matches with Chinese reasons` | 通过 |
| 模糊匹配只建议，排除已绑定和跨负责人客户 | `conversation-matcher.test.mjs` · `suggests substring similarity even with corroboration and drops bound and foreign-owner candidates` | 通过 |
| 数字参与者复用绑定，转交后按当前负责人校验 | `conversation-matcher.test.mjs` · `binds numeric participants, reuses the binding across conversations, and follows current owner after handoff` | 通过 |
| 销售和老板看到候选与理由，按钮调用 attach，attach 落库 | `conversation-matcher.test.mjs` · `stores suggestions for sales and manager, attaches the participant, and excludes that customer from future matching` | 通过 |
| 待认领在匹配线索补齐后并入并迁移原消息 | `conversation-matcher.test.mjs` · `resolves an existing pending conversation when refreshed clues establish a reliable match` | 通过 |
| 新导入存线索，老客户沿用生命周期刷新预算 | `wecom-sync.test.mjs` · `imports matching clues and enriches old single-owner customers inside the existing rate-limited refresh` | 通过 |

## 员工自动采集

| 验收项 | `automatic-collection.test.mjs` 用例 | 结果 |
| --- | --- | --- |
| 默认配置、跨午夜时段、前置检查、重启后仍按原因每小时去重 | `uses default and configurable work hours, skips unmet prerequisites and logs each reason once per hour across restarts` | 通过 |
| 办公网复用带受信证书的工作台检查 | `reuses the TLS office probe and admits only the expected workbench response` | 通过 |
| 仅单聊，已确认外部会话进入匹配和待认领 | `uploads only direct external chats and stages verified unmatched chats without including bot, group, document or system data` | 通过 |
| 过滤账号混用，未知身份保留在本机待确认 | `keeps unclassified chats without a customer match local until employee review and blocks mismatched collection sources` | 通过 |
| 游标、新消息、旧消息修订、重启续传 | `checkpoints ordered stable IDs, sends only new messages and earlier revisions, and resumes across restarts` | 通过 |
| 游标失效或归档重建回放七天，服务端消息唯一 | `replays seven days on missing cursor or rebuilt archive and keeps stable messages unique` | 通过 |
| 服务器已提交但回执丢失时按原批次重试 | `retries a lost receipt with the same batch and leaves source checkpoint behind until upload is confirmed` | 通过 |
| 手动和自动双向互斥、按钮状态、等待人工核对时不干扰旧采集 | `shares the manual lock in both directions and reports automatic collection to the disabled manual button`，`does not disturb a timed-out manual collection awaiting verification` | 通过 |
| 状态上报落库、员工隔离、老板视图和网关 | `stores authenticated per-employee status and exposes scoped freshness only to the manager`，`keeps verified staff on the freshness roster after logout and excludes other tenants and the boss`，`routes collection status through the gateway with existing origin and method restrictions` | 通过 |
| 工作时段超两小时提醒，每人每天一次 | `sends collection-stale once per person per business day and only after two working hours` | 通过 |

归档缺少可依赖的消息更新时间。增量检查遍历单聊行的本地指纹，仅取新增或修订行的正文参加上传。初次运行按七天回放。回执确认后推进游标。未标记外部身份的数字参与者可先用匹配线索核对，可靠匹配、已有绑定或员工已确认的会话可上传正文。其他未知会话由原有手动核对流程接入。

## 非文本消息与迁移

| 验收项 | 自动化用例 | 结果 |
| --- | --- | --- |
| 两种员工读取路径验证链接解析三级回退 | `non-text-messages.test.mjs` · `formats defensive link payload, body fallback and empty fallback in both employee readers` | 通过 |
| 检出添加时间、系统消息不上传、未知类型保留原始值 | `non-text-messages.test.mjs` · `system addition provides time without uploading system messages and unsupported keeps the original raw type` | 通过 |
| 旧表自动加列、校验消息类型、灰色占位、AI 发言人和脱敏、收发数及首发时间 | `non-text-messages.test.mjs` · `upgrades an old SQLite schema, validates kinds and preserves revisions and first outgoing communication` | 通过 |
| 默认演练只读，强匹配合并、仅同名保留候选、二次应用逐字节不变 | `customer-identity-migration.test.mjs` · `dry run reports bind and suggest, and apply binds strong evidence while keeping name-only suggestions in claims` | 通过 |
| 一致性备份、全存储回归及迁移来源绑定 | `customer-identity-migration.test.mjs` · `apply snapshots every changed store, including WAL, migrates all keys and histories, and second apply is byte-identical` | 通过 |

旧迁移测试将自动合并样本补上 48 小时内的时间佐证，并把报告计数键从 `same-name` 改为 `matched`。SQLite 夹具改用指定字段的插入语句。其余已有断言保留。全量测试用 `node --test tests/*.test.mjs` 运行。

```text
ℹ tests 96
ℹ pass 96
ℹ fail 0
```

本任务修改的源文件检查无新增 `TODO`、`FIXME`、`not implemented` 或空异常处理。已有的预编译 React 渲染器包含空异常处理，和基线一致。

## 上线前人工核对

- 在实际使用的 Windows 企业微信版本和语言下，核对登录页、前台、最小化及托盘状态的 Windows UI Automation 识别。读取不到工作区导航时后台会跳过，工作台可手动同步。
- 核对员工版办公 HTTPS 地址和证书、已批准的本机来源及 WeComArchive 0.0.18 的空闲、超时和切换账号行为。此次只验证合成归档，没有运行现场采集器。
- 用演练台账核对员工企微 userid、应用可见范围和消息发送权限。正式迁移前先停服务，检查 `bind` 和 `suggest` 结果，再应用并核对备份。
