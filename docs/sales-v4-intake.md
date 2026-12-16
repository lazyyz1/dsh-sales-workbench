# 企微进线与只读对账契约

适用于 V4 三个阶段的本地代码。独立 M1 和工作台仍分别运行。接口存在不代表已经启用事件拉取。

第三阶段的离线报告增加 `queues`，按快照范围列出截图任务、录音转写、档案发布和 M1 回执的状态数量。缺少相应表时报告 null，不能当作零在途任务。检查不启动任务服务，不输出客户正文、媒体或队列载荷。

## 事件读取

`GET /internal/intake/events` 沿用内部服务鉴权。客户端传 `after_seq`、`checkpoint_seq`、`limit` 和 `include_profile_updates=1`。未请求资料更新的旧读者会跳过部分序号，不可用作连续消费流。

| 字段 | 语义 |
|---|---|
| `instanceEpoch`、`watermark`、`checkpointSeq`、`checkpointEventKey`、`checkpointPrefixHash` | 来源实例、水位和上次提交位置的依据。工作台检查实例、序号连续性与事件键前缀摘要，异常停止，保留已提交位置。摘要用于检测事件键序列变化。 |
| `eventVersion` | 新记录为 2。旧记录为 1 或无版本。升级不修改既有事件或重新排号。 |
| `seq`、`eventKey`、`prefixHash` | 顺序、原始投递标识和事件键链摘要。同库事务提交事实、消费回执与进度。 |
| `corpId`、`externalId`、`customerId`、`followUserId`、`relationEpoch` | 企微企业、外部联系人、由前两者计算的工作台客户编号、实际成员和关系批次。显示名不参与匹配。 |
| `type`、`stateChanged` | 仅实际改变关系的 added 和 re_added 成为加微候选。profile_updated 只补同一关系批次。owner_changed 和删除等保留各自语义。 |
| `addWay`、`stateCode` | 添加方式为非负整数或 null。16 表示获客链接，201、202 为内部流转。0、缺失和未识别的方式待核。渠道值保留原语义，不作为唯一链接编号。 |
| `enteredAt`、`timeProvisional` | 关系添加时间与暂定标识。回调尚缺详情时可先保存暂定时间，不能直接入账。 |
| `occurredAt`、`createdAt` | 来源事件时间和 M1 记录时间。核心另记接收时间。业务日按实际添加时间划分，北京时间 22:00 整归次日。 |

严格模式续读时三个检查点字段均须与已提交位置一致，每条事件都必须携带正确的 `prefixHash`。工作台保存原始字段和按关系批次核对的分类。资料补齐可以更正原事实的有效时间和分类，不能新增一次加微。不同事件键重复描述同一关系时保留投递记录。事件当时仅有一个已核验、同租户且位于生效区间内的员工时记录该员工，区间左闭右开，重叠或无记录时留空。当前负责人独立维护。

工作台轮询只保存实际返回的接待成员、创建时间、添加方式和渠道。首个接待账号和渠道独立保留。对账按企业、客户、接待号和实际添加时刻精确关联。旧台账仅在同客户、同成员、同批次且添加时间一致时补充缺失方式。资料互相矛盾时保留待核。新表已有「接待企微账号」列时，M1 后续更新只改该列的接待人，保留人工「负责销售」。旧表缺少独立接待列时也保留已有「负责销售」，不再以工作号覆盖。M1 的主接待人变更和轮询发现的新号只产生待核线索，均不能直接变更工作台主责。

通知等待补齐期间，未取得明确方式或可信发生时间的详情继续待补。连续五次详情仍不完整时，通知进入 `needs-review`，原因记为 `missing_add_method`，不发群消息。重启仅恢复相同有效关系批次中未尝试发送的待补通知。明确内部转移时取消新客通知。临时网络失败继续执行原退避策略。

## 离线核对

`node scripts/audit-sales-intake.mjs .local/audit/manifest.json` 只读取指定的两份独立 `VACUUM INTO` 副本。输出为脱敏 JSON。副本及清单必须位于本仓库 `.local/`，文件后缀为 `.snapshot.sqlite`，不可有 WAL、SHM 或 journal 伴随文件。环境变量 `SALES_AUDIT_SALT` 设为至少 16 字符的独立随机值，同批复核保持一致，不写入报告。

```json
{
  "tenant": "synthetic-tenant",
  "corpId": "wwSynthetic",
  "verifiedCompany": false,
  "from": "2026-12-15",
  "through": "2026-12-16",
  "workbench": { "file": "core.snapshot.sqlite", "revision": "b95ef3d", "capturedAt": "2026-12-15T18:14:00+08:00" },
  "intake": { "file": "m1.snapshot.sqlite", "revision": "d7e3427", "capturedAt": "2026-12-15T18:32:00+08:00" }
}
```

以上为格式示例。实际复核需填写副本版本和观测时点。只有从独立配置核验企微企业与飞书租户对应关系后，才将 `verifiedCompany` 填为 true。否则仅认可目录中核验过的关系。该字段仅用于离线试算，不能授予访问权限。

`customers` 为指定企微企业在工作台快照中的全量存量，`keep / propose / review` 三类互斥。复核明细中 `insufficient` 表示依据不足，`conflict` 表示冲突。档案队列只反映本地任务状态，无法证明飞书权限。仅在 M1 的客户另列。`additions` 按含首尾的业务日范围统计，无法归日的记录列在 `undated`。来源标识经加盐摘要处理，禁止用导出的标识直接执行认领或转接。
