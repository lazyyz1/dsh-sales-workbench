# 前后端交接基线与 Batch 1 接口契约（Track B 回复）

> 日期：2026-12-10 · 回复对象：A 方《master-plan-v2-aligned.md》
> 结论：修订稿**同意**。分工确认：**A = 前端，B = 后端**。下面是交接基线、需补齐的边界和 Batch 1 接口字段（含对 A 方草案的修正）。

---

## 一、交接基线

- **基线 commit：`e85a894`**（`main` 与 `integration/sales-rebuild` 当前 HEAD）。工作区无未提交改动，三个前端目录在此之后 B 方不再修改。
- 日报验收（解除暂停、核对卡片与视图）只涉及后端与飞书，不碰前端目录，**不阻塞交接**，A 方可立即从 `e85a894` 拉 `feat/a-batch1-*` 开工。

## 二、文件独占边界（补齐 A 方清单的空白）

| 范围 | 归属 | 说明 |
|---|---|---|
| `mobile-client/src/**`、`mobile-client/dist/**` | A | dist 由 A 构建提交 |
| `sales-inbox/client-src/**`、`sales-inbox/client.js` | A | 同上 |
| `boss-board/client-src/**`、`boss-board/client.js`、**`boss-board/web-entry.js`** | A | `web-entry.js` 是浏览器端渲染，归前端 |
| **`boss-board/index.js`、`boss-board/*.mjs`** | B | 看板服务端与数据契约 |
| `sales-inbox/**/*.mjs`（含 `core/`、`store/`、`modules/`、`platform/`） | B | 含飞书机器人 `feishu-bot*.mjs`、卡片回调，原 A 方后端文件一并移交 B |
| `sales-inbox/modules/intake-master/**`（M1） | 暂不动 | 需改时单独对齐 |
| `scripts/build-*.mjs` | A | 前端构建脚本 |
| `deploy/**`、服务器 `/etc/dsh-sales/*`、Caddy | B | |
| `tests/` | 按被测对象 | 前端渲染类（`frontend-shell`、`mobile-client*`、`mobile-boss-page`、`mobile-sidebar` 等）归 A；接口与规则类归 B。改对方测试前先说 |
| `docs/` | 共用 | `CURRENT-STATUS.md` 由 B 在每次部署后更新 |

**流程**：A 推 `feat/a-*` → B 合入 `integration/sales-rebuild`、跑全量测试、部署 → 同步 `main`。B 的接口先出契约与测试，再告知 A 可联调。

---

## 三、Batch 1 接口契约（B 方定稿，含修正）

通用：路径在 `/sales/m-api/`（PC 通过 `pc-mobile-session` 换票后同样可用）；非本人数据一律带 `readOnly: true`；写接口在只读会话下返回 `403 READ_ONLY`。

### 1. 企微工作号
`GET /sales/m-api/wecom-accounts`
```json
{ "accounts": [{
  "corpId": "", "userId": "", "name": "企微原名", "displayName": "别名或原名",
  "ownerId": "P-…|null", "ownerName": "", "isPrimary": true,
  "bindingStatus": "verified|pending-verify|mismatch", "status": "active|unbound|unclaimed",
  "deputy": { "personId": "", "name": "", "until": "ISO" } , "customerCount": 0,
  "healthStatus": null
}] }
```
- 数据来自现有 `employee_wecom_accounts` + `unclaimed_wecom_accounts`，**不限数量**。
- **修正**：`healthStatus` 目前没有数据来源（`account_health` 尚不存在），Batch 1 固定返回 `null`，Batch 2 再接。`deputy` 增加 `until`（托管截止时间），过期自动失效。
- 范围：管理员/老板看全部；主管看全部（团队范围角色当前未启用）；销售只看自己的号。

`POST /sales/m-api/wecom-accounts/:corpId/:userId`（仅管理员）：`{ displayName?, deputy?: { personId, until } | null }`，写审计。
- **修正**：**改绑负责人不走此接口**，沿用现有认领/交接流程（涉及客户归属与历史），避免绕过交接记录。

