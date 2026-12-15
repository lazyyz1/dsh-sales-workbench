# 线上现状

> 开发、排查或上线前先读这份。线上状态以这里记录的部署为准。每次部署或切换开关后都要更新。
> 更新日期：2026-12-15。

## 一、线上版本与服务

| 服务 | 目录 / 单元 | 线上版本 | 说明 |
|---|---|---|---|
| 主工作台（电脑、手机 H5、企微侧栏、老板看板、飞书机器人） | `/opt/dsh-sales-workbench` · `dsh-sales-core.service`（另有 `harness`、`office-gateway`） | **`5ef2453`**（2026-12-15，`feat/sales-doubao-asr`） | 录音回放联动、查询与备份优化 |
| 独立企微进线（M1） | `/opt/dsh-sales-intake` · `dsh-sales-intake.service`（`127.0.0.1:8091`） | `d7e3427`（2026-12-10） | 企微客户联系轮询、飞书总表建行和更新、新客卡片 |
| Work Pulse | `plugins/dsh-work-pulse/` · `dsh-work-pulse-core.service` 等 | `da3cca2` | 员工工作脉搏与日报 |

部署步骤见 [linux-cloud-deploy.md](linux-cloud-deploy.md)。生产配置在 `/etc/dsh-sales/core.json` 和 `core.env`，数据在 `/var/lib/dsh-sales/data`。

## 二、上线记录

### 2026-12-15 14:51 · 转写回放联动与录音后台优化

- `1c8dfc7` → `5ef2453`。电脑、手机转写可点击原话定位、跟随高亮和跨页、倍速及前后跳 5 秒。电脑端支持单句复读，使用现有 PC 会话鉴权与 Range 读取。手机保留会话绑定的签名媒体，按需加载、关闭释放。未包含独立的截图编辑提交 `7edfcb0`。
- 豆包正常查询在前 5 分钟每 4 秒一次，之后为 10 秒，15 分钟后为 20 秒。空闲队列减少写锁，同客户同文件同格式可复用已核验时长。新增到期索引 `audio_due_queries` 与脱敏的 `[sales-asr]` 阶段计时。原有转写数据、权限、DeepSeek 及业务口径保持不变。
- Caddy 已重载日志过滤器，遮蔽查询参数 token 与 sig。夜间备份通过上一份完整快照复用未变化的录音，数据库独立复制。两轮隔离备份及清单校验通过，首次正式任务待运行，未改保留期或删除既有录音。
- 预检通过，5 个服务 active，3 路转写调度正常。公网电脑脚本和 H5 的 `app-0c4330f1.js`、`app-b2546aaf.css` 与发布包一致。云端专项 63 项通过。Linux 相关测试 149 通过、7 项基线失败、1 项跳过，Windows 154 通过、2 项基线失败、1 项跳过。Chrome 使用合成录音和模拟会话验证，真实登录回放及新录音耗时待验。
- 上线前数据库副本与 Caddy 原配置在 `/var/backups/dsh-sales-replay-optimization-5ef2453/`。回滚业务程序时切回 `1c8dfc7` 并重启 Core，保留新数据和已经生成的快照。日志脱敏独立生效。

### 2026-12-15 14:36 · 电脑端录音预览

- `a8ba72b` → `1c8dfc7`，单独移入 `133ffac`。电脑端图片和媒体允许本地 blob 地址，脚本来源保持不变。部署前快照在 `/var/backups/dsh-sales-playback-csp-1c8dfc7/pre-release.sqlite`。
- 预检通过，5 个服务正常。检查到线上 Core 已返回新策略，Chrome 合成 MP3、M4A 可播放和拖动，未登录录音接口 401。此前一条真实录音已重试成功，未重新入队。

### 2026-12-15 12:35 · 豆包录音文件识别 2.0

- 由 `9b82fe4` 升到 `a8ba72b`，只包含 `013d724`、`6f723fe`、`a8ba72b`。修正 MP3 转码同路径、Linux 录音时长低估和重复关闭音频流问题。未发布本地其他界面或播放预览改动。
- 独立 Core 使用豆包 `volc.seedasr.auc` 听写、分句和分离说话人。保留 DeepSeek，按编号判断角色，无法确认时保留未知。原录音继续保存在销售服务私有目录。临时取音授权和任务续查见 [部署说明](linux-cloud-deploy.md)。
- 新增 `audio_doubao_tasks` 表。3 个独立调度任务可以并行提交和查询，结果与原录音、客户及转写版本绑定。上传入档后可切客户、关闭页面。新录音自动入队，历史失败录音由负责人手动重试。
- 12:35:30 重启 Core，12:35:37 健康检查通过。预检通过，5 个服务 active，未登录客户列表 401，无效取音凭证 404。Linux 录音专项 34 项全部通过，网关并发读取 1500 次内容一致。实际豆包调用使用官方样音，实际 DeepSeek 调用使用模拟对话，真实客户录音全链路待验收。
- 切换前的只读快照为 `/var/backups/dsh-sales-asr-20261215-6f723fe/pre-a8ba72b.sqlite`。回滚时先处理在途任务，停用 `dsh-sales-core.service.d/doubao-asr.conf` 并执行 `systemctl daemon-reload`，代码切回 `9b82fe4` 后重启 Core。保留业务数据。旧环境未启用转写。

### 2026-12-14 起 · 前后端合流

`fc5a4f5` → **`0a6bf34`**（`feat/sales-candidate`），停服 09:38:30–09:39:44。

