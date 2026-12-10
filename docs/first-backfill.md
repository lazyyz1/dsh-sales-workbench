> **⚠️ 历史归档**：本文档为早期过程稿，部分设计与当前线上已不一致。最新真实状态、已下线功能与有效文档入口请统一以 [CURRENT-STATUS.md](CURRENT-STATUS.md) 为准。

# 销售首次补齐批次交接

分支 `claude/first-backfill`，基线 `9edb06a1dcbd1e9fb815b792a2c6b78050e15ef8`。变更限于销售工作台、助手、云端配置示例和对应测试。

## 历史截止日与接入当天

在公司业务时区（默认 `Asia/Shanghai`）取批次开始日期的前一天，冻结该日的最后一毫秒。2026-12-02 10:00 接入，销售进度卡和团队页均显示「历史截至 12月1日」。消息时间等于 12 月 1 日 23:59:59.999 时纳入历史，从 12 月 2 日 00:00:00.000 起进入日常范围。电脑上报的归档时间用于证明覆盖，不改变历史截止日。

部署可在传给 `sales-inbox/server.mjs --config` 的 JSON 顶层指定 `"firstBackfill": { "cutoffDate": "2026-11-30" }`。省略该段即按每位销售的实际接入日计算。日期须为有效的 `YYYY-MM-DD`，且早于新批次开始的当地日期。无效格式或不存在的日期会导致配置校验失败，选择接入当天或未来日期会拒绝创建批次。重试、重扫、服务重启和修改配置均沿用已创建批次的截点。已结束的旧批次沿用完成状态，重新发起后冻结新的客户名单和截点。

首轮上传和逐客对账使用同一个含末毫秒的上界。已读到的当天消息保留在电脑归档，历史回执不会把它们记为已上传。已有其他来源聊天的客户也按此上界做评级、画像、总表和档案整理。若销售在白天转入日常，19:00 是日报统计截点，19:05 的定时采集接续历史截点之后的消息。服务端取得覆盖 19:00 的回执后才允许正常自动上传日报，19:15 按总表目标配置更新内容。批次跨天或覆盖日期更早时，首次日常采集仍从冻结截点之后接续，日报按既有补报窗口处理。超级管理员明确接受的历史例外保留在原批次。

### 截止日调整回归

比较提交 `a68e833` 的干净 stash 基线与本次工作区。全量命令为 `D:/kk/node.exe --test --test-reporter=tap tests/*.test.mjs`。

| 运行 | 总计 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 干净 stash 基线 | 632 | 595 | 34 | 3 |
| 改动后全量 | 635 | 600 | 32 | 3 |
| 截止日专项 | 15 | 15 | 0 | 0 |

按用例名比对，最终 32 项失败均已在基线中失败。Windows PNG 渲染和长音频网关两项在本次基线失败、最终运行通过。使用模拟归档验证了 12 月 1 日最后一毫秒、12 月 2 日零点、当天上午以及只有当天消息的会话。19:05 日常采集回传三条延后的消息，当天日报计入该次跟进，19:15 总表定时任务读取更新后的聊天条数。重复轮询未引起重复采集或写表。另验证了较早覆盖日期、无效日期、业务时区、历史回执跨过晚间采集时刻，以及工作台已有当天消息时的整理范围。已重新生成销售客户端并通过 `scripts/build-client.mjs --check`。部署时同步更新服务端、客户端和签名助手。

## 首次连接与切换

