# 线上现状与发版真相总览（唯一阅读入口）

> **开发分支资料**　[2026-12-13 销售工作台前端交接](frontend-handoff/README.md)列出 A 与 B 的待合流工作、验收记录和待补接口。本次仅交接，线上状态仍以实际部署记录为准。

> **阅读规则（人 & AI 必读）**
> 1. **任何开发、审计、排查或上线前，请先读本文件。**
> 2. **`main`** = 线上正在运行的最新稳定版（每次部署后同步）；日常开发与合流在 **`integration/sales-rebuild`**，新功能从它开 `feat/a-*` / `feat/b-*`，合入后删除分支。更新日期 `2026-12-12`，线上 `fc5a4f5`（**A 方 UI v4 前端重建 `69ca8be` 已合入上线**（2026-12-12 09:38）；**采集器残留后端口径调整 `d4f7370` 已单独上线**（09:40，跟进状态按跟进记录、截图估算时间入库、证据覆盖度不再要求会话存档，见 [handoff-batch3-contract.md](handoff-batch3-contract.md) 附节）；**日报改为按接待企微号统计**（2026-12-11，截点 22:00）；A 方修复 `2146674` 已合入；Batch 1 前后端已合并上线；**Batch 2 后端 3 项已全部上线**（6 字段画像、红线扩充与分页、看板 V2 漏斗与战报矩阵）；**Batch 3 第 1 项客户总表 2 分钟增量同步、第 2 项 AI 军师 v2、第 3 项朋友圈 v2、第 4 项飞书一户一档 5 段式已上线**（Batch 3 后端全部完成）（契约见 [handoff-batch3-contract.md](handoff-batch3-contract.md)），契约见 [handoff-batch2-contract.md](handoff-batch2-contract.md)；日报已打开，验收中；老板只读穿透白名单已开：李俊恒、胡浩）。
> 3. 早期方案稿与过程稿已于 `2026-12-10` 从仓库删除（需要时查 git 历史）。**首响考核**和**销售电脑本地企微聊天采集**均已彻底下线，不要按旧代码或旧记忆恢复。

---

## 一、生产服务拓扑与分工边界

| 服务 / 部署目录 | Systemd 单元 | 端口 / 作用 | 当前状态（`2026-12-10`） | 负责线 |
| :--- | :--- | :--- | :--- | :--- |
| **M1 独立企微进线**<br>`/opt/dsh-sales-intake` | `dsh-sales-intake.service` | `127.0.0.1:8091`<br>企微客户联系轮询、飞书总表建行/更新、飞书群新客卡片播报 | 🟢 **已独立上线运行中**<br>已部署到 `d7e3427`（`10:09` 部署；`10:34` 经腾讯云自动化助手重启一次，`active`、监听正常） | **A 线** |
| **主工作台 / 手机端 / 老板看板 / 机器人**<br>`/opt/dsh-sales-workbench` | `dsh-sales-core.service`（及 `harness` / `office-gateway`） | 移动 H5（`/sales/m/`）、桌面端、老板看板、截图入档、红线、AI 分析、日报、飞书机器人 | 🟢 **已部署 `fc5a4f5`（2026-12-12，UI v4 前端 + 采集器残留后端口径）**<br>AI 已恢复；日报新版已打开、验收中；红线灰度待打开 | **B 线为主**<br>（A 线维护看板交互与机器人/红线投递） |
| **Work Pulse 日报与活动采集**<br>`plugins/dsh-work-pulse/` | `dsh-work-pulse-core.service` 等 | 独立部门/员工工作脉搏与日报生成（第 4 批保留的独立运行时） | 🟢 **调度报错修复 `da3cca2` 已上线**<br>`10:09` 重启后每分钟 `tick failed` 已消失 | 共用底座<br>（A 线排查调度） |

### 双方代码与部署边界（防冲突约定）
- **A 线负责范围**：`sales-inbox/modules/intake-master/*`（M1 独立服务需单独部署 `/opt/dsh-sales-intake`）、`sales-inbox/core/feishu-bot*.mjs`、老板看板视图与平台信号（`sales-inbox/platform/boss-board*.mjs`、`boss-board/*`）、红线飞书卡片投递与重试（`sales-inbox/modules/evidence-guard/{alert-delivery,redline-feishu-delivery}.mjs`）、媒体备份、Work Pulse 调度诊断。
- **B 线负责范围**：`sales-inbox/core/index.mjs`、`sales-inbox/store/*`、`sales-inbox/ai-table-fill.mjs`、`sales-inbox/modules/merge/*`、截图入档与红线宿主闭环（`screenshots.mjs`、`evidence.mjs`、`redline.mjs`）、手机端 H5（`mobile-client/`）、主服务器运维配置（`/etc/dsh-sales/core.env` 等）。

---

## 二、功能现状总表

