# 首响提醒与客户身份统一验收记录

分支 `codex/first-response-identity`，基线 `d223537`。Node v24.18.0。验收使用临时合成数据、替代的网络调用及临时网关端口。

| 工作项 | 状态 | 验收记录 |
| --- | --- | --- |
| 首响与跟进通知 | 新增测试通过 | 新客分配、首响工作时段累计、负责人和老板通知、到期汇总、演练、收件人核验、令牌刷新及安全重试均有自动化覆盖。 |
| 企微拉取与生命周期 | 新增测试通过 | 存量预览只读、正式导入断点恢复、两轮缺失、恢复、转交、成员错误去重及换日汇总均有自动化覆盖。 |
| 客户身份和认领 | 新增测试通过 | 销售和老板的数据范围、确切 ID 匹配、旧会话绑定、全部认领动作、批次补传及网关和员工版路径均有自动化覆盖。 |
| 数据迁移 | 新增测试通过 | 三类迁移结果、备份失败中止、SQLite WAL 快照、所有业务存储迁移和二次应用逐字节一致均有自动化覆盖。 |
| 43 项原有回归 | 40 通过，3 失败 | 原测试文件逐字保持。三项旧断言依赖无匹配会话自动建卡。新流程要求先进入待认领，需要调整这些旧断言的预期才能完成原用例的回归验收。 |

## 数据去向

| 存储 | 处理 |
| --- | --- |
| `leads.json`、`lead.json` | 以企微客户为主合并事件、历史资料和跟进。同客户事件按时间排序并去重，人工等级冲突以企微等级为准并记分级事件。未合并客户的原资料保存在待认领记录。 |
| `employee_chat_leads` | 移除已转移的旧客户键，并更新目标记录。独立认领客户使用由公司 CorpID 和会话派生的本机标识生成的 `WECOM-*`。 |
| `local_chat_messages`、`local_chat_revisions` | 迁移完整时间线和旧指纹。同一员工同一稳定消息的冲突保留目标正文及旧指纹，完整旧正文保留于迁移备份。 |
| `local_chats`、`employee_chat_legacy_links`、`employee_chat_threads` | 更新客户或待认领关联，保留多个原始来源。 |
| `employee_chat_batches` | 迁移回执中的客户或待认领 ID，保留批次防重信息。 |
| `employee_chat_claims`、`employee_chat_claim_events`、`customer_identity_files` | 暂存待认领历史、记录认领审计、保存 JSON 迁移的落盘日志。 |
| `customer_dossier_jobs` | 合并同一客户的队列版本、时间和故障信息。 |
| `sales-grade-suggestions.json` | 更新客户键，保留自动评级历史和冲突快照。 |
| `communication-reviews.json`、`appointment-reviews.json`、`diagnosis-reviews.json` | 更新业务日和客户复合键，并保留各自的 `businessEvents` 修订历史。 |
| `customer-dossiers.json` | 更新档案键及证据哈希，保留人工改动、来源、历史证据和抽取记录。 |
| `chat-workspace.json` | 更新对话绑定、画像、回复与复盘、案例关联。合并后可读取原来各绑定中的消息。 |
| `customer-long-term-facts.json` | 合并事实与依据条目，更新客户键。 |
| `customer-master-sync.json`、`customer-dossier-sync.json` | 更新旧键、版本化键和操作业务键。保留原始上传内容、远端行号、回执和人工字段保护。如果统一 ID 查不到迁移前的飞书原行，停止创建或写入，等待核对。 |
| `customer-dossier-target.json` | 迁移 `rows` 和 `sourceIds`，消费已处理的 `verifiedDialogue`。 |
| `wecom-test-notices.json`、`wecom-notifications.sqlite` | 迁移台账客户键，保留送达记录及历史。旧身份下尚未发送的通知记为跳过。 |

`personnel-feishu-sync.json` 使用员工和业务日，归档 SQLite 使用来源和企微会话，账号和同步器记录使用员工或企微外部联系人标识。上述存储无需按工作台客户键改写。浏览器中的旧草稿按本机浏览器的用户和客户哈希保存，离线服务器迁移无法访问，旧草稿也不会自动出现在统一客户卡。

## 全量测试

命令为 `node --test tests/*.test.mjs`。

```text
ℹ tests 71
ℹ pass 68
ℹ fail 3
```

| 原测试 | 首个失败断言 | 新流程结果 |
| --- | --- | --- |
| first read, explicit source consent, stable customer and message import, and shared evidence | `tests/local-wecom-onboarding.test.mjs:87`，期望已建 1 张客户卡 | 暂存会话，已建卡为 0 |
| the local account picker reads only the selected account and rejects mixed collection results | `tests/local-wecom-onboarding.test.mjs:220`，期望已建 2 张客户卡 | 暂存会话，已建卡为 0 |
| unclassified 0.0.18 conversations require one employee review before importing | `tests/local-wecom-onboarding.test.mjs:309`，期望新建 1 张客户卡 | 确定为外部会话后进入待认领，新建为 0 |

## 上线前核对

核对 `notify.agentId`、应用 Secret、`managerUserIds`、应用消息发送权限、应用可见范围、可信 IP 和通知链接。先看演练台账，再开启发送。迁移先停工作台及同步器，核对演练中的同名匹配和待认领归属，备份后执行应用。旧飞书行仍使用旧同步键时，先核对其归属，再在既有行上配置统一键。
