# Batch 3 第二项 · AI 军师 v2 后端交付

分支 `integration/sales-rebuild`。交付方式为本地工作区改动。任务未附 `-o` 的实际路径，本报告放在允许修改的 `tests/` 目录。

## 接口与模型上下文

`POST /sales/m-api/sidebar/coach` 供手机和 PC 共用。请求体新增可选字符串 `preset`。同时传 `question` 时，用户问题在前，内置问题作为补充。知识检索和模型使用同一份合并文本。

| preset | 内置问题的用途 |
|---|---|
| `icebreak` | 提供五个破冰问题，了解客户现状 |
| `pain_call` | 挖掘痛点，征得同意后约电话 |
| `objection` | 回应嫌贵或距离远，约定下一步 |
| `group_lock` | 确认团报人数、意向和锁位条件 |
| `after_call` | 根据最近通话整理留言，复述需求并确认下一步 |

对有权访问的勿扰客户，任何 `preset` 均在取知识、使用模型配额和开启 SSE 前得到 HTTP 409 `CONTACT_RESTRICTED`。其他可访问客户传入非法 `preset` 得到 HTTP 400 `INVALID_ARGUMENT`。

| 新增模型字段 | 来源和内容 |
|---|---|
| `portrait` | 客户档案经 `projectPortrait` 投影为 `city`、`subject`、`scale`、`needDirection`、`blocker`、`decision`。每项只取 `value` 和 `state`，值最多 60 个 Unicode 码点 |
| `latestCall` | 倒序读取当前客户的录音，跳过撤回及缺少可用转写的记录。取第一条的 `occurredAt`、`duration`（秒）、`summary`。摘要优先，其次要点，最后取转写开头，最多 600 个码点 |
| `stage`、`grade`、`systemTags` | 当前 CRM 客户卡的阶段、展示等级、系统标签 |
| `products` | 读取当前业务配置，逐项取产品名，输出字符串数组 |
| `hasIncomingChat` | 标记聊天历史是否有客户来讯，避免最近 30 条恰好全是销售消息时误判为破冰期 |

无档案视图、无有效录音、无在售产品名时，分别省略对应字段。画像原话、录音分段、产品价格均未加入这些新字段。

## 阶段策略

系统消息始终要求价格只能引用知识库原文，禁止编造价格、承诺和证据。下表按顺序选取一条附加约束。多条件同时命中时，优先执行定制评估和破冰期的报价限制。

| 命中条件 | 系统提示词要求 |
|---|---|
| 有高客单、高预算、定制或定做诉求 | 只收集需求，说明会转负责人评估。禁止自行报价、承诺送软件或保证招生 |
| 阶段为 `new` 或 `contacting` 且没有客户发言依据 | 只破冰和挖需求，不报价 |
| 客户证据中出现嫌贵、太远、没有时间、再考虑等异议 | 认同 → 反问 → 算账或换路径 → 给出二选一的具体动作。算账只用已核实信息 |
| 其余场景 | 执行通用约束 |

## SSE 与出站校验

| 位置 | 客户端可见结果 |
|---|---|
| `meta.preset` | 使用快捷问题的请求回显其枚举值 |
| `meta.knowledgeStatus` | 新值 `partial` 表示部分配置文档读取失败，至少一篇可读。可读文档有匹配时照常返回出处；全部读取失败时为 `failed`，候选为空 |
| `drafts.items[]` | 模型原始输出须有 2–3 条，每条最多 180 个码点，并通过联系方式与知识引用校验。随后逐条扫描红线，过滤 P0。保留原草稿 ID，过滤后允许只有一条 |
| `drafts.items[].redline` | 有 P1/P2 命中时附数组，每项只含 `level`、`category`。扫描只调用纯函数 `scanTextRedlines` |
| `error` | 全部草稿命中 P0 时，以 `DRAFTS_BLOCKED` 及「草稿含违规承诺，已拦截，请换个问法」结束流。该分支不发送 `drafts` 或 `done` |

## 文件与函数

| 文件 | 改动 |
|---|---|
| `sales-inbox/core/index.mjs` | `createWorkbenchCore` 向军师路由注入本地档案、录音读取器和业务配置读取器 |
| `sales-inbox/modules/sidebar/coach-route.mjs` | `parseInput`、`createCoachRoute` 接收并处理快捷问题。`coachPortrait`、`latestTranscript` 组装精简上下文，`screenDrafts` 在发出草稿前过滤并标记红线 |
| `sales-inbox/modules/sidebar/coach-model.mjs` | `strategyRules`、`strategyFor` 选取附加提示词，`createCoachModel` 写入上游请求。`instructions` 和 `draftsFor` 共用 180 字上限 |
| `sales-inbox/feishu-reply-knowledge.mjs` | `fetchSources` 返回读取失败数，`sidebarKnowledge` 据此生成 `partial`。已检索生产调用点，此前只有侧边栏显式传 `requireAll: true`。严格参数和原有通用检索状态仍可用 |
| `tests/coach-v2.test.mjs` | 新增 7 个测试，覆盖模型请求体、可选数据缺失、快捷问题、勿扰、红线、知识部分成功和严格模式 |
| `tests/sidebar-coach.test.mjs` | 原 500/501 字通过与拒绝边界改为 180/181，匹配新的长度要求。扩充已有 core 装配测试，用临时库录音和假模型验证三个新增读取器确实接通 |

## 本地验收

采用 Node v24.20.0、临时数据库及假上游响应。军师和侧边栏定向测试 **44/44 通过**，包含 37 个既有用例和 7 个新增用例。

原样执行 `node --test tests/*.test.mjs` 时，此 Windows 沙箱在 Node 启动测试子进程时返回 `spawn EPERM`。改动前 143 个文件、改动后 144 个文件均在启动阶段失败。文件级差集只有新增的 `coach-v2.test.mjs`。

为验证用例，另由 PowerShell 为每个文件分别启动 `node --test --test-isolation=none --test-reporter=tap --test-timeout=60000 tests/<文件>`。按测试文件和用例名称比对两轮 TAP 结果。

| 逐文件全量运行 | 文件数 | 用例数 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|---:|---:|
| 改动前 | 143 | 1,263 | 1,215 | 45 | 3 |
| 改动后 | 144 | 1,270 | 1,222 | 45 | 3 |

**新增失败用例清单为空。** 两轮失败用例名称相同。知识库套件中的既有失败是业务配置迁移测试，其子进程报 `spawnSync EPERM`。本次知识库部分成功、全部失败及严格模式用例均通过。

另在测试进程设置 `NODE_OPTIONS=--test-isolation=none --test-reporter=tap`，复跑 `node --test tests/*.test.mjs`。该次单进程全量复核也得到 1,222 通过、45 失败、3 跳过；与改动前单进程基线逐项比较，失败名称差集为空。

## 风险与回滚

- 阶段选择依赖可见证据和关键词。含蓄异议、语义否定、未区分说话人的转写都可能影响分类。价格出处和定制报价属于提示词约束，测试验证的是实际发出的提示词。真实模型的遵从率尚未评估。
- 红线覆盖范围取决于现有扫描器。当前规则产生 P0、P1；出站逻辑也保留 P2 标记。截断至 600 字可能省略通话后段的重要信息。
- 回滚时，按本报告的文件清单逆向撤销四个后端文件中的本批次差异，并撤销对应测试增量。没有数据库迁移、持久化告警或需回退的服务配置。