### 🟢 已跑通上线 / 已验证完成
1. **M1 独立企微进线与飞书群播报（已上线运行）**
   - 从主工作台剥离为独立 `dsh-sales-intake.service`，老进线已下线；
   - **新版 Card 2.0 通知卡片**：新客蓝卡 / 老客重加橙卡，顶部高亮**接待企微账号**（不依赖销售绑定姓名），两列四宫格信息 + `@所有人`，底部并排「查看客户总表」+「打开销售工作台（直达 `/sales/m/c/<客户编号>`）」双按钮；
   - **文案与来源**：去掉卡片「首响」文案改为「及时跟进」；完整透传 `add_way=16`（获客链接）与 `wechat_channels`（视频号）归因；`add_way=201/202`（内部共享/离职或管理员分配）只同步总表、静默群播报；成员无客户联系权限（`84061`）按成员跳过；
   - **总表写入安全加固**：同步「接待企微账号」列不覆盖手工「负责销售」；非空表若缺失「客户编号」列名直接拒绝自动新建空列，防止误写重复行。
2. **第 0–1 批止血与移动端飞书自动登录**
   - 统一登录态与会话修复；未绑定企微的员工不会被误踢出工作台；采纳成交不再冲突；手机端飞书/Lark 内打开 `/sales/m/inside` 自动跳转飞书授权（需飞书开放平台配置好重定向白名单）。
3. **第 2 批截图入档与红线投递闭环**
   - 支持销售上传聊天截图 → 草稿预览/编辑 → 确认入档；
   - 关键词/红线告警支持 `1–5` 人白名单投递（每人一张卡、按「告警+接收人」幂等编号、单卡处置全员同步更新为「已处置」、手机号/卡号脱敏与 Markdown 转义）。
4. **第 3 批彻底下线首响考核**
   - 数据层、M1 卡片、飞书机器人、桌面与手机端老板看板全部移除首响指标与超时静默逻辑。
5. **第 4 批彻底下线本地企微采集**
   - 销售电脑本地企微聊天采集助手（`WeComArchive.exe`）停用下线；保留设备配对记录与 Work Pulse 共用的 `pulse-only` 采集运行时；
   - 飞书机器人与老板看板彻底移除采集状态、熔断告警与“没装同步助手”误判待办。
6. **备份与 Work Pulse 调度修复**
   - 备份/校验/恢复脚本纳入 `sales-screenshots` 与录音媒体目录；
   - 修复 Work Pulse 每分钟报 `Work Pulse scheduler tick failed` 根因（HTTP 异常缺少 `.code` 导致 SQLite 绑定 `undefined` 报错、任务卡死在 `running` 绕过 5 分钟退避）。

7. **第 5 批 SABC 评级 v2（`1a69647`，2026-12-10 上线）**
   - 依据销售 SOP 调研：先判身份（家长/同行/其他固定 C 且标非目标，个人老师最高 A），再按意向定级；连锁只作标记。
   - 取消沉默降级：S/A 1 个工作日无新依据「待复核」、第 3 个工作日降一级；B 7 天降 C；上传含客户发言的截图、新录音或「确认等级不变」重新计时。
   - 人工等级优先，AI 只给建议；回流客户高亮；待办新增「今日待更新」；不批量调模型，管理员可用 `scripts/regrade-sabc.mjs` 按名单重评。
   - 老板看板对接字段：`nonTarget`、`reviewDue`、`scale`、`autoDowngraded`（S/A 统计须排除 `nonTarget`）。详见 [long-task/sales-batch-5-sabc-v2.md](long-task/sales-batch-5-sabc-v2.md)。

### 🟡 待配置 / 重构 / 实测验收
1. **AI 已恢复，日报暂停待重构**
   - `2026-12-10` DeepSeek 已充值，`DSH_SALES_PAUSE_AI` 已删除，模型调用、截图识别、画像、AI 填表均已恢复。
   - 日报短暂恢复后按业务要求重新暂停（`DSH_SALES_PAUSE_DAILY=1`）：数据口径已从实时采集变为截图上传，且补跑历史日报会卡主线程 10～13 秒，**需重构后再开**。
2. **红线灰度开启（AI 已恢复，等业务确认后打开）**
   - `DSH_SALES_REDLINE_FEISHU_OPEN_IDS` 尚未配置；确认后配入 **李俊恒、胡浩** 的 `open_id`（为配合测试，胡浩账号已临时设为全量查看的主管）。
3. **飞书「客户跟进总表」建行权：已生效**
   - 线上 `core.env` 自 `2026-12-10 10:09` 起 `DSH_SALES_TABLE_ROWS_BY_INTAKE=1`：`WECOM-` 客户只由 M1 建行，工作台只更新。
   - 开关打开前两边并发建行留下的 2 条重复行已删除（保留 M1 行），总表 358 行无重复。
4. **3 项人工实测待走完**
   - 未绑定企微的管理员能否正常进入办公入口；
   - 飞书内点客户直达链接（已绑企微销售账号 & 老板账号各试一次）；
   - （等 AI 恢复后）企业微信手机端真机上传截图、AI 核对，以及李俊恒/胡浩双人红线卡片联动处置。

