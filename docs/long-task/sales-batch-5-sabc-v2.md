# 第 5 批 · SABC 评级 v2

工作区基于 `integration/sales-rebuild` 的 `d7e3427`。本次交付包括 PC 和手机构建产物，未提交、推送或部署。运行时按客户处理，升级无需执行重评脚本。

## 规则与入口

| 规则 | 实现和实际行为 |
| --- | --- |
| 内容定级 | `sales-inbox/chat-grading.mjs` 的提示词、`validateChatGrade` 和 `snapshot`。独立模型和联合画像都使用 v2 标准。模型须返回合法身份与规模。家长、竞品、其他非目标强制 C，个人老师最高 A。S/A/B 至少一条引文必须逐字命中指定 M/R 编号的客户发言。销售发言、笔记和未识别说话人的录音段不能充当引文。无客户依据为待评估。 |
| 依据来源 | 核心沿用 `analysisMessages` 与 `readRecordings`。截图来自核对保存后的客户消息。证据读侧附带 `observedAt`。新录音上传即可重新计时，标明客户说话人的转写就绪后可参与评级。销售单边截图、历史聊天重新读取或补记不能重置已有等级的复核时钟。 |
| 计时及审计 | `modules/crm-v2/grade-review.mjs` 的 `gradeReview`、`settleGradeReview`。上海业务日期跨过第一个工作日进入待复核，第 3 个工作日 S→A 或 A→B。B 满 7×24 小时降 C。定时扫描或复核操作在事务内写入实际等级和 `grade-downgrade` 事件，附原等级、新等级、时间和原因。落账后从新的等级开始下一周期。休眠、结束和成交跳过复核。 |
| 工作日 | 复用销售侧 `followup-recommendation.mjs` 的周末顺延逻辑，提取 `isSalesWorkday`。默认周一至五。可用进程环境变量 `DSH_SALES_WORKDAYS=1,2,3,4,5` 配置，0 表示周日。销售侧未发现按具体日期维护的法定节假日或调休表。 |
| 确认等级不变 | 手机和 PC 共用 `POST /sales/m-api/customers/:id/crm/confirm-grade`，提交当前 `version`。沿用销售会话、租户、所属公司、负责人范围和乐观锁。写入 `grade-confirmed`、操作人和复核时间。若展示时已到期降级，同事务先兑现该次降级，再确认屏幕上的等级。 |
| 人工优先 | 无人工等级时 AI 直接定级。人工定级后保留 `gradeSource=manual`，AI 的不同结论进入 `gradeSuggestion`。阶段建议继续放在 `aiPendingSuggestion`，两端可同时显示。复用建议签名、审计及 `/crm/suggestion` 的采纳/忽略流程。等级采纳不改变客户阶段，新客户发言本身不解除人工优先。 |
| 回流 | 休眠、当前 C 或历史自动降级客户出现新依据时检查产品询问及连续交替对话。相邻同一方发言合并为一段，8 个交替段计 4 个完整轮次。命中后在待办显示「回流客户」，升级须人工采纳。新依据已达到回流条件而模型未建议更高等级时，可附新客户原话建议人工核实上一级，受身份上限约束。已在上限的客户没有更高等级可建议。 |
| 今日待更新 | `GET /sales/m-api/customers?bucket=GRADE_UPDATE` 是与原待办分组重叠的筛选。计数只含 `reviewDue` 的 S/A。已有待办原因保持原口径；更新依据或确认后移出筛选。计数不能与互斥的五组待办直接求和。 |
| 展示和统计 | 两端显示待复核、连锁、非目标和回流。待办按组、等级、同级连锁优先排序，分页签名绑定排序版本。销售侧日报聚焦清单、「手上SA级客户」、PC 筛选计数和移动端 S/A 筛选排除非目标；飞书总表继续写「等级」，在「状态理由」合并复核或降级原因。 |
| 模型暂停 | 截图/录音处理及周期扫描独立维护复核状态。待评任务保存在 `chat-grades`。暂停或缺模型时保留队列；恢复后按原限流消费。网络故障退避，无效输出有限次重试。人工操作只需 CRM 写权限。 |

以上相对模块路径均在 `sales-inbox/` 下。

## 看板对接

同事可读取 `sabcGradeView(lead.crmV2, now)`；聊天评级消费者读取 `chatGrading.view(lead)`（装配名 `gradeView`）。同一次统计应传同一时刻。