1. 飞书登录、企微身份合并、设备配对后，由服务端在首次核验归档来源时冻结当前负责人名下的客户和归档截点。之后新进的客户继续走原有建行和新客提醒。归档截点后的消息留给日常采集。
2. 助手逐会话核对准入并上传，服务端在消息事务内记录已接收 ID。把回执丢失的最终报告按相同编号重放，会拿到原回执。工作台按客户区分已采到聊天、待认领、本机无会话、无权读取、已转接给他人、无回复。无法定位到某个客户的待认领会话单独计数。整台电脑或整个归档无法读取时，保留采集失败状态。
3. 有待认领、身份冲突、修复项或截点未覆盖时，批次留在 `collecting`。认领与唤醒配对电脑的请求在同一事务落库。在线助手在下一次策略轮询处理，通常约 15 秒。电脑离线时请求会保留。原归档可用时可以直接补传。
4. 确认首轮归档后进入 `organising`。调度器每 5 秒唤醒，单轮最多顺序执行 6 个步骤，在到期客户与销售间轮换。画像分析同时生成客户 SABC，随后核验评级，缺少有效结果时才独立补评。接下来执行客户跟进总表内容写入、一户一档发布。历史抽取每轮最多两个分片。总表按客户 ID 调用 `run({ onlyIds })`。建档资格沿用 `followupWorth`。服务端核验对应的飞书回执后才计入已更新或已建档。
5. 采集完成与日常模式分开记录。无可分析内容、未达到建档条件等情况留下步骤理由。缺模型、发布失败、读取权限丢失等情况持续可见。全部客户处理完或空名单采集确认后，生成《首次导入完成报告》并进入 `ready-for-review`。管理员查看后点击「确认验收并切入日常」进入 `done`。个人目录或发布配置缺失时，一户一档步骤会记录跳过原因。超级管理员也可明确接受例外，进入 `accepted-with-exceptions`。审计保存操作人、时间及当时批次快照。
6. 自动日报上传、回执恢复、群播报重试及超时投递均检查批次。历史日报供人工确认，已完成和已撤回的历史回执保留。新批次验收前暂停自动日报和日常采集。验收后仅截止日之后的日报可按正常证据及时间要求自动上传。切换后判断超时轮次使用消息与历史截点的关系，接入日早于登录时间的消息也可纳入正常提醒。既有新客播报的客户加入时间和建行回执规则继续生效。

在运行服务的服务器上可用 `node scripts/first-import-orchestrator.mjs --help` 查看命令。通过环境变量 `DSH_SALES_ADMIN_COOKIE` 传入工作台管理员会话。`status` 查看已安装电脑，`start --person 员工ID` 发起或重开，`report --person 员工ID` 查看报告，`approve --person 员工ID` 验收。命令通过同一团队接口执行。

## 接口与持久化

| 入口 | 作用 |
| --- | --- |
| `GET /sales/team-api/first-backfill` | 已核验销售读取自己的快照。服务端从登录会话取租户和人员 ID。 |
| `GET /sales/team-api/first-backfill-team` | 超级管理员查看批次与报告、逐客进度、等待成员及已配对电脑。 |
| `POST /sales/team-api/first-backfill-team` | 操作支持 `start`、`restart`、`rescan`、`approve`、`accept`。发起时可指定设备和截止日。验收或重扫时传回读取的批次 ID 和 generation，过期操作返回 409。 |
| `POST /sales/team-api/collector-device` | 沿用配对、策略、核验、准入、上传和上报入口。设备策略协议升级至 v4。会话准入仍校验租户、绑定、来源、负责人和消息所有权起点。 |

工作台 SQLite 的 `documents` 新增命名空间 `first-backfill`、`first-backfill-receipts`、`first-backfill-audit`、`collector-claim-uploads`。批次包含冻结范围、扫描代次、逐客户步骤、重试原因和切换时间。`first_backfill_messages` 记录历史消息的批次与消息 ID，正文沿用 `local_chat_messages`。`employee_chat_claims.match_clues` 保留可供重算的识别线索。旧待认领记录只有姓名时保留人工认领。

## 部署与旧用户

服务端启动时按现有 SQLite 模式增量建表、加列。生产发布需配套 v4 采集助手和现有的签名更新流程。旧助手可以获取更新，服务端会提示升级。生产目标继续从租户配置取 `aiTable`、`daily`、`groups`、`knowledge` 和 `followup`。新云端业务配置默认日报截点为 19:00，采集策略至少晚 5 分钟。总表示例时间为 19:15。已有业务规则和显式飞书目标保留配置值。

**李俊恒采用沿用既有完成状态的迁移策略。** 对同一租户和企微身份，有有效来源、既有成功同步记录、设备未撤销且无待认领、待修复或待核对标记的销售，迁移为 `done`，沿用首次成功时间。界面注明沿用升级前的首次同步。旧数据没有逐客户发布凭据，界面不回填评级或建档数字。仍有未解决标记的账号在来源核验后自动建立新批次。四位占位销售分别在完成自己的身份合并后建立批次，互不占用对方的分母。

