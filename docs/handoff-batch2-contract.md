# Batch 2 后端接口契约（B 方 → A 方）

> 更新于 2026-12-10。每项上线后在此标注实际版本与字段；字段细节以各项交付报告为准。

## 交付顺序
1. 6 字段客户画像（查看 / 手改 / 详情概要）+ 截图识别配置自检 —— **✅ 已上线 `64c0f78`（2026-12-10）**，见 [long-task/b2-portrait-report.md](long-task/b2-portrait-report.md)
2. 红线扩充广告法 / 承诺词库 + P0 优先分页查询
3. 老板看板后端：真实 V2 漏斗 + `byWecomAccount[]` 企微号战报

## 已上线记录

### ✅ 第 1 项（`64c0f78`，2026-12-10）
- `GET /sales/m-api/customers/:id/portrait` → `{ version, fields, summary }`。`fields` 固定 6 个键：`city` 所在城市、`subject` 经营科目、`scale` 校区与学员规模、`needDirection` 核心需求方向（另带 `category`：`招生获客`|`校区经营`|`少儿AI项目`|null）、`blocker` 未转化卡点/顾虑、`decision` 决策人关系。每个字段 `{ label, value, state: 'value'|'unknown'|'cleared', manual, quote, at, candidates }`；`quote/at` 是 AI 依据的客户原话与时间（人工值时为 null）；`candidates` 是人工值之外 AI 新抽到的待核值。
- `POST /sales/m-api/customers/:id/portrait` body `{ version, changes: { city: { value: '广州' }, needDirection: { restore: true } } }`：只接受上面 6 个键；value 1–60 字；`restore` 撤销人工值回到 AI 值。返回新的画像对象（含新 `version`）。
- 错误码：400 参数不合法；403 `READ_ONLY`（只读查看者）；404 `DOSSIER_DISABLED`；409 `VERSION_CONFLICT`（重新 GET 后再存）；429 `RATE_LIMITED`（每人每分钟 30 次）。
- 客户详情 `GET /sales/m-api/customers/:id` 顶层新增 `portraitSummary`（如「广州 · 少儿英语 · 120人单店」，无数据为 ''）；列表不带。
- 画像与 PC 档案是同一份数据：PC「档案修正」与手机/侧边栏的画像手改互相可见。只读查看者 GET 画像会按客户详情口径记查看审计。
- 截图识别：部署预检会校验配置（`screenshotVlm` 填了地址或密钥就必须地址/密钥/模型配齐且 HTTPS；都没填时必须有 DeepSeek 密钥；只填 model = 沿用 DeepSeek 换模型）。线上当前 `deepseek / deepseek-flash`，已实测可识别图片。
