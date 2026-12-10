# 销售日报重构交付报告

分支 `integration/sales-rebuild`，基点 `9955c2a`。以工作区的 `docs/sales-daily-rebuild.md` 为准。本次仅本地开发和模拟验收，未提交、推送或连接业务服务器。

## 口径

日报日 D 采用业务时区的半开区间 **[D−1 22:00，D 22:00)**。上海时间 12 月 10 日 21:59 属于 10 日，22:00、22:01 属于 11 日。日期列保存日报日 D。CRM、成交登记页面及客户提醒沿用原有业务日。工作日志原先借用日报截点；接入时单独保留其升级前的自定义时间或平台旧默认时间，后续调整销售日报不会推迟工作日志。

|指标|统计来源和归属|
|---|---|
|新加好友|当前租户进线事实中确实改变状态的 `added`、`re_added`，使用发生时间和事实归属销售。旧企微客户卡回退到实际添加时间或 `enteredAt` 及当时负责人。|
|有效沟通|批次的上传与确认都在窗口内，通过 `evidence_ids_json` 找到该批次实际引用的证据，至少有一条未撤销的 `incoming` 客户发言。排除已撤销批次。|
|打电话|按上传时间统计未撤销录音，归录音的业务负责人，旧记录回退到上传人。同一客户的两份录音可计两通。|
|成交单数、成交金额、收款|统计已确认成交，以确认时间为准，旧手工登记可用创建时间。金额按分累加。只有成交日期而没有登记时刻的记录不计入窗口。|

截图上传优先取该批次自身证据的 `observed_at`（开始识别前记录），确认取 `committed_at`。整批证据与旧截图重合时，上传时间只能用本次待确认批次的 `created_at`（识别结束后生成草稿）还原；这种情况下跨截点的识别耗时会影响归属。归属优先取确认时的客户负责人，旧数据依次回退到批次人员、可还原的当时负责人。个人行在本人名下去重，团队的新加好友和有效沟通按客户再去重。交接客户可能使团队值小于个人行之和。

## 改动清单

|位置|改动|
|---|---|
|`sales-inbox/daily-metrics.mjs`、`sales-daily.mjs`|统一窗口、进线、截图、录音及成交读取，PC、上传和群卡共用指标。手动上传、锁定、撤回和历史补传只操作表格。|
|`daily-changes.mjs`、`core/reports.mjs`、`core/index.mjs`|截点生成全员快照，零业绩人员也有表格行。SQLite 表 `daily_run_windows` 和来源变更触发器标记受影响的日期。普通 tick 检查调度状态；截点、失败重试或已处理窗口变更时才汇总，按差异写行。|
|`core/reports.mjs`、`core/feishu.mjs`|按日期和日报群生成固定消息 UUID，冻结首次卡片内容。新增 `daily-team-notices`、`daily-team-notices-pending`、`daily-team-runs` 账本。旧 `daily-group-notices` 留存。|
|`daily-upload.mjs`、`daily-views.mjs`、`feishu-app-base.mjs`、`core/setup*.mjs`|核对新必需列及映射，保持一人一天一个同步键，写后读回原行。维护个人 grid、销售筛选和日期排序，离职保留视图 ID 并改名。|
|`business-profile.mjs`、`client-src/business-center.js`、`client-src/reports.js`、生成的 `client.js`|更新默认截点、可配置列、日报明细和团队页；移除旧的次晨上传和七天回扫设置入口。|
|`core/notifications.mjs`、`wecom-notify.mjs`|停止规划和发送旧的逐人日报提醒，客户跟进计划提醒沿用原逻辑。|
|`tests/daily-rebuild.test.mjs` 和受影响测试|用实际 SQLite 表结构、模拟飞书接口及页面渲染验证日报；独立的 AI 事实核对、老板看板和 Work Pulse 保留各自的回归覆盖。|

人员日报写入 **10 列**，即同步键、日期、销售、六项指标和数据状态。飞书“收款”沿用历史列名“收款金额”。旧列保留原值。Work Pulse 的工作详报链接、有效办公时长和核心产出摘要仍由原附件通道写入原行。手机销售端没有独立的人员日报页，老板手机页和老板看板实现均未修改。

## 给老板看板同事

`daily.aggregate(dates, scoped)` 继续返回 `reports`、`people`、`focus`。老板看板的 `focus` 仍按原等级和客户范围生成。日报调度及手动上传跳过该列表。

|字段|新含义|
|---|---|
|`preview.rows/totals` 中的 `wechatAdded`、`communicationConfirmed`、`phoneCalls`|分别为新好友、截图有效沟通客户数和录音数。旧沟通判定和 AI 候选不增加计数。|
|`sales`、`saleAmount`、`paymentAmount`|成交单数、成交额、收款额，按登记窗口归属。`payments` 保留为有收款的成交笔数。|
|`activity[].newCustomers`、`phoneCalls`、`recordingsImported`|分别对应新好友和录音数，后两个字段为同一数量。|
|`activity[].dailyStatus`、`receipt`、`syncState`、`hasBusiness`|保留。上传状态反映表格回执，群卡状态查团队账本。|
|`followed`、`due`、`overdue`、`appointmentConfirmed`、`diagnosisConfirmed`、`newLeads`|日报返回兼容占位零。`pendingPlans`、旧审核列表和 `firstResponseSamples` 为空数组。看板应移除对应的旧日报指标，避免将占位零解读为真实业绩。|

