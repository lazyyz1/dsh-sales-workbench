# Batch 3 第四项 · 飞书客户档案交付报告

分支 `integration/sales-rebuild`，交付范围为本地工作区。以合成客户、临时数据库、飞书替身和模型输入替身验证。任务给出的 87 份线上文档和约 5.9 万条审计记录是背景数据，本次没有访问线上环境。

## 版式和历史文档

| 原锚点 | 新档一级标题 | 刷新范围 |
| --- | --- | --- |
| 总结 | 状态名片与画像 | 原位置放状态 Callout 和六行原话表。结合正文及可选图片规格计算 hash，内容相同跳过写入。沿用人工冲突核对及保留飞书版本的处理。 |
| 跟进纪要 | 沟通与电话纪要 | 新单元按公司业务时区归入日期二级标题，单元标题为三级。迟到的补记可插回较早日期。日期块 ID、单元版本及写入回执进账本。 |
| 待办 | AI 诊断与下一步约定 | 核心结论、跟进判断、已保存行动和有来源标签的待办。诊断或待办变化时刷新。 |
| 相关链接 | 相关链接 | 工作台链接及已配置的客户主表链接。已保存主表行 ID 时链接直达原行。 |
| 人工备注 | 人工与主管批注区 | 所有自动区间在这个锚点前结束。批注块和第五个锚点都由原文档保留。 |

有账本的老档沿用原五个块 ID 和原标题文字。已发布的历史纪要留在原位；分组从新增或修订的单元开始。日期标题和当日首个单元一次写入，写入前保存请求位置和幂等令牌，回包中断后通过边界及已落块读回核对。锚点缺失或顺序异常时停止对应档案的写入。

状态名片使用当前负责人、接待企微成员号、有效 SABC、系统标签、CRM 阶段、最近一次有效截图或录音上传时间，以及已确认预约。下次约定也可取带 `confirmed` 标记的纪要待办。六字段来自 Batch 2 的 `projectPortrait`：城市、科目、规模、需求方向、卡点与决策人关系。人工值标记「人工」，按原契约，人工值缺原话或依据时间时填「待确认」。候选值不会取代当前值。画像值最多 400 字，画像原话最多 220 字；先处理手机号、卡号和邮箱，再截取展示片段。图文都沿用 `enableGraphics` 开关。勿扰时过滤 AI 主动待办、下一步策略和复盘建议，保留客户已约定事项。

## 自动建档

`qualifiesForAutoDossier` 是纯判定函数。先排除非目标客户，再判断以下任一条件：

- 有效等级为 S、A 或 B。
- 已成交，即 CRM 的 `terminalType` 或 `stage` 为 `won`。旧卡可取「已成交」阶段。
- 身份为 `chain_owner` 或 `single_owner`，并有实质沟通证据。

等级及非目标标记优先使用 CRM 卡片的有效评级投影，兼容旧卡的聊天评级数据。证据包括当前客户、租户和企业下未撤销的已确认截图，已入库且未撤销的录音，以及有正文或速记标签的有效人工跟进事件。已上传的录音可在转写排队时计入证据。仅有普通聊天或模型给出的意向，不足以让低等级客户自动建飞书档案。

自动纳入与发布创建前均检查门槛。已绑定的档案继续同步，人工整理和手动重试可建档。该门槛不改变既有文档的绑定、旧纪要回执或历史客户数据。

## 权限、退避与状态接口

- ACL 比较 `status / owner / former / moved / granted / issues` 六个字段。每次核验仍更新 binding。仅在六字段与上一条落库结果不同的时候新增审计。老 binding 首次读取该绑定最后一条审计，随后使用随绑定事务保存的结果指纹。
- `acl-review-needed` 以审计中的目标负责人和核验时间为准。同一负责人在 30 分钟内跳过复核；负责人再次变更可立即核对。定时核验和发布路径共用注入的 `now`。旧审计全部保留。
- 写正文前使用应用身份检查 `docx` 的 `action=edit`。明确拒绝、HTTP 403 或仓库已有的飞书权限码会把当前操作标记为 `permission-denied`。按「客户 + 发布目标」持久化 30 分钟冷却，新版本或手动重试共用。下一户仍能发布；到期可重新探测。主表回写沿用其单独的回执。
- `GET /sales/team-api/followup-settings` 的 `permissionDeniedCount` 是当前目标中仍挂着写权限拒绝标记的不同客户数。客户档案的同步回执显示 `phase/status` 及 `retryAt`（Unix 毫秒）。成功同步正文后清除跳过标记。

## 知识库配置

在该租户现有 `knowledge` 对象中增加可选的 `slots` 数组。以下仅展示格式，尖括号需替换为实际配置值：

```json
{
  "slots": [
    { "key": "cases", "title": "客户案例", "token": "<该租户的案例节点标识>" },
    { "key": "faq", "title": "常见问题", "token": "<该租户的问答节点标识>" }
  ]
}
```

