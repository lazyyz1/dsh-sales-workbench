# 飞书授权、企微绑定和获客统计接口

以下为 V4 集成版本的行为，实际启用情况见[线上现状](CURRENT-STATUS.md)。办公接口沿用公司登录 Cookie、同源检查和岗位复验。

## 公司管理

### 4A 销售经营数字与同批进线（旧看板已启用，独立汇总入口未放行）

销售 Core 按 `DSH_SALES_COHORT=1` 和原员工名单 `DSH_SALES_COHORT_EMPLOYEES` 判断 4A 资格。查询限当前公司显式老板、在职、有有效销售资格、可读客户、看板及销售看板范围均为全公司的会话。已移出销售的汇总身份、普通销售、人事限定视图不能取得新增字段。只支持 GET 和 `range=today`（省略沿用 today），客户端不可指定员工、租户、统计日期或任意观察时间。

- 独立经营汇总 `/api/boss-board/v1/summary` 仍按原独立入口、员工名单和 4A 规则判断，不受旧桌面开关影响。只有此入口可附加下述 `operations`。
- 旧桌面 `/boss-board` 的 4A 卡片（A1）已部署并启用（`3dc45be`），代码默认关闭。仅在上述 4A 条件成立且 `DSH_SALES_LEGACY_BOARD_COHORT` 严格为字符串 `1` 时，允许 `/api/boss-board/v1/board` 的销售部门和 `/api/boss-board/v1/departments/sales` 根对象附加只读 `cohort`。仅接收 Harness 核验来源的桌面 Cookie，原请求携带任何 Authorization（含混合凭据）均不授予桌面 4A。移动 Bearer、看板根接口、健康接口及其他别名和路径不扩展。客户端声明和网关宽限缓存不能授权。
- 三个入口均以 Core 实查的本人会话为准，桌面请求返回前不续期复验。会话、租户、基础看板资格或原销售任期失效返回 401/403。仅附加资格收回、开关关闭、名单缩减或跨北京时间 22 点时省略批次。已授权但无法核算时返回 `unavailable`，不补零。批次与看板使用同一 `asOf`，不含人员、客户、原文或下钻链接。

- `departments` 中的 sales 项可带 `operations.firstContacted`（本期首次联系）和 `operations.saOverdue`（当前逾期 S/A 人数）。两项取自原看板，数据缺失时显示未知。它们不用于计算同批跟进率。
- `cohort` 以已结束的上一个销售业务日为批次，沿用每日新增的唯一获客记录。北京时间 22:00 含起点、不含终点。窗口开始、结束和本次查询时刻分别为 `window.start`、`window.end`、`asOf`，以 UTC ISO 时间传输，`date` 为该窗口结束时的北京日期。周、月视图不混入该日批次。
- `total` 为该批获准统计的人数。按优先级依次归为 `followed`（进线后有可核对跟进依据）、`timePending`（补传旧材料或时间待核）、`attemptOnly`（仅尝试）、`noEvidence`（暂无依据）。四项互斥，合计必须等于 total。速记或粘贴采用原系统记录的保存时间，不能推定客户实际回复。旧材料的补传仍按原有日报口径记账。
- `first`、`unknownFirst`、`transferred`、`restricted`、`closed`、`outOfPool`、`unassigned` 表示首次新客、首获待核、已转交、勿扰、已结案、已移出、待分配等可重叠状态。`actionable` 是仅尝试或暂无依据中可由销售核对的子集，排除联系受限、归属待核、暂停、未来计划等不宜催联者。该数不生成提醒、审批或联系指令。
- [处置规则](sales-sop-rules.md)已部署并启用（`0b13a4b`）。处置及统计开关在代码中默认关闭，线上采用生效模式（`apply`），可追加交叉计数 `waived` 及 `actionableRuleVersion`。影子模式 `legacy-v1` 另给出排除标记后的 `shadowActionable`，生效模式 `disposition-v1` 直接使用新可复核数。四态分组不变。两次汇总投影都校验版本和计数范围，异常时仅该批次降级不可用。
- 本人查询使用销售 Core 独立开关 `DSH_SALES_COHORT_REVIEW=1`。如设置 `DSH_SALES_COHORT_REVIEW_EMPLOYEES`，只接受逗号分隔的工作台员工稳定键，空值或格式错误拒绝全部。未设名单时启用开关会覆盖全部合资格电脑销售。试点必须明确限定名单。与老板 4A 开关互不授权。步骤 3 沿用同一开关和名单控制电脑顶部卡片，不新增配置。关闭后重新进入工作台不再请求名单，已打开的页面在下一次复核收到拒绝后清空。
- 步骤 2 已随 14038fd 对 7 个销售账号开放，与[本人待核对查询](sales-v2-mobile-api.md)共用进线、四态和可核对判定。按当前主责分配，不改变原获客归属。一个明确事项的未来预约或暂停不覆盖另一项已到期且许可有效的计划。仅文字不扩大电话权限，全面勿扰优先。无明确目标且没有明确禁止时只提示内部核实。汇总不含个人名单。
- 核验销售 Core 已有严格连续消费的成功水位及本地回执，仍需事件覆盖窗口。启动后首次同步前、同步未完成或失败、回执不连续、暂停、检查点不一致或最近成功已超过三个 30 秒轮询周期时不认定完整。查询不触发同步。老板保留原降级格式，本人查询在降级时隐藏数字与名单。
- `schemaVersion` 为 1。状态 `ok` 表示本地已消费事实覆盖窗口并通过核验，不能证明外部实时无遗漏。`partial` 表示兼容数据、冲突或覆盖不全。`unavailable` 表示不能可靠出数，省略计数，不显示为零。原有销售指标持续提供。无开关或不适用时省略整个扩展。

所有结果只含批准的统计值和时段，不提供客户、员工、原文、金额或下钻链接。查询不调用模型，不改动进线、客户、跟进计划、既有日报或飞书。关闭该扩展无需数据迁移或重放业务。

#### P2-D 单老板灰度与离线对账（已部署，独立汇总入口当前未放行）

`0b13a4b` 已启用 4A 核算并在只读副本完成离线对账。独立入口 `/api/boss-board/v1/summary?range=today` 仍返回 404，P2-D 目前仅支持离线只读对账。`3dc45be` 启用的是旧看板 A1 卡片。

销售 Core 的 `DSH_SALES_COHORT` 在代码中默认关闭，仅字符串 `1` 生效。未设置 `DSH_SALES_COHORT_EMPLOYEES` 时维持原行为，全部符合上文资格的显式老板可见。设置后按英文逗号分隔，逐项去掉首尾空白，每项必须匹配 `^P-[A-Za-z0-9_-]{1,120}$`。空串、空项或任一非法项使整张名单失效。身份解析和汇总计算前均读取本实例当前配置。名单不授予岗位、销售资格、独立入口或本人卡权限。已获独立入口权限但未获 4A 授权时，仍按原权限返回经营汇总，同时省略 `operations` 与 `cohort`。

单人试点须单独审批，先核实独立入口及其名单，再核实 Core 名单中只有获批的稳定工号。回退 4A 时关闭总开关，**切勿仅删除名单**。关闭总开关也会停用旧看板的同批卡片。进程外配置变更须按实际运行环境确认 Core 已加载。开发与离线核验均不改实际开关。

放行前仅在隔离目录使用经授权的 `VACUUM INTO` 独立副本。用同一时点的脱敏权限与业务配置准备本地 `context.json`，不含密钥、令牌或原文，不入库。以下为合成示例，实际核验须保留所有员工的真实岗位配置、适用的 `office.feishuRoles` 和 `salesGovernance`，不能只截取试点人员。

