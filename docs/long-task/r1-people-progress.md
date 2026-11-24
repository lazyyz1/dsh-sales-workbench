# R1 人员身份统一

基线 `ea1707d`，工作分支 `codex/redesign-v2`。正式运行方式为 Harness 插件。独立模式继续共用业务核心和人员会话。

## 验收对照

| 节 | 验收 | 证据 |
| --- | --- | --- |
| 1 | 随机 `P-*` 人员键、飞书和企微唯一索引、三种查询及审计 | `people-identity.test.mjs` 验证租户、身份解析、重复绑定、角色及审计。 |
| 2 | 飞书自动开通、默认销售、企微扫码前业务 409、原老板升级为管理员、停用及转交 | `people-identity.test.mjs` 覆盖扫码状态、`user/get` 核验、冲突、历史别名认领、停用、解除绑定和手动转交。独立 OAuth 与 Harness 扫码共用账号及会话的回归通过。 |
| 3 | 客户归属、聊天、采集、日报、事实及通知共用人员键 | 合成数据遍历迁移后的业务表，核对字符内容原样、关系引用已重键。日报每人一行。假企微验证通知台账持久化人员键，发送时解析 userid。 |
| 4 | 可重复迁移、备份、故障回滚、兼容两种存储起点 | 合成测试对比 dry-run、故障回滚和重复 apply 的原文件字节。C1 前后启动保护都可读可验证。客户身份脚本能直接应用到 SQLite 并重复执行。 |
| 5 | 真实数据副本演练 | 临时复制、dry-run、带确认映射 apply、再次 apply、核心加载客户及两种日报视图，结果见下表。 |

## 人员引用清单

| 位置 | R1 处理 |
| --- | --- |
| `people`、`people_feishu`、`people_aliases`、`people_events` | 保存独立人员键、应用维度的飞书身份、可追溯旧键及变更事件。两种已验证登录方式共用同一人员。 |
| `sales-accounts`、`sales-team-owner` | 已验证且可与账号身份核对的会话重键到人员。老板标记编入管理员角色。旧账号文档归档。 |
| `customers.owner_id`、客户内容及遗留单客文档 | 当前负责人、`initialOwnerId`、`wecomOwnerId`、转交双方、跟进员工、记录及撤回人、分级确认人更新。企微侧负责人和手动工作台负责人各自使用人员键。 |
| `local_chats`、`local_chat_messages`、`local_chat_revisions`、`employee_chat_legacy_links` | 会话绑定、消息发送归属、修订使用人员键。消息原文、稳定编号和时间保持证据原值。 |
| `employee_chat_sources`、`employee_chat_active`、`employee_chat_threads`、`employee_chat_batches` | 来源授权、当前来源、会话归属及回执里的员工、负责人重键。来源、会话、批次 ID 沿用。 |
| `employee_chat_claims`、`employee_chat_claim_events`、`employee_chat_participants` | 待认领负责人、操作人和历史客户内容重键。参与者表以租户、来源、参与者号关联客户，来源及客户权限按人员键核对。 |
| `chat-workspace`、`customer-dossiers`、`customer-long-term-facts`、`customer-dossier-target` | 分析归属、历史绑定中的人员字段、档案修订操作者、业务事实及已验收会话映射的归属重键。 |
| 三类人工业务事实及 `sales-grade-suggestions` | `by`、`businessOwner`、当前和历史评级责任人均用人员键，规则、时间和证据保持原值。 |
| `personnel-feishu-sync`、`customer-master-sync`、`customer-dossier-sync` | 上传回执、复合键和操作字段使用人员键。飞书旧日报以人员别名找回原行，发现多条远端记录时阻止写入。 |
| `employee-collection.sqlite` | 员工和当前归属重键，运行时清单从活动人员生成。 |
| `wecom-notifications.sqlite`、`wecom-test-notices`、企微通知事件 | 收件人、负责人汇总键和采集复合键重键。实际发送时查询当前企微 userid。 |
| `wecom-sync.state.json`、同步签名回调 | 从检查点和成员列表恢复已知人员。工作台回调返回人员键及接口所需的企微成员标识。同步器保留企微客户、成员标识作为接口检查点。 |
| Harness、团队网关、员工桥接及独立 OAuth | 保留各入口原有的认证和来源检查。工作台会话从人员及当前角色取权限。Harness 内部 `manager` 是受信任请求的权限标识，人员管理及转交审计从管理员会话取人员键。 |

