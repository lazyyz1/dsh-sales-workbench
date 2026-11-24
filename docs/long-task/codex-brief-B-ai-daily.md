# 任务 B：AI 分析合并为一次调用 + 日报自动化

你在 Windows 上工作，仓库是 DeepSeek Harness 销售工作台插件。工作目录是独立 worktree，分支 `codex/workbench-phases-3-5`。这个分支上已经完成：首响通知、统一客户身份、待认领、迁移脚本（见 `docs/long-task/first-response-identity-progress.md`），以及员工端自动采集、会话匹配、非文本消息（任务 A，见 `docs/long-task/` 下任务 A 的进度记录）。Node 24，测试命令 `node --test tests/*.test.mjs`。开工前先跑一遍测试，记下基线数字。

开工前完整阅读：`sales-inbox/profile.mjs`、`sales-inbox/sales-grading.mjs`、`sales-inbox/communication-review.mjs`、`sales-inbox/appointment-review.mjs`、`sales-inbox/diagnosis-review.mjs`、`sales-inbox/customer-dossier.mjs`、`sales-inbox/customer-dossier-extraction.mjs`、`sales-inbox/customer-ai-context.mjs`、`sales-inbox/chat-workspace.mjs`、`sales-inbox/business-facts.mjs`、`sales-inbox/sales-daily.mjs`、`sales-inbox/daily-upload.mjs`、`sales-inbox/versioned-upload.mjs`、`sales-inbox/customer-master.mjs`、`sales-inbox/wecom-notify.mjs`、`sales-inbox/local-wecom-chats.mjs`、`sales-inbox/index.js`、`sales-inbox/client.js` 中日报和客户卡相关部分、`tests/` 下全部测试、`docs/long-task/` 下全部文档。

## 背景：现在的问题

1. **同一段聊天被拆成很多次模型调用**：画像（portrait）、分级信号（`generateGradeSignals` + sales-grading 规则）、有效沟通核对、预约核对、诊断核对、客户档案字段抽取，各自读同一段聊天、各自调模型、各自存 JSON。结论可能互相矛盾（画像说高意向、分级却是 B），成本和延迟成倍。
2. **日报靠大量人工**：「跟进客户数」只统计 `type: 'follow'` 事件，同步进来的聊天不会生成这类事件，销售整天在企微聊天，日报里也可能是 0；有效沟通 / 预约 / 诊断三项，每个客户每天都要「点一次生成建议 + 人工确认」，销售实际做不到。
3. 没有任何日报提醒，也不知道谁没交。

## 第一部分：统一客户分析（新建 `sales-inbox/customer-analysis.mjs`）

### 1.1 一次调用产出全部判断
对一个客户，一次模型调用输出一个 JSON，至少包含：
- `dossier`：现有 `dialogueDossierFields` + `extraDossierFields` 的全部字段，每个字段带证据消息编号。
- `gradeSignals`：现有 `sales-grading.mjs` 里 `signals` 的全部键，每个信号最多两条证据编号（语义和现有 `instructions` 完全一致）。
- `days`：分析窗口内每个业务日一条，含 `communication`（`effective` / `none` / `unclear` + 证据）、`appointment`（状态 + `acceptedAt` + `scheduledAt` + 证据）、`diagnosis`（状态 + `completedOn` + 证据），每项带 `confidence`（`high` / `medium` / `low`）。
- `portrait`：沿用现有画像字段结构（summary、需求、顾虑、下一步、建议话术等，以 `projectPortrait` 能接受的结构为准）。
- `nextAction`：一句可执行的下一步。

**规则文本不许改语义**：把 `sales-grading.mjs`、`communication-review.mjs`、`appointment-review.mjs`、`diagnosis-review.mjs`、`customer-dossier-extraction.mjs` 里现有的 instructions 原文分节放进同一个 system prompt，只允许加分节标题和输出格式说明。规则版本号（如 `intentRulesVersion`）一起纳入签名。