```json
{
  "asOf": "2026-12-24T13:59:59.999Z",
  "tenantKey": "synthetic-sales",
  "configuredCorps": ["wwSynthetic"],
  "bossId": "P-example",
  "office": {
    "salesGovernance": {"tenantKey": "synthetic-sales"},
    "employeeRoles": {"P-example": {"boss": "boss", "sales": "admin"}, "P-rep": {"sales": "sales"}}
  }
}
```

```sh
node scripts/verify-boss-4a-cohort.mjs --db snapshot.sqlite --context context.json --json
```

- `asOf` 使用制取快照时刻，不能事后挪动时间让检查点通过。企业 ID 和岗位需与该时点配置一致。自定义产品和评级规则时传同版 `profile`，缺省沿用默认业务配置。只支持上海时区 22 点。脚本用指定老板复算权限，用所有合资格销售的本人视角核对，不签发会话。真实登录及网关仍需独立验收。
- 多名老板符合资格时必须用 `bossId` 指定唯一核验对象。脚本不会打印该工号。程序调用可用 `verifyBoss4aCopy({ dbPath, ...context })`，负责路径检查和连接生命周期。直接调用 `verifyBoss4aSnapshot({ db, ...context })` 时，调用方须提供已按只读方式打开、启用 `query_only` 并已开始事务的副本连接。
- 不带 `--json` 输出简报。副本文件名含 `snapshot`、`copy` 或“副本”，其他命名需显式加 `--allow-readonly-copy`。该参数不能绕过生产目录、硬链接、WAL 模式或伴随文件检查。只读打开后启用连接级查询限制，同一事务内核验，退出复查文件大小、修改时间和文件标识。
- `coverage` 复查进线窗口、暂停、默认消费水位、逐序回执与前缀哈希。可提供随快照留存的最近成功轮询 `checkpoint`，含 `instance_epoch`、`last_seq`、`last_event_key`、`last_prefix_hash` 和 ISO 时间 `observed`。缺省取库内消费水位 `updated_at`，无新事件的空轮询不会刷新它。两种来源均限观察时刻之前 90 秒内。离线核验无法证明上游无遗漏或当前无积压，审批时另核对 M1 实际健康与成功水位。
- `modes`、`parity`、`invariants` 见[销售 SOP](sales-sop-rules.md)。仅 `pass` 退出 0。`degraded` 退出 2，需补齐覆盖或确认健康后重新取副本。`fail` 退出 1，需排查输入、权限、只读保护、口径差异或隐私检查。后两种结论均不得放行。

### 跨岗位、历史保护与独立看板（2B、2C 已部署，独立看板未开启）

只有公司当前员工编号直接配置的老板，且任职有效，才能在销售移出后重新登录看板。旧看板凭据、派生凭据及待换票不能恢复。新会话仅允许汇总，不因恢复销售而自动升级。独立人事岗位不随移出销售撤销。

- 原办公登录和退出保持不变。办公网关可选 `DSH_OFFICE_STANDALONE_BOSS_BOARD=1`，默认关闭。开启后，明确授权的老板从 `GET /boss-board` 查看只读汇总。原人事限定视图仍走原路径。原有 Harness 页面和菜单不改，关闭开关后回到原页面。没有新增登录或同步数据库。
- 页面、样式、脚本与 `GET /api/boss-board/v1/summary?range=today|week|month` 逐次检查公司会话。网关不会为这四个路径启动个人实例。只允许读取，页面及静态资源另支持 HEAD。无会话时页面返回飞书入口，数据请求返回 401。无独立资格返回 403，核心复验不可用返回 503。不得使用旧会话容错缓存。网关调用内部 `GET /internal/boss-board/summary` 时同时核对服务身份和员工会话，外部不能直接访问该内部路径。
- 响应固定为 `boardSummaryOnly:true`。只投影允许的销售经营数字和原已授权的人事汇总项。已移出销售的独立老板只看销售汇总。无人员、客户列表、预警正文、原件、用户地址或钻取链接。零值和缺失分开，失权或不可用时清空数据，前台每 30 秒复核。旧客户端汇总入口同样限制已移岗员工。
- `GET /office-api/admin/employees` 仅向有公司管理权限的人员返回人事角色和原人事账号范围。工作号明细只供有销售管理权限者查看。最近组织核验时间为 `departmentCheckedAt`，未核实为 null。仅限老板汇总的身份可见 `boardSummaryOnly`。岗位变更版本覆盖最近核实的主部门编号和授权启用状态，变更后旧预览拒绝提交。
- 仅管理员任免通过同一事务保留本人有效已完成历史。原始消息时间、版本和当前引用复验规则不变，失败回滚，不改变数据库结构。回退到不含历史保护的旧程序时须暂停任免，避免旧版触发清理。已删除的旧历史不能由本次改动找回。

### 飞书登录和单接待号试点（默认关闭）

工作台配置 `office.singleReception`，不修改独立进线服务。仅在已配置 `salesGovernance.tenantKey` 的本公司中生效。配置本身不授予销售资格。

| 参数 | 约定 |
|---|---|
| `enabled` | 布尔值。未配置试点或关闭且未设保护模式时沿用原流程。 |
| `employeeIds` | 内部员工编号数组，启用时不能为空，不能重复。只允许明确列出的员工进入新流程。 |
| `retained` | 可选。已独立复核的历史关系按 `employeeId`、`corpId`、`userId`、`boundAt` 四项精确匹配，每人最多一条。仅适用于唯一的在用已核验号，不能消除多号冲突或覆盖下一任期。 |
| `guardOnly` | 可选布尔值。安全回退使用 `enabled=false`、`guardOnly=true`，保留原员工名单。受保护员工停止新增和切换工作号，新增自动分配转待核，暂停本公司待分配写入，离职和原有撤权继续生效。两个开关不能同时开启。不要通过清空名单回退。 |

试点员工的办公登录回执、进入销售页、`GET /office-api/me`、员工目录及销售客户初始化结果可包含 `receptionState`。无此字段时兼容原入口。状态为 `missing` 时可稍后核验，`ready` 表示唯一且来源可信，`conflict` 表示存在多号、未核验或未确认的历史关系，`exempt` 为未指定接待职责、没有工作号的显式销售超管兼老板。接待状态不能替代岗位或客户权限。

电脑首次核验使用 `POST /office-api/wecom/start` 和原回调、完成路径。回到同一浏览器后复核原会话、任职、接待关系版本、公司与应用。已在用的其他号、手动选人、解绑和改主号写入均不允许。正式接管沿用独立验证和确认步骤。手机见 [手机登录协议](sales-v2-mobile-auth.md)。

| 接口 | 只对已核准范围开放的行为 |
|---|---|
| POST `/office-api/admin/reception/preview` | 同公司销售超管处理其他试点销售。传 `employeeId` 和显式 `keepUserId`，保留号必须为在用、本人扫码且已核验的号。明确传 null 表示结束现有接待关系，漏传拒绝。返回 `preview`、`expiresAt`、`keepName`、`retireCount`、`customers`、`archives`、`coachTurns`、`pendingScreenshots` 和 `blocked`。 |
| POST `/office-api/admin/reception/confirm` | 附带原预览参数、五分钟有效的 `preview` 和 1 至 200 字 `reason`。有保留号时先向企微复核成员，再检查会话、权限与影响范围。交接锁、旧号关联军师记录或在途截图会阻止办理。返回 `ok`、`retired`、`customers`、`archives`。不转客户、不迁档、不重算。 |
| GET `/office-api/admin/unclaimed` | 试点期间本公司管理端按客户处理。返回 `singleReception=true`，仅列有客户的接待号。超管可看客户编号后八位、时间、在池、勿扰和接待异常提示。此处是待核摘要，不能代替资格预览。 |
| POST `/office-api/admin/unclaimed/preview` 与 `/assign` | 启用任一员工试点后，本公司分配统一由现有销售超管逐户操作。预览须 `selective=true`，可选项增加 `enteredAt`、`inPool`、`restricted`。提交须携带原预览和 1 至 100 个唯一选择键。原接待关系验证、正式接管及停用期间新客规则继续生效。 |

