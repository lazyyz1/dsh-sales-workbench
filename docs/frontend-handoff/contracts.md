# 03　接口、业务决定和交叉验收

> 2026-12-13 交接时的历史对照。原分支、职责、差异和待办均按当时记录保留。当前需求见[文档目录](../README.md)，上线范围见[线上现状](../CURRENT-STATUS.md)。


依据为 B 的《销售工作台功能链路审计与分工》《给 A 的前端联调清单》《回复 A 分工与接口对齐确认稿》及 v2 权限与 H1 样本，结合 A 审查、后续产品决定和两条分支实际代码重写。旧稿中的计划字段不自动算作已实现。文中 `:id` 为客户 ID，移动客户根路径为 `/sales/m-api/customers`。所有写操作以服务端重新鉴权为准。

## 先固定四件事

1. 同公司且有销售工作台资格者可以查本公司客户。默认先展示本人的待办，切“全部客户”看同事的记录。同事只读，读取原件要留痕。没有主管层级。B 候选已关闭代管。旧样本涉及代管的写操作在本次均按不可写验证。
2. 老板看板要求有效管理身份且被明确指定。普通管理员没有默认入口。指定看板也不授予客户写权限。B 在切换前分别清点显式和旧自动授予用户，交业务负责人确认，禁止批量照搬旧角色。
3. 中间输入框只写内部跟进，图片和录音只作内部证据。军师可以提议和起草，销售决定采纳、修改和是否联系。企微桥接可用时仍需核对收件人并显式确认。提醒只发给员工。
4. 暂不新增成交系统。销售交接单整条入口隐藏到独立接口通过。单客档案、总表、日报和交接推送的回执互不代替。

## C01–C05　证据、速记和授权

| 契约 | A 当前调用与行为 | B 需要核对或补齐 |
|---|---|---|
| C01 | `GET /:id/evidence`，按稳定 ID 翻页。`wecom_archive`、`screenshot_vlm`、`phone_asr`、`legacy_collector` 分源。历史聊天不能推断已接入企微存档 | `messages[]` 与 `latestActive` 保留来源。`coverage=covered/partial/none` 与详情 `evidenceCoverage=chat/none` 分开。`timeEstimated` 缺省视为未知 |
| C02 | `POST /:id/screenshots` 后先核对，`POST /:id/screenshots/confirm` 送 `pendingBatchId` 和编辑后的行。只有上传显式声明版本 2 才带 `confirmationSchema:2` 和每行 `sourceIndex` | `6541fd7` 的确认端支持版本 2，但上传端返回 `index/imageIndex`，尚缺顶层声明。补声明后验证删行。原序号只在本批内有效，服务端验证唯一和边界，原图由服务端映射 |
| C03 | 保存使用 `insertedCount` 与 `dedupedCount`，兼容 `dedupSkippedCount`。缺统计字段不宣称有效沟通。只在明确 `coachEligible`、非重放、有实际新增、开关联动且允许联系时考虑自动触发 | 候选返回 `batchId/customerId/customerVersion/coachEligible` 和两种去重字段，支持同请求回放。补 `metricStatus`、`businessDate`、`reason`、`newIncomingCount`、`firstContactChanged` 及明确回放标记，区分材料确认和业绩。`painPoint` 接口已接受，勾选入口需待规则和能力声明明确后再接 |
| C04 录音 | `POST /:id/recordings`。三端仅展示已支持格式，桌面和手机队列可逐个处理。`GET /:id/followups/transcript` 按版本分页，失败重试用 POST | 首次 202、重复 200 分开。回传录音编号、实际发生时间、时长、处理状态、版本、可重试原因。核对 300 MiB 选择、30 MiB 转码触发及 100 MiB 服务与代理边界、真假格式、重新转写与撤销。上传完成不代表转写完成 |
| C04 速记 | `POST /:id/quick-note`，`source` 只用 `note/paste`。PC 和手机快捷通话只在详情有 `capabilities.quickNoteAction=1` 时启用。相同内容重试复用键，版本回退时重取 | 目前候选动作是 `note/attempt/connected`。只记录尝试时不带新跟进日。核实无标签内部备注是否改变首联。`material_sent` 和 `appointment` 不在该白名单，走计划结果或约定流程。侧栏旧速记和普通内部记录需补统一幂等 |
| C04 军师 | `POST /sales/m-api/sidebar/coach`。接收 `meta/section/delta/drafts/done/error`，逐条检查 `drafts.items[i].priceVerification` | 发送流片段前完成核价，未核价禁复制与直发。客户预算不能充当报价。补来源版本、结构化下一步、失败码、配额与中止后不重复消耗的验证 |
| C05 | 客户响应保留 `readOnly/canEdit` 和 `access.relation/readOnlyReason/actions`。动作包括速记、画像、CRM、截图上传与确认、录音、军师。旧服务只按已知能力显示 | `403 READ_ONLY` 回读只读态。失去工作台资格时按 `MOBILE_SALES_REVOKED/MOBILE_PERSON_INACTIVE` 清理会话。跨公司和越界客户 `404 CUSTOMER_NOT_FOUND`。撤销看板时 `403 MOBILE_BOARD_FORBIDDEN`。补验证旧链接、撤销后播放、后台切回、缓存和迟到响应 |