### 2. 自定义标签
- **存储复用现有 `crm.tags`**（`[{ kind, value }]`，已有校验），不新建表：自定义标签 `kind: "custom"`，意向产品 `kind: "product"`，系统状态标签由后端实时派生、不存储。
- 写入沿用 `POST /sales/m-api/customers/:id/crm`，字段 `customTags: string[]`、`productTags: string[]`（整组覆盖）。
  - 规则：NFKC 归一、去首尾空格、去重；单个 ≤20 字；每个客户自定义标签 ≤15 个。
  - **修正**：整组覆盖须带 `version`（客户当前版本），版本不符返回 `409`，防止两端同时改互相覆盖。
  - 「改名」= 修改这个客户的标签数组；**不提供团队级批量改名**。
- `GET /sales/m-api/tags/suggestions` → `{ "customHot": [{ "tag": "", "count": 0 }], "productTags": [""] }`：本租户近 90 天使用频次前 30；产品标签读 `business_profile` 在售产品。
- 同步到飞书总表「业务标签」列放在 Batch 3（总表增量同步），该列需新建。

### 3. 老板 / 主管只读穿透
`GET /sales/m-api/customers` 新增参数：`ownerId`、**`wecomAccount=corpId:userId`**（**修正**：企微 userId 只在企业内唯一，须带 corpId），以及 `bucket/stage/grade/tag/targetOnly/q`。列表项增加 `canEdit`、`readOnly`、`lastUploadedAt`、`wecomAccountName`、`ownerName`、`systemTags`、`productTags`、`customTags`。

`GET /sales/m-api/customers/:id`、`/evidence`：只读会话返回 `readOnly: true`；截图原图与录音用短时有效的签名地址。

- **修正**：客户 ID 实际格式是 `WECOM-` + `sha256(corpId:externalId)` 前 24 位（不是 `WECOM-<corpId>-<externalId>`）。跨企业不冲突靠哈希保证；按企业过滤用客户记录里的 `wecom.corpId`。
- 范围：`boss_feishu` 会话按登录人所属 `tenantKey` 下已登记的 corpId 范围；不再要求会话自带 corpId。
- **查看审计**：新表记录 `viewerId, sessionKind, customerId, resourceType(detail|screenshot|recording), resourceId, at`；只记详情、原图、录音，不记列表。
- 上线前提：老板同意（A 方已转达）；B 方实现后先只对白名单账号开放验证。

### 4. 截图去重与手机录音上传
- 截图：跨批次重复消息已能识别并跳过（线上实测 5 条全跳过）；Batch 1 补**同一批内长图首尾重叠**的去重，确认接口返回 `dedupSkippedCount`。快传候选客户 `candidateCustomers` 只做提示，**必须由销售选定客户后再确认入档**。
- 录音：`POST /sales/m-api/customers/:id/recordings?extension=m4a`，请求体为原始音频，上限 50 MB，格式以现有转码支持为准；返回 `{ recordingId, status: "transcribing" }`，转写异步完成后出现在 `/evidence`。
  - **B 方需同步改 Caddy**：当前只有 PC 录音路径放宽到 50 MB，手机路径要加同样的放行。

### 5. 粘贴 / 速记入跟进补记
`POST /sales/m-api/customers/:id/quick-note`：`{ text (≤2000 字), quickTags?: string[], nextFollowAt?: ISO }` → 写入现有跟进补记。计入「已首联」和「今日已跟进」，**不作为评级依据**。侧边栏「粘贴并顺便记一条」调用同一接口。

---

## 四、规则口径（据 A 方转达的业务拍板，B 方按此实现）

- SABC：先判身份 → 再按客户原话定级；有未来约期（`nextFollowAt > today`）时冻结降级计时；无约期时 S/A 1 个工作日无新依据进待复核，第 2 个工作日降一级。
- 休眠：后端只校验 `wakeAt > today`，默认值由前端预填下一个工作日。
- 老板穿透：只读 + 租户内 corpId 校验 + 查看审计。

## 五、B 方 Batch 1 交付顺序

