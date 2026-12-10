# Batch 1 第五项 · SABC 与客户待办

分支 `integration/sales-rebuild`，基线 `2df2c13`。交付范围是本地工作区。规则依据见[销售 SOP 第一至四节](../sales-sop-rules.md)和[交接契约第四节](../handoff-batch1-contract.md)。

## 评级与约期

| 判定顺序 | 规则 |
|---|---|
| 身份 | 个人老师、机构老师、家长、同行竞品和其他非目标固定 C。自动评级输出 `nonTarget: true`。人工定级沿用人工等级。 |
| 规模 | `chain` 为连锁或多校区。`single` 为单校区且至少 100 人或未说人数。`small` 需要客户明确说单校区不足 100 人，最高 B。`unknown` 不降低等级。 |
| S | 知价后问报名、付款、定金，或已约好到访、签约。 |
| A | 已问价格、地点、培训方式等细节，且未明确拒绝。 |
| B | 对用 AI 招生或经营感兴趣，尚未问具体细节。 |
| C | 不再回复、只寒暄、明确拒绝，或非目标客户。仅凭两次上传的时间差不能认定客户不再回复。 |

S/A/B 沿用客户原话校验。截图和录音可以提供原话，销售补记与 `touch` 事件不作为评级依据。已有自动评级在读取时应用老师和规模上限。单凭读侧纠偏不会写客户版本，也不会产生降级事件。

复核沿用上海业务日期、配置的销售工作日及 `DSH_SALES_SABC_V2_SINCE`。起算当天为第 0 天。S/A 到第一个销售工作日显示待复核，到第二个降一级，理由为「连续 2 个工作日无新依据，X 自动降为 Y」。B 满 7×24 小时降 C。成交、流失、休眠沿用原有排除规则。例行扫描和命令仍通过 `settleGradeReview` 兑现到期降级。

未来约期冻结 S/A/B 的待复核和降级。到期后取原起点与约期业务日零点中较晚的时刻。例如周五约下周一，周一为第 0 天，周二待复核，周三降级；若周二又有新依据，从周二重新计时。

## 给前端的 actionBucket 契约

每个客户取下表第一个匹配项。每个结果都有 `bucket`、`reason`、`dueDate`、`touchedToday` 和 `evidenceCoverage`。业务日按 Asia/Shanghai 划分。`touchedToday` 始终反映 CRM 最近跟进是否在今天，即使更高优先级决定了分组。勿扰时另有 `contactRestricted: true`。

| 顺序 | 条件 | bucket | reason | dueDate |
|---|---|---|---|---|
| 1 | 成交或流失 | P3_CLOSED | terminal_closed | null |
| 2a | 休眠，唤醒日在未来 | P3_CLOSED | sleeping_waiting | 唤醒日 |
| 2b | 休眠，唤醒日已过 | P1_OVERDUE | sleeping_overdue | 唤醒日 |
| 2c | 休眠，唤醒日在今天或缺失 | P1_DUE | sleeping_due | 唤醒日或 null |
| 3 | 勿扰 | P2_WAITING | contact_restricted | null |
| 4 | new 且无 CRM 首联和聊天首次外发时间 | P0_URGENT | never_contacted | null |
| 5 | 评级视图 returning 为真 | P0_URGENT | returning | null |
| 6 | 今天已跟进 | P2_WAITING | touched_today | null |
| 7 | 下次跟进日早于今天 | P1_OVERDUE | follow_overdue | 跟进日 |
| 8 | 下次跟进日为今天 | P1_DUE | follow_due | 跟进日 |
| 9 | 其余 | P2_WAITING | waiting | 未来跟进日或 null |

分组排序为 P0_URGENT、P1_OVERDUE、P1_DUE、P2_WAITING、P3_CLOSED。组内依次按等级、连锁优先、到期日升序、最近跟进降序、客户 ID 升序排列。单独一条来信不再改变紧急度。手机列表、详情、军师客户卡和老板看板共用同一判断。勿扰客户也从列表的「今日待更新」计数和筛选中排除。日报、飞书跟进档案和客户总表未发现按旧 reason 分支的调用点。

## 首联、审计与军师