**截图回放。** 同操作人、同批、同一请求内容超时后重取原结果，禁止再次调用模型或写入业绩。修改内容后提交已解决的批次应冲突。旧服务缺字段只报已知数，不能按新增条数推断可自动调用军师。以下为用于联调的合成请求，第一行已删除，保留下来的行仍指向原始序号 1。

```json
{
  "pendingBatchId": "fixture-batch",
  "confirmationSchema": 2,
  "messages": [
    {"sourceIndex": 1, "direction": "incoming", "content": "明天下午三点回电", "occurredAt": "2026-12-12T02:11:38.500Z"}
  ]
}
```

## C06–C10　计划、看板与外部系统

**C06** 暂缓新增独立的 `ui-projections` 服务。保留现有 [A 跟单服务](../../sales-inbox/modules/mobile-api/followup-plan.mjs)、[PC 工作台](../../sales-inbox/client-src/v2-crm.js) 和 [手机客户页](../../mobile-client/src/pages/customer.js)。`GET /customers/followups` 读个人汇总和时段，`GET/POST /customers/:id/followups` 读写计划。子路径 `/recognize`、`/availability`、`/profile`、`/transcript` 分别用于识别、时间冲突、画像和录音。修改使用请求编号和版本。写入失败保留原输入，成功后刷新日程、列表、计划、证据版本。

**C07 与 H11** 移动看板读取 `/api/boss-board/v1/departments/sales`。独立网页与插件读取 `/api/boss-board/v1/board` 和 `/api/boss-board/v1/departments`。以下条件不能互换。

| 数字或动作 | 明细要求 |
|---|---|
| 跟进中重点 / 重点逾期 | `focus=saPipeline` / 再加 `bucket=P1_OVERDUE`。前者不自动套第一个分组。当前 B 要求 `boss_feishu` 和明确授权，不拿 PC 普通销售令牌拼出名单 |
| 急跟 / 一般逾期 / 今日到期 | `scope=all` 加 `bucket=P0_URGENT/P1_OVERDUE/P1_DUE` 之一。普通销售客户权限仍独立。核实非重点名单是否与看板授权范围相同 |
| 指定人 / 工作号 | 叠加 `ownerId` 或 `wecomAccount=corpId:userId`。PC 仅在已返回的明细里精确联动，缺键提示缺归属。B 补 `alerts[]`、`focus[]` 的 `corpId+userId` 或稳定组合键，不能用人名代替工作号 |
| S/A 健康 | `saPipeline` 是可推进的目标客户，`saOverdue` 只取其中逾期。未逾期比例为两者之差除以总数。分母零返回 null。普通逾期不能代入 |
| 今日进度 | **新增建议** `v2Summary.todayFollowup={dueCustomers,completedCustomers}`。A 已支持有合法分母时展示，未提供时显示实际逾期和急跟。B 再补同口径名单、待核对与分人分号明细。完成一人要求该客户当日应办全部结束，停止与取消不计完成 |
| 期间业务、重加、首联、有效沟通、传图 | 各自独立统计。没有同时间窗明细时只展示。新客与老客沟通不能相除当作转化率。本周已传与近七天建议补传不能相加当分母 |
| 待决雷达 | `POST /sales/team-api/boss-radar`，内嵌兼容 `/api/sales/boss-radar`。单条和批量均核对 `ok` 与每个 `handled[id].at`，恢复需验证移除。处理提醒不改变跟进计划。个人已读、定向催办尚无确认过的服务 |
| 只读抽屉 | 从客户明细进入，按需读取计划、画像与证据。网页端媒体经已授权工作台打开，独立页现有资源策略不支持直接播放临时地址。B 复验已授权管理员能否取得客户读取会话，禁止用老板身份增加销售写权限 |

**C08** 先用手机和企微侧栏接住提醒。B 建议按租户、客户、负责人、计划 ID、版本和提醒时间去重。后台投递前重新读客户状态、渠道许可和最新约定。已完成、改期、转交、勿扰立即取消旧提醒。未接通保留重排，已发资料等待约定时间，等待客户回复不连续催促。关闭页面后的提醒、送达回执和跨端已读仍需后台。严禁把建议、复制、保存、入档当作发送。

**C09** 完整备份数据库、原图、录音及校验清单。先验证人员迁移与未映射编号，再迁移证据，比较逐客顺序、引用、质检、认领和通知。二次运行要求零新增。切换期间冻结写入或做增量追平，恢复演练覆盖新写数据保护与旧版复读。未完成前不切生产读路径。