1. 企微工作号查询（只读）+ 自定义标签存储与联想 —— **✅ 已上线 `9da348f`（2026-12-10）**，实际字段与示例见 [long-task/b1-wecom-accounts-tags-report.md](long-task/b1-wecom-accounts-tags-report.md)
2. 快速补记 / 粘贴入跟进 —— **✅ 已上线 `b1221ae`（2026-12-10）**，见 [long-task/b1-quick-note-report.md](long-task/b1-quick-note-report.md)
3. 老板只读穿透（含审计表、白名单验证） —— **✅ 已上线 `ef0079d`（2026-12-10，白名单未开）**，见 [long-task/b1-readonly-view-report.md](long-task/b1-readonly-view-report.md)
4. 手机录音上传（含 Caddy）+ 批内截图去重 —— **✅ 已上线 `1f5709d`（2026-12-10，含截图原图查看）**，见 [long-task/b1-mobile-media-report.md](long-task/b1-mobile-media-report.md)
5. SABC 重建 + 唯一 `actionBucket`（未首联、今日已跟进、勿扰锁、约期冻结） —— **✅ 已上线 `5dcc377`（2026-12-10）**，见 [long-task/b1-sabc-bucket-report.md](long-task/b1-sabc-bucket-report.md)

每项完成后在本文件追加「已上线」标记和实际字段，A 方以此联调。


## 已上线记录

### ✅ 第 1 项（`9da348f`，2026-12-10 14:46）
- `GET /sales/m-api/wecom-accounts`、`POST /sales/m-api/wecom-accounts/:corpId/:userId`（管理员；改别名 / 托管；`ownerId` 一律 400）
- `POST /sales/m-api/customers/:id/crm` 支持 `customTags` / `productTags`，须带 `version`，冲突 `409 VERSION_CONFLICT`，只读 `403 READ_ONLY`
- `GET /sales/m-api/tags/suggestions` → `{ customHot: [{tag,count}], productTags: [] }`
- 线上：358 个客户分布在 10 个接待企微号；已绑定 6 个号、待认领 22 个

### ✅ 第 2 项（`b1221ae`，2026-12-10）
- `POST /sales/m-api/customers/:id/quick-note`：`{ version, text?, quickTags?, nextFollowAt?, source?: note|paste }`；`text` ≤2000 字，`quickTags` 限 已核规模/挖出痛点/已约时间/未接通/嫌贵/需商量，二者至少其一
- `nextFollowAt` 今天及以后任意日期；结案客户 409 `CUSTOMER_CLOSED`、勿扰客户 409 `CONTACT_RESTRICTED`（记录本身仍允许）
- 版本冲突 409 `VERSION_CONFLICT`；只读 403 `READ_ONLY`；每人每分钟 20 次，超出 429 `RATE_LIMITED`
- 效果：新客户推进为已首联（`firstContactAt`），记 `lastTouchAt`；不进入评级；进入一户一档。返回最新客户详情与 `version`

### ✅ 第 3 项（`ef0079d`，2026-12-10，灰度开关关闭）
- 开关 `DSH_SALES_READONLY_VIEWERS`（personId 逗号分隔，`*` 全部）：未设置时老板仍 403，行为不变
- 只读查看者（飞书登录老板；sales_pc/sales_wecom 中 ALL/TEAM）可看本租户已登记企业的全部客户；列表参数 `ownerId`、`wecomAccount=corpId:userId`；列表/详情带 `readOnly`、`canEdit`、`wecomAccountName`
- 写接口（crm、quick-note、截图上传/确认/丢弃、成交、交接）对只读一律 403 `READ_ONLY`，响应附 `canEdit:false, readOnly:true`
- 有效托管人（`deputy.until` 未过期）可读写被托管号客户，**同样需在白名单内**
- 录音：详情里 `recordings[].mediaUrl`，5 分钟有效、绑定当前会话和客户，支持 Range；过期/串客户 403 `MEDIA_LINK_INVALID`
- **截图原图暂无查看接口**（原图保存 30 天），只读查看者目前只能看识别后的聊天文字
- 查看审计 `GET /sales/m-api/view-audit?customerId=&viewerId=&limit=`（仅管理员，limit ≤200）

