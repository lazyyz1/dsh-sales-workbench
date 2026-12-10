# Batch 2 后端接口契约（B 方 → A 方）

> 更新于 2026-12-10。每项上线后在此标注实际版本与字段；字段细节以各项交付报告为准。

## 交付顺序
1. 6 字段客户画像（查看 / 手改 / 详情概要）+ 截图识别配置自检 —— **✅ 已上线 `64c0f78`（2026-12-10）**，见 [long-task/b2-portrait-report.md](long-task/b2-portrait-report.md)
2. 红线扩充广告法 / 承诺词库 + P0 优先分页查询 —— **✅ 已上线 `99104d2`（2026-12-10）**，见 [long-task/b2-redline-report.md](long-task/b2-redline-report.md)
3. 老板看板后端：真实 V2 漏斗 + `byWecomAccount[]` 企微号战报 —— **✅ 已上线 `5abb969`（2026-12-10）**，见 [long-task/b2-boss-board-report.md](long-task/b2-boss-board-report.md)

## 已上线记录

### ✅ 第 1 项（`64c0f78`，2026-12-10）
- `GET /sales/m-api/customers/:id/portrait` → `{ version, fields, summary }`。`fields` 固定 6 个键：`city` 所在城市、`subject` 经营科目、`scale` 校区与学员规模、`needDirection` 核心需求方向（另带 `category`：`招生获客`|`校区经营`|`少儿AI项目`|null）、`blocker` 未转化卡点/顾虑、`decision` 决策人关系。每个字段 `{ label, value, state: 'value'|'unknown'|'cleared', manual, quote, at, candidates }`；`quote/at` 是 AI 依据的客户原话与时间（人工值时为 null）；`candidates` 是人工值之外 AI 新抽到的待核值。
- `POST /sales/m-api/customers/:id/portrait` body `{ version, changes: { city: { value: '广州' }, needDirection: { restore: true } } }`：只接受上面 6 个键；value 1–60 字；`restore` 撤销人工值回到 AI 值。返回新的画像对象（含新 `version`）。
- 错误码：400 参数不合法；403 `READ_ONLY`（只读查看者）；404 `DOSSIER_DISABLED`；409 `VERSION_CONFLICT`（重新 GET 后再存）；429 `RATE_LIMITED`（每人每分钟 30 次）。
- 客户详情 `GET /sales/m-api/customers/:id` 顶层新增 `portraitSummary`（如「广州 · 少儿英语 · 120人单店」，无数据为 ''）；列表不带。
- 画像与 PC 档案是同一份数据：PC「档案修正」与手机/侧边栏的画像手改互相可见。只读查看者 GET 画像会按客户详情口径记查看审计。
- 截图识别：部署预检会校验配置（`screenshotVlm` 填了地址或密钥就必须地址/密钥/模型配齐且 HTTPS；都没填时必须有 DeepSeek 密钥；只填 model = 沿用 DeepSeek 换模型）。线上当前 `deepseek / deepseek-flash`，已实测可识别图片。

### ✅ 第 2 项（`99104d2`，2026-12-10）
- 新增红线类别：`outcome_promise` 承诺效果（P0，如「一个月业绩翻倍」「3 个月招满 200 人」）、`ad_absolute` 广告法极限词（P1，如「最好的机构」「全网第一」「首选」「绝对有效」）；`illegal_promise` 扩充（保证招满/包回本/稳赚/百分百有效/无效退款等）。全表与例句见报告。告警的 `reason` 是中文类别名，前端类别对照请加这两个新键（PC `v2-records.js` 的 `redlineRules`、手机 `redline-logic.js`）。
- 只扫销售发出的消息；否定语境（「不能保证…」「禁止宣传行业第一」）不算；常见口语（「最好先…」「最大的问题」「首选什么时间」「打包过去」）已排除。只对之后入档的聊天生效，历史告警不回扫。
- `GET /sales/m-api/redline/alerts` 新增可选参数 `level`、`category`、`ownerId`、`customerId`（两种模式都生效）。**不带 `paged=1` 时仍返回数组**，现有页面不受影响。
- 带 `paged=1`：返回 `{ items, nextCursor, counts: { P0, P1, P2 } }`，P0 在前、同级新的在前；`limit` 默认 50、上限 200；下一页把 `nextCursor` 原样作为 `cursor` 传回，为 null 表示没有更多；非法游标 400 `CURSOR_INVALID`（与客户列表同一错误码，手机端已有中文提示）。`counts` 按当前状态与类别/销售/客户筛选、只计你有权限看的，不受 level 与翻页影响。

### ✅ 第 3 项（`5abb969`，2026-12-10）
- 接口不变：`GET /api/boss-board/v1/departments/sales?range=today|week|month`。响应在 `v2Summary` 同级新增 `v2Funnel`、`byWecomAccount[]`、`bySales[]`；原有 `metrics`（含旧日报漏斗）保留不动，前端改版后可不再展示旧漏斗。
- `v2Funnel.stages[]`：当前各阶段客户数（未首联 → 沟通中 → 方案报价 → 已约时间 → 已成交），`v2Funnel.closed` 给休眠、流失数。
- `v2Funnel.flow[]`：所选期间的新加好友 → 已首联 → 有效沟通 → 成交，每项带 `definition` 口径说明；有效沟通、成交与日报同口径。不再有预约、完成诊断。
- `byWecomAccount[]`：范围内全部接待企微号（数量不写死），每行有负责人、托管人和客户数、新增、单删、首联、有效沟通、紧急、逾期、S/A、本周已传、建议上传、待处置红线（无复核权限时为 null）、账号健康。没关联企微号的客户单独一行「未关联企微号」，只在有数字时出现。`bySales[]` 同样字段，另带该销售名下的 `accounts`。
- 各行加总与 `v2Summary` 团队合计一致；主管只看到自己团队的号和人。字段全表见报告。
