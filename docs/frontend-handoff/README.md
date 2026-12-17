# 前端入口与联调

前后端由同一开发组维护。开发从 `integration/sales-rebuild` 开分支，生产状态和集成进度见[线上现状](../CURRENT-STATUS.md)。旧的两条交接分支已经合流，历史冲突说明和当时的失败记录可从 [2026 年 12 月的交接快照](https://github.com/lazyyz1/dsh-sales-workbench/tree/a97b933b0f32f1ec6ac44baa315e74ca4b631724/docs/frontend-handoff) 查询。

## 如何使用

1. 按[验证步骤](verification.md)先检查三端构建和路由导入，再按业务场景测试。
2. 用[历史场景清单](matrix.md)定位 S01–S32 和界面入口，用[接口对照](contracts.md)及[合成样例](samples.json)复核跨版本兼容。历史分工和待办只反映交接时点。
3. 以[客户权限和业务规则](../sales-sop-rules.md)、[手机接口](../sales-v2-mobile-api.md)、[V4 账号与交接](../sales-v4-accounts.md)及[M1 与历史业绩](../sales-v4-intake.md)判断最新行为。

## 源码入口

| 入口 | 源码与重点 |
|---|---|
| 电脑销售工作台 | [主界面](../../sales-inbox/client-src/v2-crm.js) · [时间轴与分栏](../../sales-inbox/client-src/visual-workbench.js) · [内部聊天与附件](../../sales-inbox/client-src/visual-conversation.js) · [截图核对](../../sales-inbox/client-src/v2-screenshots.js) |
| 跟进与军师 | [跟单操作](../../sales-inbox/client-src/v2-followups.js) · [军师](../../sales-inbox/client-src/v2-ai.js) · [跟单服务](../../sales-inbox/modules/mobile-api/followup-plan.mjs) · [识别](../../sales-inbox/modules/mobile-api/plan-recognition.mjs) |
| 手机和企微 | [客户页](../../mobile-client/src/pages/customer.js) · [侧栏](../../mobile-client/src/pages/sidebar.js) · [提醒](../../mobile-client/src/pages/followup-queue.js) · [朋友圈](../../mobile-client/src/pages/moments.js) · [本地制卡](../../mobile-client/src/moment-card.js) |
| 档案、日报与设置 | [飞书回执](../../sales-inbox/client-src/customer-archive.js) · [日报](../../sales-inbox/client-src/reports.js) · [知识、工作号、审计](../../sales-inbox/client-src/knowledge-and-accounts.js) |
| 登录与管理员 | [办公登录](../../deploy/linux/office-lobby.html) · [员工和管理员](../../deploy/linux/office-admin.html) · [手机页面](../../mobile-client/src/pages/) |
| 老板看板 | [插件和网页共用组件](../../boss-board/client-src/sales-view.js) · [网页入口](../../boss-board/web-src/mount.js) · [手机看板](../../mobile-client/src/pages/boss.js) |
| 开发与发布 | [脚本](../../scripts/) · [测试](../../tests/) · [生产版本与集成状态](../CURRENT-STATUS.md) |

## 界面核对

以下为 2026 年 12 月 13 日的本地构建配合合成数据的页面截图，用来确认布局、状态和操作入口。模拟回复、客户与业绩均不代表生产。日期固定在测试业务日。

[手机登录](screens/phone-login.png) · [手机聊天](screens/phone.png) · [军师结果](screens/phone-answer.png) · [转内部计划](screens/phone-plan.png) · [朋友圈](screens/phone-social.png) · [团队今日进度有数据时](screens/progress.png) · [老板查看客户](screens/details.png)

### 销售工作台

![横向日程、客户列表、内部聊天、画像与计划](screens/desk.png)

### 老板看板

下图使用没有团队今日完成数的响应，首格展示当前逾期。重点客户总数与抽样明细分开，缺少数据时不得把明细长度当作总数。

![白底分栏、业务量、当前阶段、团队执行矩阵与待决雷达](screens/boss.png)