**C10** 独立交接只需生成并推送飞书。拟沿用 `POST /:id/handoffs`，解除 `NOT_WON` 依赖，但保留版本、只读和红线检查。新设 `POST /:id/handoffs/:handoffId/send`，只接受核准目标、单据版本、幂等键。回执区分草稿、发送中、已收到、失败和结果未知。结果未知先查单再重试。剔除内部标识及未审核材料。B 完成契约、异常、重复和撤权验收后再开放三端。销售页面不复用员工交接表单。

**单客档案** PC 现用 `GET /sales/team-api/followup?lead=<id>`，[回执判定](../../sales-inbox/client-src/customer-archive.js)要求同客户、同版本、已同步、文档核验时间和受信任的飞书文档地址。出现人工冲突、部分写入或过期时隐藏地址。只有允许的失败才可 `retry-sync`。建议补 `GET /sales/m-api/customers/:id/archive-receipt` 返回同等轻量状态和可操作位，供手机与侧栏接入。禁止拼链接或借桌面会话。

## H 系列历史约定的交付位置

| 编号 | 接手时看什么 |
|---|---|
| H1、H9 | 下表 7 个跨版本场景与[合成测试数据](samples.json)。以真实候选回包替换样本复核 |
| H2 | `6541fd7` 已包含 C02、C03 部分实现。尚缺上传能力声明和完整业务计数回执 |
| H3 | `edd0e53` 的 `customer-access.mjs`、`tests/safety1-access.test.mjs`。另测指定、未指定、撤销三类管理员。关闭的代管不作授权依据 |
| H4、H5 | `64512ec` 的速记、`39034a2` 的核价与 `e3e52a4` 的看板。看 `tests/b1-quick-note.test.mjs`、`tests/b2-boss-board.test.mjs` |
| H6 | B 原报告中的缺目录、转接权限待查和按号日报回执都是历史样本，须重新只读清点。先查缺目录再查转接，客户、操作、绑定档案分开计。人员与目标目录清单留在受控环境 |
| H7、H8、H12 | [历史集成快照](https://github.com/lazyyz1/dsh-sales-workbench/tree/a97b933b0f32f1ec6ac44baa315e74ca4b631724/docs/frontend-handoff)、[复验步骤](verification.md)、[验证脚本](verify.mjs)。原始 TAP 可能含个人路径和请求体，只在本地留存 |
| H10 | 家长 S、同行 A、目标机构负责人 S，均活跃。只有机构负责人计入重点。再测零分母、多号和仅一人逾期 |
| H11 | 见上方下钻表，网页与手机会话各自验证 |
| H13 | 本次检查 `sales-inbox/client-src` 和 `mobile-client/src`，现行朋友圈页面依据 `column` 调用。手机 `draft-logic.js` 仍有旧 `momentsFields(scene, …)` 辅助函数。保留旧服务脱敏，旧部署包是否还有流量须查真实调用 |

| H1 / H9 | 场景 | 核验 |
|---|---|---|
| 1 | 本人，正常双图 | 改行、删行后仍打开正确原图。仅明确确认计数才显示已计入 |
| 2 | 仅历史聊天或新旧混合 | 来源可辨，不宣称已接入企微存档。下一页不重复 |
| 3 | 整图重传或同请求回放 | 新增为零或返回原回执，不重复触发军师、提醒或考核 |
| 4 | 方向未知 | 强制人工选方向，未确定不能触发首联。B 验证直接提交返回明确错误 |
| 5 | 旧版缺协议和资格标记 | 仅发送旧字段，禁止不可靠的跨图删行，军师只手动调用 |
| 6 | 转交后仍有销售资格 | 重新读取为同事只读，旧写请求拒绝。个人队列移除，图片和录音查阅留痕 |
| 7 | 真实失权与跨公司 | 会话撤销 403，跨企业客户 404。清理旧内容和媒体，不能依靠历史链接恢复 |

## 业务负责人需要确认的差异

| 旧编号 | 现行处理与需要的决定 |
|---|---|
| Q1 | 未接通只记录尝试，建议三次未接为三次尝试、零次成功。核对首联、最后触达和原约定 |
| Q2 | v2 曾按截图新增客户发言讨论，B 当前 `daily-metrics.mjs` 的 `effectiveCommunications` 读取“挖出痛点”“已接通”和未撤销录音，录音按上传时刻。请决定是否需要通话时长、接通或实际发生时间。先用 21:50/22:05、迟确认、撤销和同客多证据对账再用于考核 |
| Q3、Q4、Q9 | 公司内可读已定，候选关闭代管。老板看板只给指定管理员，名单由业务确认后配置 |
| Q5、Q6 | 候选按当时号记历史业绩，重加计入当日新增。此前提过“关系重加 1、客户新增 0”，需明确关系与唯一客户两项的展示和考核 |
| Q7、Q8 | 员工详报按人和业务日唯一，工作号行仅作挂载。系统建议与手填负责人冲突时保留人工值并提示，核对实际表字段写权限 |