允许 `company`、`pricing`、`cases`、`faq`、`scripts`、`custom1`、`custom2`、`custom3`，每个 key 使用首个有效配置。标题须非空；token 与原固定槽位共用校验，仅接受 1–128 个英文字母、数字、下划线或连字符。无效条目略过。有效条目与产品、原则、行业一起读取和缓存。单篇失败时保留成功文档并沿用侧边栏的 `partial` 状态。未配置时沿用原来源列表。

## 文件与函数

| 文件（后端路径相对 sales-inbox/） | 主要变更 |
| --- | --- |
| core/index.mjs、core/followup.mjs | 接入确认截图时间、旧卡聊天评级和公司时区；设置接口返回跳过数量。 |
| customer-followup.mjs | `current`、`dossierFacts`、`qualifiesForAutoDossier`、自动纳入、人工任务来源和同步回执。 |
| modules/crm-v2/portrait.mjs | `projectPortrait` 兼容历史快照或局部字段输入。 |
| followup-minutes-renderer.mjs | 五个标题及 `buildRichOverviewBlocks`、`buildRichMemoUnitBlocks`、`buildRichTodoAndLinksBlocks`。 |
| followup-docx-ledger.mjs | `createRichMinutesLedger` 的锚点、日期、写入恢复、概览及诊断刷新；文本块的发布脱敏。 |
| sales-grading.mjs、followup-graphics.mjs | `redactFollowupText`、图中文字及联系限制。 |
| followup-feishu.mjs、feishu-api.mjs | 写权限探针、权限错误识别、按档案降级、`reconcile` / `tickAcl` 审计与退避。 |
| core/feishu-targets.mjs、feishu-reply-knowledge.mjs、core/reports.mjs | 槽位解析、检索与部分可用、知识节点检查。 |
| tests/followup-smart-minutes.test.mjs、tests/followup-replied-only.test.mjs、tests/followup-m4a.test.mjs、tests/reply-knowledge.test.mjs | 新旧标题、表格和脱敏、日期与回包中断、人工区、门槛、权限与槽位回归。 |

## 测试

本地 Node.js v24.20.0。原样运行 `node --test tests/*.test.mjs`，改前和改后均有 144 个文件级失败，错误均为 Node 测试运行器启动子进程时的 `spawn EPERM`。另外使用 `node --test --test-isolation=none tests/*.test.mjs`，让同一批业务用例在当前进程实际执行。

| 检查 | 总数 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 改前全量，单进程 | 1277 | 1229 | 45 | 3 |
| 改后全量，单进程 | 1282 | 1234 | 45 | 3 |
| 改后跟进专项，单进程 | 61 | 54 | 6 | 1 |
| 本项定向回归，含扩展的 ACL 测试 | 6 | 6 | 0 | 0 |

按文件及完整用例名比较，**新增失败 0 项**。本项新增 5 项用例，并将原 ACL 恢复测试的 61 秒等待改为验证 30 分钟边界。定向回归覆盖首次拒写、另一户继续同步、新版本手动重试也受冷却限制、到期恢复，及写入纪要成功后丢失回包的重试。

跟进专项仍有下列 **6 项基线失败**，因此“现有跟进测试全部通过”这一验收项尚未达到。

| 测试文件 | 项数 | 实际原因 |
| --- | ---: | --- |
| `customer-followup.test.mjs` | 1 | H11 在 Windows 初始化临时配置密钥时，沙箱拦截 PowerShell DPAPI 子进程，`spawnSync powershell.exe EPERM`。 |
| `followup-recommendation.test.mjs` | 3 | 推荐逻辑的当前输出为「价格和收费」「客户还没说卡在哪」「补记」，原断言分别匹配「费用与结算」「暂未说明」「补录」。 |
| `followup-smart-minutes.test.mjs` | 1 | Windows PNG 实际渲染测试期望成功，当前环境渲染降级。带图片的飞书块写入及替换已用 PNG 替身验证。 |
| `followup-test-publication.test.mjs` | 1 | 历史测试调用已移除的 `publish-test` 路由，期望 403，当前返回 400。 |

工作区差异通过 `git diff --check`。未提交、推送、部署或调用真实飞书、真实模型。

## 风险与回滚

1. 真实飞书的块渲染、编辑权限探针和应用授权范围尚未在线验证。若应用缺少探针权限，该档会进入 30 分钟退避；可从设置接口和单档回执定位。
2. 已有归档不会批量重排。首次刷新可重写系统拥有的状态、画像和诊断区。已有人工修改的概览继续走原有冲突处理。当前工作区未部署，线上 87 份老档均未参与测试。
3. 代码回滚可使用交付前的后端版本。保留数据库中的 binding、ACL 审计、版本与纪要回执；涉及未完成的区间写入时应先核对该档。旧版本会恢复原排版和重核频率，已写入飞书的日期、高级标题和版本历史需按文档实际状态核对。回滚无需删除审计表或解绑客户。