| 字段 | 类型 | 口径 |
| --- | --- | --- |
| `grade` | string | 当前有效等级；CRM 待评为 `pending`，聊天视图显示「待评估」。 |
| `nonTarget` | boolean | 模型识别为家长、竞品或其他非目标。S/A 统计条件为 `!view.nonTarget && ['S', 'A'].includes(view.grade)`。人工保留 S/A 时也须应用该条件。 |
| `reviewDue` | boolean | 当前 S/A 需要复核，用于今日待更新名单。 |
| `scale` | string | `chain`、`single` 或 `unknown`。连锁同级优先。 |
| `autoDowngraded` | boolean | 当前到期触发降级，或历史上已自动降过级。上传新依据后仍可用于识别回流。 |
| `decayed`、`returning` | string、boolean | 自动降级原因及当前回流标记。不能用历史降级标记代替当前待复核标记。 |

本批没有改老板看板或飞书机器人同事文件。看板现有统计如只取 `.grade`，需由看板维护者补上 `nonTarget` 条件。

## 迁移与管理员操作

- 保留旧 AI 收据和已存等级。首次扫描登记依据清单；原模型收据的规则版本变化本身不触发请求。新依据触发 v2 评估，旧销售发言变化不重评已评客户。普通首次待评仍走限流队列。
- 复核优先取 `gradeReviewAt`，旧 CRM 卡回退到 `gradeLastCustomerAt`；仅有聊天收据时使用原评级时间。缺少可用时间的已有等级从首次扫描计时。按旧时间已经到期的客户可在首次扫描落账降一级，无需模型。旧数据没有身份结论时，各标记按未知或 false 展示。
- 管理员通过当前工作台签发的管理员销售会话运行名单脚本，令牌通过 `DSH_SALES_ADMIN_SESSION` 提供。示例使用占位地址和编号。

```powershell
node scripts/regrade-sabc.mjs --origin https://workbench.example C-001 C-002
node scripts/regrade-sabc.mjs --origin https://workbench.example --apply C-001 C-002
```

默认 dry-run 返回逐客户资格；显式 `--apply` 返回 `queued` 表示入队，`ineligible` 表示没有可评客户发言或已成交。脚本拒绝空名单，服务端逐项校验管理员角色及客户范围。脚本已用本地模拟响应检查 dry-run、入队和空名单，未对真实工作台发起重评。

## 文件清单

| 用途 | 文件 |
| --- | --- |
| 评级、依据、调度 | `sales-inbox/chat-grading.mjs`、`sales-inbox/customer-analysis.mjs`、`sales-inbox/followup-recommendation.mjs`、`sales-inbox/recordings.mjs`、`sales-inbox/modules/evidence-guard/evidence.mjs`、`sales-inbox/core/index.mjs` |
| CRM 规则与展示 | `sales-inbox/modules/crm-v2/` 下的 `grade-review.mjs`（新增）、`legacy-mapping.mjs`、`command.mjs`、`sync.mjs`、`suggestion.mjs`、`view.mjs`；`sales-inbox/modules/mobile-api/customers-routes.mjs` |
| 日报和飞书 | `sales-inbox/sales-daily.mjs`、`sales-inbox/core/reports.mjs`、`sales-inbox/ai-table-fill.mjs`、`sales-inbox/work-pulse-bridge/facts.mjs` |
| PC | `sales-inbox/client-src/business-center.js`、`customer-list.js`、`v2-crm.js` 及打包产物 `sales-inbox/client.js` |
| 手机 | `mobile-client/src/customer-logic.js`、`mobile-client/src/pages/customer.js`、`customers.js`；`mobile-client/dist/index.html` 和哈希脚本 `app-ca5b4147.js` → `app-5f1ef61f.js` |
| 运维与验收 | 新增 `scripts/regrade-sabc.mjs`、`tests/sabc-v2.test.mjs` 和本报告。更新 `tests/` 下的 `chat-grading.test.mjs`、`crm-v2-legacy-mapping.test.mjs`、`crm-v2-migrate.test.mjs`、`crm-v2-view.test.mjs`、`customer-analysis.test.mjs`、`merge-glue.test.mjs`、`mobile-client.test.mjs`、`mobile-customers-api.test.mjs`。原有 v1 断言改为验证 v2 行为。 |

