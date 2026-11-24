# R2 企微进线、人工首响与飞书通知

工作分支 `codex/redesign-v2`，从 R1 的 `b1e56a8` 开始。Node.js 24.18.0 下基线 154 项通过，R2 全套 170 项通过。

## 验收

| 项目 | 实现及证据 |
| --- | --- |
| 签名回调 | `wecom-callback.test.mjs` 使用腾讯官方下载的 C++ `Sample.cpp` 固定向量验签并解密原文，覆盖客户联系五类、通讯录三类与网关限制。`r2-intake.test.mjs` 验证对应客户、归属与人员审计变更。 |
| 默认轮询 | `wecom-sync.test.mjs` 验证 60 秒默认间隔、成员列表差集和断点、详情预算、新客优先、84061 去重、取详情次数、两次缺席确认和存量导入。 |
| 同一进线 | `r2-intake.test.mjs` 将同步器导入插入回调处理中，核对一张卡、最早跟进人、一次首笔主表写入、一次 0 分钟台账、失败退避及最终回执。 |
| 首响证据 | `first-response.test.mjs` 覆盖四态、3 分钟采集、消息时间和发送人、系统类占位、欢迎语、非系统非文本、换人前聊天、工作时段、人工确认与日报。 |
| 卡片和飞书身份 | `feishu-notify.test.mjs` 验证自建应用令牌、应用范围内的 open ID、跨应用 union ID、租户 user ID、群分页、跨应用人员 @、卡片发送与更新、加密回调及消息回执核对。 |
| 梯度和通道 | `r2-notifications.test.mjs` 验证 0/5/15/30、下班顺延、群 @、两名管理员、旧超时记录取消、未知只发首卡、人工和回调确认、卡片更新重试、旧本机会话核对和今日首响看板。到期、逾期、日报、采集断线、转交均覆盖飞书。`wecom-notify.test.mjs` 保留显式企微通道和既有重试口径。 |
| 真实数据演练 | `scripts/rehearse-intake.mjs` 复制冻结快照，调用 R1 迁移 CLI，设置启用时刻后进入演练，运行生产通知调度器并比较台账和源目录哈希。 |