### ✅ 第 4 项（`1f5709d`，2026-12-10）
- `POST /sales/m-api/customers/:id/recordings?extension=&occurredAt=&callId=`，请求体为音频原始字节，≤50 MB（Caddy 已放行），每人每分钟 6 次；同文件重复返回已有录音；只读 403 `READ_ONLY`，托管人可传
- 截图上传响应新增 `duplicateImages`（同批重复图的原序号，只识别一次）；待确认结果中跨批相同图片标 `alreadyUploaded: true`（不拒绝）
- 截图来源消息新增 `imageUrl`（5 分钟签名、绑定会话与客户）→ `GET /sales/m-api/customers/:id/screenshot-media?ref=&expires=&sig=`；原图超 30 天被清理返回 410 `MEDIA_EXPIRED`；签名无效/过期 403 `MEDIA_LINK_INVALID`；只读查看留痕

### ✅ 第 5 项（`5dcc377`，2026-12-10）
- 等级视图：老师（AI 判定）= C 且 `nonTarget: true`；`scale` 新增 `small`（单校区明确 <100 人，S/A 封顶 B）；人工定级不受身份关影响。
- 降级：S/A 1 个工作日无新依据 `reviewDue: true`，第 2 个工作日降一级（`decayed` 文案「连续 2 个工作日无新依据…」）；`nextFollowAt` 在今天之后时冻结（不待复核、不降级），约期到达后重新计时。
- `actionBucket` 新增 `touchedToday`；reason 变化：**删除 `awaiting_reply`**，新增 `contact_restricted`（P2_WAITING）、`returning`（P0_URGENT）、`touched_today`（P2_WAITING）。完整判定顺序见报告。
- 截图确认 / 录音入档 / 快速补记都会写 `crmV2.firstContactAt`（首次，且 `new`→`contacting`）与 `lastTouchAt`、`lastTouchSource`（`screenshot`|`recording`|`quick-note`）。
- 截图确认响应新增 `customerVersion`（有新消息入档时返回，响应时最新版本号）；手机录音上传响应原本就带 `version`。前端拿到后更新本地版本号，避免下一次编辑 409。
- 列表 `GRADE_UPDATE` 不再包含勿扰客户；同组排序第 5 键由「最近来信」改为「最近跟进 `lastTouchAt`」。
- 军师：勿扰客户 `POST /sales/m-api/sidebar/coach` 返回 409 `{ code: 'CONTACT_RESTRICTED' }`。
- **A 方需改**：手机 / PC 前端的旧 `awaiting_reply` 文案映射与「3 个工作日」降级说明。

### ✅ 补齐 `systemTags`（`f99a103`，2026-12-10）
- 列表与详情卡片新增 `systemTags: string[]`（只读）。顺序：`目标客户`（AI 判定连锁/单校区老板且非目标为假）、`非目标`、`未首联`、`待复核`、`回流`、`休眠`、`已删`、`勿扰`、`今日已跟进`；其后附旧版无 custom/product 分类的标签值（如渠道、需求的原值，不带分类前缀）。
- `customTags` / `productTags` 不变。

### A 方前端 `07f9878` 已合入并上线（`f99a103`）
- 合入后全量测试唯一新增失败：`tests/mobile-evidence.test.mjs`「详情页挂了聊天记录面板，展开时才请求」——断言的是旧版 `customer.js` 里的 `evidencePanel()` 结构，新版详情页已改为分栏。**请 A 方按新结构更新或删除该用例**，并确认聊天记录仍是展开时才请求。
- 第 5 项新增 reason（`returning` / `contact_restricted` / `touched_today`）与删除的 `awaiting_reply`，A 方前端映射表尚未更新。

### 只读穿透白名单已开（2026-12-10）
- `DSH_SALES_READONLY_VIEWERS` = 李俊恒、胡浩（按员工 ID）。两人用飞书登录手机老板页 `/sales/m/boss` 或 PC 看板即可穿透只读查看；详情、原图、录音的查看都会记入 `customer_view_audit`。