## 旧标识核查

对已跟踪文件及本批新增文件检索。除本节记录关键词外，`decayTopDays`、`applyChatDecay`、`pendingDays` 均无命中。`chat-sabc-v1` 仅余两处：

- `docs/sales-v2-crmv2-mapping.md` 第 63 行描述首次 CRM 迁移时的旧合同，作为历史资料保留。本批当前口径见上表。
- `tests/sabc-v2.test.mjs` 的迁移夹具刻意写入旧规则版本，验证旧收据不因版本变化触发模型。

## 风险与解释

- 工作日按上海日期及每周配置计算。跨法定假期或临时补班时，名单日期与公司日历可能不同。
- 旧收据缺少身份和规模时，首次 v2 重评前无法仅凭旧等级识别非目标或连锁。模型暂停期间，队列与人工复核可继续推进，身份结论须等到有效模型结果返回。
- 只知道录音内容、不能区分说话人时，音频可更新复核时间；单凭这份转写不能给 S/A/B。回流建议获采纳后，休眠客户仍保留原唤醒计划。
- 已按编号提交的重评在后台异步执行。旧版看板若仍只读取等级字母，将无法区分保留人工等级的非目标客户。

## 验收边界

验证使用临时 SQLite 工作台、固定时钟、测试身份和模拟模型/飞书响应。已验证两端共用的真实后端路由、截图确认写入以及构建产物。未调用线上模型、投递飞书或操作服务器，也未进行真人交互式浏览器验收。

## 测试结果

Node v24.20.0，Windows 工作区。以下均为实际执行结果。

| 检查 | 结果 |
| --- | --- |
| 原命令 `node --test tests/*.test.mjs` | 132 个测试文件的子进程全部在启动时遇到 `spawn EPERM`，该命令未执行用例。未修改 HEAD 同样在 131 个文件启动时失败。 |
| 从 `d7e3427` 导出到临时目录，对照执行 `node --test --test-isolation=none tests/*.test.mjs` | 1171 项，1127 通过，40 失败，4 跳过。 |
| 当前工作区以相同参数运行全量 | 1179 项，1136 通过，40 失败，3 跳过。按失败用例名称做集合比较，新增 0，缺少 0。 |
| 定向运行评级、联合画像、CRM 命令、迁移、移动 API、截图集成等 7 个测试文件 | 124/124 通过。另在截图确认用例加入实际待更新名单移除和复核时钟断言，单独复跑 1/1 通过。 |
| 三个构建检查 | `node scripts/build-client.mjs --check`、`node scripts/build-mobile-client.mjs --check`、`node scripts/build-boss-board-client.mjs --check` 均以 0 退出。 |
| 额外检查 | PC、手机打包脚本产物与重评 CLI 通过 Node 语法检查；`git diff --check` 通过。 |

任务提供的环境基线为 17 个失败。本沙箱在未修改 HEAD 上复现 40 个失败，包括启动 PowerShell、Node、Git、FFmpeg 等子进程受限，以及旧断言失败。下面按实际用例逐项列出，不将 40 个失败全部归因为权限问题。