加密与消息接口以开放平台文档为准。 [企微官方加解密示例](https://developer.work.weixin.qq.com/document/path/90307) · [企微客户联系事件](https://developer.work.weixin.qq.com/document/path/92130) · [飞书发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create) · [飞书更新已发送卡片](https://open.feishu.cn/document/server-docs/im-v1/message-card/patch)

## 首响处理

| 状态 | 条件及转换 |
| --- | --- |
| `not-tracked` | 存量导入、启用前进线、无可核实的企微进线时间或本机独立客户。无首响通知。 |
| `unknown` | 与当前负责人会话未匹配，或缺少近三分钟且晚于进线的成功采集。负责人有进线后出现、尚待关联且有人工外发的会话时，显示「可能已回复（待匹配）」。0 分钟卡片提供确认入口。采集与匹配证据足够后可变为 `waiting` 或 `replied`。 |
| `waiting` | 匹配有效、采集新鲜、还无人工外发证据。失去新鲜度时变为 `unknown`，收到聊天证据或负责人确认后变为 `replied`。 |
| `replied` | 取负责人在其负责期间、加微后最早的人工外发，或更早的负责人确认。保存首响时间、来源和用时，更新卡片，取消待发升级。随后补入更早的有效聊天时可修正用时。 |

提醒按新加坡工作时段累计。日报的用时和未知计数按进线业务日统计，超时按达到超时条件且录入台账的业务日计数。未标明原始类型的非文本占位缺少确认首响所需的证据。任务 A 识别为系统的消息及相应原始类型不计入。卡片点击「我已回复」留有负责人和时间。新待认领会话沿用已有认领事务，旧本机卡的人工核对只将已确认的原聊天作为首响证据，保留两张客户卡。

## 真实数据副本演练

| 项目 | 数量 |
| --- | ---: |
| 客户总数 | 249 |
| 纳入首响 | 0 |
| replied / waiting / unknown / not-tracked | 0 / 0 / 0 / 249 |
| 新客分配 / 旧首响超时 / 5 分钟 / 15 分钟 / 30 分钟 | 0 / 0 / 0 / 0 / 0 |
| 今日到期 / 逾期汇总 | 1 / 1 |
| 日报提醒 / 采集断线 / 转交 | 0 / 0 / 0 |
| 台账新增 / 演练 / 跳过 | 2 / 2 / 0 |
| 历史首响超时 / 实发 / 外部请求 / 错误 / 源副本变更 | 0 / 0 / 0 / 0 / 0 |

复现时将已核准的 R1 映射传给脚本。脚本内部按当前时刻记录首响启用点，以演练模式检查启用时、30 分钟后和 60 分钟后的台账，结束后清理临时拷贝。只打印数量。

```powershell
node scripts/rehearse-intake.mjs --source $ReadOnlySnapshot --link $ApprovedLink
```

## 已有测试调整

- `standalone-workbench.test.mjs` 的健康状态增加 5 秒进线任务，同时验证原任务间隔和停止后的释放。
- `wecom-sync.test.mjs` 的分批等待预期由 120 秒改为 60 秒，有限详情预算先处理新客户，再补齐两位旧客户的线索。
- `wecom-notify.test.mjs` 原单一超时的时间与收件人改为 5/15/30 三档。首响后取消旧失败重试的用例在 5 分钟触发一次发送，再在 6 分钟收到聊天并取消。
- `automatic-collection.test.mjs`、`daily-automation.test.mjs`、`people-identity.test.mjs` 和 `wecom-sync.test.mjs` 的原企微通知夹具显式启用可选企微通道。`people-identity.test.mjs` 补进线事件及启用时刻。原收件人、台账键、频率和退避断言保留。

## 部署配置

1. 先按 R1 停写、备份和迁移。配置企微客户联系 Secret、应用权限、可信 IP，核对现有轮询间隔。配置飞书客户主表，确认应用能查到原业务键并新建和更新记录。
2. 飞书通知应用启用机器人、应用发送消息、更新消息和读取机器人所在群的权限。将应用加进内部「销售首响播报」群，设置页选择它。应用与登录共用时使用应用内 `open_id`。同一提供方的不同应用使用 `union_id`，群内 @ 用通讯录读取通知应用的 `open_id`。不同提供方可使用同一租户的 `user_id`，并在登录应用和通知应用核对字段权限及可见范围。 [飞书用户身份](https://open.feishu.cn/document/platform-overveiw/basic-concepts/user-identity-introduction/introduction)
3. 设置员工能打开的团队链接，在接入检查确认员工采集、主表回执、收件人和群，然后打开正式通知。现有 10 分钟的员工采集默认值沿用。如果要求工作期间持续符合 3 分钟新鲜度，需要配置并验证员工端更短的采集间隔。
4. 上云后将公网 HTTPS 回调转发到团队网关，保持原始签名头与请求体，并将 Host 设置为网关预期地址。企微后台开外部联系人变更及需要的通讯录回调，对应 `intake.callback.enabled` 和 `/sales/callback/wecom`。飞书后台配置 Encrypt Key、Verification Token、回调地址和 `card.action.trigger`，对应 `notify.cardCallback.enabled` 和 `/sales/callback/feishu-card`。公网代理按路径发布这两个入口，办公页面仍走团队访问设置。 [企微回调配置](https://developer.work.weixin.qq.com/document/path/90930) · [飞书卡片回调](https://open.feishu.cn/document/feishu-cards/card-callback-communication)

群成员由管理员创建和选择。客户全量身份合并属于 R3。R2 验收覆盖官方固定向量、带假请求的服务和真实数据离线演练，实际开放平台权限与公网连通性留待部署验收。飞书已发卡片更新使用平台允许的 14 天窗口。 [飞书卡片更新限制](https://open.feishu.cn/document/server-docs/im-v1/message-card/patch)