验证使用本地 SQLite、模拟归档、模型及飞书响应。未连接生产租户，未实采四位销售的电脑、调用付费模型或发布生产飞书记录，也未对李俊恒的生产设备记录做现场核验。“本机无会话”指该次已核验归档中未找到可归属的会话。199 客户用例验证分母与调度行为，实际耗时仍取决于历史消息量、模型配额、设备在线时间和飞书回执。

## 测试变更

- 手工构造的设备上报改为带批次编号、代次和最终回执。涉及日常重试及第二台电脑的原用例，先通过超级管理员接口完成例外切换，再执行原有撤权、断线、重复上传和历史恢复断言。
- F1 端到端用例按“身份已核验、首次整理待完成”检查开通步骤，并验证同一销售的新浏览器能使用现有配对电脑。安装包缺失及跨账号设备隔离仍有断言。
- 独立助手上传恢复用例的模拟服务端现在返回明确回执。独立服务健康检查新增首次整理定时器和 5 秒周期。
- 分析队列用例保留无模型时确定性事实提取的断言，同时核验 `waiting-model` 和下次可重试时间。长历史用例使用真实分片逻辑与模拟模型。直连档案用例以额度 1 校验单次请求可以完成保存。
- 新增真实助手与工作台路由联调用例、199 客户冻结范围和队列公平性、历史日报与群播报隔离、首响及跟进超时隔离、浏览器工作台渲染、管理员权限与本人作用域验证。

## 首版回归（基线 9edb06a）

使用 `D:/kk/node.exe --test --test-reporter=tap tests/*.test.mjs`。两次基线均为同一提交。暂存工作区比较完成后，逐文件校验哈希并恢复了全部 39 个源码、配置及测试文件。

| 运行 | 总计 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 开工前干净基线 | 623 | 587 | 33 | 3 |
| `git stash` 干净基线 | 623 | 588 | 32 | 3 |
| 最终工作区 | 632 | 597 | 32 | 3 |
| 专项回归 | 14 | 14 | 0 | 0 |

最终全量与 stash 基线的失败用例名称集合完全相同。首次基线额外失败的是 Windows PNG 渲染用例，它在 stash 基线和最终运行通过。全量套件仍有 32 项既有失败。`scripts/build-client.mjs --check`、生成客户端的 Node 语法检查及 `git diff --check` 均通过。

## 文件索引