### 1.2 结果校验与落地
- 每个模块把自己现有的「解析 + 校验」逻辑抽成可复用的纯函数（例如 `normalizeGradeSignals(raw, messages)`、`normalizeCommunication(raw, sources)` 等），统一分析的结果逐段交给这些函数校验。现有的保护规则必须继续生效：证据编号必须存在且来自客户或人工记录、`refineAutomaticGrade` 的降级、`resources`/`advance` 的排除词、联系限制、报价核实、`manualGradeLocked` 人工等级锁等。
- 校验后的结果写回各模块原来的存储（`sales-grade-suggestions.json`、三个 review JSON、客户档案存储、`chat-workspace.json` 的画像记录），**下游读取接口和数据结构保持不变**，这样客户卡、日报、客户主表上传都不用改读取方式。
- 签名 = 消息与人工记录内容 + 长期事实 + 规则版本 + 模型名。签名不变就不再调用。
- 触发：沿用现有 `customer_dossier_jobs` 队列和 10 秒定时器（新消息入库已经会排队）。同一客户 2 分钟内的多次新消息合并为一次分析（去抖）。同一客户同时只允许一次分析（single-flight）。
- 现有按钮（「生成画像」「生成分级建议」以及日报里的 `communication-suggest` / `appointment-suggest` / `diagnosis-suggest` / `grade-suggest`）保留：签名没变就直接返回已有结果；变了就触发一次统一分析并等待它完成，**不再各自单独调模型**。
- `reply`（回复草稿）、`review`（老板复盘）、`case-draft`（案例草稿）仍然是单独的按需调用，不并入。但它们的上下文里要带上最新一次统一分析的 `portrait` 和 `nextAction`，保证口径一致。
- 正则抽取（`customer-dossier.mjs` 里的 `factsIn` 等）降级为：没有配置模型时的兜底；有模型时不再参与主结果。
- 调用台账：每次统一分析记一条（客户、签名、模型、耗时、成功/失败、返回的 token 用量如有），老板「接入检查」里显示今日调用次数、失败次数、平均耗时。

### 1.3 一致性
- 同一次分析产出的分级和当天沟通判定必须来自同一份证据集合；写测试保证分级证据、沟通证据都是本次输入消息的子集。
- 模型返回缺字段或格式不对：整次结果作废，按现有错误处理返回「分析暂未生成，请重试」，不写入半份结果。

## 第二部分：日报自动化

### 2.1 跟进客户数从聊天自动算
- `makeDailyReport`：某客户在某业务日，只要负责人当天有至少一条外发消息（任何 `kind`，含占位和链接），就计为当天跟进一次；和人工 `follow` 事件合并后按客户去重。
- 日报行里拆出来源：`企微聊天` 跟进客户数、`人工记录` 跟进客户数，总数去重。电话客户数仍只来自人工记录的电话渠道。
- 聊天消息读取走现有 `readMessages` / `localWeCom.summary`，不要另读数据库文件。

### 2.2 有效沟通 / 预约 / 诊断：系统先判，人只确认不确定的
- 统一分析里 `confidence = high` 且状态明确的项（沟通 `effective` 或 `none`；预约有合法的 `acceptedAt` 和 `scheduledAt`；诊断 `completed` 且 `completedOn` 等于该业务日）→ 自动写成业务事实，`source: '系统判定'`、`by: 'system'`，保留证据和修订历史。
- `business-facts.mjs` 的 `saveBusinessFact` 现在要求 `actor === lead.owner.id`。新增一个显式的系统写入路径，不要放宽人工路径的校验。规则：
  - 人工已确认过的项，系统永远不覆盖。
  - 证据变化后，系统判定的项按新结果重写一个修订；人工项只标「需复核」（沿用现有 `needsReview` 逻辑）。
  - 销售可以对系统判定的项「改判」或「撤销」，走现有人工修订路径，修订历史保留。
- 其余项（`unclear`、`medium` / `low`）进「待你确认」列表，就是现在的人工确认流程。
- 配置项 `daily.autoAdopt`（默认 `true`）可以整体关掉系统判定，关掉后完全回到现在的人工流程。
- 日报和老板视图里，每项标明来源（系统判定 / 人工确认 / 待确认），老板能筛选出「系统判定」的项抽查。

