# 线上现状

> 开发、排查或上线前先读这份。线上状态以这里记录的部署为准。每次部署或切换开关后都要更新。
> 更新日期：2026-12-13。

## 一、线上版本与服务

| 服务 | 目录 / 单元 | 线上版本 | 说明 |
|---|---|---|---|
| 主工作台（电脑、手机 H5、企微侧栏、老板看板、飞书机器人） | `/opt/dsh-sales-workbench` · `dsh-sales-core.service`（另有 `harness`、`office-gateway`） | **`fc5a4f5`**（2026-12-12） | UI v4 前端，采集器残留后端口径调整 |
| 独立企微进线（M1） | `/opt/dsh-sales-intake` · `dsh-sales-intake.service`（`127.0.0.1:8091`） | `d7e3427`（2026-12-10） | 企微客户联系轮询、飞书总表建行和更新、新客卡片 |
| Work Pulse | `plugins/dsh-work-pulse/` · `dsh-work-pulse-core.service` 等 | `da3cca2` | 员工工作脉搏与日报 |

部署步骤见 [linux-cloud-deploy.md](linux-cloud-deploy.md)。生产配置在 `/etc/dsh-sales/core.json` 和 `core.env`，数据在 `/var/lib/dsh-sales/data`。

## 二、待上线候选

分支 **`feat/sales-candidate`**，还没有部署。内容包括：

- **后端**：
  - 权限改为同公司可读、他人只读；
  - 代管下线，看板只给指定管理员；
  - 勿扰客户不出草稿，AI 报价核价；
  - 有效沟通换新口径，速记区分已接通和未接通；
  - 截图去重和行号协议，确认回执；
  - 日报按企微号统计并回写；
  - 看板 S/A 下钻，重加计入新增；
  - 质检复核，列表性能优化。
- **前端**（A 交付，2026-12-13）：
  - 三栏可视化工作台、跟进计划和提醒；
  - 手机端和企微侧栏对齐；
  - 军师、朋友圈制卡、统一看板。
- **#46**（采集器残留清理）已包含在内。

上线时按这个顺序做：

1. 停服，备份数据目录并校验备份。
2. 切到候选代码。
3. 迁移历史聊天：先试运行 `node scripts/migrate-local-chats-to-evidence.mjs --data-dir <数据目录> --config /etc/dsh-sales/core.json`，确认后加 `--apply` 正式执行。新版只从证据表读聊天，不迁移的话历史聊天会看不到。2026-12-13 在生产库副本上演练过：224 位客户、3,698 条消息全部迁入，重复执行新增 0 条。
4. 备份 `core.json`，加上 `office.employeeRoles`，给 **李俊恒、胡浩、山石** 配 `{"boss":"boss"}`。不配的话，上线后没人能进看板。
5. 用 `node scripts/report-board-access.mjs` 复核，新规则下能进看板的应该正好是这三人。
6. 启动服务，做冒烟检查：客户列表、历史聊天、截图确认、军师、日报预览、看板、工作日志入口。
7. 通知老板：有效沟通从上线当天起按新口径统计。

上线后生效的规则变化见 [sales-sop-rules.md](sales-sop-rules.md)，开发约束见 [../AGENTS.md](../AGENTS.md)。

## 三、已上线

- **进线与总表**：
  - M1 独立进线已上线，新客卡片和老客重加卡片突出显示接待企微号；
  - 总表不覆盖手工「负责销售」列；
  - `WECOM-` 客户只由 M1 建行，工作台只更新；
  - 总表每 2 分钟增量同步。
- **截图与录音**：截图入档要人工核对后再确认，录音会自动转写，撤销录音后媒体文件会清理。
- **评级与画像**：SABC v2（按内容定级，按工作日复核）、6 字段画像、AI 军师 v2、朋友圈 v2、飞书一户一档 5 段式。
- **红线**：支持 1–5 人白名单的卡片投递和处置，处置结果所有人同步。
- **日报**：每晚 22:00 统计，按接待企微号一号一行。新版已打开，还在验收。
- **老板看板**：V2 漏斗和战报矩阵。
- **备份**：备份覆盖截图和录音的媒体目录。

## 四、待办与待验收

1. **红线灰度**：还没配 `DSH_SALES_REDLINE_FEISHU_OPEN_IDS`。业务确认后，填入李俊恒、胡浩的 `open_id`。
2. **人工实测**：
   - 未绑定企微的管理员能否进入办公入口；
   - 在飞书里点客户直达链接；
   - 在企业微信手机端真机上传截图、AI 核对；
   - 双人红线卡片联动处置。
3. **候选上线后的真机验收**：企微侧栏和手机端的截图、速记、军师、计划提醒，详见 [frontend-handoff/matrix.md](frontend-handoff/matrix.md)。
4. **候选上线后再补**：
   - 看板的团队今日完成数；
   - 手机端飞书档案回执；
   - 跟进计划的后台提醒；
   - 查看记录查询。
5. **以后再做**：更多录音格式、朋友圈 AI 配图、独立交接单、知识库版本管理。
6. **长期失败的测试用例**（两边分支原本就有，逐项排查）：
   - `purchase-grading` 的 G02、G03、G23、G38；
   - `m1a-security`（team passes real actors…）；
   - `people-identity`（people migration covers…）；
   - `followup-test-publication`；
   - `r4-setup`、`r4-upgrade-sandbox`、`sandbox-login`、`linux-config-migration`（后两项要在 Linux 上跑）；
   - `recordings-m4b` 长音频网关用例：在本机 Windows 上不稳定，报 `ECONNRESET`。

## 五、线上开关（`/etc/dsh-sales/core.env`）

| 变量 | 作用 | 当前值 |
|---|---|---|
| `DSH_SALES_TABLE_ROWS_BY_INTAKE` | `1` 时 `WECOM-` 客户只由 M1 建行 | `1` |
| `DSH_SALES_PAUSE_AI` | `1` 时停用模型调用 | 未设置 |
| `DSH_SALES_PAUSE_DAILY` | `1` 时暂停日报 | 未设置 |
| `DSH_SALES_SABC_V2_SINCE` | SABC v2 复核计时起点，不要改 | `2026-12-10T03:03:20.000Z` |
| `DSH_SALES_REDLINE_FEISHU_OPEN_IDS` | 红线卡片接收人（1–5 个 `open_id`） | 未配置 |
| `DSH_SALES_READONLY_VIEWERS` | 旧的只读查看白名单（李俊恒、胡浩） | 已设置。候选上线后不再使用，可以删除 |

## 六、已下线，禁止恢复

- **首响考核和超时静默**。
- **销售电脑本地企微聊天采集**：聊天只来自销售上传的截图、录音和速记。Work Pulse 自己的 `pulse-only` 运行时保留。
- **代管**：候选上线后停用。旧数据保留，不再生效。