## 上线步骤

1. 保持暂停，备份工作台 SQLite 库。核对实际业务配置、人员日报 Base、表格和群。默认时区为 `Asia/Shanghai`、截点为 `22:00`。已保存的自定义截点继续生效，升级时需核对。
2. 给应用目标 Base 的编辑权限；启用高级权限的表也应允许应用编辑。建列、读写记录、创建及更新 v1 视图可使用 `bitable:app`。在工作台“设置 → 飞书表格”检查十列、字段类型及已有列名映射，保留旧列及 Work Pulse 扩展列。[飞书创建视图](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-view/create.md) · [飞书更新视图](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/bitable-v1/app-table-view/patch.md)
3. 开通 `base:view:read` 和 `base:view:write_only`。程序先创建 grid，用 v1 PATCH 设置“销售字段 ID 等于姓名”，筛选值为序列化的字符串数组。持久排序使用 Base v3 的视图 `/sort` 接口。已有“全部日报”“今天”“按销售”保留名称、筛选和排序，grid 追加隐藏停用列。[排序读取权限](https://raw.githubusercontent.com/larksuite/cli/main/shortcuts/base/view_get_sort.go) · [排序写入权限与格式](https://raw.githubusercontent.com/larksuite/cli/main/shortcuts/base/view_set_sort.go) · [官方请求路径](https://raw.githubusercontent.com/larksuite/cli/main/shortcuts/base/view_ops.go)
4. 确认机器人已加入指定日报群，有 `im:message:send_as_bot` 发言权限；确认“打开人员日报表”链接对预期人员可用。[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)
5. 在首个计划截点前开启自动日报，解除 `DSH_SALES_PAUSE_DAILY` 并重启。历史补传先选日期范围预览，再补暂停期表格。首个截点核对一张蓝色卡、全员和团队金额。补登或撤销已处理窗口的一笔登记后，核对原行更新及群消息数。
6. 抽查一个在职人员的视图筛选和日期倒序，核对离职人员视图后缀“（已离职）”。需要停用时重新设置暂停并重启，保留表格及账本。

## 风险与验收边界

- 历史数字有争议时，核对原登记时间和截图批次回执。已人工锁定或撤回的行继续受保护。
- 截点后启动会补当天一次。前一天已登记等待截点的任务可在次日上午恢复。新启用不会追发此前一周的卡片。程序观测到暂停后解除时，已过去的暂停截点只补表格。
- 发送失败使用原 UUID 和原内容退避重试。回执不确定超过 55 分钟，或待发任务的目标群发生变化时，账本转为 `needs-review`，需先人工查群。没有配置日报群时，表格结果保留，日志提示核对群配置。
- 姓名重复或与公共视图重名时，姓名筛选无法区分人员。程序记录冲突。单表视图上限为 200 个，视图权限或容量问题单独记日志。[飞书视图限制](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-view/create.md)
- 生产租户权限、真实卡片在 PC 和手机上的渲染、线上首晚耗时尚待发布验收。此次验证使用本地模拟数据。

## 本地验证

|检查|实测结果|
|---|---|
|新增专项 `tests/daily-rebuild.test.mjs`|12/12 通过。覆盖 21:59、22:00、22:01，跨截点识别、批次引用和客户去重、电话和金额、全零合并、单按钮、实际发送适配器产生的 interactive 载荷、重启幂等、未知回执、暂停、排序与离职改名、旧列保值。|
|日报、自动化、补传、成交、暂停、前端和 Work Pulse 联合复跑|65/65 通过。|
|客户端构建及一致性|已执行 `node scripts/build-client.mjs`；`node scripts/build-client.mjs --check`、`git diff --check` 均通过。|
|原样执行 `node --test tests/*.test.mjs`|受限 Windows 环境中的 Node 默认无法派生测试子进程，133 个文件在启动阶段报 `spawn EPERM`。此结果不能用于评价业务用例。|
|逐文件运行全量，以 `node --test --test-isolation=none <文件>` 为每个文件独立启动 Node|工作区 133 个文件，1,184 项，1,143 通过、38 失败、3 跳过。相同环境的原分支快照 132 个文件，1,181 项，1,138 通过、39 失败、4 跳过。按失败用例名称比较，新增 0 项。|
|单进程全量交叉核对|在设置 `NODE_OPTIONS=--test-isolation=none` 后执行同一条全量命令，当轮工作区 39 失败、基点 40 失败。两种运行方式减少的均为 M5 日报截点及回执恢复用例。此交叉核对启动时尚未加入最后一项暂停恢复测试，该项已在逐文件全量和最终专项中通过。|

任务书记录的基线为 **17 个失败**。本机的同环境基点存在派生 PowerShell、Git 等进程被拒绝的额外失败，因此上述对照能确认本地没有新增失败名称，无法证明原验收环境的绝对失败数已降到 17 以内。生产飞书调用和生产数据校验均未执行。