工作台只对新建的试点客户卡执行额外检查。实际加微时与当前指向同一有效绑定、销售资格仍在、接待成员一致且为明确外部添加时才自动分配。冲突时保留待分配记录及原进线事实。已有客户主责、原有归属时段、进线水位与已结日报不随核验重写。

### 销售分级管理（V4 集成版）

独立配置 `office.salesGovernance.tenantKey` 指明适用的公司。未配置的环境沿用旧的公司管理员授权规则。分级模式通过 `office.employeeRoles` 的工作台员工稳定键配置销售超级管理员 `sales: "admin"`，老板看板需另配 `boss: "boss"`。不能按姓名、简称或历史默认岗位推断超管和看板权限。保留至少一位显式销售超管。原有公司管理员的人事授权独立核验，销售管理身份不能用旧岗位接口改派人事或其他跨插件岗位。

对已有普通销售岗位的员工，先保存主部门规则并核实在职状态。超管可逐人确认「改按主部门」，也可由运维按原配置方式设置 `sales: "department"`。两种方式都只替换销售来源，保留工作脉搏等其他岗位。人工停用优先，不能手工开通绕过主部门核验。改按主部门后，调出不回落到原独立岗位。调回只恢复普通销售资格，管理资格需重新任命。

办公身份和员工列表中的 `wecomExempt` 只用于提示及覆盖率统计。兼具销售超管和老板看板、没有在用工作号、未标明需要接待的员工，可用飞书直接查看，免计入企微绑定分母。实际承担接待的超管可按员工稳定键配置 `office.employeeRoles[id].salesReception=true`。有在用工作号的超管计入分母，仅已核验的在用绑定计入分子，每人最多计一次。企微核验、客户访问与看板授权仍按原接口独立复核。

| 接口 | 分级模式行为 |
| --- | --- |
| GET `/office-api/me` | `salesManagement` 提供 `governed`、`manageDepartments`、`manageManagers`、`manageSales` 和 `manageSettings`。管理员的销售岗位为 `manager`，公司管理入口为派生的 `sales_delegate`，不拥有 Harness 系统管理权。旧主管不会自动取得派生入口。 |
| GET `/office-api/admin/employees` | 返回 `managerEligible`、`salesDelegate`、`salesAccessVersion`、`canUseDepartment`、`wecomExempt`，以及 `salesSetup.salesSuperAdmins`。主部门为根部门时显示「公司直属」，主部门不明时不从兼职部门推断授权。 |
| POST `/office-api/admin/sales-manager` | 仅销售超管可提交 `employeeId`、`action`（`appoint` 或 `remove`）、`version`（员工的 `salesAccessVersion`）。只对同租户、在职、有真实主部门授权的普通销售执行，不能自任。旧版本或不符合条件返回 409，无权返回 403。任免留痕，销售会话失效，其他岗位不变。 |
| POST `/office-api/admin/sales-policy`、`/office-api/admin/settings` | 销售超管可修改，销售管理员不可修改。 |
| POST `/office-api/admin/sales-access` | 两级销售管理人员均可管理其他普通销售的资格。管理员不能在此调整自己、其他管理员或主管。 |

任命与租户、飞书员工身份、主部门及销售授权任期绑定。调出、冻结、离职和主部门变更使原任命失效，调回后需重新任命。以下接口同时说明分级模式和兼容模式。人事权限始终单独核验。

同一员工有多次重叠的飞书查询时只接受最后一次发起的结果。新增部门授权需确认已激活、未离职，且主部门、任期与策略版本仍有效。通信失败或必要状态缺失不新增销售权限。

工作号按租户、企微企业与成员编号保留曾用名 `previousNames` 和最近一次取得有效显示名的时间 `lastSyncedAt`。昵称或本地别名不参与认领。GET `/office-api/me` 向本人销售返回每个工作号的 `ownedCustomers` 及 `unbindImpact`，后者包括未完成待办数 `tasks`、档案绑定数 `files` 与范围版本 `version`。POST `/office-api/wecom/unbind` 提交企业、成员和版本。有客户时必须携带当前版本，范围变化返回 409。解绑不改派现有客户。

| 接口 | 操作与核验 |
|---|---|
| GET `/office-api/admin/employees` | 返回员工有效岗位、`salesSource`、主部门编号、已知部门名、工作号和 `salesPolicy`。员工来源可为配置、独立岗位、部门、人工开通、人工停用、已停用或未开通。 |
| POST `/office-api/admin/sales-policy/preview` | 按保存规则的管理权限提交 `departments` 与当前 `version`。只读核实已登记在职员工，返回主部门匹配 `matched`、新增 `added`、撤销 `removed`、待核实 `pending`、免任 `managersRemoved` 和 `previewVersion`。不写岗位和档案。选有部门但所有查询均待核实时返回 503。 |
| POST `/office-api/admin/sales-policy` | 分级模式由销售超管、兼容模式由公司管理员提交 `departments` 编号数组和当前 `version`。新版页面带回 `previewVersion`，重新读取飞书并复核操作者、员工、任期与规则。范围变化返回 409。保存时同步已核实的主部门资格，返回新规则和待核人数，未核实人员不新增资格。空数组关闭自动授权。保存规则不批量替换独立岗位。 |
| POST `/office-api/admin/sales-access` | 普通授权支持 grant、deny、inherit。另有 `action: "department"`，仅分级模式销售超管可提交其他普通销售的 `employeeId` 和 `version`（员工的 `salesAccessVersion`）。须保有有效部门授权，现场重查仍匹配后以租户、员工键及飞书身份保存来源并留痕。查询失败、主部门变化或版本过期返回 409。不修改主管、超管、已停用人员或其他插件权限。 |
| GET `/office-api/admin/unclaimed` | 可见队列中保留已核验使用人但有待处理存量的工作号。普通认领只允许已核验的本人。未绑定时不允许预览和提交，也不会自动创建绑定。 |
| POST `/office-api/admin/unclaimed/preview` | 传入 `userId` 与 `employeeId`，接待企业取自工作台配置。若 M1 跳过部分成员，服务端只对本次候选逐户补查企微完整接待详情。工作号或添加时间不匹配、详情不完整的客户继续待核。返回工作号、候选员工、拟认领、排除、保留已分配人数、任务数、档案任务数及五分钟有效的 `preview`。 |
| POST `/office-api/admin/unclaimed/assign` | 提交相同参数及 `preview`。有跳过成员时重新查详情，不接受客户端提供的核验结果。网络查询后复核管理员会话、双方资格与企业，无法核验时返回 409。复核在职资格、公司、队列、成员、绑定、客户版本和任务范围。过期或变更需重新预览。提交和回执在本地同一事务中完成，重复提交相同确认返回原回执。 |
| POST `/office-api/wecom/restriction` 与 `/office-api/admin/wecom-restriction` | 传入 `corpId`、`userId` 与 `restriction`。本人和管理员分别走各自入口，复用[手机端限加登记契约](sales-v2-mobile-api.md)。 |