### 2.3 提醒与一键提交
- 每天 `daily.reviewAt`（默认 `20:30`）给每位当天有业务的销售发一条企微应用消息（通知模块新类型 `daily-review`）：「今天 N 位客户已自动统计，M 项待你确认」，台账防重，每人每天一次；M 为 0 时文案改为「可以直接提交」。
- 日报页加「确认并上传」按钮：一次完成剩余确认项的批量提交（逐项仍走现有校验）+ 调用现有日报上传。
- 配置项 `daily.autoUpload`（默认 `false`）：开启后，每天 `daily.autoUploadAt`（默认次日 `10:00`）对**待确认为 0 且尚未上传**的销售日报自动上传，用现有 `versioned-upload` 的幂等逻辑；有待确认项的不自动传，改为在老板的逾期汇总里列出「某某昨日日报待确认 N 项」。
- 老板视图加一列「日报状态」：已上传 / 待确认 N 项 / 未产生业务。

## 硬性约束

- 不要碰真实数据和服务：不读写 `D:\Documents\ChatGPT\拆解\`，不请求 127.0.0.1:3083，不调用企微、飞书、DeepSeek 真实接口。模型调用必须可注入，测试里用假的 `generate` 返回固定 JSON，并统计调用次数。
- 不改飞书日报表的列结构（`daily-upload.mjs` 的 `required` 字段不变），不改客户主表上传字段。
- 不 `git push`，不改其他分支。按功能分几次提交（统一分析 / 各模块接入 / 跟进自动统计 / 系统判定 / 提醒与一键提交 / 文档），英文祈使句提交信息。这份说明文件也复制到 `docs/long-task/` 一起提交。
- 不新增 npm 依赖，不大规模重排代码格式。

## 防偷懒要求（逐条做到）

1. 不留 `TODO`、`FIXME`、占位函数、`not implemented`、空 catch。完成后 grep 并贴结果。
2. 已有测试全部继续通过。只有当已有断言编码了**本说明明确改变的行为**（例如「每个 suggest 动作单独调一次模型」「跟进数只算 follow 事件」）时才允许修改，报告里逐条列出改了哪条、为什么。
3. 每个验收项都有自动化测试，至少覆盖：
   - 一个客户新消息到达 → 只调用一次模型，画像、分级、三项日判定、档案字段全部更新；签名不变再触发 → 0 次调用；2 分钟内三批消息 → 合并为 1 次；并发触发 → single-flight。
   - 统一结果逐段校验：伪造的证据编号被剔除；销售消息不能作为客户证据；`refineAutomaticGrade` 降级仍生效；人工等级锁定时不写自动等级；缺字段整次作废不写半份。
   - 现有 suggest 按钮在签名不变时不调用模型、签名变化时只触发统一分析。
   - `reply` 上下文带上最新 portrait / nextAction。
   - 无模型时档案字段走正则兜底。
   - 跟进客户数：只有外发聊天的客户被计入；聊天和人工记录同一客户同一天去重；占位消息也算；来源拆分正确；电话客户数不受影响。
   - 系统判定：high 且明确的项自动写入并标来源；人工已确认的不被覆盖；证据变化时系统项生成新修订、人工项标需复核；销售可改判和撤销；`autoAdopt=false` 时完全回到人工流程。
   - `daily-review` 提醒每人每天一次、文案按 M 是否为 0；「确认并上传」批量提交；`autoUpload` 只上传待确认为 0 的，有待确认的进老板汇总；重复触发不重复上传。
   - 调用台账计数正确。
4. 最后完整运行 `node --test tests/*.test.mjs`，统计行原样贴出；沙箱跑不了就如实说明。
5. 更新 `README.md`（日报自动化配置、系统判定说明），在 `docs/long-task/` 新增本任务进度与验收记录。

## 报告格式（中文）

1. 提交列表 `hash 标题`。
2. 改动文件清单，每个一句话。
3. 验收对照表：每条 → 测试文件与测试名 → 结果。
4. 修改过的已有断言清单（没有就写「无」）。
5. 统一分析的输出 JSON 结构（贴字段清单）和一次调用替代了哪些原来的调用。
6. 完整测试统计行、TODO/FIXME grep 结果。
7. 没做完或有意不做的部分及原因、上线前需要人工确认的事项（例如真实模型输出质量要抽查）。