## 迁移与恢复

人员迁移支持原 JSON 和 C1 已切换的 SQLite。旧数据先在临时目录完成 C1 和人员归并，校验源文件指纹后再发布。应用前保留 JSON 原件、SQLite 原始文件与 WAL，以及可独立打开的 SQLite 一致性快照。发布失败时恢复原件，进程中断时工作台识别恢复记录并保持只读，同一目录重新执行 `--apply` 可恢复并继续。

人员迁移前，Harness 管理页面显示数据升级提示，自动 C1、同步、AI 队列、日报上传与通知调度都暂停。人员迁移完成后，本机客户可以继续跟进，客户卡标记「待统一身份」。客户身份迁移可在 C1 前后执行。建议先统一人员，再预览客户匹配，这样匹配器可以直接以人员 ID 限定范围。已有参考规则使用同一添加时间来源，当接口字段缺失时沿用客户已保存的添加时间。

停写后在部署代码目录执行以下命令。`$DataDir` 为既有工作台数据目录，`$Link` 为已核准的单条员工到企微负责人映射。存在多条时重复传 `--link`。同步器检查点在独立目录时，一致性备份须包含该目录。

```powershell
node scripts/migrate-people.mjs --data-dir $DataDir --dry-run
node scripts/migrate-people.mjs --data-dir $DataDir --dry-run --link $Link
node scripts/migrate-people.mjs --data-dir $DataDir --apply --link $Link
node scripts/migrate-json-to-sqlite.mjs --data-dir $DataDir --dry-run
```

如已核准客户合并范围，停写时先预览并在现场受控查看明细，再应用。希望当前批次保留所有本机客户卡时，可在今后单独执行这两条。

```powershell
node scripts/migrate-customer-identity.mjs --data-dir $DataDir --dry-run
node scripts/migrate-customer-identity.mjs --data-dir $DataDir --apply
```

按既有 Harness 插件启动命令恢复服务，核对人员、客户、会话、日报和企微接入状态。回退到 R1 前的代码需要配套恢复停写时的业务数据快照，先保留升级后已经发生的业务变更。

## 真实数据副本数量

| 指标 | 结果 |
| --- | ---: |
| 迁移前旧身份键 | 4 |
| 无显式映射预览 | 4 位，2 位未登录 |
| 应用后唯一人员 | 3 |
| 人员 1 客户 | 215，其中本机 138 |
| 人员 2 客户 | 31 |
| 人员 3 客户 | 3 |
| 客户合计 | 249 |
| 带聊天的本机客户卡 | 138 / 138 |
| 聊天总数 | 1,443 → 1,443 |
| 外发消息 | 971 → 971 |
| 日报汇总及日报明细人员 | 各 3 行 |
| 未登录人员 | 1 |
| 企微 userid 缺少可核验证据的人员 | 3 |
| 人员迁移及核心验收错误 | 0 |
| 外部请求 | 0 |

消息按稳定编号、客户、时间、方向及正文逐条比较一致。原始数据副本逐文件哈希一致。无映射 dry-run 和重复 apply 都未改动其操作前的临时副本。人员迁移后另在 SQLite 预览客户身份迁移，得到 2 条已验收映射、69 条规则匹配、67 条待认领和 0 条警告。演练按 R1 保留了全部 138 位本机客户卡。

副本中的企微归属只有旧哈希和显示名，且缺少可用于恢复这些成员标识的同步器检查点。显式关联使历史归属统一，未填入无法从副本核验的 userid。实际扫码时以已验证的企微 userid 正向核对历史别名，再完成绑定或认领未登录人员。

## 已有测试的调整

- `automatic-collection.test.mjs` 的人员新建夹具补齐企微绑定后再设首位管理员。退出后仍列入同租户人员、排除异租户、单独列老板的断言保留。
- `standalone-workbench.test.mjs` 的 OAuth 人员键由 `feishu-*` 改为 `P-*`。未绑定客户请求断言 409，原客户能力、录音可用性及双方共享同一人员会话的断言在补齐绑定后继续验证。
- `workbench-store.test.mjs` 调整 C1 后拒绝运行客户迁移的旧预期，改为迁移可运行且零变更。原数据库字节一致断言保留。

R2 梯度提醒、R3 员工采集优化、R4 设置向导与测试实例，以及离职继承接口属于后续任务。本次验收使用离线副本、占位授权响应和模拟业务接口。真实办公网的授权、回调及发送由部署验收覆盖。