| 文件 | 失败用例 | 本次首条错误 |
| --- | --- | --- |
| `tests/customer-followup.test.mjs` | H11: standalone TCP route separates the bridge credential from the web proxy | Error: spawnSync powershell.exe EPERM |
| `tests/followup-recommendation.test.mjs` | concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence | The input did not match the regular expression /费用与结算/. Input: |
| `tests/followup-recommendation.test.mjs` | multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS | The input did not match the regular expression /暂未说明/. Input: |
| `tests/followup-recommendation.test.mjs` | media replies and newer phone records prevent a false silence classification | The input did not match the regular expression /补录/. Input: |
| `tests/followup-smart-minutes.test.mjs` | PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere | Expected values to be strictly equal: |
| `tests/followup-test-publication.test.mjs` | an administrator can publish only the current customer version to the pinned test table and reuse the original document | Expected values to be strictly deep-equal: |
| `tests/hr-tool-scope.test.mjs` | 人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除 | TypeError [ERR_INVALID_ARG_VALUE]: The argument 'filename' must be a file URL object, file URL string, or absolute path string. Received 'tests/*.test.mjs' |
| `tests/linux-config-migration.test.mjs` | Linux graphics produce structured specs and an explicit fallback without launching a renderer | Expected values to be strictly equal: |
| `tests/m1a-security.test.mjs` | DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures | Error: spawnSync powershell.exe EPERM |
| `tests/m1a-security.test.mjs` | team passes real actors and blocks cross-owner reads and management for sales | Expected values to be strictly deep-equal: |
| `tests/m3-collector.test.mjs` | HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation | Error: spawnSync git EPERM |
| `tests/m3-collector.test.mjs` | collector independently verifies signed releases and rejects stale or tampered update metadata | Expected values to be strictly equal: |
| `tests/m3-platform.test.mjs` | scheduler holds its writer lease across separate processes and waits for in-flight work | Error: spawn EPERM |
| `tests/m3-platform.test.mjs` | WAL backup restores encrypted config with exported key, re-seal and environment recovery | Error: spawnSync powershell.exe EPERM |
| `tests/m5-business.test.mjs` | M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions | Expected values to be strictly equal: |
| `tests/mobile-client.test.mjs` | --check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令 | Error: spawnSync node.exe EPERM |
| `tests/people-identity.test.mjs` | people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs | Error: spawnSync powershell.exe EPERM |
| `tests/people-identity.test.mjs` | verified binding uses the migrated alias when the historical record had no WeCom userid | Error: spawnSync powershell.exe EPERM |
| `tests/perf-optimizations.test.mjs` | profile preparation is asynchronous and its stamp skips only a current, valid profile | Error: spawn EPERM |
| `tests/purchase-grading.test.mjs` | G02 人工 B 与 AI S 各有来源 | The input did not match the regular expression /六项/. Input: |
| `tests/purchase-grading.test.mjs` | G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期 | Expected values to be strictly deep-equal: |
| `tests/purchase-grading.test.mjs` | G23 拒绝电话保留评级和文字渠道 | The input did not match the regular expression /允许的渠道/. Input: |
| `tests/purchase-grading.test.mjs` | G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库 | Expected values to be strictly equal: |
| `tests/purchase-grading.test.mjs` | G25 after a stop, only a specific new incoming question permits drafting a contextual answer | Expected values to be strictly equal: |
| `tests/r4-setup.test.mjs` | R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces | {"error":"找不到此操作"} |
| `tests/r4-setup.test.mjs` | persisted master key encrypts configuration and can be reopened under the service account | Error: spawnSync powershell.exe EPERM |
| `tests/r4-upgrade-sandbox.test.mjs` | managed sync child uses the same sandbox log and local schedulers stay available | Error: spawn EPERM |
| `tests/r4-upgrade-sandbox.test.mjs` | start-sandbox copies source including nested and hidden files without modifying originals | Expected values to be strictly equal: |
| `tests/recordings-m4b.test.mjs` | validates audio magic, decodes supported formats and bounds chunked uploads before publication | Error: spawnSync ffmpeg EPERM |
| `tests/recordings-m4b.test.mjs` | in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer | Error: spawnSync powershell.exe EPERM |
| `tests/recordings-m4b.test.mjs` | standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart | Error: spawnSync powershell.exe EPERM |
| `tests/recordings-m4b.test.mjs` | expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry | RequestError: 音频无法解码或时长超出四小时 |
| `tests/recordings-m4b.test.mjs` | versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call | RequestError: 音频无法解码或时长超出四小时 |
| `tests/recordings-m4b.test.mjs` | scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated | Error: spawnSync powershell.exe EPERM |
| `tests/reply-knowledge.test.mjs` | 加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版 | Error: spawnSync node.exe EPERM |
| `tests/sandbox-login.test.mjs` | identity login exists only on a local sandbox instance and issues a working session | Error: spawnSync powershell.exe EPERM |
| `tests/standalone-workbench.test.mjs` | Windows deployment scripts parse and accept their parameters with WhatIf | spawnSync powershell.exe EPERM |
| `tests/standalone-workbench.test.mjs` | the daemon reuses its PID, restarts once and stops its owned worker | Error: spawn EPERM |
| `tests/workbench-store.test.mjs` | dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency | Expected values to be strictly equal: |
| `tests/workbench-store.test.mjs` | a failed rename restores every original byte and a killed migration can safely resume from its journal | Expected values to be strictly equal: |