- **12:39 追加 `1ae616f`**：飞书日报汇总卡片改为紫色，和蓝色的客资卡片区分。只重启了 `dsh-sales-core`，没有迁移和配置改动。
- **16:41 追加 `9c5f5dc`**：朋友圈文案去 AI 味（禁用套话和固定结构）、每条草稿换一个切入点并参与知识库检索、相似草稿去重。同样只重启 `dsh-sales-core`。
- **12-15 11:38 追加 `9b82fe4`**：含 `4fc26c1` 和 `9b82fe4` 两个提交。`4fc26c1`：手机端和电脑端的截图核对改成微信式左右气泡，修复手机端换边后列表跳回第一条。`9b82fe4`：清理确定无用的代码、更新过期文档。只重启 `dsh-sales-core`，无迁移、无配置改动；preflight rc=0，5 个服务 active，重启后日志无报错；`/sales/m/` 改发 `app-ec75dfa6.js`。回滚：`git checkout --detach 9c5f5dc` 后重启 core。

- **内容**：
  - 后端：同公司可读、他人只读；代管下线；看板只给指定管理员；勿扰不出草稿；AI 报价核价；有效沟通新口径；速记区分已接通、未接通；截图去重和行号协议；日报按企微号回写；看板 S/A 下钻；重加计入新增；质检复核；列表性能。
  - 前端（A 交付）：三栏可视化工作台、跟进计划和提醒、手机端和企微侧栏对齐、军师、朋友圈制卡、统一看板；截图确认的「挖出痛点」勾选。
  - #46 采集器残留清理。
- **备份**：数据目录和 `/etc/dsh-sales` 全量复制到 `/var/lib/dsh-sales/pre-cand-20261214-0938`，三个库 `integrity_check` 均为 ok；迁移脚本另存 `workbench.sqlite.bak-2026-12-14T01-39-00-365Z`；`core.json.bak-pre-board-roles`。
- **聊天迁移**：224 位客户、3,698 条消息和 172 条认领全部迁入，二次运行新增 0。证据表共 3,703 条（含 5 条截图）。
- **看板授权**：`core.json` 新增 `office.employeeRoles`，李俊恒、胡浩、山石为 `boss`。`report-board-access.mjs` 复核：新规则下正好这三人可进，普通销售不可进。
- **检查**：preflight rc=0；core、gateway、intake、work-pulse、caddy 均 active；`/sales/m/` 和新打包 `app-17635abf.js` 200，m-api 未登录 401，`/sales/team`、`/boss-board` 跳办公域；09:43 总表同步一轮；日志无 ERROR。
- **回滚**：停 `dsh-sales-core`，代码 `git checkout --detach fc5a4f5`，用 `core.json.bak-pre-board-roles` 恢复配置，重启 core 和 gateway。旧版仍读 `local_chat_messages`，迁移只新增不删除，不影响旧版。上线后新写入的数据要保留，就不要恢复数据目录备份。
- **待做**：通知老板「有效沟通」从 2026-12-14 起按新口径统计；真机验收。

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
- **备份**：备份覆盖截图和录音的媒体目录。录音副本使用备份盘内的硬链接去重，恢复时应复制到独立位置，不能原地改写快照。

## 四、待办与待验收

1. **红线灰度**：还没配 `DSH_SALES_REDLINE_FEISHU_OPEN_IDS`。业务确认后，填入李俊恒、胡浩的 `open_id`。
2. **人工实测**：
   - 未绑定企微的管理员能否进入办公入口；
   - 在飞书里点客户直达链接；
   - 在企业微信手机端真机上传截图、AI 核对；
   - 双人红线卡片联动处置。
3. **真机验收**（2026-12-14 已上线）：企微侧栏和手机端的截图、速记、军师、计划提醒，详见 [frontend-handoff/matrix.md](frontend-handoff/matrix.md)。
4. **上线后再补**：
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

## 五、线上开关（默认在 `/etc/dsh-sales/core.env`）

| 变量 | 作用 | 当前值 |
|---|---|---|
| `DSH_SALES_DOUBAO_ASR_KEY` | 豆包录音文件识别 2.0 | 已配置，单独保存于 `/etc/dsh-sales/doubao-asr.env`，仅销售 Core 加载 |
| `DSH_SALES_TABLE_ROWS_BY_INTAKE` | `1` 时 `WECOM-` 客户只由 M1 建行 | `1` |
| `DSH_SALES_PAUSE_AI` | `1` 时停用模型调用 | 未设置 |
| `DSH_SALES_PAUSE_DAILY` | `1` 时暂停日报 | 未设置 |
| `DSH_SALES_SABC_V2_SINCE` | SABC v2 复核计时起点，不要改 | `2026-12-10T03:03:20.000Z` |
| `DSH_SALES_REDLINE_FEISHU_OPEN_IDS` | 红线卡片接收人（1–5 个 `open_id`） | 未配置 |
| `DSH_SALES_READONLY_VIEWERS` | 旧的只读查看白名单（李俊恒、胡浩） | 已设置。2026-12-14 上线后不再使用，可以删除 |

## 六、已下线，禁止恢复

- **首响考核和超时静默**。
- **销售电脑本地企微聊天采集**：聊天只来自销售上传的截图、录音和速记。Work Pulse 自己的 `pulse-only` 运行时保留。
- **代管**：2026-12-14 上线后停用。旧数据保留，不再生效。
