# Batch 3 后端接口契约（B 方 → A 方）

> 2026-12-11 起。前端对接军师快捷胶囊、朋友圈 v2 等按本文件。

## 交付顺序
1. 飞书客户总表 2 分钟增量同步 —— **✅ 已上线 `05551af`（2026-12-10）**（纯后端，无前端字段；`/api/sales/...` 的总表状态多了 `incremental`）
2. AI 军师 v2 —— **✅ 已上线（2026-12-11）**，见 [long-task/b3-coach-v2-report.md](long-task/b3-coach-v2-report.md)
3. 朋友圈 v2（4 栏目 + 节拍打卡 + 养号模式） —— **✅ 已上线（2026-12-11）**，见 [long-task/b3-moments-v2-report.md](long-task/b3-moments-v2-report.md)
4. 飞书一户一档 5 段式 + 知识库多槽位 —— **✅ 已上线（2026-12-11）**，见 [long-task/b3-dossier-5part-report.md](long-task/b3-dossier-5part-report.md)

## ✅ 第 2 项：AI 军师 v2
- 接口不变：`POST /sales/m-api/sidebar/coach`（SSE：`meta` → `section`/`delta` → `drafts` → `done`，出错 `error`）。
- 请求新增可选 `preset`：`icebreak` 破冰五问、`pain_call` 挖痛点约电话、`objection` 嫌贵/太远应对、`group_lock` 团报锁位、`after_call` 通话后巩固留言。可与 `question` 同时传（question 优先）。非法值 400。`meta.preset` 回显。
- 草稿每条 ≤180 字（原 500）。草稿出站前过红线：P0 草稿直接丢弃；P1/P2 草稿带 `redline: [{ level, category }]`，前端可提示「发送前请检查措辞」；全部被拦时 SSE `error`，`code: 'DRAFTS_BLOCKED'`。
- `meta.knowledgeStatus` 新增 `partial`（部分知识库文档没读到，已用读到的）。原有 `matched` / `no-match` / `failed` / `unconfigured` 不变。
- 勿扰客户（含任何 preset）仍 409 `CONTACT_RESTRICTED`。
- 后端已自动带上 6 字段画像、最近一通录音摘要、阶段/等级/系统标签、在售产品名，前端无需传。

## ✅ 第 3 项：朋友圈 v2
- `POST /sales/m-api/moments/draft`：新增可选 `column`：`video_forward` 视频号转发导语 / `case` 脱敏客户案例 / `insight` AI+教育干货 / `daily` 真实工作日常。传 column 时忽略旧 `scene`；**旧 scene 请求照常可用**。响应新增 `column`、`format`（周六日 insight 为 `weekend_4part`，四段用换行分隔）、`nurture`。
- 出站过滤：含广告法极限词或 P0 的草稿丢弃；外链/联系方式视为无效输出；案例栏目含具体金额或疑似真实人名/机构的丢弃；其余红线命中附 `redline`。全部被丢 422 `DRAFTS_BLOCKED`。
- 养号模式中：`video_forward` 返回 409 `NURTURE_MODE`；productId 被忽略；只出生活化文案。
- `GET /sales/m-api/moments/today`：`{ slots[4]: {key, at, label, required, done, postedAt?}, warnings[]: {code: TOO_MANY_PROMOS|TOO_CLOSE, message}, ratio: {promo, daily, case, target:'4:4:2', hint?}, nurture: {active, since, until} }`。档位 09:40 视频号①（必发）/ 12:10 日常或案例① / 17:40 干货或转发② / 20:40 脱敏案例②（必发）。
- `POST /sales/m-api/moments/checkin` `{ column, postedAt? }` 记一条发圈（1 分钟内重复 409 `DUPLICATE_CHECKIN`），返回 today 结构；撤销 `POST /sales/m-api/moments/checkin/:id/undo`。
- `POST /sales/m-api/moments/nurture` `{ active }`：开启 14 天，到期自动失效，可提前关闭。按人员保存（会话只有人员身份）。