| 文件与行号 | 变更 |
| --- | --- |
| [deploy/linux/config/core.json.example:29](../deploy/linux/config/core.json.example#L29) | 云端总表示例时间 |
| [sales-inbox/first-backfill.mjs:33](../sales-inbox/first-backfill.mjs#L33) | 冻结范围、回执、认领唤醒、状态机与迁移 |
| [sales-inbox/core/index.mjs:574](../sales-inbox/core/index.mjs#L574) | 串接现有评级、画像、总表和档案服务 |
| [sales-inbox/core/collector-routes.mjs:51](../sales-inbox/core/collector-routes.mjs#L51) | 设备身份、归档上界及批次校验 |
| [sales-inbox/collector-devices.mjs:350](../sales-inbox/collector-devices.mjs#L350) | 上报写入、首采时间和日报证据 |
| [sales-inbox/collector/protocol.mjs:19](../sales-inbox/collector/protocol.mjs#L19) | 设备策略 v4 |
| [sales-inbox/collector/automatic-collection.mjs:129](../sales-inbox/collector/automatic-collection.mjs#L129) | 最终回执重放、限定截点、已认领归档补传 |
| [sales-inbox/collector/assistant.mjs:159](../sales-inbox/collector/assistant.mjs#L159) | 上报结果与本地状态 |
| [sales-inbox/collector/schedule.mjs:74](../sales-inbox/collector/schedule.mjs#L74) | 受服务端批次控制的日常切换 |
| [sales-inbox/local-wecom-chats.mjs:659](../sales-inbox/local-wecom-chats.mjs#L659) | 逐客户核对、消息确认、历史队列及自动认领 |
| [sales-inbox/customer-identity-db.mjs:46](../sales-inbox/customer-identity-db.mjs#L46) | 认领识别线索的增量迁移 |
| [sales-inbox/chat-grading.mjs:210](../sales-inbox/chat-grading.mjs#L210) | 复用日常评级规则进行单客评级 |
| [sales-inbox/customer-analysis.mjs:517](../sales-inbox/customer-analysis.mjs#L517) | 画像缓存、历史抽取和模型等待状态 |
| [sales-inbox/core/analysis.mjs:54](../sales-inbox/core/analysis.mjs#L54) | 日常分析队列给批次负责的客户让位 |
| [sales-inbox/ai-table-fill.mjs:251](../sales-inbox/ai-table-fill.mjs#L251) | 批次定向内容更新与写前核验 |
| [sales-inbox/customer-followup.mjs:417](../sales-inbox/customer-followup.mjs#L417) | 档案领取、运行方式计费及自动任务顺序 |
| [sales-inbox/followup-direct.mjs:77](../sales-inbox/followup-direct.mjs#L77) | 直连模型按请求计费 |
| [sales-inbox/core/followup.mjs:90](../sales-inbox/core/followup.mjs#L90) | 向档案服务传入批次调度条件 |
| [sales-inbox/sales-daily.mjs:538](../sales-inbox/sales-daily.mjs#L538) | 历史预览与自动上传准入 |
| [sales-inbox/core/reports.mjs:158](../sales-inbox/core/reports.mjs#L158) | 日报群播报及重试准入 |
| [sales-inbox/core/notifications.mjs:137](../sales-inbox/core/notifications.mjs#L137) | 投递前检查销售和会话轮次 |
| [sales-inbox/wecom-notify.mjs:286](../sales-inbox/wecom-notify.mjs#L286) | 首响、跟进超时轮次检查 |
| [sales-inbox/business-profile.mjs:44](../sales-inbox/business-profile.mjs#L44) | 云端初始日报截点 |
| [sales-inbox/core/r4-routes.mjs:86](../sales-inbox/core/r4-routes.mjs#L86) | 本人进度、管理员接口及配对设备视图 |
| [sales-inbox/sales-team-gateway.mjs:53](../sales-inbox/sales-team-gateway.mjs#L53) | 团队网关路由和方法白名单 |
| [sales-inbox/sales-accounts.mjs:417](../sales-inbox/sales-accounts.mjs#L417) | 本人工作台透出待核对标记 |
| [sales-inbox/client-src/customer-list.js:13](../sales-inbox/client-src/customer-list.js#L13) | 进度卡、例外、设备选择及客户列表 |
| [sales-inbox/client-src/workbench-shell.js:454](../sales-inbox/client-src/workbench-shell.js#L454) | 轮询开通和批次状态 |
| [sales-inbox/client.js:4249](../sales-inbox/client.js#L4249) | 重新生成的销售客户端 |
| [tests/first-backfill.test.mjs:33](../tests/first-backfill.test.mjs#L33) | 阶段顺序、重启、199 客户、日报和迁移 |
| [tests/collector-r3.test.mjs:558](../tests/collector-r3.test.mjs#L558) | 首采、认领、断线重放及访问范围 |
| [tests/collector-daily-circuit-breaker.test.mjs:524](../tests/collector-daily-circuit-breaker.test.mjs#L524) | 模拟上传恢复的确认回执 |
| [tests/customer-analysis.test.mjs:575](../tests/customer-analysis.test.mjs#L575) | 长历史与缺模型队列 |
| [tests/followup-direct.test.mjs:100](../tests/followup-direct.test.mjs#L100) | 真实额度计量与模拟模型 |
| [tests/fixtures/followup-data.mjs:151](../tests/fixtures/followup-data.mjs#L151) | 向档案用例注入计量器 |
| [tests/notification-mutes.test.mjs:270](../tests/notification-mutes.test.mjs#L270) | 历史超时卡与切换后的新轮次 |
| [tests/frontend-shell.test.mjs:308](../tests/frontend-shell.test.mjs#L308) | 已核验销售在不同浏览器查看客户 |
| [tests/f1-onboarding.test.mjs:419](../tests/f1-onboarding.test.mjs#L419) | 开通演练、身份和设备状态 |
| [tests/standalone-workbench.test.mjs:313](../tests/standalone-workbench.test.mjs#L313) | 调度器健康及生命周期 |