### 🔴 已彻底下线的功能（禁止恢复或误用旧代码）
- **首响考核 / 超时静默打卡**：已永久移除，禁止新增或恢复首响倒计时、考核统计、静默按钮。
- **销售电脑本地企微聊天采集（`collector/` 中的销售聊天抓包链路）**：已永久移除；销售聊天证据改由移动端/工作台主动上传截图与电话录音转写提供。

### ⚪ 剩余技术债与下一步业务推进
1. ~~飞书总表全量刷新性能债~~ ✅ 已解决（`d530623` + `05551af`，2026-12-10）：总表改为每 2 分钟只写有变化的已有行，整轮扫描共用读缓存，线上一轮约 1 秒（含飞书索引刷新时约 8 秒，为网络等待）；每日 19:15 定时任务只做 AI 重新分析，不再整表重写。建行权不变（企微客户仅 M1 建行）。表结构（隐藏旧列、新增「最近上传时间」「业务标签」）尚未改，待确认。
2. **清理首响残留兜底死代码**：`sales-inbox/core/index.mjs` 内的 `retiredConfirmation`、`sales-inbox/store/notification-mutes.mjs` 与 `sales-inbox/profile.mjs` 中的「响应考核已下线」临时兜底（不影响运行，后续顺手删净）。
3. **重构总方案已对齐（2026-12-10）**：A 方修订稿合并为 3 个批次，替代原第 5 批重建 / 第 6 批计划；**分工 A = 前端、B = 后端，交接基线 `e85a894`**，边界与 Batch 1 接口见 [handoff-batch1-contract.md](handoff-batch1-contract.md)。现行规则仍见 [sales-sop-rules.md](sales-sop-rules.md)。
4. **日报重构**（`c4e35ae`，**2026-12-10 14:23 已打开**，首张卡片 22:00 验收中）：方案见 [sales-daily-rebuild.md](sales-daily-rebuild.md)，交付报告见 [long-task/sales-daily-rebuild-report.md](long-task/sales-daily-rebuild-report.md)。暂停期（12-09 及以前）只写表不补卡。个人视图日期倒序需在飞书手动设置（应用无排序权限）。
4. **主管权限边界拍板**：确认是否恢复“按团队限定范围的销售主管”角色（当前该角色被禁用，主管默认可看全公司客户）。
5. **采集器残留后续（2026-12-12 审计）**：第一步（跟进状态、老板雷达、截图估算时间、证据覆盖度）已上线 `d4f7370`。剩余：① 消息源统一到 `evidence_messages`、跨批次去重不再依赖时间；② 质检「漏问」只在有录音时判断；③ 「先同步企微聊天」等文案（后端 `followup-recommendation.mjs`、`customer-followup.mjs`，前端「会话存档」文案归 A）；④ 单独一次删死代码（采集路由、`archive.mjs`/`chat-sync.mjs`、`local-wecom-chats.mjs`、路由白名单、看板空壳参数；Work Pulse 的 pulse-only 运行时和 `collector-member-names` 保留）；⑤ 线上清点 `local-wecom-*` 客户编号（这类客户传不了截图）。
6. **分支纪律**：每次部署上线后把 `integration/sales-rebuild` 同步到 `main`；已合入的功能分支及时删除。

---

## 三、关键运维环境变量速查（`/etc/dsh-sales/core.env`）

| 变量名 | 说明 | 当前线上期望状态 |
| :--- | :--- | :--- |
| `DSH_SALES_TABLE_ROWS_BY_INTAKE` | `1` 时 `WECOM-` 客户由 M1 单方建行，工作台只更新不新建，防止总表重复行 | **已设 `1`**（`2026-12-10 10:09` 起） |
| `DSH_SALES_PAUSE_AI` | `1` 时强制拒绝 AI 模型调用（DeepSeek 停服保护） | **已删除**（`2026-12-10` 充值后恢复） |
| `DSH_SALES_PAUSE_DAILY` | `1` 时暂停日报生成与发卡 | 未设置（2026-12-10 14:23 已打开新版日报） |
| `DSH_SALES_SABC_V2_SINCE` | SABC v2 复核计时起点（ISO 时间）；早于此刻的旧等级从此刻起算，避免上线首扫批量降级 | **`2026-12-10T03:03:20.000Z`**（不要改动） |
| `DSH_SALES_REDLINE_FEISHU_OPEN_IDS` | 红线飞书告警白名单（逗号分隔 `open_id`，限 1–5 人） | 待确认后填入李俊恒、胡浩 `open_id` |

---

## 四、相关现行文档入口
- 全仓文档索引：[docs/README.md](README.md)
- 最近各批次真实交付报告：[docs/long-task/README.md](long-task/README.md)
- Linux 部署与独立服务说明：[docs/linux-cloud-deploy.md](linux-cloud-deploy.md)
- 手机端与认证契约（测试强校验文件）：[sales-v2-mobile-auth.md](sales-v2-mobile-auth.md) · [sales-v2-mobile-api.md](sales-v2-mobile-api.md) · [sales-v2-sidebar-coach.md](sales-v2-sidebar-coach.md)