## ✅ 第 4 项：飞书一户一档 5 段式（纯后端，前端无需改动）
- 版式：① 状态名片（负责人/接待企微号/SABC 与系统标签/阶段/最近上传/下次跟进约定）+ ② 6 字段画像原话表 → ④ 沟通与电话纪要（按日期分组）→ ③ AI 诊断与下一步约定 → 相关链接 → ⑤ 人工与主管批注区（永不改动）。沿用老文档 5 个分区锚点，老档标题文字不改，新档用新标题。
- 自动建档门槛：非目标不建；S/A/B、已成交、或目标客户且有已确认截图/录音/补记 才自动建；手动建档不受限。
- 权限：核对结果与上次相同时不再新增审计；同一档 30 分钟内最多重核一次；飞书无写权限的档 30 分钟退避，不影响其他档。
- 知识库：`feishuTargets.knowledge.slots: [{ key, title, token }]`（最多 8 个，key ∈ company/pricing/cases/faq/scripts/custom1..3），不配置时行为不变。

## 附：采集器残留口径调整（后端，feat/b-collector-residue）——✅ 已上线 `d4f7370`（2026-12-12 09:40，随 `fc5a4f5`）

- 客户卡不再下发 `statusUncertain`。`queueStatus` 仍取 `first / following / reactivate / closed`。普通跟进按最近的 CRM 触达、有效跟进或触达事件、可确定时间的收发消息计算。
- `statusReason` 的普通文案为「刚加上，还没聊过」「今天刚加」「加了 N 天，还没聊过」「加了 N 天还没有跟进记录」「今天有跟进」「N 天前有跟进」「N 天没有新的跟进记录」。
- 删除好友、成交和 AI 结论继续使用「客户删了好友」「已成交 ¥金额」「已成交 ¥金额（产品）」「客户说「原话」」「可能成交了：客户说「原话」，在日报里确认一下」「客户说「原话」，M/D 再联系」。客户说以后再联系但未给日期时，也使用「客户说「原话」」。
- `coverage` 有任意有效证据即为 `covered`，没有为 `none`。枚举保留 `partial`，本接口不再产生该值。请 A 一并调整前端「会话存档」相关文案。
- 截图聊天消息新增布尔字段 `timeEstimated`。估算行仍计入条数和最近消息，`firstOutgoingAt`、`lastOutgoingAt`、`lastIncomingAt`、`lastAt` 只取非估算行，没有符合条件的时间时返回空串。历史截图的 NULL 标记按非估算处理。

## 附：采集器残留第二步（后端，feat/b-collector-residue-2）

- 聊天工作台只读当前租户、企微企业和客户的有效 `evidence_messages`。聊天流包含截图 `screenshot_vlm` 和新增的只读历史聊天 `legacy_collector`，按发生时间和证据 ID 排序。`phone_asr`、`wecom_archive` 仍不进入聊天流。截图估算时间的统计口径不变。证据列表沿用原字段，手机和 PC 可将新来源标为「历史聊天」。
- 先在已合库的工作台目录试运行 `node scripts/migrate-local-chats-to-evidence.mjs --data-dir "<数据目录>" [--config "<core.json>"]`。默认只打印消息与认领事件的计划数、客户数、跳过数和原因。核对后在同一命令末尾加 `--apply`，先备份为同目录的 `workbench.sqlite.bak-<时间戳>`，再事务写入。上线切换读取前完成迁移。仅搬运文本、链接和已有占位消息，原消息 ID 作为 `nativeId`，时间按原发生时间且不标估算。认领事件按事件 ID 并入客户时间线，不变更负责人。重复运行不新增已迁移记录，保留旧表。
- 截图确认时按同租户、同企业、同客户的有效截图原写入顺序比对，方向和文本指纹均相同且连续至少两条才去重。单条须在 NFKC 规范化、去空白和转小写后至少 8 个字符。无时间窗口，单独的「好的」「嗯嗯」保留。回执按本批顺序引用已有或新增的证据 ID，不改旧时间。
- 漏问需求和回复敷衍只在所核对业务日、当前负责人有该客户录音转写（`recordingId`）且窗口完整、说话人可辨时判断。只有截图或速记时不产生这两类风险，汇总和看板也复核录音是否仍有效。违规承诺和违反联系限制继续按原话核验。
- 跟进建议、整理、回复和复盘改为引导上传聊天截图或补记沟通。日报将截图和历史聊天中的销售发言按人工处理，仍排除明确标注的系统或自动消息。原负责人只能回看交接时已发生且当时已上传的最近 6 条聊天。