部门配置使用独立的飞书企业范围。登录及原有通讯录对账读取 [飞书用户详情](https://open.feishu.cn/document/server-docs/contact-v3/user/get)，使用 [UserOrder 的主部门标识](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/contact/v3/model.go#L6041-L6048) 匹配部门，只有一个明确所属部门时可采用该编号。多部门无唯一主部门、通讯录不可用或任职状态不完整时，暂停新增授权。部门名称仅供选择和展示，显式冻结暂停自动资格。已生效的独立岗位与老板看板配置不随部门改动而重写。角色变动不触发离职交接。

人工停用或失去销售资格时，已核验工作号保留原绑定。新进线记录停用时对应的绑定。队列及预览标记 `customerOnly: true` 时，只能将这一绑定下停用期间的新客分配给其他在职销售，不转移工作号或混入历史存量。再次恢复销售、重新绑定或客户已被分配后须重新预览。客户分配不追记获客业绩。

### 入职检查与按户认领

员工列表附带 `salesSetup.companyAdmins`、`salesSetup.salesSuperAdmins` 和 `salesSetup.binding`。分级模式核对销售超管人数，兼容模式核对公司管理员人数。绑定项只提供本地网页扫码配置的 `enabled` 和缺项名称 `missing`，不能证明企业后台可见范围或实际回跳成功。管理员页面将员工的 `salesAccessVersion` 作为 `version` 提交给销售授权接口，岗位、授权来源、任期或部门规则有变化返回 409。销售本人可从 `/office-api/me` 读取 `wecomBindingEnabled` 和 `pendingTransfers`。

新版管理页发送 `selective: true` 预览，`choices` 只包含客户编号尾号和本次预览的临时选择键，不返回客户姓名、联系方式、原始外部联系人编号或档案。提交时用 `selected` 指定 1 至 100 个不同的选择键。缺选、替换预览、混入其他批次、变更已提交的选择均不能扩大认领范围。未选择的记录留在原队列。旧调用方使用不带选择模式的预览时仍按原批次确认，不能混用两种预览。已移除、转接待核、继承中、接待关系冲突或包含其他成员的客户均排除。

### 在职客户交接（V4 集成版）

公司办公入口、我的企微账号以及电脑客户操作菜单提供「客户交接」。办公会话每次复核销售资格和任期，复用客户访问模块，查看同事客户留痕。传递客户主责不会提交企微转移、发新客卡片或迁移飞书档案。

| 接口 | 操作及限制 |
|---|---|
| POST `/office-api/wecom/transfers`，`action=list` | 可传 `search` 按名称、编号筛选本人客户，最多 50 位。另返回与本人有关的待确认交接。销售主管可查看待处理例外并退回。 |
| 同上，`lookup`、`offer` | 原负责人提供 `customerId`。查询当前企微实际接待号，只列本公司已核验且在职的其他销售。发起时提交 `to`、`receiverId` 和客户 `version`，返回交接 `id`。 |
| 同上，`accept`、`decline`、`cancel`、`return` | 携带 `customerId` 和交接 `id`。依次对应接手人确认、接手人退回、发起人撤回、主管退回。确认时重新向企微核实两个好友关系，检查客户版本、租户、授权任期和工作号绑定。重复确认不会重复写交接。 |
| POST `/office-api/admin/transfer/confirm` | 使用 `check` 返回的五分钟有效 `confirmation`、`customerId`、`corpId`、`from`、`to` 和 `mode=active`。由下文具备销售管理权限和有效销售资格的管理员操作。逐户重新查询已有回执和接待人，过期、多人、错号、改派、离职或未成功时拒绝。 |

确认成功后同一事务保存当前主责、服务号、交接事件及审计。保留原客户编号、首次工作号、原始渠道、已有沟通、约定、勿扰和成交。原负责人不再拥有写权限。原档案绑定保持不变，交接事件作为单份档案的审批依据。后续由有权管理员在「一户一档」单独核验和授权。证据不足时停止相关操作，不自动改派。

## 公司工作号接管（V4 集成版）

飞书确认离职时，已核验且未删除的工作号默认保留。每个工作号独立指定接管人，原使用人退出，接管前不建立新绑定。没有工作号的客户和已删除成员的客户仍按原交接批次处理。旧批次没有接管标记时继续核对原记录，升级不会重开批次或回转客户。

| 接口 | 约束与结果 |
|---|---|
| GET `/office-api/admin/offboarding` | 管理员在 `items[].accounts` 读取工作号、当前方式、原有客户数、限加提示、接管人、扫码和确认状态。`pendingAccounts` 表示未完成的原号数量。 |
| POST `/office-api/admin/offboarding/account` | 管理员提交原员工 `employeeId`、工作号任务 `id`、其 `version`、接管人 `successorId` 和 `mode`。原号使用 `reuse`。选择 `transfer` 才显式切到跨号流程。跨号接收者须有同企业已核验主号，沿用该批次跨号接手人。 |
| GET `/office-api/me` | 本人有销售资格时返回 `takeovers`。仅包含指定给本人的任务，列出拟接管 `count`、等待期间新增 `incoming` 及排除 `excluded`。 |
| POST `/office-api/wecom/start` | 传入 `takeover: { employeeId, id, version }` 发起本人扫码。沿用原浏览器回跳。只认可本企业指定成员和当前飞书使用人。核验结果有效十分钟，改派或任期变化后无效。普通扫码、手动绑定及其他登录入口不能占用交接中的工作号。 |
| POST `/office-api/wecom/accept` | 核验后从 `me` 读取 `preview`，与 `employeeId`、`id`、`version` 一起提交。过期或范围发生变化返回 409。绑定、客户交接、事件和回执同一事务提交。重复确认返回原结果。 |

原号接管不在企微执行成员删除、跨号转客、链接调整或恢复加好友。保留在用主号，历史获客、沟通和成交按原归属计算。只处理同企业同成员且仍在原负责人及交接范围的客户，并纳入本次等待期间的真实进线。人工另行分配、身份矛盾和无关存量不参与。原档案授权迁移仍需独立确认。

公司负责收回原号登录权限，可在企微自行改名。接管人扫码后，`takeovers` 中的 `name` 使用本次核验名称，名称变化时附 `previousName`。`archives` 是范围内原有档案绑定数，预览一并校验每份绑定的版本。确认后更新所接管客户的接待号显示名，保留原号、历史来源和档案原件。接管回执的 `archives` 和管理页的 `archivesAtAcceptance` 仅表示接管当时的绑定数量，不表示已迁档或已核验编辑权限。

跨号模式先交接工作台范围，企微继承沿用原策略。企微确实删除原成员时，未完成的接管核验失效，按跨号处理，等待期间的新客户一并核对。离职批次的接手人和原号接管人分别管理。默认管理员确认，已有自动设置仅影响跨号提交。单纯限加、改名或轮询暂时不可见不会触发跨号转移。

## 公司企微工作号治理 V3 第 1、2 阶段（本地候选，未部署）

两个功能各自默认关闭，环境变量只接受字符串 `1`。历史日报授权永久生效。关闭开关停止对应操作，保留历史观测、已完成的退役回执和任期。企微登录核验与原有正式删除回调继续独立运行。

### 目录与退役接口

以下四项都要求当前公司销售超级管理员的有效管理会话，沿用办公接口同源、会话和销售资格复验。管理台在「员工与权限」展开「公司企微工作号」。目录检查不绑定人员、不解绑、不改客户或统计。未绑定成员仅供查看，不随目录检查进入分配流程。

| 接口 | 行为 |
| --- | --- |
| `GET /office-api/admin/wecom-directory` | 目录、退役或在职换人任一入口可用时可查。返回 `items`、`syncEnabled`、`retireEnabled` 和 `breaker`。仅开启退役或在职换人时显示可核对的在用绑定。 |
| `POST /office-api/admin/wecom-directory/sync` | 提交空对象。仅在 `DSH_SALES_WECOM_DIRECTORY_SYNC=1` 时执行。手工与每 30 分钟的独立任务共享一次运行。返回检查数和失败数。 |
| `POST /office-api/admin/wecom-retirement/preview` | 仅在 `DSH_SALES_WECOM_ACCOUNT_RETIRE=1` 时受理。提交 `employeeId`、`corpId`、`userId`、`reason` 和 1 至 200 字的核实依据 `note`。返回 5 分钟有效的 `preview`、影响数、剩余主号 `primary` 和末号标记 `lastAccount`。 |
| `POST /office-api/admin/wecom-retirement/confirm` | 同一管理员在退役开关开启时提交原参数与 `preview`。有不可逆清理时必须传 `acceptCoachLoss: true`，末号必须传 `acceptLastAccount: true`。事务内重算权限、任期、证据和影响范围，匹配后返回 `ok`、`bindingId`、`retiredAt`。范围变化或过期需重做预览。 |

目录按租户、企业、成员存入 `wecom-directory-state`。从客户联系成员列表发现工作号，并逐个读取已知号与新号的成员资料。保留原始错误码、状态、真名 `liveName`、企微别名 `liveAlias`、检查、成功及改名时间、缺失起点与连续次数、证据来源、配置与观测版本。自定义别名 `customAlias` 独立保留。手机工作号列表对已核验在用号增加目录展示字段，原 `displayName` 继续优先使用自定义名。仅更新当前显示名与曾用名，不覆盖已解绑任期。按姓名无法建立绑定。

目录状态为 `active` 在用、`disabled` 禁用、`inactive` 未激活、`exited` 已退出、`missing_review` 缺失待核、`deleted` 已核实删除、`unknown` 未知。单次或重复 60111 均只提示待核。只有匹配当前任期的正式删除证据才可确认删除。列表为空、比上次正常规模少至少 2 个且低于原规模 70%、成员查询接口异常（含仍在列表内却返回 60111 的矛盾响应，不含已不在列表中的历史号返回 60111）至少 2 个且占比达到 30%，或配置刚切换时暂停本轮更新。缺失基线用当前绑定数。请求在途切换配置、解绑或观测版本变化时丢弃旧结果。任务不启用旧客户轮询。

退役的 `confirmed_deleted` 需核对本次绑定的官方 `delete_user` 回执，含本机已配置的 M1 只读库中尚待转发的事件。不会消费队列。仅有口头说明、错误码或前端传回的标识均不够。`voluntary_deprecated` 记录超管主动弃用的决定。以后正式离职仍按原任期分组，主动弃用本身及单独 60111 不作删除证据。收到正式删除事件时仍走原处理。

预览按同公司、员工主责及工作号统计跟进池 `activeCustomers`、历史保留 `historicalHold`、开放或重试计划（含有效旧计划）`openPlans`、档案绑定 `archives` 和待处理截图批次 `pendingScreenshots`。存在在途或未确认的有效截图时阻断。军师记录 `coachTurns` 是释放绑定与受影响客户关联记录的去重并集，含电脑无绑定记录。仅 `removedCoachTurns` 对应的绑定记录会被清理。撤销该号移动会话、交换码及在途流，保留其他号与客户主责。末号退役后无法用该号接待，须另行安排。回执存于 `wecom-account-retirements`，不重算历史业绩。

沿用办公错误码。400 `INVALID_INPUT` 表示参数或依据有误，401 `LOGIN_REQUIRED` 要求重新登录，403 `ACCESS_DENIED` 表示权限不足，404 `NOT_FOUND` 表示未启用，409 `CONFLICT` 表示状态变化、熔断或确认条件不满足，502 `UPSTREAM_ERROR` 表示企微目录读取失败，503 `SERVICE_UNAVAILABLE` 表示工作台暂不可用。请按返回的中文说明处理。

### V3 第三期 · 预授权领号与存量承接（功能分支，默认关闭）

仅 `DSH_SALES_WECOM_PREAUTHORIZED_CLAIM=1` 启用，其他值均关闭。公司命中单接待试点保护或 `guardOnly` 时不可办理。管理端限本公司在职销售超级管理员的管理会话。企业和租户取自服务端。原 `admin/unclaimed/preview`、`assign` 仍要求已核验绑定，保留原有停用期间分配规则和逐选上限。预授权不接受客户列表、验证结果、跳过绑定参数或交接来源。

| 办公接口 | 输入与返回 |
| --- | --- |
| `GET /office-api/admin/wecom-claims` | 返回本公司订单摘要 `orders`，包含状态、有效期、人数和已完成回执。管理台「未认领企微号」显示订单，空队列清理后仍可查。 |
| `POST /office-api/admin/wecom-claims/prepare` | 传 `userId`、`employeeId`，或传已变更单的 `id`、`version` 重新计算。返回 5 分钟有效的服务端订单引用、可承接数 `eligible`、排除数 `excluded`、原因分布 `breakdown`、档案数 `archives` 和计划及任务记录数 `plans`。无合格客户返回 `empty`，不建单。M1 不可用拒绝准备，仍可单独绑定。 |
| `POST /office-api/admin/wecom-claims/authorize` | 原预览超管仅传 `id`、`version`。复验后锁定工作号与整包范围，有效期 24 小时（扫码时仍严格按 5 分钟窗口实时复核 M1 与逐户版本）。重新授权时若原扫码绑定仍有效，直接复核执行，无须再次扫码。 |
| `POST /office-api/admin/wecom-claims/cancel` | 传 `id`、`version` 取消未完成授权。保留已完成绑定。 |
| `POST /office-api/admin/wecom-claims/retry` | 传 `id`、`version` 重试已绑定待执行单或临时失败单。完成单返回原回执，含 `orderId`、`bindingId`、`transferred` 和 `completedAt`。 |
| `GET /office-api/me`、`POST /office-api/wecom/start`、`GET /office-api/wecom/finish` | 本人从 `wecomClaims` 读取指定工作号，扫码只传 `{"claim":{"id":"…","version":2}}`。沿用一次性浏览器证明、办公回跳票据和原飞书会话。回跳后重新读取本人状态，只有 `completed` 展示已承接户数。 |

订单保存在 `documents` 的 `wecom-claim-orders` 命名空间。预计算生成 `preparing`，确认后进入 `authorized`。服务端固定授权人、员工及双方销售任期、租户、企业、成员、队列归属、M1 实例、逐户版本、关系代次、添加时间、证据指纹以及档案、计划、绑定历史和策略版本。整包无 100 户勾选限制。排除归属不明、已移除、跨号、离职接管、暂停接待、交接冲突、已成交、待核或处理中的截图、存在军师记录等清理风险的客户。授权后新增的客户不加入原单。

1. 指定员工扫码匹配企业及成员后，事务一复验本人会话、双方资格与任期、策略、版本、有效期和工作号占用。绑定、绑定来源、审计与 `bound_pending` 同时提交。其他扫码、手机、手选和管理员换绑入口无法消费订单。服务重启后由超管重试，无须重绑。
2. 事务外重读 M1，接待证据只在 5 分钟内有效。遇到 84061 等成员跳过时逐户完整分页补证。临时中断或部分请求失败进入 `retryable`，保留绑定。M1 实例、原客户、主责、接待关系或业务版本发生变化时整包暂停为 `stale`，重新计算后须由超管明确授权。
3. 事务二复验开关、原授权、任期、真实绑定 ID 与冻结范围。交接更新主责、企微归属和档案待核标记。提交前再次读取本地 M1，核验失败回滚整包。仅清理真正空的队列。审计、`wecom-claim-receipts` 回执和 `completed` 同事务提交。无模型调用，无飞书档案权限调整，不追记历史业绩。
4. 过期 `expired`、取消 `cancelled`、被离职、正式删除成员或解绑取代的 `superseded` 均不可重试。关开关停止新授权和执行，不延长未到期预约，不撤销已完成的业务。新绑定来源按真实绑定 ID 持久保存。新建卡的实际添加时间早于生效时间、暂定、冲突或无法证明同一绑定时进入待核队列。已有卡沿用原归属保护。

沿用办公错误码，参数不符返回 400 `INVALID_INPUT`，失去登录返回 401 `LOGIN_REQUIRED`，无权办理返回 403 `ACCESS_DENIED` 或原销售撤权码，未开启或找不到订单返回 404 `NOT_FOUND`，试点保护、证据不足、过期或版本冲突返回 409 `CONFLICT`。已绑定后的业务结果以订单状态为准。

### V3 第四期 · 在职公司工作号换人（功能分支，未部署）

仅字符串 `DSH_SALES_WECOM_SEAT_REASSIGN=1` 开启，默认关闭。公司正在单接待试点或处于 `guardOnly` 时禁止办理。销售超级管理员在「员工与权限 → 公司企微工作号」选择在用已核验的工作号和另一位本公司在职销售。预览和授权需要有效的管理会话，开关独立于目录同步、退役和预授权领号。企业、租户和绑定取自服务端。

| 办公接口 | 输入与返回 |
| --- | --- |
| `GET /office-api/admin/wecom-reassignments` | 返回本公司的换人记录 `orders`，含状态、有效期、影响摘要及已完成回执。不展示未提交的准备单。 |
| `POST /office-api/admin/wecom-reassignments/prepare` | 提交 `userId`、`toEmployeeId`，可传 `fromEmployeeId` 核对原使用人。`clearCustomAlias` 默认 false。也可传失效范围单的 `id`、`version` 重新计算。返回新准备单的 `id`、`version` 和影响。 |
| `POST /office-api/admin/wecom-reassignments/authorize` | 原预览超管只传 `id`、`version`、与预览一致的布尔值 `clearCustomAlias` 及必要的确认项。有永久清理时须 `acceptCoachLoss: true`，无剩余已核验号时须 `acceptLastAccount: true`。 |
| `POST /office-api/admin/wecom-reassignments/cancel` | 只传 `id`、`version`，取消未完成换人。 |
| `GET /office-api/me`、`POST /office-api/wecom/start`、`GET /office-api/wecom/finish` | 指定接手人从 `wecomReassignments` 读取本人任务，只提交 `{"reassign":{"id":"…","version":2}}`。用指定公司号扫码一次，沿用办公回跳票据、原浏览器证明和飞书会话。回跳页按本人服务端状态提示，只有 `completed` 才展示实际转交数。 |

- 预览的 `transferable` 等于 `activeCustomers` 加 `historicalHold`。逐户核对索引与卡片主责、企微归属、企业和成员、规范客户键及租户。异常、已移除、本地卡、试点卡、待交接或冲突记录列入 `anomalies` / `excluded`，按 `breakdown` 分组，保留原状。另列未完计划 `openPlans`、档案绑定 `archives`、原员工剩余主号 `primary`、末号风险 `lastAccount` 和自定义别名 `customAlias`。
- 释放绑定清理原员工该号的私人军师记录。客户换主责还会触发 `coach_chat_transfer`，清除转交客户的全部军师记录，含电脑无绑定和其他工作号。两者按记录去重，`coachTurns` 与 `removedCoachTurns` 相等，不迁移给接手人。同范围识别中和有效待确认截图按批去重，`pendingScreenshots` 非零阻断授权与完成。
- `wecom-seat-reassignments` 保存 `preparing`（有效 30 分钟）和 `authorized`（有效 24 小时），`expiresAt` 为整数毫秒。授权后原人继续办理和接收新客。工作号仅防止其他绑定、领号和换人，不计入离职待接管。优先顺序为正式离职撤权、企微正式删除成员、在职换人、普通绑定与认领。离职、正式删除、原号解绑在撤权事务内将相关未完成单置为 `superseded`，关开关仍执行。到期 `expired`、取消 `cancelled` 和被取代单不可扫码执行。
- 企微核验在事务外进行。扫码完成在一次 SQLite 写事务内复验开关、公司策略、本人飞书及销售会话、超管资格、三方销售任期、原绑定和正式接管锁。重算客户、计划、档案、军师、截图、剩余号和别名版本。新增客户或范围变化整单转 `stale`，原号与客户保持原状，超管重新预览授权后再扫码。客户端不得提交客户清单、计数或交接来源。
- 成功时统一使用同一毫秒的 ISO 时间 `T`，原号 `unbound_at`、新号 `bound_at`、每户 `handoff.at`、回执 `effectiveAt` 相等。仅撤销旧绑定的移动会话、交换码和在途流，优先保留双方其他已核验主号。原获客人和原添加成员保留，客户主责与企微归属转给接手人，写入 `archiveReview`，飞书权限另核。仅明确选中清除且别名及更新时间仍匹配时清空显示名。
- `wecom-binding-origins` 保存新绑定来源，早于 T 的迟到新卡进入待核。`wecom-seat-reassignment-receipts` 按单保存 `orderId`、`effectiveAt`、`oldBindingId`、`newBindingId`、`transferred`。重复完成返回原回执。关开关停止新单和待办执行，原有期限不延长，已完成业务、历史池及历史日报任期规则永久保留。
- 沿用办公错误码。参数错误返回 400 `INVALID_INPUT`，登录失效返回 401 `LOGIN_REQUIRED`，资格不足返回 403 `ACCESS_DENIED`，未开启或找不到订单返回 404 `NOT_FOUND`，范围、在途截图或确认冲突返回 409 `CONFLICT`。OAuth 完成沿用 303 回跳。

### 历史沉睡池兼容（永久生效）

服务端在原 `handoff` 事件上记录 `handoffKind`。仅 `account-inventory-claim` 及 `account-seat-reassign` 不唤醒历史客户。连续静默交接仍保留历史池，普通交接、真实跟进、尝试、触达、新关系、材料、计划和成交按原规则唤醒。撤销事件不生效。客户列表、4A、4B、老板看板和大脑检索沿用同一判定。关开关和重启不改变已保存的标记，不修改历史名单。归属差异核对仍未开放。

### 日报授权（永久生效）

按北京时间前日 22:00 至当日 22:00 的左闭右开窗口核对已验证任期 `[bound_at, unbound_at)`、当前销售资格和实际经办证据。覆盖 `receipt`、`reviewRows`、`personnel-preview`、`deal-details` 以及 `daily-upload`、`daily-confirm-upload`、`daily-finalize`、`daily-withdraw`。当前持号人不继承前任历史回执。归属断档、冲突或经办依据不足时不开放个人整号权限。获客、有效沟通、录音或核实通话、成交和收款共同判定 `mixedOperators`。同日多人经办时保留个人事实统计，整号混合回执仅在获准的公司范围内可读。自动上传与全员补传保留系统范围，继续遵守手工定版和撤回锁。飞书写入前复验权限、上传目标与业务版本。

### V3 第五期 · 客户归属差异核对（功能分支，未部署）

两个开关默认均为 `0`，仅字符串 `1` 开启，互不授权。

| 开关 | 范围 |
|---|---|
| `DSH_SALES_WECOM_OWNERSHIP_REVIEW` | 本公司在职销售超级管理员的管理会话可在「员工与权限」核对。启用时 `admin/employees` 返回 `salesSetup.ownershipReview=true`。关闭后两个新接口返回 404。 |
| `DSH_SALES_WECOM_TRANSFER_CHECK_JOB` | 每 30 分钟核验候选回执，要求允许自动任务且沙箱关闭。关闭只停定时查询，保留面板开关控制的手动核验。独立于原企微客户轮询。 |

| 接口 | 行为 |
|---|---|
| `GET /office-api/admin/wecom-ownership-review` | 无参数，返回 `reviewEnabled`、`jobEnabled`、`available`、`corpId`、七项 `summary`、脱敏 `items` 和 `lastCheck`。只读取本地工作台和 M1，不查询企微。 |
| `POST /office-api/admin/wecom-ownership-review/check` | 提交空对象。仅按候选原号和目标号组合查询企微在职接替回执及实际接待人，返回更新后的面板。与后台任务互斥，沙箱内暂停。核验失败时不提供确认按钮。 |

按本公司企微客户卡逐户唯一分类，身份冲突不展示客户或人员信息。

| 分类 | 处理 |
|---|---|
| `aligned` | 当前主责、已核验工作号与唯一活动关系一致，无需操作。 |
| `multipleValid` | 本人工作号仍在接待，另有其他公司号共同接待。正常共存，不列为异常。 |
| `transferCandidate` | 原号不再接待，唯一活动号绑定另一名在职销售。两端绑定、资格与客户均无冲突，仍须核验。 |
| `missingEvidence` | 无活动关系、存在 `unknown_missing`、M1 不可用、完整扫描超过五分钟、部分扫描或该户依据不全。等待恢复。 |
| `unboundTarget` | 唯一接待号缺少有效销售绑定，按需另走工作号核验与认领。 |
| `protectedWon` | 成交终态、成交阶段或已确认成交单，独立处理。 |
| `manualConflict` | 身份或租户冲突、原号不匹配且有多个接待人、待交接或接管等，人工核对。 |

M1 以只读连接和 `query_only` 快照读取，不写 `intake_ledger`、`master_meta` 或消费游标。进线消费不执行交接。面板和定时、手动核验均不调用 `scope.viewed()`，不产生 `customer_view_audit`，不写客户。核验只在工作台 `wecom-ownership-review-state` 保存摘要、核验时间与状态，不存回执原文、客户姓名或外部联系人编号。网络请求在写事务外完成，配置、权限或候选版本改变时丢弃在途结果。

仅回执符合的候选可点击单户确认。面板携带 `customerId`、`version`、`reviewKey`、`corpId`、`from`、`to`、`mode=active` 调用原 `POST /office-api/admin/transfer/check`，取得绑定本次核对的五分钟 `confirmation` 后，连同原参数提交 `POST /office-api/admin/transfer/confirm`。仅对所选客户按原规则留痕。两次均实时查询回执和接待人，复核当前客户版本、双方资格和绑定、M1 关系、成交和交接保护。缓存不能代替复验。无法确认时保留原主责，无批量改派入口。成功后沿用原交接和私人军师记录清理规则，档案权限另验。原工作号组合查询仍可独立使用。

离线 `scripts/audit-sales-intake.mjs` 在原输出中增加 `counts.ownershipReview`，以副本采集时刻计算七类总数，不导出明细。离线只能核对副本可见的岗位授权，运行配置独立授予的资格须在管理端复验。

## 日报与看板

调岗、离职与工作号接管后的公司历史数、原经办人与匿名归属规则见[全公司历史业绩与在岗范围](sales-v4-intake.md#全公司历史业绩与在岗范围)。

按号日报、按人统计、飞书日报和老板看板复用 `daily-acquisitions.mjs`。统计先判断公司与来源，再按企业、客户、实际接待号和添加时间对齐事件与轮询。首次有效添加发生在北京时间 22:00 整时，归入下一业务日。没有足够依据区分先后的同刻多号关系保留实际次数，日报归属待核。新数据无可靠方式时不以客户卡创建时间补计；旧记录通过原始兼容路径保留日报，不据此推断首次新客。

`acquisitions` 包含实际加微 `actual`、日报新增 `daily`、已确认首获 `first`、当前持有 `held`、待认领存量 `unclaimedHeld`、原号待接管 `takeoverHeld`、待认领新增 `unclaimed`、公司看板原销售历史新增 `former`、待核 `pending`、首获历史待核 `unknownFirst`。所选期间内的日报新增按业务日累计，持有指标取当前快照。按人仅归属有效时段内已核验的使用人，未绑定的接待号仍保留工作号进线。注意只在相同授权范围下核对总数。

公司汇总另含 `acquisitions.conflictHeld`，表示缺少明确租户归属且客户负责人和接待号队列冲突的存量户数。复用客户查看模块的 `companyProof`，仅计入 `owner_conflict`。原号待接管优先，冲突不再混入待认领。个人范围不返回冲突明细，冲突计数为零。汇总不能授予客户访问或认领资格。

`acquisitionRefs` 是获客事实的摘要，用于核对按号、按人和看板同一笔计数。飞书仍使用原有按日期与企微号生成的同步键和列，客户及来源编号不写入日报。成功回执在本地 `daily-acquisition-receipts` 保留摘要。同号当天多个使用人以 `mixedOperators` 标示，保留按号一行。迟到的新关系标记原窗口需重算。沿用人工锁定、撤回保护及群卡去重。2026-12-16 已确认跨日另加新号按有效外部关系计当日新增，首获不重复，历史日报不追溯修订。内部移交或继承不新增。接替后保留首次接待号 `addedMemberId` 和原始添加时间。

## 第三阶段交接与档案接口

组织内持链接只读（`tenant_readable`）可保留。已有关闭分享（`closed`）的原件不自动扩大分享范围。组织内可编辑、外部可读写和未知权限均暂停迁档。核对接手人目录、节点和正文编辑权限，组织阅读不能作为编辑依据。现为本组织在职员工的原负责人在组织只读的资源上检查 `edit` 被拒绝，离职或身份未核实者检查 `view` 被拒绝。未获得有效验证结果时不得认定撤权完成。档案返回的 `organizationReadable` 为真表示最近一次核验的节点、正文及续页均为组织内持链接可读，缺失表示待核。角色权限和目录继承仍须单独核验。

下列入口位于公司管理，复用办公会话与在职校验。分级模式下，销售超级管理员和受任命的销售管理员可以查看离职批次。兼容模式下由公司管理员或销售超级管理员查看。查看销售档案明细及核对企微结果还需销售资格。客户范围由客户访问模块复核。无公司归属证明的档案只能查看待核总数。接口不返回档案原始链接、协作者编号、原图或录音。

| 方法和路径 | 输入和返回 |
|---|---|
| GET `/office-api/admin/offboarding/details` | 传 `employeeId`。按当前任期列出每位客户工作台主责、各工作号接替状态、核对时间和档案检查项。仅企微有记录的客户单列在 `remoteReview`，只提供尾号、原工作号、接手人、接收号及当前处理状态。逐户明细要求管理员同时具备销售资格，按客户访问规则过滤。同事客户五分钟内重复查看只记一次。 |
| POST `/office-api/admin/transfer/check` | 传 `corpId`、`from`、`to`、`mode`（active 或 resigned）。仅查询已登记的同企业账号组合。返回只读结果、匹配明细和未匹配数。空回执与未核验不视作成功。 |
| POST `/office-api/admin/offboarding/approve-unmatched` | 单独确认仅企微存在的一位离职客户。提供 `employeeId`、`reviewKey`、`successorId`、`target`、`boundAt`。任期、接手人、绑定或本地客户状态变化须重新核实。确认后进入后台提交队列，无客户卡时不会建卡。 |
| POST `/office-api/admin/offboarding/retry` | 已提交过的客户只查结果。此入口不重新提交已拒绝、接待已满或响应不明确的客户。 |
| GET `/office-api/admin/archive` | 列出本公司可见的已绑定档案及上次核验结果。未检查的绑定显示「已建档」，不视作权限已验证。 |
| POST `/office-api/admin/archive/retry` | 传单一 `customerId`。收到 `claimVersion` 时，还要单独确认 `approveMigration: true` 并回传 `claimVersion`。核验操作者、认领批次、原件、当前负责人、目录以及分享范围，普通重试和后台核验不能代为确认。只处理档案权限与原件位置，不重发客户转接或重写正文。 |

工作台按批次保存原负责人及最近一次交接事件。后续人工分配变化、接收人失效、跨企业、旧任期、多个实际接待人等均不能自动覆盖。已在企微办理的在职转接可按两个工作号只读核对，`candidate` 且所有校验通过的记录另返回逐户确认凭据。查询本身不改派。

档案配置返回 `configSource` 和 `managed`。部署托管的配置拒绝写入本地无效副本。可编辑配置按当前租户保存到实际使用的目标并读回。开启自动发布、个人目录创建并设置公司根目录后，首次符合条件的建档可按员工身份准备个人目录。

### 个人目录和员工档案汇总（V4 集成版）

- GET `/office-api/admin/archive/overview` 使用本节的管理范围并复核有效销售资格。按本公司在职销售返回 `employeeId`、姓名、`version`、已核验工作号数 `accounts`、可见客户数 `customers`、已绑定档案数 `archived`、未核验权限数 `review` 和当前未绑定且符合自动建档条件的客户数 `eligible`。目录状态 `folder` 为 configured、missing、review 或 unavailable。目录已绑定不代表历史原件已迁移或个人访问已实测。
- POST `/office-api/admin/archive/folder` 提交 `employeeId` 和汇总中的 `version`。复验当前管理员、接收人资格、任期、飞书应用、公司及目录配置。只处理所选员工的个人目录。原件迁移仍走逐户审批。`GET /office-api/admin/archive?employeeId=…` 可按当前主责筛选，返回工作号尾号 `accountSuffix`。跨人访问仍按原规则留痕。
- `autoPrepareFolders` 为独立开关，默认关闭。开启后需具备可写环境、自动发布许可和公司根目录。后台按五分钟间隔轮流为缺目录的在职普通销售准备目录。未开启时管理员仍可主动准备单人目录。开通岗位不自动授予已有目录权限。
- 首先核对知识库和父目录，在指定父目录按规范化标题查重。唯一同名原节点还须验证该员工的直接编辑权限、目录未被别人占用、未被用作客户原件、节点及正文的分享范围。重名、快捷方式、外部公开或组织内可编辑时停止。同名不能作为授权依据。仅为本次新建或已保存同一任期创建回执的节点申请编辑权。创建回执缺失时禁止盲重试，直到找到已独立核实的原节点。原件无本地发布任务时，独立权限复核仍可完成。

新接手人须有个人目录编辑权。授权并读回每个原知识库节点和正文后才移动。移动后核对原编号、空间、父节点和接手人权限，再处理旧人直接权限，核对目录继承、链接分享和旧链接访问。任一项缺证据时保持待核。企业微信接替、工作台主责和档案权限各自保留结果。共享总表开启 M1 建行时，工作台更新跳过人工负责销售、接待号、原始渠道和初始加微时间。

### 部门变更后的会话复核

开启部门授权后，已验证的本企业飞书在职更新事件只登记待核验员工。重复事件合并，来自旧任期、其他应用或其他租户的信息不产生授权。服务端不使用事件中的部门字段直接增减权限。在正常运行的办公离职调度下一轮（默认每分钟）强制查询通讯录，重新登录和每日通讯录对账也可完成检查。外部读取失败或信息不完整时保留待核，下一轮继续核验，不能承诺在事件未送达或通讯录异常时立即撤权。

只有新鲜、明确的主部门或停用状态可以更新自动资格。调出授权范围时撤销部门授予的销售权限和旧销售会话，保留员工其他岗位、客户和企微绑定。重新取得资格后须重新登录。独立岗位及显式销售配置应在切换前单独核对。正式离职仍按离职流程办理。若有紧急停用需要，应由获授权管理员使用人工停用流程。

### 06 独立维护（2026-12-21 下午起）

- 服务端显式配置 `DSH_SALES_ARCHIVE_ACTIVE_SCOPE`，按“租户|空间|06 根节点|ISO 提交起点”固定范围。与 `DSH_SALES_ARCHIVE_HISTORY_FILE` 互斥。仅范围校验通过才可发布。下方的历史恢复流程仅供追溯，不用于现行部署。不能靠删掉旧索引或忽略 131005 降级。
- 现行首次发布先校验根节点，再递归查重 06 和销售子目录；核验创建凭据后才可创建。已有绑定保留原件和原有整理范围。新档按确认时间纳入截图，按正式上传时间纳入录音和 MD，按记录时间纳入速记和补记。不会把历史采集消息导入新档。工作台的业务记录、权限、版本回执、审批与防重日志继续保留。
- 切换时不清空任何表，保留现有单户部门例外范围与总表保护。已转待核的旧发布任务不能直接重发，应先核对当前有效版本及原件状态。

### 归档巡检与历史切换保护（原 99 恢复模式）

- 管理概览 eligible 统计未绑定且有已提交材料的客户，不看评级。新增 pending、overdue、failed、oldest，分别表示待完成户数、超时户数、需核对或失败户数、最早待办时间。逐户核对包含只有本地档的客户，查看权限和留痕不变。followup-settings 的 configurationIssue 提示配置或历史索引异常，pilot 表示只允许指定客户发布。
- 空目录映射可在已配置根节点且开启 autoPrepareFolders 时启动。销售自选与管理员后台准备独立。云端切换启用自动准备时，须提供和目标匹配的 DSH_SALES_ARCHIVE_HISTORY_FILE。仅在可信主机使用切换前快照生成，索引含原件标识和原有写入记录，放在生产数据目录外、仅供服务账号读取，不纳入仓库。索引缺失或不匹配保留本地处理，暂停对外发布。
- 在受控工作目录运行 `node scripts/preview-followup-recovery.mjs --before <切换前只读副本> --snapshot <当前只读副本> --tenant <租户> --space <空间> --old-root <旧根节点> --root <新根节点> --since 2026-12-18T00:00:00+08:00 --until <核对时刻>`。默认只列候选，未读取飞书时全部待核。可选 --index-output 指定全新私有文件。核验索引与原快照数量、所属公司、原目录、目标根节点及访问权限。脚本不提供直接创建、迁档或覆盖数据库的操作。
- 首批通过 DSH_SALES_ARCHIVE_PILOT 指定逗号分隔的工作台客户 ID，空字符串暂停所有客户外发，移除该变量解除范围限制。保留索引与起始时间。实际执行由同一后台任务扫描正式材料，目录及历史原件只读比对完毕方可创建。恢复旧原件时保留批注和正文写入记录，按原有授权流程审批，禁止对旧表补写。出现异常先停外发，保留提交和创建请求回执，禁止用旧快照覆盖当前库。

### 逐户授权和后台续办

- 自动整理开启时，管理员在「一户一档」对单份原件授权一次。服务端先持久化授权回执并返回进度，后台核对审批人现行管理资格、公司、接手人、交接、原件、目录和版本。重复请求复用已生效回执。任一关键条件变化须重新授权。页面展示实际卡点，刷新进度不重新申请权限。
- 仅对未登录、无租户、无主身份且三类飞书身份表均无映射的历史占位行，不把它当作可授权的真人账号。不能把实名员工缺失身份、员工离职或权限未知视作已撤权。
- 旧负责人默认收回编辑权。若公司明确批准保留已有部门编辑范围，使用服务器受控单户例外文件，须绑定本次版本、原件与目录、原现负责人、租户、空间及部门。仅当两人当前在职、目录仍具有该部门编辑权且飞书确认两人同属此部门时才生效。仍核验分享范围和接手人权限，移除旧人的直接授权。记录例外并明确标识，禁止将保留部门编辑权标为旧人已撤权。