- 截图确认且有新增消息、录音首次成功入档、快速补记成功时，以提交时刻写 `crmV2.lastTouchAt`，来源分别是 `screenshot`、`recording`、`quick-note`。新客缺少首联时同步写 `firstContactAt` 并转为 `contacting`。
- 媒体入档在同一 SQLite 写事务内调用带当前版本的 `updateCustomer`，新增 `type: 'touch'` 事件，记录实际操作人、时刻、来源和批次或录音 ID。补记保留既有 `follow` 事件。待确认截图、全重复批次及重传录音均不会刷新触达。新录音可以重置复核时钟，只有出具客户原话的材料才可支持 S/A/B。
- 手机客户页与侧边栏使用同一条 `POST /sales/m-api/sidebar/coach`。授权通过后，勿扰客户返回 HTTP 409，响应为 `{"code":"CONTACT_RESTRICTED","error":"客户已设勿扰，军师不再给主动跟进建议"}`。该错误码原已用于排计划，本次也用于军师。读取客户详情、档案及证据沿用原权限。

## 改动文件

| 目录 | 文件 |
|---|---|
| sales-inbox/ | ai-table-fill.mjs、chat-grading.mjs、recordings.mjs |
| sales-inbox/core/ | index.mjs |
| sales-inbox/modules/crm-v2/ | grade-review.mjs、view.mjs、touch.mjs（新增） |
| sales-inbox/modules/evidence-guard/ | screenshots.mjs |
| sales-inbox/modules/merge/ | evidence-services.mjs |
| sales-inbox/modules/mobile-api/ | customers-routes.mjs、quick-note.mjs |
| sales-inbox/modules/shared/ | contracts.mjs |
| sales-inbox/modules/sidebar/ | coach-route.mjs |
| sales-inbox/platform/ | boss-board-v2-signals.mjs |
| scripts/ | preview-workbench.mjs |
| tests/ | b1-sabc-bucket.test.mjs（新增）、b1-mobile-media.test.mjs、b1-quick-note.test.mjs、chat-grading.test.mjs、crm-v2-legacy-mapping.test.mjs、crm-v2-view.test.mjs、mobile-customers-api.test.mjs、pc-v2-crm.test.mjs、sabc-v2.test.mjs、sales-v2-contracts.test.mjs、sales-v2-step5-evidence-screenshots.test.mjs |
| docs/ | sales-v2-crmv2-mapping.md、sales-v2-mobile-api.md |
| docs/long-task/ | b1-sabc-bucket-report.md（本报告） |

## 验证与交接风险

- `node --test tests/b1-sabc-bucket.test.mjs` 共 9 项通过。覆盖身份与规模、读侧无回写、跨周末与约期、B 七天、分组优先级、军师 409，以及通过截图确认、PC 与手机录音入口实际写入临时 SQLite。注入客户写入失败后，截图证据、录音记录和转写任务随事务回滚，重试成功。
- 旧回归覆盖 22 个测试文件，共 284 项，283 项通过，1 项失败，0 项跳过。Windows 环境下 Node 子进程标准管道报 `spawn EPERM`，验证采用单进程测试运行器，临时适配器通过文件传递子进程标准输入输出，调用本机真实 FFmpeg、ffprobe。截图识别和外部服务使用测试替身。
- 独立 HTTPS 网关长录音及 Bridge 重启用例在首个本机未登录上传请求收到 `ECONNRESET`。原始基线 `2df2c13` 在相同环境复现，故该完整链路尚未验收。PC 与手机应用入口的入档、版本和幂等另有专项测试通过。
- 旧分页游标携带最近来信排序键，新查询签名会令其失效，客户端收到 `CURSOR_INVALID` 后从第一页刷新。历史媒体未回填触达时间；尚未迁移至 crmV2 的旧 PC 客户保留原录音入档行为。
- A 负责的手机和 PC 前端仍含旧紧急原因映射，PC 另有旧降级说明。前端联调时应使用上表的三个新 reason、布尔字段及军师错误提示。历史上线记录仍描述部署版本。本次仅本地验证，未连接业务服务器、调用真实模型、批量写业务数据或推送分支。
