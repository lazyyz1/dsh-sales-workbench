# 销售工作台 · A 向 B 移交

**2026-12-13　前端本轮交付，B 接手集成、剩余开发、联调、发版和验收。** 交付包含整条 `codex/sales-a-followup` 的工作。源码基准为 [8385cb3](https://github.com/lazyyz1/dsh-sales-workbench/commit/8385cb3527b0a78a87fbcb90cb8599ed43f413fd)。主线与线上没有随本次交接更新。

## B 先做什么

1. **先组装候选。** 对照[合流说明](integration.md)，从 `integration/sales-rebuild` 与 `feat/b-candidate` 核对最新 SHA。B 已包含 [#46 草稿](https://github.com/lazyyz1/dsh-sales-workbench/pull/46)。合入整条 A 分支，处理 3 个文件的 9 处冲突。特别检查 `readOnlyFlags` 导出、`viewSnapshot` 签名和旧客户展示。
2. **先过权限与数据验证。** 重点解决[六个合流差异](verification.md)、未授权读取和写入、旧链接、转交、停联、原件错挂、重复计数、撤销与回写。先跑 `node docs/frontend-handoff/verify.mjs --checks`。
3. **沿真实销售路径联调。** 见[全量清单 S01–S32](matrix.md)。按 P0、P1、P2 做，S21a 管存量，S21b 管独立交接。每项最后一列是后续动作和通过条件。B 也接手相应页面补接，避免等待 A 再开一条功能线。
4. **补齐未交付接口。** 先补截图能力和回执、手机单客档案、后台提醒与取消、实名按号日报、看板名单与今日分母。独立交接、模型生图与更多音频格式另排期。按[接口说明 C01–C10 / H1–H13 / Q1–Q9](contracts.md)确认业务分歧。
5. **验证后再发版。** 用 [verify.mjs](verify.mjs) 跑目标与全量，参照[基准结果](results.json)和[合成样本](samples.json)。交付实际候选 SHA、测试、真机记录、飞书回执、恢复演练与回退点。旧交接按钮在独立链路验收前保持隐藏。

## A 已交付到哪里

| 入口 | 源码与重点 |
|---|---|
| 电脑销售工作台 | [主界面](../../sales-inbox/client-src/v2-crm.js) · [时间轴与分栏](../../sales-inbox/client-src/visual-workbench.js) · [内部聊天与附件](../../sales-inbox/client-src/visual-conversation.js) · [截图核对](../../sales-inbox/client-src/v2-screenshots.js) |
| 跟进与军师 | [跟单操作](../../sales-inbox/client-src/v2-followups.js) · [军师](../../sales-inbox/client-src/v2-ai.js) · [跟单服务](../../sales-inbox/modules/mobile-api/followup-plan.mjs) · [识别](../../sales-inbox/modules/mobile-api/plan-recognition.mjs) |
| 手机和企微 | [客户页](../../mobile-client/src/pages/customer.js) · [侧栏](../../mobile-client/src/pages/sidebar.js) · [提醒](../../mobile-client/src/pages/followup-queue.js) · [朋友圈](../../mobile-client/src/pages/moments.js) · [本地制卡](../../mobile-client/src/moment-card.js) |
| 档案、日报与设置 | [飞书回执](../../sales-inbox/client-src/customer-archive.js) · [日报](../../sales-inbox/client-src/reports.js) · [知识、工作号、审计](../../sales-inbox/client-src/knowledge-and-accounts.js) |
| 登录与管理员 | [办公登录](../../deploy/linux/office-lobby.html) · [员工和管理员](../../deploy/linux/office-admin.html) · [手机页面](../../mobile-client/src/pages/) |
| 老板看板 | [插件和网页共用组件](../../boss-board/client-src/sales-view.js) · [网页入口](../../boss-board/web-src/mount.js) · [手机看板](../../mobile-client/src/pages/boss.js) |
| 开发与发布 | [脚本](../../scripts/) · [测试](../../tests/) · [仓库此前登记的线上状态](../CURRENT-STATUS.md) |

**验收边界**　A 相关测试通过 699 项、跳过 2 项、失败 0 项，浏览器走查 33 个界面状态。全仓仍有失败，A 单独 15 项、B 单独 12 项、隔离试合并 17 项。其中 11 项是两边共有，6 项是组合后出现。未将试合并后端写入交付分支，未做生产迁移、发布或真实外发。

## 界面核对

以下为本地构建配合合成数据的页面截图，用来确认布局、状态和操作入口。模拟回复、客户与业绩均不代表生产。日期固定在测试业务日。

[手机登录](screens/phone-login.png) · [手机聊天](screens/phone.png) · [军师结果](screens/phone-answer.png) · [转内部计划](screens/phone-plan.png) · [朋友圈](screens/phone-social.png) · [团队今日进度有数据时](screens/progress.png) · [老板查看客户](screens/details.png)

### 销售工作台

![横向日程、客户列表、内部聊天、画像与计划](screens/desk.png)

### 老板看板

下图使用没有团队今日完成数的响应，首格展示当前逾期。重点客户总数与抽样明细分开，缺少数据时不得把明细长度当作总数。

![白底分栏、业务量、当前阶段、团队执行矩阵与待决雷达](screens/boss.png)

## B 完成后回填

| 项目 | 回填内容 |
|---|---|
| 候选 | 集成分支、PR、源码 SHA、构建产物及校验 |
| 验收 | 目标与全量结果、未通过项归因、H1/H3 真机与授权记录 |
| 外部接口 | 企微、飞书、模型、转写、提醒的测试环境回执与未开通项 |
| 数据和发布 | 备份、迁移、增量保护、恢复演练、灰度、回退点、线上验证 |
| 遗留 | 受影响功能、风险、暂时处理方式和负责人。禁止粘贴令牌、真实客户原图或录音 |
