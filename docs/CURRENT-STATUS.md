# 线上现状

> 开发、排查或上线前先读这份。线上状态以这里记录的部署为准。每次部署或切换开关后都要更新。
> 2026-12-30 20:45 复核。主工作台运行 **`fc8fc5a`**（在 `4e4bf0d` 基础上上线完整版老板看板安全直连 Core + 消除首屏 JS/API 串行瀑布与内容指纹不可变缓存，新增办公网关可逆 drop-in `zz-boss-full-direct.conf` 启用 `DSH_OFFICE_FULL_BOSS_DIRECT=1`，并将 `/etc/dsh-sales/boss-board-departments.json` 中已于 12-22 停用的 `work-pulse / am / production` 三项标为 `"enabled": false`；既有 `core.json`、`core.env`、`Caddyfile` 及其他全部生产开关未改动），独立进线运行 `92f417f`。两套程序独立发布，夜间备份使用单独的服务覆盖配置。

## 一、线上版本与服务

| 服务 | 目录 / 单元 | 线上版本 | 说明 |
|---|---|---|---|
| 主工作台（电脑、手机 H5、企微侧栏、老板看板与 AI 公司大脑、飞书机器人） | `/opt/dsh-sales-workbench` · `dsh-sales-core.service`、`dsh-office-gateway.service` | **`fc8fc5a`**（2026-12-30 20:44 切服上线，启用 `DSH_OFFICE_FULL_BOSS_DIRECT=1` 并停用退役 `3494` 部门探测；既有 `core.json`、`core.env`、`Caddyfile` 及其他全部生产开关逐字节未改动） | 在 `4e4bf0d` 基础上彻底消除老板看板 7.55–9.50s 个人 Harness 冷启动与首屏串行瀑布：① 新增 `deploy/linux/standalone-full-boss.mjs` 与 Core 回环只读通道 `/internal/boss-board/office*`，由办公网关经实时验权（禁用 10 分钟宽限缓存）将完整版 `/boss-board`、`/boss-board-static/*`、`/api/boss-board/v1*` 与 `/sales/team-api/boss-radar` 直连 Core，保留 4A 纯桌面 Cookie 来源核验、`office_workspace=boss` Cookie、`Server-Timing` 及 HR/汇总分流隔离；② `/boss-board` HTML 自动注入 `<link rel="preload">` + 双 `<script defer>` 并行拉取 16 位 SHA-256 指纹脚本（`web-entry-4d46a1cc3ebab110.js`、`boss-board-9e155c83d982f72c.js`，`private, max-age=31536000, immutable`，旧路径保留 `no-cache + ETag` 兼容）；③ 前端 `shell.js` 取消 `/departments` 对首屏渲染的阻塞并与 `brain.probe()` 并行启动；④ 修复 `v2:redline:*` 聚合红线下钻至 `#sales-redline`。 |
| 夜间备份 | `dsh-sales-backup.timer` 和 `dsh-sales-backup.service` | 12 月 23 日起使用[只报告模式](../deploy/linux/backup/README.md) | 独立保留历史归档，观察期暂停自动到期删除。 |
| 独立企微进线（M1） | `/opt/dsh-sales-intake` · `dsh-sales-intake.service`（`127.0.0.1:8091`） | `92f417f`（2026-12-18 切表） | 负责企微客户联系轮询、接待核验和进线事件供给。发布目标与发布权已切至新客户总表（`XTgub7EhgaV1UNsmOxbcC4qlnFe` / `tblZCYUw01caeJ7P`） |
| Work Pulse | `plugins/dsh-work-pulse/` · `dsh-work-pulse-core.service` 等 | `da3cca2`（**2026-12-22 12:36 已停用**） | 员工工作脉搏与日报。近期不使用，已停止并取消开机自启，数据和配置保留。恢复前先看下方停用记录 |

部署步骤见 [linux-cloud-deploy.md](linux-cloud-deploy.md)。生产配置在 `/etc/dsh-sales/core.json` 和 `core.env`，数据在 `/var/lib/dsh-sales/data`（环境密钥权限已收紧为 `root:root 0600`，`core.json` 与 `boss-board-departments.json` 为 `root:dsh-sales 0640`）。

### 集成版本与分阶段启用范围

本地 `main` 已对齐主工作台线上版本 `fc8fc5a`，`integration/sales-rebuild` 另含本次发布记录（待确认后推送 GitHub 远端）。运行版本以主机实际程序、开关和部署记录为准。独立 M1 保持 `92f417f`，事件消费开关独立管理。

| 范围 | 当前能力 | 下一步核对 |
|---|---|---|
| [账号与权限](sales-v4-accounts.md) | 分级管理和四人看板已启用，主部门规则已保存 | 先核实部门资格再切换原独立来源，随后任命销售管理员并验证真实调岗事件 |
| [企微与档案](sales-v4-accounts.md) | 电脑网页扫码通过本人验收，存量认领已接入核验 | 待实际使用人绑定有存量的工作号，再由管理员预览并核对。异常主号、原件编辑权及旧权限收回仍待核。待核任务保持隔离 |
| [M1 与历史业绩](sales-v4-intake.md) | 已启用正式事件读取，旧事件隔离，历史通知未重发 | 跟踪首笔真实新增及 22 点日报，对照归属、客户卡、总表、通知、日报及看板 |
| 登录与媒体 | 保留移动端同页回跳和大录音上传 | 在手机及电脑的已登录会话核对上传、重复提交、外部转写、回放和撤权 |

## 二、上线记录

### 2026-12-30 20:44 · 主工作台 fc8fc5a，上线完整版老板看板直连 Core 与首屏瀑布流优化，启用 `DSH_OFFICE_FULL_BOSS_DIRECT=1`

- **版本与内容**：生产程序由 `4e4bf0d` 切至 `fc8fc5a`（合入 `feat/boss-board-fast-direct @ bd78a00`，13 文件；`4e4bf0d..fc8fc5a` 增量发布包留档于 `/backup/sales-release-fc8fc5a/release.bundle`，17,359 bytes）。既有 `core.json`、`core.env`、`Caddyfile` 与原有全部 drop-in 开关逐字节未改动。
  - **P0 完整版直连 Core（零 Harness 冷启动）**：新增 `deploy/linux/standalone-full-boss.mjs` 与 `sales-inbox/server.mjs` 回环内部只读通道 `/internal/boss-board/office*`（拒绝浏览器 `origin`/`sec-fetch-*` 头直连），在 `deploy/linux/office-gateway.mjs` 接入默认关闭开关 `DSH_OFFICE_FULL_BOSS_DIRECT=1` 与可选原子灰度名单 `DSH_OFFICE_FULL_BOSS_ROLLOUT_FILE`（从 Harness 子进程环境剥离）；直连通道全程实时向 Core 核验身份（不走 10 分钟 `lastGoodSessions` 宽限缓存），保持 4A 纯桌面 Cookie 来源校验、`office_workspace=boss` Cookie、`Server-Timing` 观测及 HR 限定看板 / 独立汇总分流隔离，并补齐 `POST/GET /sales/team-api/boss-radar` 直连办理通路。
  - **P1 消除首屏 JS/API 瀑布与聚合红线下钻修复**：`boss-board/service.mjs` 与 `boss-board/web-src/mount.js` 将 `/boss-board` HTML 升级为 `<link rel="preload">` + 双 `<script defer>` 并行下载带 16 位 SHA-256 指纹的不可变强缓存脚本（`web-entry-4d46a1cc3ebab110.js`、`boss-board-9e155c83d982f72c.js`，`Cache-Control: private, max-age=31536000, immutable`；保留旧固定路径 `no-cache + ETag` 兼容并放行 `sales-team-gateway.mjs`）；`boss-board/client-src/shell.js` 解除 `/departments` 对首屏的阻塞并与 `brain.probe()` 并行启动；`boss-board/board.mjs` 与 `sales-inbox/modules/shared/drilldowns.mjs` 修复 `v2:redline:*` 聚合提醒下钻至 `#sales-redline`；重建 `boss-board/client.js` 与 `boss-board/web-entry.js`。
- **新增可逆开关与停用部门探测清理**：
  - 新增独立 drop-in `/etc/systemd/system/dsh-office-gateway.service.d/zz-boss-full-direct.conf`（留档于 `/backup/sales-release-fc8fc5a/zz-boss-full-direct.conf`），启用 `DSH_OFFICE_FULL_BOSS_DIRECT=1`；
  - 备份原 `/etc/dsh-sales/boss-board-departments.json` 至 `/backup/sales-release-fc8fc5a/boss-board-departments.json.before`（`0600`），将已于 2026-12-22 停用的 `work-pulse / am / production`（`127.0.0.1:3494`）三项标记 `"enabled": false`（保持 `root:dsh-sales 0640`）。
- **维护窗口与备份恢复点**：北京时间 20:43:41 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 只报告全量快照与校验（恢复点 `/backup/dsh-sales/20261230-204342`，5 库 + 静态归档 `sales-static-1223-v1`，`deleted=0`，227.8 MB），20:44:03 完成原子切服与健康就绪（总维护窗口 **22.17 秒**；前序版本保留于 `/opt/dsh-sales-workbench-prev-4e4bf0d-fc8fc5a`；M1 `92f417f` 与 Caddy 未重启）。
- **预检与上线后实况验收（2026-12-30 20:45 复核）**：
  - **Windows（Node 24.20.0）**：`verify.mjs --checks` 与 27 套专项/老板看板/网关/4A/4C/4D/契约套件 **213/213 全绿（0 失败，0 跳过）**；
  - **云端 Linux（Node 24.18.0，`dsh-sales`）**：候选目录 `verify.mjs --checks` 与 18 套 Linux 原生回归套件 **153/153 全绿（0 失败，0 跳过）**；
  - **运行稳态与公网 HTTPS 探活**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`，Core 存储 `ready`、27 项定时任务运行、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**，`DSH_OFFICE_FULL_BOSS_DIRECT=1` 已生效且 Harness 进程数为 **0**；`office.ipcontenthub.com` 上 `/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 302（50 ms）、`/api/boss-board/v1/board` 401（46 ms）、`/api/boss-board/v1/departments` 401、`/boss-board-static/web-entry.js` 401、`POST /sales/team-api/boss-radar` 403、`/healthz` 404；`sales.ipcontenthub.com` 上 `/sales/m/` 200、指纹静态资源 `web-entry-4d46a1cc3ebab110.js` 与 `boss-board-9e155c83d982f72c.js` 均返回 HTTP/2 200 + `cache-control: private, max-age=31536000, immutable`、`/healthz` 404。
- **回退方式**：
  - **秒级关闭直连开关（恢复原 Harness 路径）**：`sudo rm /etc/systemd/system/dsh-office-gateway.service.d/zz-boss-full-direct.conf && sudo systemctl daemon-reload && sudo systemctl restart dsh-office-gateway.service`；
  - **回退程序至 `4e4bf0d`**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），移除 `zz-boss-full-direct.conf`、按需还原 `/backup/sales-release-fc8fc5a/boss-board-departments.json.before` 并换回 `/opt/dsh-sales-workbench-prev-4e4bf0d-fc8fc5a`，重载并重启两项服务。

### 2026-12-30 16:43 · 主工作台 7af38ac，全站公用入口品牌图标与名称替换为「鑫世界 AI」

- **版本与内容**：生产程序由 `c91644b` 切至 `7af38ac`（`c91644b..7af38ac` 增量发布包留档于 `/backup/sales-release-7af38ac/release.bundle`，238,766 bytes，SHA-256 `57b439a140c6f268b8c1846e4c439dd58e607867399ea2509da29bfb0f2cab1a`）。既有 `core.json`、`core.env`、`Caddyfile` 与全部 systemd drop-in 开关逐字节未改动。
  - **公用品牌图标与网关直出**：新增 `deploy/linux/brand-icon.svg` 与 16×16/32×32 双帧 `deploy/linux/brand-favicon.ico`（`.gitattributes` 标记 `*.ico binary` 防止 EOL 损坏）；`deploy/linux/office-gateway.mjs` 对 `/favicon.svg` 与 `/favicon.ico` 的 `GET`/`HEAD` 直接返回 200（0 Harness 实例唤醒）；`deploy/linux/standalone-board.mjs` CSP 放行 `img-src 'self'`。
  - **全站公用壳页与构建产物**：替换 `sales-inbox/web-sales/index.html`（标签页标题 `鑫世界 AI` + 侧栏左上品牌图标与 `鑫世界 AI`）、`deploy/linux/office-lobby.html`、`deploy/linux/office-admin.html`（移除旧鲸鱼 SVG）、`boss-board/web.html`（移除 `DeepSeek Harness`）、`boss-board/client-src/shell.js`、`boss-board/web-summary.html`、`sales-inbox/sales-team.html`、`mobile-client/src/index.html` 及 `main.js`；重建 `boss-board/client.js`、`boss-board/web-entry.js` 与 `mobile-client/dist/assets/app-27697743.js`。
- **维护窗口与备份恢复点**：北京时间 16:43:27 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照（恢复点 `/backup/dsh-sales/20261230-164327`），16:43:48 完成原子切服（维护窗口 **21.29 秒**；前序版本保留于 `/opt/dsh-sales-workbench-prev-c91644b-7af38ac`；M1 与 Caddy 未重启）。
- **预检与实况验收（2026-12-30 16:45 复核）**：
  - **云端 Linux（Node 24.18.0，`dsh-sales`）**：4 项前端构建 `--check`、`verify.mjs --checks` 与 18 套回归套件 **146/146 全绿（0 失败，0 跳过）**；
  - **运行稳态与公网 HTTPS 探活**：4 服务全 `active`，Core 存储 `ready`、27 项定时任务运行、`inFlight=0`、飞书机器人 `connected`（`failures=0`）、豆包语音 `volc.seedasr.auc`、切服后 Core/网关错误日志均为 **0**；`office.ipcontenthub.com` 上 `/favicon.svg` 200（`image/svg+xml`，含 `#D93F36`）、`/favicon.ico` 200（1487 B 合法 2 帧 ICO）、`/office-login` 200（含 `鑫世界 AI · 统一身份登录` 与 `/favicon.svg`）、`/?sales-entry=workbench` 302、`/boss-board` 401、`/healthz` 404；`sales.ipcontenthub.com` 上 `/sales/m/` 200（含 `鑫世界 AI`、内联鑫世界 SVG 图标及 `app-27697743.js` 200）、`/healthz` 404。
- **后续尺寸升级（16:49，`4e4bf0d`）**：按品牌手册纯图形高度 `>= 32px` 规范将桌面主工作台、老板看板、统一登录页、公司管理页及只读汇总页品牌头升级为 `48×33px`（管理页 `44×30px`）+ 现代宋黑 `19px`「鑫世界 AI」+ `XIN WORLD` 副标，左栏加宽至 `224px`、品牌头高度 `74px` 并增设细线分隔；增量包留档于 `/backup/sales-release-4e4bf0d/release.bundle`，仅平滑重启 `dsh-office-gateway`（零 Core 中断），错误日志 0。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照，换回 `/opt/dsh-sales-workbench-prev-c91644b-7af38ac` 并重启两项服务。

### 2026-12-30 15:17 · 主工作台 c91644b，预授权/换人扫码有效期放宽至 24 小时与管理台交互优化

- **版本与内容**：生产程序由 `32c224e` 切至 `c91644b`（合入 `feat/wecom-admin-ux-and-24h-ttl @ ae0359a`，8 文件；`32c224e..c91644b` 增量发布包留档于 `/backup/sales-release-c91644b/release.bundle`，7,475 bytes，SHA-256 `e6b9a397b161a52ca6b36656750b64b8f07fd2810b500eac0d2a0c641c314d9f`）。既有配置与 `30-wecom-governance.conf` 开关未变动。
  - **24 小时扫码有效期（`wecom-claim-orders.mjs`、`account-reassignment.mjs`、`office-lobby.html`、`docs/sales-v4-accounts.md`）**：预授权单与在职换人单 `authorized` 有效期由 30 分钟调整为 24 小时，保留 5 分钟 M1 实时证据复核与逐户版本/指纹校验不变量；大厅展示到期日期与时刻。
  - **管理台体验修正（`deploy/linux/office-admin.html`）**：未认领企微号按客户数倒序、仅对 `>0` 客户号展示「预授权承接」、折叠 0 客户空号、已预授权行原位显示员工与到期时间并隐藏误导文案/忽略按钮、授权通知显示完整中文提示；「公司企微工作号」记忆展开态不随刷新折叠、按钮加 `.ops` 间距、将未绑定非在用号折叠至子面板。
- **维护窗口与备份恢复点**：北京时间 15:16:52 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照（恢复点 `/backup/dsh-sales/20261230-151652`），15:17:14 完成原子切服（维护窗口 **21.62 秒**；前序版本保留于 `/opt/dsh-sales-workbench-prev-32c224e-c91644b`；M1 与 Caddy 未重启）。
- **预检与实况验收（2026-12-30 15:20 复核）**：
  - **Windows（Node 24.20.0）**：`verify.mjs --checks`、管理台 UI 合成校验与 10 组关联套件 **137/137 全通过（0 失败）**；
  - **云端 Linux（Node 24.18.0，`dsh-sales`）**：`verify.mjs --checks` 与 7 组云端回归套件 **87/87 全通过（0 失败）**；
  - **运行稳态与管理台实测**：4 服务全 `active`，Core 存储 `ready`、27 项定时任务正常、飞书机器人 `connected`（`failures=0`）、切服后 Core/网关错误日志均为 **0**；已在管理台完成实测：王硕旧主号 `DuanJuaiLuoDiFuNengJiaoPei` 已退役（`sure` 升为主号）、已注销测试号 `XiaoBaiXueaiRiJi`（2 户）已忽略、周佳玥 `sunshineQingTian`（84 户）预授权单已刷新为 24 小时有效（`12/31 15:18` 到期）。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照，换回 `/opt/dsh-sales-workbench-prev-32c224e-c91644b` 并重启两项服务。

### 2026-12-30 14:52 · 开关变更：启用 V3 Phase 1–4 四个治理开关（独立 drop-in `30-wecom-governance.conf`）

- **变更内容**：经人工确认，在 `/etc/systemd/system/dsh-sales-core.service.d/30-wecom-governance.conf` 写入并启用 `DSH_SALES_WECOM_DIRECTORY_SYNC=1`、`DSH_SALES_WECOM_ACCOUNT_RETIRE=1`、`DSH_SALES_WECOM_PREAUTHORIZED_CLAIM=1`、`DSH_SALES_WECOM_SEAT_REASSIGN=1`，执行 `systemctl daemon-reload` 并平滑重启 `dsh-sales-core.service`（停启前确认 `inFlight=0`）。既有 `core.json`、`core.env`、其他 drop-in、Phase 5 两开关与 4 项飞书开关均未改动。
- **验证结果**：4 服务全 `active`，Core 存储 `ready`，调度器新增注册 `wecom-directory`（共 27 项定时任务，旧企微客户轮询 `polling: false`、`wecom-transfer-check` 未注册），重启后 Core 错误日志为 **0**。
- **回退方式**：删除 `/etc/systemd/system/dsh-sales-core.service.d/30-wecom-governance.conf`，执行 `systemctl daemon-reload && systemctl restart dsh-sales-core.service` 即可立刻关闭四项新功能，已完成业务与历史沉睡池兼容保持不变。

### 2026-12-30 14:36 · 主工作台 32c224e，灰度上线公司企微工作号资产治理 V3 全五期（Phase 1–5，新开关默认全关）

- **版本与内容**：生产程序由 `5869df4` 切至 `32c224e`（合入 `feat/wecom-p5-ownership-review @ 5efbdca`，含 Phase 1–5 全部 4 个检查点提交、62 文件；`5869df4..32c224e` 增量发布包留档于 `/backup/sales-release-32c224e/release.bundle`，328,812 bytes，SHA-256 `4982138a215549a3c08182f2a4b9ae17dfb6b5c527a3617d5a8aa7fa5b76a0c4`）。既有 `/etc/dsh-sales/core.json`、`core.env`、`/etc/caddy/Caddyfile` 与全部生产 systemd drop-in 开关逐字节未改动，全部 6 项新增 V3 开关与既有 4 项新增飞书开关继续保持**默认关闭（`0`）**。
  - **永久生效基线**：① `daily-account-access.mjs` 按北京时间 22:00 与已验证任期 `[bound_at, unbound_at)` 覆盖全部日报读/写入口，五类业务事实共同识别 `mixedOperators`；② `customer-handoff.mjs`、`followup-pool.mjs`、`material-metadata.mjs`、`sales-customers-search.mjs` 四处同步兼容静默交接 `handoffKind`（`account-inventory-claim`、`account-seat-reassign`）不唤醒历史沉睡池；③ 补齐双端中文错误提示并重建 `sales-inbox/client.js` 与 `mobile-client/dist/assets/app-423b497b.js`。
  - **分期灰度功能（待人工确认后按期开启）**：Phase 1 企微目录实时同步（`DSH_SALES_WECOM_DIRECTORY_SYNC`）、Phase 2 僵尸号受控退役（`DSH_SALES_WECOM_ACCOUNT_RETIRE`）、Phase 3 超管预授权与扫码 2-事务自动整包承接（`DSH_SALES_WECOM_PREAUTHORIZED_CLAIM`）、Phase 4 在职公司号统一时间戳 `T` 原子换人与离职绝对抢占（`DSH_SALES_WECOM_SEAT_REASSIGN`）、Phase 5 M1 实际好友 7 类只读差异核对与零虚假查客留痕接替核验（`DSH_SALES_WECOM_OWNERSHIP_REVIEW`、`DSH_SALES_WECOM_TRANSFER_CHECK_JOB`）；管理端与大厅 UI 同步更新于 `office-admin.html` / `office-lobby.html`，契约同步于 `docs/sales-v4-accounts.md`。
- **维护窗口与备份恢复点**：北京时间 14:36:23 确认 `127.0.0.1:3093/healthz` `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照与校验（恢复点 `/backup/dsh-sales/20261230-143623`），14:36:44 完成原子切服与健康就绪（总维护窗口 **20.81 秒**；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-5869df4-32c224e`）。
- **预检与上线后实况验收（2026-12-30 14:38 复核）**：
  - **Windows 合入基线（Node 24.20.0，全进程隔离）**：4 项前端构建 `--check`、`verify.mjs --checks` 与覆盖 V3 全五期及主链的 24 组套件 **286/286 全通过（0 失败，0 跳过）**；
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：4 项前端构建 `--check`、`verify.mjs --checks` 与 23 组云端回归套件 **277/277 全通过（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度保持 **26 项**定时任务（确认新增定时任务未开启、旧企微轮询保持关闭）、`inFlight=0`、飞书机器人 `connected`（`failures=0`）、豆包语音 `volc.seedasr.auc`、`model.configured=true`；切服后 Core 与网关日志错误均为 **0**；
  - **公网 HTTPS 探活与新产物校验**：`office.ipcontenthub.com`（`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/api/boss-board/v1/brain/meta` 401、`/office-api/admin/wecom-directory` / `wecom-claims` / `wecom-reassignments` 401、`/office-api/admin/wecom-ownership-review` 404、`/healthz` 404）与 `sales.ipcontenthub.com`（`/sales/m/` 200 下发并实测 200 拉通 `app-423b497b.js` 与 `app-ad441052.css`、`/sales/m-api/customers` 401、`/healthz` 404）；
  - **备份副本 4B 只读全池对账**：在 `/backup/dsh-sales/20261230-143623/data/data/workbench.sqlite` 的 `VACUUM INTO` 独立只读副本上运行 `scripts/verify-sales-4b-tools.mjs --allow-readonly-copy --json`，**7 项不变量全为 `true`**（`summaryParity`、`cohortParity`、`focusParity`、`workItemsInvariants`、`zeroWrites`、`zeroModelCalls`、`privacySafe`），`fileUnchanged=true`、`fileHashUnchanged=true`、`forbiddenReads=0`、`totalChanges=0`（全公司总客资 `total=546` = `activePool=173` + `historicalHold=315` + `unclaimedOrFormer=58`，四源去重已上传 `12` / 上传率 `2.2%`，显式逾期计划 `0`，4A `companyCohort total=3 / actionable=2`）。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-5869df4-32c224e` 并重启两项服务。

### 2026-12-30 12:41 · 主工作台 5869df4，老板看板全公司总客资对齐 AI 大脑与视觉去噪

- **版本与内容**：生产程序由 `df09814` 切至 `5869df4`（合入 `feat/boss-board-pool-and-ui @ 8e44bb1`；`df09814..5869df4` 增量发布包留档于 `/backup/sales-release-5869df4/release.bundle`，6,442 bytes）。既有 `/etc/dsh-sales/core.json`、`core.env`、`/etc/caddy/Caddyfile` 与全部生产 systemd drop-in 开关逐字节未改动，全部 4 项新增外发/飞书通道开关继续保持**默认关闭**。
  - **全公司总客资口径对齐（`boss-board/board.mjs`）**：仅当 `boss:board`（`query.scope`）与 `sales:board:read`（`salesScope`）同为 `ALL` 时向 `sales` 传入 `companyRollup: true`，网页版老板看板「私域销售部」总客资与 AI 公司大脑 1:1 对齐（涵盖活跃池、历史归档池与待认领/原归属池），部门/受限范围保持严格隔离不越权。
  - **界面去噪与可读性优化（`boss-board/client-src/sales-view.js`、`boss-board/client-src/styles.js`）**：移除同批核对卡片顶部红色横向色条（`cohortStack`）、KPI 单元格 `inset 0 3px` 顶线、卡片 `border-top: 3px` 彩顶线及 3 处无区分度 `.bb-prop-bar` 分隔横线并柔化分割线；待认领/原归属数大于 0 时显示橙色高亮提示（`data-tone="orange"`）；存在已绑定工作号时隐藏未绑定且零活动的占位企微号；重建 `boss-board/client.js`。
- **维护窗口与备份恢复点**：确认 `127.0.0.1:3093/healthz` `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照与校验（恢复点 `/backup/dsh-sales/20261230-124150`），完成原子切服与健康就绪（M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-df09814-5869df4`）。
- **预检与上线后实况验收（2026-12-30 12:42 复核）**：
  - **Windows 合入基线（Node 24.20.0）**：`build-boss-board-client.mjs --check`、`verify.mjs --checks` 与老板看板及跨端回归套件 **157/157 全通过（0 失败）**；
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：3 项前端构建 `--check`、`verify.mjs --checks` 与 10 组老板看板专项回归 **95/95 全通过（0 失败）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 **26 项**定时任务、切服后日志错误数为 **0**；公网 HTTPS 探活 `office-login` 200、`boss-board` 401、`sales` 302；实测线上 `boss-board/client.js` 产物确认 `bb-prop-bar=0`、`inset 0 3px=0`、`bb-pool-grid=2`；
  - **备份副本 4B 只读全池对账**：在 `/backup/dsh-sales/20261230-124150` 的 `VACUUM INTO` 只读副本上核验，**7 项不变量全为 `true`**，全公司总客资池对齐为 `total=546`（`activePool=173`、`historicalHold=315`、`unclaimedOrFormer=58`、`uploadedTotal=12`）。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-df09814-5869df4` 并重启两项服务。

### 2026-12-30 11:04 · 主工作台 df09814，上线跟进计划简化与直观化（方案 A · 每日上传制高确定性提醒与一步操作）

- **版本与内容**：生产程序由 `6fc5c47` 切至 `df09814`（合入 `simplify_sales_followup @ 6b06fb2`，24 文件；`6fc5c47..df09814` 增量发布包留档于 `/backup/sales-release-df09814/release.bundle`，SHA-256 `096aa69d412246d7b10de6d8be1015c7b846e85946fd0faaf0447b3fd7cb99fc`）。既有 `/etc/dsh-sales/core.json`、`core.env`、`/etc/caddy/Caddyfile` 与全部生产 systemd drop-in 开关逐字节未改动，全部 4 项新增外发/飞书通道开关继续保持**默认关闭**。
  - **后端噪音源头裁剪与防误冻（`plan-suggestions.mjs`、`followup-plan-logic.mjs`、`plan-language.mjs`、`plan-recognition.mjs`）**：按北京时间自然日与当前时刻过滤被动建议——仅推送近 7 天内明天及以后明确动作+日期，或当日尚未到达的明确开始时刻（支持可靠发言省略「今天」的明确钟点口语，如早上上传「我下午三点有空，可以打电话/给我回电」可提醒，到点或晚间补传自动淘汰）；彻底停产模糊词、过期、跨消息拼接（`timeLink`）与未核对说话人录音的「核对跟进安排」；后续已核实通话比原话晚超 1 小时自动略过旧回电建议；完整保留 `sourceIds`/`quotes`/`timeQuotes` 索引确保已保存 `evidence` 计划过期不误冻且撤销必冻结，勿扰/等待/拒电/拒特定产品/多事项及已保存计划客户取消/改约保护零削弱；同步更新 `docs/sales-sop-rules.md`。
  - **桌面端与手机 H5 直观重设计（`visual-workbench.js`、`v2-followups.js`、`v2-crm.js`、`visual-style.js`、`followup-panel.js`、`followup-queue.js`、`followups.js`）**：右侧「跟进计划」头部仅计真正在办数，空态保留 `+ 明天跟进 / + 3天后 / + 下周一` 与内联 1 行快录（多购买事项自动分流编辑器、仅文字客户禁回电，原 `AI 建议` 移入完整新建弹窗）；建议卡直接外显原话摘录与来源日；在办卡直出一键「已接通/未接通/已发资料/已完成/改到明天」（`evidence` 来源自动附合规依据、冲突或 409 回退编辑器），去多余确认弹窗；唯一匹配客户改约/取消合入原计划卡；新建默认明天，选今天已过/未定时给出温和提示与 `[切到明天]`；`.planCard` 复用语义化主题变量兼容暗色模式；重建 `sales-inbox/client.js` 与 `mobile-client/dist/assets/app-b22546b0.js`。
- **维护窗口与备份恢复点**：北京时间 11:04:03 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照与校验（恢复点 `/backup/dsh-sales/20261230-110403`，5 库 + 静态归档 `sales-static-1223-v1`，只报告模式 `deleted=0`，227.7 MB），11:04:24 完成原子切服与健康就绪（总维护窗口 **20.79 秒**；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-6fc5c47-df09814`）。
- **预检与上线后实况验收（2026-12-30 11:06 复核）**：
  - **Windows 合入基线（Node 24.20.0）**：4 项前端构建 `--check`、`verify.mjs --checks` 与 18 组专项回归（含跟进计划、桌面/手机 UI、4B、V10 档案、独立网关）**170/170 全通过（0 失败，0 跳过）**；
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：4 项前端构建 `--check`、`verify.mjs --checks` 与 16 组云端回归测试 **145/145 全通过（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 **26 项**定时任务、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活与新产物校验**：`office.ipcontenthub.com`（`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/api/boss-board/v1/brain/meta` 401、`/sales/m-api/customers` 401、`/healthz` 404，裸 POST `voice-transcribe` 返回 `403` + `cache-control: private, no-store` + `x-content-type-options: nosniff`）与 `sales.ipcontenthub.com`（`/sales/m/` 200 下发并实测 200 拉通新产物 `app-b22546b0.js` 与 `app-ad441052.css`、`/sales/m-api/customers` 401、`/healthz` 404），磁盘两端产物均核验包含新逻辑；
  - **备份副本 4B 只读全池对账**：在 `/backup/dsh-sales/20261230-110403/data/data/workbench.sqlite` 的 `VACUUM INTO` 独立只读副本上运行 `scripts/verify-sales-4b-tools.mjs --allow-readonly-copy --json`，**7 项不变量全为 `true`**（`summaryParity`、`cohortParity`、`focusParity`、`workItemsInvariants`、`zeroWrites`、`zeroModelCalls`、`privacySafe`），`fileUnchanged=true`、`fileHashUnchanged=true`、`forbiddenReads=0`、`totalChanges=0`（总客资 545 户 = 在池 409 + 待认领/离职 136，四源去重已上传 12 户 / 上传率 2.2%，显式逾期计划 0）。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-6fc5c47-df09814` 并重启两项服务。

### 2026-12-30 09:41 · 主工作台 6fc5c47，上线 V1.1-Harden 红队清债（S5-A/B/C）与安全可维护优化（S5-D）

- **版本与内容**：生产程序由 `f0e4590` 切至 `6fc5c47`（合入 `feat/v11-harden @ 24fa9ac`，21 提交、79 文件；`f0e4590..6fc5c47` 增量发布包留档于 `/backup/sales-release-6fc5c47/release.bundle`，SHA-256 `a9e5865b7233bf8004a59f3c6bf09afc78a2a6e6cd047f805344957bd51451f2`）。既有 `/etc/dsh-sales/core.json`、`core.env`、`/etc/caddy/Caddyfile` 与全部生产 systemd drop-in 开关逐字节未改动，全部 4 项新增外发/飞书通道开关（`DSH_BOSS_DAILY_BRIEF_PUSH`、`DSH_BOSS_DAILY_BRIEF_AI`、`DSH_FEISHU_BOSS_BRAIN`、`DSH_FEISHU_BOSS_DIRECTIVES`）继续保持**默认关闭**。
  - **S5-A（已上线两项 P0 修复与红队闭环）**：`P0-01/P2-01` 官方知识免模型直返废除黑名单改为原行与结构化条件完整性校验及 5 分钟同步新鲜度门禁，模型回退同步强保商业条件且不误伤普通交付描述；`P0-02` 客户承诺归因先于 `［待核价］` 遮罩及流式 `delta` 前拦截，重构分句、前置状语、后置归因与直接待核尾缀判定（1,448/1,448 对照矩阵零回归）。
  - **S5-B（飞书外发可靠性与权限收口）**：`P0-04` 四通道统一 5xx/中断/200 分类矩阵（136/136 全绿，不确定结果一律 `unknown` 停盲重发）；`P0-05` 公共 AI 短评 45 项封闭指标确定性绑定；`P1-06` 简报交办独立子权限校验与 `enable_forward: false`；`P0-03/P1-03/P1-04/P2-02/P2-04` 飞书预览卡全字段无损校验、单星号/占位名与发卡后改名脱敏拒签、构卡/发前实时 DND 重算、多卡独立意图/UUID/租约/256-bit 令牌防孤儿卡补登，以及 `SAVEPOINT` 无损升级旧库触发器与 PATCH 状态枚举。
  - **S5-C（架构边界、前端竞态与 14 项红测清零）**：`P1-01` 新增 `sales-inbox/modules/shared/drilldowns.mjs` 消除全部 3 处 Core 反向依赖；`P1-02` 统一 `automaticJobs` 隔离画像验收与只读后台任务；`P1-07/P1-08` 修复大脑进度完成态竞态与批量拟稿 408/unknown 会话级原键锁定（重建 `boss-board/client.js`）；`P1-09` 补强 `check-playbook-acl.mjs` 8 场景对账与生产路径拒绝；`P2-05/06` 校准 `docs/boss-brain-api.md`；14 项历史测试基线失败全部清零。
  - **S5-D（安全、冗余与可维护性优化 `OPT-01..11`）**：看板配置日志脱敏、移动端截图轮询重订阅停滞修复（重建 `mobile-client/dist/assets/app-07e80deb.js`）、`Map` 统计、`Object.hasOwn` 查表、健康超时防回写、交办同快照复用 `Statement`、统一 `sales-inbox/modules/shared/feishu-identifiers.mjs` 严格校验、删除退役死代码 `moments-schedule.mjs`、清理不可达 `'manager'` 特判、飞书字段缓存 TTL 清理与离线恢复句柄释放。
- **维护窗口与备份恢复点**：北京时间 09:41:00 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照与校验（恢复点 `/backup/dsh-sales/20261230-094100`，5 库 + 静态归档 `sales-static-1223-v1`，只报告模式 `deleted=0`，227.7 MB），09:41:35 完成原子切服与健康就绪（总维护窗口 **35 秒**；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-f0e4590-6fc5c47`）。
- **预检与上线后实况验收（2026-12-30 09:44 复核）**：
  - **Windows 全量与主工作区覆盖**：隔离分支 Node `24.20.0` 全仓 301 文件 **3,336/3,340 通过（0 失败，4 环境跳过）**，合入后主工作区补跑两项 `runtime` 依赖测试 **13/13 通过（0 跳过）**，Codex 终审裁定 **`PASS`**；
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：4 项前端构建 `--check`、`verify.mjs --checks`、`deploy/linux/preflight.sh core`（加载全部 4 份生产 drop-in 环境文件）与 30 组云端回归测试 **350/351 通过（0 失败，1 跳过）**；另对照 3 组 Windows 模式测试由现网 `f0e4590` 的 11 失败降至 7 失败（零新增回归）；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 **26 项**定时任务（确认 4 项新增飞书开关保持关闭）、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活与新产物校验**：`office.ipcontenthub.com`（`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/api/boss-board/v1/brain/meta` 401、`/api/boss-board/v1/brain/progress/req_12345678` 401、`/sales/m-api/customers` 401、`/healthz` 404）与 `sales.ipcontenthub.com`（`/sales/m/` 200 下发并实测 200 拉通新产物 `app-07e80deb.js` 与 `app-ad441052.css`、`/sales/m-api/customers` 401、`/api/boss-board/v1/brain/meta` 401、`/api/boss-board/v1/brain/progress/req_12345678` 401、`/healthz` 404），两域裸 POST `voice-transcribe` 均返回 `403` + `cache-control: private, no-store` + `x-content-type-options: nosniff`；
  - **备份副本 4B 只读全池对账**：在 `/backup/dsh-sales/20261230-094100/data/data/workbench.sqlite` 的 `VACUUM INTO` 独立只读副本上运行 `scripts/verify-sales-4b-tools.mjs --allow-readonly-copy --json`，**7 项不变量全为 `true`**（`summaryParity`、`cohortParity`、`focusParity`、`workItemsInvariants`、`zeroWrites`、`zeroModelCalls`、`privacySafe`），`fileUnchanged=true`、`fileHashUnchanged=true`、`forbiddenReads=0`、`totalChanges=0`（总客资 544 户 = 在池 408 + 待认领/离职 136，四源去重已上传 12 户 / 上传率 2.2%，显式逾期计划 0）。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-f0e4590-6fc5c47` 并重启两项服务。

### 2026-12-29 20:47 · 主工作台 f0e4590，上线 AI 企业大脑 V1.1（Wave 0–Wave 3 全量）与销售域 2.5 MiB 语音上限

- **版本与内容**：生产程序由 `d713030` 切至 `f0e4590`（`d713030..f0e4590` 增量发布包留档于 `/backup/sales-release-f0e4590/release.bundle`，SHA-256 `ad82121e35fde703a49ea26d0aea39c5db4113a777e89fad4af2ce2163b1d676`）。既有 `/etc/dsh-sales/core.json`、`core.env` 与全部生产 systemd drop-in 开关逐字节未改动，全部 4 项新增外发/飞书通道开关（`DSH_BOSS_DAILY_BRIEF_PUSH`、`DSH_BOSS_DAILY_BRIEF_AI`、`DSH_FEISHU_BOSS_BRAIN`、`DSH_FEISHU_BOSS_DIRECTIVES`）保持**默认关闭**。
  - **Wave 0（`1376d55`）**：三端 60 秒语音输入防超时（前端 35s / 老板网关 40s / Caddy 销售域仅两条精确 `voice-transcribe` 路由放宽至 2.5 MiB，通用 `@sales` 保持 1 MiB）；修复飞书活体打法库 `feishu-api.mjs` / `followup-feishu.mjs` `appId` 透传并新增只读 ACL 盘点脚本 `scripts/check-playbook-acl.mjs`。
  - **Wave 1（`d6afd47`）**：老板端 4 套快捷交办模板 + ≤5 户受控批量拟稿（逐户独立幂等、全面勿扰禁批量确认）+ 服务端拟稿限频（20/10min `429 RATE_LIMITED`）与积压上限（30 `429 DIRECTIVE_DRAFT_BACKLOG_LIMIT`）；手动客资删除飞书总表 15 秒持久化补偿队列（`manual-table-deletions`）；22:05 确定性经营简报私聊推卡引擎（默认关闭）；离线 `fast / smart` 模型分档评测工具 `scripts/eval-ai-model-slots.mjs`。
  - **Wave 2（`bb03e99`）**：电脑端与手机 H5 AI 军师纯知识 8 条件免模型直返（`answerMode:"official_direct"` 徽章，0 模型调用、0 员工日额度消耗，过期/待核价自动撤标遮价）；22:05 简报脱敏公共 AI 短评引擎（默认关闭）；飞书私聊只读老板大脑 2A→2B 引擎与防重扣账本（默认关闭）。
  - **Wave 3（`f0e4590`）**：老板 AI 公司大脑可验证真实 4 阶段进度条前后端联调上线（`GET /api/boss-board/v1/brain/progress/:clientRequestId`，双复验无续期不扣额，零推理/零参数/零数字泄露，取消与切会话防迟到覆盖）；飞书私聊交办预览卡 + 最外层 800ms 短锁本人确认/取消回调 + 5 秒预览卡 PATCH 补偿引擎（默认关闭）。
- **Caddy 增量热重载**：备份原配置至 `/backup/sales-release-f0e4590/Caddyfile.before`，在 `/etc/caddy/Caddyfile` 的 `@sales` 前精确追加 `/sales/m-api/coach/voice-transcribe` 与 `/api/boss-board/v1/brain/voice-transcribe` 两条 `max_size 2621440`（2.5 MiB）规则，经 `caddy validate`（加载 `/etc/dsh-sales/proxy.env`）校验通过后执行 `systemctl reload caddy.service` 零中断热重载（保留 `hr.Caddyfile` 与其余全部规则未变）。
- **维护窗口与备份恢复点**：北京时间 20:46:30 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照与校验（恢复点 `/backup/dsh-sales/20261229-204630`，5 库 + 静态归档 `sales-static-1223-v1`，只报告模式 `deleted=0`，227.7 MB），20:47:14 完成原子切服与健康就绪（总维护窗口 **44 秒**；M1 `92f417f` 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-d713030-f0e4590`）。
- **预检与上线后实况验收（2026-12-29 20:51 复核）**：
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：4 项前端构建 `--check`、`verify.mjs --checks` 与 24 套 V1.1 回归测试 **258/258 全绿（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 **26 项**定时任务（仅新增 `manual-table-deletions`，确认 4 项新外发/飞书通道开关均保持关闭）、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活与产物校验**：`office.ipcontenthub.com`（`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/api/boss-board/v1/brain/meta` 401、`/api/boss-board/v1/brain/progress/req_12345678` 401、`/sales/m-api/customers` 401、`/healthz` 404）与 `sales.ipcontenthub.com`（`/sales/m/` 200 下发并实测 200 拉通新产物 `app-cfc5284b.js` 与 `app-ad441052.css`、`/sales/m-api/customers` 401、`/api/boss-board/v1/brain/meta` 401、`/api/boss-board/v1/brain/progress/req_12345678` 401、`/healthz` 404），两域未登录 POST `voice-transcribe` 均返回 `403` + `cache-control: private, no-store` + `x-content-type-options: nosniff`；
  - **备份副本 4B 只读全池对账**：在 `/backup/dsh-sales/20261229-204630` 的 `VACUUM INTO` 独立只读副本上运行 `scripts/verify-sales-4b-tools.mjs --allow-readonly-copy --json`，**7 项不变量全为 `true`**（`summaryParity`、`cohortParity`、`focusParity`、`workItemsInvariants`、`zeroWrites`、`zeroModelCalls`、`privacySafe`），`fileUnchanged=true`、`fileHashUnchanged=true`、`forbiddenReads=0`（总客资 544 户 = 在池 408 + 待认领/离职 136，四源去重已上传 12 户 / 上传率 2.2%，显式逾期计划 0）。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-d713030-f0e4590`（如需同步回退 Caddyfile 可还原 `/backup/sales-release-f0e4590/Caddyfile.before` 后 `caddy validate && systemctl reload caddy`）并重启两项服务。

### 2026-12-29 14:48 · 主工作台 d713030，上线全站前端视觉统一、上传驱动全量客资池（544 户）与前后端接口闭环

- **版本与内容**：生产程序由 `c59e257` 切至 `d713030`（合入 `fd6d6d8` + `d713030`），既有 `core.json`、`core.env`、`Caddyfile` 与全部生产 drop-in 开关逐字节未改动：
  - **上传驱动业务逻辑 + 真实全量客资池（`fd6d6d8`）**：在老板看板、汇总投影、AI 公司大脑（`sales.summary.v1`）与离线 4B 对账脚本中新增真实全量客资池 `customerPool`（`total = activePool + historicalHold + unclaimedOrFormer`，含四源去重上传拆分 `uploadedTotal` / `unuploadedTotal` / `uploadedActivePool` / `uploadRate` 及按销售/按企微号分账）；清除旧版非显式计划的伪逾期提醒（`v2:overdue`、`当前逾期跟进`、`急跟`），仅当存在显式非 legacy `a-followup-plans-v1` 逾期计划时触发 `v2:plan-overdue`；将 `new` 阶段展示文案统一为「新客 · 待上传」，并更新 `docs/sales-sop-rules.md`。
  - **全站前端视觉规范统一（`fd6d6d8`）**：将办公主题（`office-theme.css`）、独立壳页（`standalone.css`）、登录大厅（`office-lobby.html`）、老板看板（电脑/手机）、销售电脑端（全铺三栏细线 V10、团队日报、红线处置、AI 军师）与手机 H5 统一为纯净白底 `#ffffff` + `#f8f9fb` 表面 + 1px `#eaecef` 细线 + 单一信任蓝 `#266df0` 主交互色（辅以 AI 靛蓝 `#4f46e5`、青绿 `#0d9488` 及 3px 语义色 KPI 顶条），并将浅色模式全局滚动条统一为纯白浅色轨道。
  - **AI 军师未绑客户工具栏收敛（`d713030`）**：电脑端（`v2-ai.js`）与手机 H5（`coach-chat.js`）聊单回复助手在未绑定客户时移除页面中部重复的「上传聊天截图」和「关联已有客户（可选）」按钮，将「关联已有客户」与「上传聊天截图」「粘贴聊天文本」并排整合至底部输入框工具栏。
  - **前后端接口闭环（`fd6d6d8`）**：桌面端团队日报接入 `GET /sales/m-api/team-cohort/history`（开关关闭返回 404 时静默隐藏）；手机 H5 客户详情接入 `POST /disposition`（本次无需上传/撤销）、`GET /deals` 与 `POST /deals/revoke`（撤销成交）及客户列表免上传标签；手机老板页同步接通 `customerPool` 全池与上传驱动指标。
- **维护窗口与备份恢复点**：北京时间 14:48:12 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 全量快照与校验（恢复点 `/backup/dsh-sales/20261229-144813`，5 库 + 静态归档 `sales-static-1223-v1`，只报告模式 `deleted=0`，227.7 MB），14:48:34 完成原子切服与健康就绪（总维护窗口 **21.86 秒**；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-c59e257-d713030`，增量发布包留档于 `/backup/sales-release-d713030/release.bundle`）。
- **预检与上线后实况验收（2026-12-29 14:52 复核）**：
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：4 项前端构建 `--check`、`verify.mjs --checks` 与 18 套回归测试 **207/207 全绿（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`（M1 自 12-18、Caddy 自 12-02 持续未中断）；Core 存储 `ready`、调度运行 25 项定时任务、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活与产物校验**：`office.ipcontenthub.com`（`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/sales/m-api/customers` 401、`/sales/m-api/team-cohort/history` 401、`/api/boss-board/v1/brain/meta` 401、`/healthz` 404）与 `sales.ipcontenthub.com`（`/sales/m/` 200 下发并实测 200 拉通新产物 `app-e7e41a91.js` 与 `app-6d462d88.css`、`/sales/m-api/customers` 401、`/sales/m-api/team-cohort/history` 404 开关关闭、`/api/boss-board/v1/brain/meta` 401、`/healthz` 404）均符合预期；
  - **备份副本 4B 只读全池对账**：在 `/backup/dsh-sales/20261229-144813` 的 `VACUUM INTO` 独立只读副本上运行 `scripts/verify-sales-4b-tools.mjs --allow-readonly-copy --json`，**7 项不变量全为 `true`**（`summaryParity`、`cohortParity`、`focusParity`、`workItemsInvariants`、`zeroWrites`、`zeroModelCalls`、`privacySafe`），`fileUnchanged=true`、`fileHashUnchanged=true`、`forbiddenReads=0`；线上真实客资全池精准核算：**总客资 544 位** = 在池 408 + 历史留存 0 + 待认领/离职 136，四源去重已上传 12 位 / 未上传 532 位（在池已上传 12 / 未上传 396，上传率 2.2%），显式逾期计划 **0**。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-c59e257-d713030` 并重启两项服务。

### 2026-12-29 12:09 · 主工作台 c59e257，上线 AI 军师无客户直接上传截图出话术（电脑端 + 手机 H5）

- **版本与内容**：生产程序由 `b05778d` 切至 `c59e257`（合入 `d1c936b` + `c59e257`），既有 `core.json`、`core.env`、`Caddyfile` 与全部生产 drop-in 开关逐字节未改动：
  - **临时聊天截图识别端点（`d1c936b`）**：新增 `POST /sales/m-api/coach/screenshot-ocr`，双网关（办公网关与独立销售网关）均透传并执行完整魔数校验（PNG/JPEG/WebP）、6 MiB 流式限额、按租户与员工 12 次/分钟限频、解析前后令牌与资格复核及在途撤权丢弃、全缓冲 `buffer.fill(0)` 清零，零 SQLite/客户档案/证据/日报/磁盘写入；新增 `POST /sales/m-api/coach/chat` 可选 `mode: 'knowledge' | 'reply'`，未绑客户聊单模式自动召回官方知识库 + 实战打法库并保持 `[待核价]` 与跨模式会话隔离。
  - **双端免选客聊单与直传截图交互（`c59e257`）**：电脑端与手机 H5 点击「AI 军师 → 聊单回复助手」直接进入对话与输入区（不再强制先选客户），支持直接上传或 `Ctrl+V` 粘贴最多 4 张聊天截图（共享模块自动缩放压缩至 `< 900 KB` JPEG 以兼容双域上限）、与豆包语音/粘贴文本组合提问，并保留「关联已有客户（可选）」与最近客户快捷条。
- **维护窗口与备份恢复点**：北京时间 12:09:02 停网关与 Core 并执行官方 `dsh-sales-backup.service` 全量快照校验（恢复点 `/backup/dsh-sales/20261229-120902`），12:09:24 完成原子切服与恢复（总维护窗口 **22.08 秒**；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-b05778d-c59e257`，发布包留档于 `/backup/sales-release-c59e257/release.bundle`）。
- **预检与上线后实况验收（2026-12-29 12:11 复核）**：
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：3 项构建 `--check`、`verify.mjs --checks` 与 11 套回归测试 **297/297 全绿（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 25 项定时任务、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活**：`office.ipcontenthub.com` 与 `sales.ipcontenthub.com` 上 `/sales/m-api/coach/screenshot-ocr` 裸 POST 返回 `403`（均带 `cache-control: private, no-store` 与 `x-content-type-options: nosniff`），`/sales/m/` 下发新产物 `app-0db74085.js` 与 `app-2a433c7d.css`。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-b05778d-c59e257` 并重启两项服务。

### 2026-12-29 11:33 · 主工作台 b05778d，上线豆包极速版双端语音输入、老板大脑重复行修复与老板看板 v2 改版

- **版本与内容**：生产程序由 `9a15d54aa17e11539858a4c7201205ae3f21025e` 切至 `b05778d1a24bbaa08b28d898bbe7a827aba5d7f2`，既有 `core.json`、`core.env`、`Caddyfile` 与全部生产 drop-in 开关逐字节未改动：
  - **老板看板 & AI 公司大脑 v2 前端改版（`b05778d`）**：升级左侧多级可收缩部门目录（私域销售部默认展开含 3 个业务子页，人事/客户经理/拍剪默认收缩，整栏可缩成 56px 图标栏）；AI 公司大脑右侧「我下发的交办」默认收起并在顶栏显示待确认/逾期角标、支持双向开合；AI 大脑工具卡与 4A 同批升级为语义分色 KPI 卡片、四态比例条与分色状态胶囊；浅色模式全局上下滚动条统一为纯白浅色轨道；问答删除改用页内确认框。
  - **豆包极速版双端语音输入 + 老板大脑首段重复渲染修复（`988d9a9`、`2b56923`、`852b8de`）**：复用线上 `DSH_SALES_DOUBAO_ASR_KEY` 默认启用 `volc.bigasr.auc_turbo`（极速版），在老板 AI 公司大脑、销售电脑端 / 手机 H5 / 企微侧栏双专区接入麦克风按钮；录音仅内存处理并在转写后清零，识别文字填入输入框供人工编辑绝不自动发送，不写入录音库也不计电话数（可用 `DSH_VOICE_INPUT=0` 关闭）；修复 React 18 同级 key 碰撞导致的回答首段重复渲染。
  - **默认关闭引擎与离线只读运维工具（`b731107`–`c88c256`）**：合入交办逾期飞书提醒引擎（`DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER` 维持默认关闭）、老板每日经营简报只读预览脚本、AI 用量只读报表脚本、备份隔离恢复验真脚本，以及 V10 单测对齐与契约文档校准。
- **维护窗口与备份恢复点**：北京时间 11:32:58 确认 `inFlight=0` 后停网关与 Core，执行官方 `dsh-sales-backup.service` 只报告全量快照与校验（恢复点 `/backup/dsh-sales/20261229-113259`，5 库 + 静态归档 `sales-static-1223-v1`，`deleted=0`，227.7 MB），11:33:23 完成原子切服与恢复（总停写窗口 **24.75 秒**；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-9a15d54-b05778d`，增量发布包留档于 `/backup/sales-release-b05778d/release-b05778d.bundle`）。
- **预检与上线后实况验收（2026-12-29 11:34 复核）**：
  - **云端 Linux Node 24.18.0（候选目录、`dsh-sales`）**：3 项前端构建 `--check`、`verify.mjs --checks` 与 18 套回归测试 **293/293 全绿（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 25 项定时任务、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活**：`office.ipcontenthub.com` 与 `sales.ipcontenthub.com` 上 `/api/boss-board/v1/brain/meta` 返回 `401`、语音写接口 `/api/boss-board/v1/brain/voice-transcribe` 与 `/sales/m-api/coach/voice-transcribe` 拦截无 Origin/未登录返回 `403`（均带 `cache-control: private, no-store` 与 `x-content-type-options: nosniff`），`/healthz` 公网 `404`；`/sales/m/` 下发新产物 `app-a43ba928.css` 与 `app-06c2bf75.js`；
  - **上线观察项**：办公域 `office.ipcontenthub.com` 通用上传上限 11 MiB，桌面端 60 秒语音直接畅通；销售域 `sales.ipcontenthub.com`（手机 H5 / 企微侧栏）Caddy `@sales` 当前通用上限为 `1 MiB`（约 32 秒 PCM16 WAV），如手机端需支持 33–60 秒长语音，后续可单独为 `/sales/m-api/coach/voice-transcribe` 放宽至 `2.5 MiB` 并重载 Caddy。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-9a15d54-b05778d` 并重启两项服务；若仅需关闭语音输入入口，在 Core drop-in 添加 `DSH_VOICE_INPUT=0` 重载重启即可。

### 2026-12-29 00:37 · 主工作台 9a15d54，上线 AI 公司大脑 4C（老板全局问数 + 插座 B）与 4D（老板→销售受控指令闭环 + 插座 C + 飞书 Card 2.0 投递），放行 4B/4C/4D 开关

- **版本与内容**：生产程序由 `251d5e23704645bcde98d0cfa6733c60a757d7e5` 切至 `9a15d54aa17e11539858a4c7201205ae3f21025e`（合入 M1 `0dcfd5c` 与 M2 `2cddefc`），原有 `core.json`、`core.env`、`Caddyfile` 及既有 24 项业务开关逐字节保持不变：
  - **M1（4C 老板 AI 公司大脑 + 多部门插座 B，`a3451ac`）**：Core 新增独立老板业务分发器（原 `boss-board/board.mjs` 保持纯 GET）；办公网关用独立服务凭据 `DSH_BOSS_BRAIN_PROXY_TOKEN` 直连 Core 零宽限缓存（绝不透传给个人 Harness）并执行固定 HTTPS 原始 `Origin` CSRF；唯一鉴权 `resolveBossBrainActor` 仅认 `core.json` 显式 `boss` 且双 `ALL` 范围；抽取 4B 公共只读快照执行核心供双入口复用，落地插座 B 注册表并新增 `sales.roster.v1` 与 `sales.customers.search.v1`（仅搜姓名/机构、零手机号与私评泄露）；落地跨会话单并发 SQLite 租约与老板独立预算、DeepSeek 非流式 Function Calling（`deepseek-flash`）、服务端反幻觉与超时优雅降级；老板看板新增一级响应式「AI 公司大脑」页签；同步补齐 B7 本地直提 SOP 书面口径。
  - **M2（4D 老板→销售受控指令闭环 + 多部门插座 C + 飞书 Card 2.0 投递，`9a15d54`）**：落地跨部门指令总线与销售业务适配器解耦，严格执行 `confirmed_at IS NOT NULL` 零草稿泄露、全操作乐观锁与幂等、客户删除/转交/出池/全面勿扰及员工离职自动系统取消（禁自动转派）、全面勿扰仅限 `internal_check` 硬拦截；老板看板新增 4D 确认卡与「我下发的交办」面板，销售电脑端与手机 H5 新增「上级交办」提醒条/办理页及 `directive=DIR-...` 不透明直达路由；飞书 Card 2.0 通知适配器按发信应用解析 `open_id`（缺映射落 `unmapped` 不改发群聊）、租约领单与 `unknown` 禁盲重发、完成/取消版本补偿 `PATCH`；大脑接入 `directives.draft.v1`（仅拟定草稿、单轮最多 2 次）与 `directives.status.v1`（本人隔离追进度与脱敏回执）。
- **新增独立隔离凭据与可逆 drop-in 开关**：
  - 新建隔离凭据文件 `/etc/dsh-sales/boss-brain-proxy.env`（`root:dsh-sales 0640`，64 位随机十六进制 `DSH_BOSS_BRAIN_PROXY_TOKEN`，独立于 `DSH_SALES_CORE_PROXY_TOKEN`）；
  - 新增 `/etc/systemd/system/dsh-office-gateway.service.d/zz-boss-brain-4bcd.conf`（仅加载 `boss-brain-proxy.env`，且 `personalEnvironment()` 对所有 Harness 子进程剥离 `DSH_BOSS_BRAIN*`/`DSH_BOSS_DIRECTIVES*`）；
  - 新增 `/etc/systemd/system/dsh-sales-core.service.d/zz-boss-brain-4bcd.conf`（加载 `boss-brain-proxy.env` 并启用 10 项开关：4B 6 项 `DSH_SALES_READ_TOOLS=1` + 4 工具 + 4 位显式老板名单；4C `DSH_BOSS_BRAIN=1` + 同 4 人名单；4D `DSH_BOSS_DIRECTIVES=1` + 同 4 人名单；`DSH_SALES_READ_TOOL_TEAM_SCOPE` 保持关闭，严格只开「老板 ↔ 销售」两级）。
- **备份恢复点与平滑切服**：北京时间 00:36:54 执行官方 `dsh-backup.sh` 备份（恢复点 `/backup/dsh-sales/20261229-003654`，13 个 SQLite 库，1.2 GB）；00:37 原子切至 `9a15d54` 并重启 `dsh-sales-core` 与 `dsh-office-gateway`（前序程序保留于 `/opt/dsh-sales-workbench-prev-251d5e2-9a15d54`，M1 `92f417f` 与 Caddy 未重启）。
- **预检与上线后实况验收（2026-12-29 00:38 复核）**：
  - **云端 Linux Node 24.18.0（候选目录）**：四端构建 `--check`、`verify.mjs --checks` 及 14 组 M1+M2+4B+核心回归测试 **178/178 全绿（0 失败，0 跳过）**；
  - **公网与运行稳态**：4 服务（`dsh-sales-core`、`dsh-office-gateway`、`dsh-sales-intake`、`caddy`）全 `active`；Core 存储 `ready`、调度运行 **25 项**定时任务（新增 `boss-brain-cleanup` 与 `directive-feishu-cards`）、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）、`model.configured=true`；切服后 Core 与网关错误日志均为 **0**；
  - **公网 HTTPS 探活**：`office.ipcontenthub.com` 上 `/api/boss-board/v1/brain/meta`、`/api/boss-board/v1/directives`、`/sales/m-api/directives` 与 `sales.ipcontenthub.com` 上 `/api/boss-board/v1/brain/meta`、`/sales/m-api/directives` 未登录均返回 `401` + `cache-control: private, no-store` + `x-content-type-options: nosniff`；`/sales/m/` 下发新产物 `app-f7403c94.css` 与 `app-fecb0e4b.js`；磁盘产物 `boss-board/client.js` 与 `sales-inbox/client.js` 均已验证含最新大脑与上级交办模块。
- **回退方式**：
  - **秒级关闭 4B/4C/4D 开关**：删除 `dsh-sales-core.service.d/zz-boss-brain-4bcd.conf` 与 `dsh-office-gateway.service.d/zz-boss-brain-4bcd.conf`，执行 `systemctl daemon-reload && systemctl restart dsh-sales-core dsh-office-gateway`（不影响原 24 项开关与历史数据）；
  - **回退程序至 `251d5e2`**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（禁覆盖新数据），换回 `/opt/dsh-sales-workbench-prev-251d5e2-9a15d54` 并移除上述 drop-in 后重启。

### 2026-12-28 18:34 · 主工作台 251d5e2，上线手动添加/删除客资（含飞书播报与总表联动）及 AI 军师双专区改版

- **版本与内容**：生产程序由 `3dc45be8b98ecb38610023140e9f5fb7ea022284` 切至 `251d5e23704645bcde98d0cfa6733c60a757d7e5`（合入 `d57d3c0` 与 `69b0e37`），线上既有配置、drop-in（24 项开关）、`core.json`、`core.env`、`Caddyfile` 逐字节未改动：
  - **手动添加 / 删除客资（`feat/manual-customer-crud`）**：新增 `POST /sales/m-api/customers` 与 `DELETE /sales/m-api/customers/:id`，支持电脑端与手机 H5 销售手动录入（必填称呼，选填机构/联系方式/来源备注，带幂等防连点），采用 `MANUAL-*` 编号及 `manualEntry.origin === 'manual'` 双重隔离；所有非手动客资前后端禁止删除（服务端返回 `403 MANUAL_CUSTOMER_ONLY`），存在有效成交拦截（`409 ACTIVE_DEAL_BLOCKS_DELETE`）；建档后异步推送飞书 `schema: '2.0'` 群卡片（「客资进入 · 手动添加」并 `@所有人`，业务线群优先、默认新客群）并写入飞书客户跟进总表，删除时取消未发播报并异步清理总表行；按 22:00 切日计入原录入销售及公司「新加好友」，不混入 M1 核对；兼容全链路截图、录音、速记与 AI 军师。
  - **AI 军师双专区改版（`feat/coach-dual-mode`）**：电脑端与手机 H5 同步拆分为 **「业务知识库问答（石青蓝）」** 与 **「聊单回复助手（珊瑚朱砂）」** 两大专区；菜单默认进业务知识库问答且无 `customerId` 时自动跳过内部成交案例召回；聊单回复助手提供显式客户上下文条、最近跟进客户引导（新增可选 `sort=recentTouch`）、勿扰/只读防自动脱客保护及分类历史抽屉。
- **维护窗口与备份恢复点**：北京时间 18:34:03 停网关与 Core 并完成官方 5 库只报告快照校验（恢复点 `/backup/dsh-sales/20261228-183403`，5 库 + 静态归档 `sales-static-1223-v1`，`deleted=0`，227.7 MB），18:34:46–18:34:47 切至 `251d5e2` 并恢复 Core 与办公网关（总维护窗口约 44 秒；M1 `92f417f` 与 Caddy 未重启；前序程序保留于 `/opt/dsh-sales-workbench-prev-3dc45be-251d5e2`，发布包留档于 `/backup/sales-release-251d5e2/`）。
- **预检与上线后实况验收（2026-12-28 18:35 复核）**：
  - **云端 Linux Node 24.18.0（`dsh-sales`）**：候选目录完成 3 项前端构建 `--check`、`verify.mjs --checks` 及 65 项专项/网关/契约测试 **65/65 全绿**；
  - **公网与运行稳态**：`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/sales/m/` 200（下发 `app-4905408a.css` 与 `app-955e6beb.js`，与部署产物一致）、`GET/POST /sales/m-api/customers` 401、`DELETE /sales/m-api/customers/MANUAL-...` 401、`/healthz` 公网 404；Core 存储 `ready`、调度运行 **23 项**定时任务（新增 `manual-customer-notices`）、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）；切服后 Core 与网关错误日志均为 **0**。
- **回退方式**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），换回 `/opt/dsh-sales-workbench-prev-3dc45be-251d5e2` 并重启两项服务。

### 2026-12-28 18:10 · 主工作台 3dc45be，上线 Phase A（老看板 4A + 4B 只读工具）与 Phase B（飞书活体打法模板库 B1–B7 完整版）

- **版本与内容**：生产程序由 `0b13a4bc98b44ce13f0070a9326f12408f91de0f` 经 `e0601d2` → `69bc5f9` → `63b2f7c` 最终切至 `3dc45be8b98ecb38610023140e9f5fb7ea022284`，包含：
  - **Phase A（A1 + A2/P2-F）**：老老板看板只读 4A 队列卡片（`DSH_SALES_LEGACY_BOARD_COHORT=1`）；企业智能体内部只读 4B 工具（`sales.summary.v1`、`sales.cohort.v1`、`sales.workItems.v1`、`sales.focusCustomers.v1` 及只读对账 CLI `scripts/verify-sales-4b-tools.mjs`）；
  - **Phase B（B1–B7 活体实战打法模板库）**：
    - 受限节点永久登记与隔离（防止飞书打法库回流进入公开知识库/报价来源）；
    - 双通道脱敏提炼：既支持已绑定飞书一户一档（`bound_followup`），也支持直扫工作台本地已核实材料（`confirmed_screenshot_batches` / 已核说话人录音与 MD / 粘贴记录 / 已确认成交，逐行+整段双层脱敏预筛、与绑定游标自动去重，并受既有 SQLite 撤源触发器保护）；
    - 飞书双向同步（8 个场景子文档 `00_总览与待复核清单` 至 `07_避坑`，兼容真实飞书空 `docx` 根块无 `children` 与默认段落 `align: 1` 样式；支持人工改写锁定与删卡三级抑制）；
    - 5 项安全证明自动发布（低风险方法自动成卡，含商业词/存疑方法隔离并在总览列出编号），以及全员 AI 军师 + 私人复盘双通道召回与实时撤权。
- **配置与开关落地（独立可逆 drop-in）**：
  - `/etc/dsh-sales/core.json`（保留原件于 `/backup/sales-release-e0601d2/core.json.before`，维持 `root:dsh-sales 0640`）：在 `feishuTargets.knowledge` 下新增 `playbookRoot: "Li4cwdjIgiZVpAkqq8vcLmSTnpf"`（`03_聊单弹药库 / 实战打法模板库（AI自动沉淀）`）、`playbookParentNode: "OeajwbimmiXniYkWH3lcM4RPnHf"`，并在顶层新增 `playbookGovernanceConfirmed: true`。与现有公开知识库及跟进目录零冲突。
  - 新增独立 drop-in `/etc/systemd/system/dsh-sales-core.service.d/zz-sales-v2-rollout-e0601d2.conf`（留档于 `/backup/sales-release-e0601d2/`），启用以下 7 项开关（原有 `zz-sales-v2-rollout-0b13a4b.conf` 17 项开关、`core.env`、`Caddyfile` 逐字节未改动，合计 **24 项**生产开关生效）：
    - `DSH_SALES_LEGACY_BOARD_COHORT=1`
    - `DSH_SALES_PLAYBOOK=1`、`DSH_SALES_PLAYBOOK_SYNC=1`、`DSH_SALES_PLAYBOOK_DISTILL=1`、`DSH_SALES_PLAYBOOK_AUTO_PUBLISH=1`
    - `DSH_SALES_PLAYBOOK_COACH=1`、`DSH_SALES_PLAYBOOK_REVIEW=1`（全员销售召回）
  - `DSH_SALES_TEAM_COHORT`（P2-E）与独立老板汇总入口保持关闭。
- **维护窗口与备份恢复点**：
  - 首切 `e0601d2`（17:34:59，耗时 28.34s，恢复点 `/backup/dsh-sales/20261228-173459`）完成 8 个飞书子文档自动建档；
  - 线上实测补齐真实飞书空文档根块 / 默认 `align: 1` 样式兼容、B7 本地已核实证据直提通道、提示词合规边界收紧与单户失败隔离后，于北京时间 18:09:43–18:10:06 切至 **`3dc45be`**（耗时 **22.99 秒**，最终恢复点 `/backup/dsh-sales/20261228-180943`，全部 5 库 `verify_set` 通过；前序程序保留于 `/opt/dsh-sales-workbench-prev-63b2f7c-3dc45be` 及 `/opt/dsh-sales-workbench-prev-0b13a4b-e0601d2`）。仅重启 Core 与网关，M1（`92f417f`）与 Caddy 未重启。
- **预检与上线后实况验收（2026-12-28 18:12 复核）**：
  - **云端 Linux Node 24.18.0（`dsh-sales`）**：4 项构建 `--check`、`verify.mjs --checks`、ESM 模块导入、13 套 Phase A+B 全量测试 **206/206 全绿** + B7 增量 21/21 全绿；A2 4B 只读对账在 `VACUUM INTO` 备份副本上 7/7 不变量全为 `true`（`forbiddenReads=0`、`fileHashUnchanged=true`）。
  - **公网与运行稳态**：`/office-login` 200、`/?sales-entry=workbench` 302、`/boss-board` 401、`/sales/m-api/customers` 401；Core 存储 `ready`、调度运行、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`；切服后 Core 与网关错误日志均为 **0**。
  - **首轮真实 AI 自动沉淀与飞书同步验收（`VACUUM INTO` 只读核验）**：
    - 飞书 `Li4cwdjIgiZVpAkqq8vcLmSTnpf` 下全部 **8 个子文档**状态均为 `sync_frozen=0, sync_status="ok", last_error=""`；
    - 从线上 8 位在职销售已确认截图客户中安全拦截 1 位跨行组合隐私后，其余 **7 位 7/7 全部完成脱敏提炼与额度结算**（当日累计 `docs_used=7`、`model_calls_used=10`、`input_tokens_used=10,190`、`output_tokens_used=3,051`，10/10 预占均为 `settled`）；
    - 首轮产出 **7 条实战打法模板**（`PB-0001`–`PB-0007`）：其中 **6 条**（`PB-0001`、`PB-0002`、`PB-0004`、`PB-0005`、`PB-0006`、`PB-0007`）通过全部 6 项安全证明自动生效并已正式推送写入飞书 **`02_需求挖掘`**（`last_synced_revision=7`）；**1 条**（`PB-0003`，`UNVERIFIED_METHOD`）自动隔离并在 **`00_总览与待复核清单`**（`last_synced_revision=3`）中列出待复核编号。
- **回退方式**：
  - **仅秒级关闭 Phase A+B 全部新开关**：删除 `/etc/systemd/system/dsh-sales-core.service.d/zz-sales-v2-rollout-e0601d2.conf`，执行 `systemctl daemon-reload && systemctl restart dsh-sales-core`（保留既有 17 项开关与已落库数据）。
  - **回退程序至 `0b13a4b`**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后业务数据），移除 `zz-sales-v2-rollout-e0601d2.conf`、按需还原 `/backup/sales-release-e0601d2/core.json.before` 并换回 `/opt/dsh-sales-workbench-prev-0b13a4b-e0601d2`，重载并重启两项服务。

### 2026-12-28 11:08 · 主工作台 0b13a4b，全量上线交付包 2~5、入档自动阶段推进、V10 右侧情报栏重构及 7 人确认开关

- **版本与内容**：生产程序由 `47152808b4a8293341bb537ce73e1b95c5876b34` 切至 `0b13a4bc98b44ce13f0070a9326f12408f91de0f`（共推进 26 个提交），包含：
  - **交付包 2（`P0.5-A~E`）**：上传终态反馈与自动刷新、截图免确认自动入档（保留原图 + 事务冲突保护 + 员工白名单）、通话机构事实自动提取（按员工白名单与 `SINCE` 生效时间防历史回跑）、截图热点核对与拆分 UI、批量 MD 逐份核对队列；
  - **交付包 3（`P1-A~E`）**：0 Token 待补充材料清单、私人复盘底座（10 点仅本人鉴权 + 独立额度上限 + 换人/勿扰/撤权/离职自动清理）、权威总结型私人复盘与 5 守卫防核价越权话术、0 Token 隔夜重点复盘卡（按 22:00 切日）；
  - **交付包 4（`P1.5-A~D`）**：官方报价源白名单与 AI 四路上下文隔离、SQLite 精选成单案例/话术库与审批流、私人复盘与 AI 军师自动检索话术库；
  - **交付包 5（`P2-A~E`）**：「本次无需上传」处置流（含 shadow/apply 口径一致性）、老板 4A 队列核算与只读对账 CLI（`scripts/verify-boss-4a-cohort.mjs`，并在 `0b13a4b` 中补齐旧库只读副本缺少 `sales_customer_dispositions` 表时的兼容保护）；`P2-E` 主管历史队列回溯代码已合入但默认关闭；
  - **上传优先自动阶段推进与 V10 右侧情报栏重构（`41f4845`、`46323eb`）**：入档事件驱动 0 额外 LLM 成本自动推进阶段（`auto-stage.mjs` / `stage-signals.mjs`）并实时触发意向重评、人工改阶段仅锁定当前证据至下次新证据入档解锁；V10 右侧情报栏扁平化（私人复盘结论 + 醒目「下一步推进」+ 气泡话术 + 可折叠「注意事项与核对要点」、单层两行 AI 自动研判带、极简细线客户画像键值行），底部精简为「未接通」+ 可展开「＋ 补记标签 / 约下次」，顶部核对卡默认折叠为浮顶胶囊。
- **开关落地（独立可逆 drop-in）**：新增 `/etc/systemd/system/dsh-sales-core.service.d/zz-sales-v2-rollout-0b13a4b.conf`（同步留档于 `/backup/sales-release-0b13a4b/zz-sales-v2-rollout-0b13a4b.conf`），按字母序覆写生效，原有 `core.json`、`core.env`、`Caddyfile`、`sales-entrance-14038fd.json`、`v10-ui.json` 与既有 drop-in 均逐字节未改动。经确认，全员 7 个既有飞书账号（取自 `/etc/dsh-sales/sales-entrance-14038fd.json`，4 名显式老板 + 3 名普通销售）一次开启以下 17 个开关：
  - **开启（`=1`）**：`DSH_SALES_UPLOAD_FEEDBACK`、`DSH_AUTO_SCREENSHOTS`（+7 人白名单）、`DSH_AUTO_CALL_FACTS`（+7 人白名单、`DSH_AUTO_CALL_FACTS_SINCE=2026-12-28T11:07:33+08:00`，不回跑历史录音）、`DSH_SALES_MATERIAL_REVIEW_UI`、`DSH_SALES_MD_BATCH`、`DSH_SALES_MATERIAL_FOCUS`、`DSH_SALES_PRIVATE_REVIEW`、`DSH_SALES_PRIVATE_REVIEW_GENERATE`、`DSH_SALES_PRIVATE_REVIEW_DRAFTS`（额度 `DAILY_LIMIT=12`、`CUSTOMER_DAILY_LIMIT=3`、`DEBOUNCE_MS=45000`）、`DSH_SALES_OVERNIGHT_CARD`、`DSH_SALES_PRICING_SOURCE_GUARD`、`DSH_SALES_TACTIC_LIBRARY`、`DSH_SALES_REVIEW_TACTICS`、`DSH_SALES_COACH_TACTICS`、`DSH_SALES_DISPOSITION`、`DSH_SALES_DISPOSITION_APPLY`、`DSH_SALES_COHORT`。
  - **保持关闭**：`DSH_SALES_TEAM_COHORT`（`P2-E` 团队主管多天队列回溯，待后续配置正式 `teamIds` 分组再评估开启）；独立老板入口 `/api/boss-board/v1/summary?range=today` 保持未开放（404）。
- **维护窗口与备份恢复点**：北京时间 11:07:41 通过空闲复检并进入停写窗口，11:08:05 完成切换与公网/进程全检，总耗时 **23.19 秒**。仅重启 `dsh-sales-core` 与 `dsh-office-gateway`，M1（`92f417f`）与 Caddy 未重启。切换恢复点为 `/backup/dsh-sales/20261228-110741`（5 库 + 静态归档 `sales-static-1223-v1`，`verify_set` 与 `deleted=0` 均通过）。旧程序留存于 `/opt/dsh-sales-workbench-prev-4715280-0b13a4b`，发布包留档于 `/backup/sales-release-0b13a4b`。
- **预检与上线后验收**：
  - **云端 Linux Node 24.18.0（`dsh-sales`）**：候选目录完成 4 项构建 `--check`、`verify.mjs --checks`、ESM 模块导入、22 套全量功能回归 **331/331 全绿**（0 失败、0 跳过）及 `0b13a4b` 增量 72/72 全绿。
  - **老板 4A 只读对账**：在最新备份副本 `20261228-033736` 上运行 `scripts/verify-boss-4a-cohort.mjs --json --allow-readonly-copy`，覆盖完整（`lastSeq=859`、`receipts=859`、`continuous=true`），**6 项不变量全为 `true`**（`daily`、`uploadCounts`、`projections`、`privacy`、`stableBatch`、`parity`），`readOnly=true`、`fileUnchanged=true`。2026-12-27 批次共 8 户（已跟进 0、未上传 8，其中 1 户真实未分配导致状态诚实降级为 `partial`，0 口径漂移）。
  - **公网与运行稳态核验**：`/office-login` 200、`/?sales-entry=workbench` 302、`/sales/m-api/customers` 401、`/sales/m-api/customers/cohort-review/mine` 401、`/sales/m-api/material-focus/mine` 401、`/sales/m-api/overnight-card/mine` 401、`/sales/m-api/tactics/cases` 401、`/sales/m-api/team-cohort/history` 401、`/api/boss-board/v1/summary?range=today` 404；Core 存储 `ready`、22 项定时任务运行、`inFlight=0`、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`（`failures=0`）；M1 与主库水位一致（`862/862`）；17 个开关进程环境逐项核验生效；切服后 Core 与网关错误日志均为 **0**。
- **回退方式**：
  - **仅回退全部新开关（秒级）**：删除 `/etc/systemd/system/dsh-sales-core.service.d/zz-sales-v2-rollout-0b13a4b.conf` 后执行 `systemctl daemon-reload && systemctl restart dsh-sales-core`。
  - **回退程序至 `4715280`**：停 `dsh-office-gateway` 与 `dsh-sales-core`，另取当前库快照（严禁覆盖发布后新增业务数据），移出 `zz-sales-v2-rollout-0b13a4b.conf` 并换回 `/opt/dsh-sales-workbench-prev-4715280-0b13a4b`，重载并重启两项服务。
- **上线后观察项**：前 3 天抽检 5~10 批免确认自动入档截图（确认无串人、无时间倒置、无金额越权）；跟踪次日 22:00 切日后的隔夜重点复盘卡、私人复盘独立额度与老板 4A 队列；核查 12-27 批次中 1 位未分配客户的真实归属。

### 2026-12-25 19:06 · 主工作台 4715280，融合 b4b38a3 并上线极简双行客户卡与新排序

- 生产程序由 `b4b38a30adb7113b5d1cb03a6d379730095e08a8` 切至 `47152808b4a8293341bb537ce73e1b95c5876b34`。完整保留云端既有 `b4b38a3`（截图独立核验与通话机构事实提取，并将 `docs/sales-v2-mobile-api.md` 中触发错误码校验的环境开关描述改为引用规则文档），并合入 `d8bbee3`：电脑端左侧客户卡精简为紧凑双行（第一行头像 + 完整客户名 + 靠右等级胶囊；第二行单行添加时间 + 靠右单一状态胶囊「勿扰 / 已上传 / 未上传」，去掉「未联系 / 跟进中 / 下一步 / 单人视野重复负责人」冗余信息）；`GET /sales/m-api/customers` 新增 `sort=unuploaded`（未上传优先）与 `sort=grade`（按 S/A/B/C/待分级排序），电脑端排序切换为「最新添加优先（默认）/ 未上传优先 / 按等级从高到低 / 最早添加优先」。
- 北京时间 19:05:58 进入维护窗口，19:06:21 完成切换与校验，总耗时约 22.93 秒。仅重启 Core 与网关，M1（`92f417f`）、Caddy 与全部线上配置/名单/drop-in 原样保持未变动。
- 切换恢复点为 `/backup/dsh-sales/20261225-190558`（5 库 + 独立静态归档 `sales-static-1223-v1`，`verify_set` 与 `deleted=0` 均通过）。旧程序留存于 `/opt/dsh-sales-workbench-prev-b4b38a3-4715280`，发布包留档于 `/backup/sales-release-4715280`。回退时保留发布后新增数据与授权，严禁覆盖生产库。
- 候选目录在云端 Linux Node 24.18.0（`dsh-sales`）完成四项构建检查、`verify.mjs --checks`、服务端模块导入与 94 项专项测试全绿（0 失败、0 跳过）。切换后公网核验：`/office-login` 200、`/?sales-entry=workbench` 302、`/sales/m-api/customers` 401、`/sales/m-api/customers/cohort-review/mine` 401、`/api/boss-board/v1/summary?range=today` 404；Core 存储 `ready`、调度运行、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`；M1 与主库水位一致（835/835）；切换后 Core 与网关错误日志均为 0。

### 2026-12-25 18:43 · 主工作台 55f5ea3，客户列表改为「全部 / 已上传 / 未上传」分组

- 生产程序由 `14038fdbc5a62b21851c1a16e966d51bbbe610dc` 切至 `55f5ea35d2e444c4b070ae7d2c0e576c0c219ca3`。`GET /sales/m-api/customers` 新增可选 `uploadState`（`all / uploaded / unuploaded`）与跨分页精确 `uploadCounts`，按「已确认聊天截图、未撤销通话录音、已保存 MD 转录、粘贴聊天」四类材料判定已上传（不含手写速记、未接通与待确认截图）；电脑端红框分组改为「全部 / 已上传 / 未上传」并在客户行展示上传状态胶囊，原 `planBucket / planCounts` 完整保留兼容手机端与既有契约。
- 北京时间 18:42:42 进入维护窗口，18:43:05 完成切换与校验，总耗时约 22.86 秒。仅重启 Core 与网关，M1、Caddy 与全部线上配置/名单/drop-in 原样保持未变动。
- 切换恢复点为 `/backup/dsh-sales/20261225-184242`（5 库 + 独立静态归档 `sales-static-1223-v1`，`verify_set` 与 `deleted=0` 均通过）。旧程序留存于 `/opt/dsh-sales-workbench-prev-14038fd-55f5ea3`，发布包留档于 `/backup/sales-release-55f5ea3`。回退时保留发布后新增数据与授权，严禁覆盖生产库。
- 候选目录在云端 Linux Node 24.18.0（`dsh-sales`）完成四项构建检查、`verify.mjs --checks` 与 41 项专项全绿。切换后公网核验：`/office-login` 200、`/?sales-entry=workbench` 302、`/sales/m-api/customers` 401、`/sales/m-api/customers/cohort-review/mine` 401、`/api/boss-board/v1/summary?range=today` 404；Core 存储 `ready`、调度运行、豆包语音 `volc.seedasr.auc`、飞书机器人 `connected`；M1 与主库水位一致（835/835）；Core 与网关错误日志均为 0。

### 2026-12-25 · 主工作台 14038fd，现有销售账号全部开放

- 经确认，7 个已有销售资格的账号（3 名普通销售、4 名兼任销售超管的老板）一次开放独立销售入口、V10 和本人待核对卡。固定为本次核实的 7 人，后续新账号需单独核对。未变更岗位、部门授权来源、工作号绑定或客户主责。老板仍走原看板，独立老板入口与 4A 保持关闭。
- 生产程序由 `034719bd8fcee913d7085d9f331f7c7cbb155c5c` 切至 `14038fdbc5a62b21851c1a16e966d51bbbe610dc`。前两次停止网关后的空闲复检未通过，约 1 秒和 11 秒后分别恢复原入口，未切换程序。第三次于北京时间 18:09:02 开始，18:09:26 完成，含备份与校验约 24 秒。Core 与网关已重启，M1 和 Caddy 未重启。保留历史跟进池、语音识别、夜备观察和人事反代配置。
- 切换恢复点为 `/backup/dsh-sales/20261225-180903`，5 库与独立静态归档 `/backup/sales-static-1223-v1` 已验证。旧程序保留在 `/opt/dsh-sales-workbench-prev-034719b-14038fd`，配置留档在 `/backup/sales-release-14038fd`。程序回退必须保留发布后的业务增量和最新授权，不得覆盖生产库或重放通知。
- 已校验两个新名单与本人卡名单均匹配 7 人。公网登录 200，未登录销售入口 302、本人查询 401、未开放的独立老板汇总 404。18:10 复核 M1 与主库均为 834，消费回执一致。未模拟真实员工登录，实际员工反馈、真实长录音与下一次 22 点切日待观察。
- 仅退 V10 时按[界面契约](sales-v31-harness-navigation.md)原子替换 V10 文件，保留正确租户并移出目标账号，或将两个数组置空。先保存草稿再重新打开。入口文件和本人卡单独管理，回退入口不等于撤权。

### 2026-12-24 · 按云端实装版本对齐仓库

- 已核对主工作台和独立进线的提交及受管文件。本次只同步仓库，未重新部署，也未切换业务开关。云端独立进线单元与人事入口的配置差异见[部署说明](linux-cloud-deploy.md)。
- 夜间备份观察程序和服务覆盖文件与实装版本仅差文件末尾换行。12 月 24 日的定时任务正常退出。完整恢复仍需按[备份说明](../deploy/linux/backup/README.md)核验日备与配套静态归档。

### 2026-12-23 · 日常跟进池与独立备份

- 14:04 主工作台由 `22eaa98` 更新到 `034719b`。按核准名单将 318 户移出日常跟进，保留客户原卡、权限、证据和历史业绩。新业务按[销售规则](sales-sop-rules.md)恢复。后续发布、回退均需保留跟进池逻辑及配套配置，不能通过重放通知或覆盖历史数据库恢复。
- 14:24 夜间备份切换为独立观察程序。保留现有定时器，满七个夜间成功日后人工复核。未获确认不得启用自动删除。

### 2026-12-23 11:35 · 跟进按日计数、MD 通话核验、意向评级与画像复核

- 北京时间 11:35:45.928 开始停写，11:35:53.596 核心健康，11:35:54.611 办公网关运行。主工作台从 `d86c9eb` 切换到 [PR #51](https://github.com/lazyyz1/dsh-sales-workbench/pull/51) 合并提交 `22eaa98bd29ef654c5e0b6adb18d2f65d4120c1d`，远端 `main` 已快进到部署版本。M1 和 Caddy 进程未换，线上配置未改。数据库增加按上传日刷新日报的触发器。
- 新截图确认入档按上传日统计跟进，普通跟进速记和粘贴按保存日统计。同一客户每个业务日最多一次，22 点切日。打电话只按录音或经核实的电话及双向语音 MD 计次。职业和规模不再给等级设上限。详见[业务口径](sales-sop-rules.md)。
- 本次业务接受两组 AI 对照原文各 95/100，尚无独立人工复核。沿用现行画像开关和指定存量名单。按户完成全部分段才一次切换，处理中仍可查看有原文支持的旧画像，失败不切换。原件、人工否决、修正和清空保留。两份历史 MD 当时均无已核实的客户本人发言，不追补通话或重评。
- Windows 全量 2077 项，2060 通过、4 跳过，13 项失败与基线逐项同名。云端隔离恢复演练和 83 项专项、合并版 16 项电脑端测试通过。合并后构建与路由导入通过。公网电脑端、手机和两份看板脚本哈希匹配，两域客户及看板未登录请求均为 401。真机登录、新业务提交和下一次 22 点日报尚待实际业务观察。
- 停写点与上线后快照核对，505 户客户、3902 条证据、3 条录音、2 份 MD、7 份档案绑定、505 条评级、30 条人工决定及成交等业务摘要一致。发布前后进线水位均为 822/822。旧版与新版切换前的 7 户 253 条有效画像逐户匹配。
- 11:40:27 复查，7 户全部完成切换，19 个分段首次处理均成功。新版有效条目 146 条，旧规则 567 条记录留作历史。客户、证据、评级、成交、人工决定等摘要与停写点一致。7 份飞书原件绑定中仅 3 份的同步回执 ledger 更新，原件标识和归属未变，待发布 0。核心无额外重启。
- 备份位于 `/backup/sales-intent-1223-pr51/`。含旧程序、配置、媒体、发布包、切换前及停写点四库快照与校验清单。回退前另存最新快照并确认在途任务和接待水位。以 root 运行该目录下的 `rollback.sh` 可停核心及网关并切回旧程序，保留最新业务数据和回执。新增触发器随库保留，退回旧规则前核对画像、日报窗口及同步状态，不用历史库覆盖新增数据。

### 2026-12-23 10:00 · 军师只列已建档客户，无画像也照常回答

主工作台由 `99decf2` 切换至 `d86c9eb`，办公网关同时重启，中断约 8 秒。M1、Caddy、数据库结构和配置未变。

- **选择客户**：电脑和手机军师只列本人名下已生成飞书客户档案的客户。全公司现有 7 位，分属两位销售（4 位和 3 位）。其他客户列表不变。
- **无画像问答**：未选客户，或客户没有任何材料时，仍检索知识库回答，并可附有知识依据的参考话术。页面不再对没有画像的客户显示“已带上他的画像”。
- **验证**：全量 2064 项，失败 12 项，与改动前名单一致。生产库副本上新旧两版均能启动，并用真实 AI 问过产品、异议和价格。上线后用真实账号打开选择器，由 165 位变为 3 位，公网入口、权限拦截正常，无报错日志。
- **待办**：上线后尚未用真实账号提问。手机端选择器未在真机核对。
- **回退**：`/backup/sales-picker-1223/rollback.sh` 切回 `99decf2`，不需要恢复数据库。

### 2026-12-22 23:54 · AI 军师页改版

主工作台由 `286e302` 切换至 `99decf2`，办公网关同时重启，中断约 8 秒。M1、Caddy、数据库结构和配置未变。手机端和企微侧栏的页面未变。

- **页面**：电脑端军师页右侧接入四组画像，待核信息逐条处理，推荐问题优先取客户的顾虑和画像空缺，点原话跳到档案并可回到原对话。左侧目录未改。
- **回答**：新增客户原话、下一步和草稿用途名，均由服务端核对，不合格时不返回。契约见 [sales-v2-sidebar-coach.md](sales-v2-sidebar-coach.md)。
- **验证**：全量 2060 项，失败 12 项，与改动前名单一致。生产库副本上新旧两版均能启动。上线后公网入口、权限拦截和服务状态正常，下发的页面代码与提交一致，无报错日志。
- **待办**：尚未用真实账号操作。需核对真实 AI 给出的原话和下一步、画像修改保存，以及左侧目录与新页面的搭配。
- **回退**：`/backup/sales-coachui-1222/rollback.sh` 切回 `286e302`，不需要恢复数据库。

### 2026-12-22 22:36 · 业务场景和规模归类修正

主工作台由 `a78755f` 切换至 `286e302`，办公网关同时重启，中断约 8 秒。M1、Caddy、数据库结构和配置未变，前端产物未变。

- **改动**：“有”“很少”这类单独看不懂的回答不在画像显示。业务场景不收播放量、上下课时间、收费和名片，机构规模不收营业额和工龄。只隐藏，不删除依据，人工确认过的照常显示。已整理的客户直接生效，不重新调用 AI。
- **结果**：7 位已补跑客户共隐藏 30 条，全部在业务场景和机构规模两项内，其余字段没有变化。
- **验证**：真实 AI 虚构对话两遍，134 个信息点漏 2 个，错误陷阱 0 个。全量 2055 项，失败 12 项，与改动前名单一致。
- **回退**：`/backup/sales-factscat-1222/rollback.sh` 切回 `a78755f`，不需要恢复数据库。

### 2026-12-22 22:06 · 画像待核精简

主工作台由 `8590ac5` 切换至 `a78755f`，办公网关同时重启，中断约 8 秒。M1、Caddy、数据库结构和配置未变。

- **改动**：未核对录音中标为销售的发言、MD 中标为我方的发言不进客户画像。待核每位客户最多突出 12 条，其余收起。MD 可一键确认客户本人，只进画像，不作评级依据。页头摘要只放简短说法。
- **补跑**：`customerFacts.backfill` 名单内的客户，材料归属变化后会自动重新整理，不占每日名额。
- **结果**：3 位有录音或 MD 的客户已重新整理，重点待核由 203、55、51 条降为 12、5、5 条，另有 113、32、28 条收起。其余 4 位没有变化。
- **验证**：真实 AI 虚构对话两遍，134 个信息点漏 2 个，错误陷阱 0 个。全量 2054 项，失败 12 项，与改动前名单一致。
- **待办**：MD 一键确认尚未用真实账号操作。
- **回退**：`/backup/sales-factsnoise-1222/rollback.sh` 切回 `8590ac5`，不需要恢复数据库。

### 2026-12-22 21:34 · 已建档客户补跑画像

`customerFacts.backfill` 设为已生成飞书档案的 7 位客户，`perDay` 为 7，重启 Core，中断约 6 秒。程序版本不变，其他存量客户不补跑。

- **结果**：21:40 前全部完成，共 37 段，无失败。补跑不触发自动重评和飞书发布。
- **待办**：3 位有录音或 MD 的客户待核内容偏多，去重后分别为 203、55、51 条，其中混有销售的话，已由 22:06 的版本处理。
- **配置**：名单保留在配置中，已完成的客户不会重复补跑。补跑前的配置在 `/backup/facts-backfill-20261222/core.json`。

### 2026-12-22 21:29 · 新画像验收修复

主工作台由 `975a311` 切换至 `8590ac5`，办公网关同时重启，中断约 8 秒。M1、Caddy、数据库结构和配置未变。

- **修复**：核对说话人后保留人工“不对”。待核转已确认只提示一次，不再误报失效。军师正文可显示客户本人说过的预算和以往花费，对客草稿和报价核价不变。
- **验证**：上线前用虚构客户和真实 AI 走查出以上三项。修复后只有自动测试，未再用真实 AI 走页面。全量 2049 项，失败 12 项，与改动前名单一致。
- **待办**：除已建档的 7 位外，其他存量客户未补跑，画像仍为空或沿用旧内容。真实录音和真实企微“发到聊天”待人工验收。
- **回退**：`/backup/sales-factsfix-1222/rollback.sh` 切回 `975a311`，不需要恢复数据库。

### 2026-12-22 21:07 · 新画像全员开启

`/etc/dsh-sales/core.json` 新增 `customerFacts: {"mode":"on","owners":[],"feishu":false}`，重启 Core，中断约 6 秒。程序版本不变。

- **范围**：全部销售。只有客户出现新材料时才整理，存量客户不自动补跑，未整理前沿用旧画像并标明来源。飞书客户档案和总表仍用原内容。
- **关闭**：把 `mode` 改为 `off` 并重启 Core，已整理的事实保留。开启前的配置在 `/backup/facts-switch-20261222/core.json`。

### 2026-12-22 20:46 · 客户事实底座与四组画像上线（上线时开关关闭）

主工作台由 `cf1f5f5` 切换至 `975a311`，办公网关同时重启，中断约 8 秒。M1 和 Caddy 未重启。

- **功能**：聊天、录音和导入文档整理为带原话出处的客户事实，供画像、评级和军师共用。三端提供四组画像、待核确认、原文定位和说话人一键确认。口径见 [sales-sop-rules.md](sales-sop-rules.md)，接口见 [sales-v2-mobile-api.md](sales-v2-mobile-api.md)。
- **开关**：`/etc/dsh-sales/core.json` 顶层 `customerFacts`，上线时未配置，21:07 已全员开启，见上一条。只对部分人开启时设 `{"mode":"on","owners":["人员 id"],"feishu":false}` 并重启 Core。`owners` 为空代表全员。存量补跑 `backfill` 默认关闭。
- **不受开关控制**：预算和年流水只给当前负责人及指定老板查看，飞书客户档案不再写出这两项。说话人核对页「确认无误」的规则同时生效。
- **数据库**：新增表 `customer_facts`、`customer_fact_segments`，以及删除客户时清理这两张表的触发器 `customer_facts_delete`。
- **核对**：手机端产物与仓库逐字节一致，未登录访问客户和军师接口返回 401，飞书长连接正常，知识库 13 页，总表首轮扫描 499、写入 0。客户 499、人员 12、消息 3,902、录音 3 前后不变，上线后无错误日志。
- **测试**：Windows 全量 2,046 项，2,030 通过、4 跳过、12 项与基线同名失败。真实 AI 用 12 段虚构对话测两遍，应提取 108 项、漏 4 项，预设错误陷阱未触发。
- **待真人验收**：真实录音的提取效果，军师使用新画像后的回答，真实企微中的「发到聊天」。
- **回退**：执行 `/backup/sales-facts-1222/rollback.sh` 切回 `cf1f5f5`。已用生产库副本验证旧版可在升级后的库上启动，无需恢复数据库。

### 2026-12-22 19:53 · 手机与企微侧栏对话式军师上线

主工作台由 `ae8a9b2` 切换至 `cf1f5f5`。仅更新手机端产物、测试和文档，服务端代码、数据库结构和配置未变。Core 停止约 8 秒，办公网关随依赖关系一并重启，M1 和 Caddy 未重启。

- **功能**：手机客户页和企微侧栏的军师改为左右气泡对话，客户列表新增通用入口。与电脑端共用对话接口，同一工作号的历史互通。侧栏保留「确认后发到聊天」，切换联系人时取消未确认的发送。
- **核对**：公网 `app-387dd01c.js`、`app-711ce86d.css` 与仓库逐字节一致，手机首页和侧栏返回 200，未登录访问客户与历史对话接口返回 401。客户、人员、消息和录音数量切换前后不变。飞书长连接正常。
- **测试**：Windows 全量 2,006 项，1,990 通过、4 跳过、12 项与基线同名失败。页面使用真实服务端和模拟企微、AI、客户数据实测。
- **待真人验收**：真实企微中的「发到聊天」，真机键盘和输入法。
- **回退**：执行 `/backup/sales-mobile-1222-cf1f5f5/rollback.sh` 切回 `ae8a9b2`，无需恢复数据库。

### 2026-12-22 18:05 · 对话式 AI 军师上线

主工作台由 `c07d6fe` 切换至 `ae8a9b2`。独立 M1 和 Caddy 未重启，Work Pulse 保持停用。

- **功能**：电脑端军师改为左右气泡对话，历史保存 30 天且仅本人可见。手机和企微侧栏界面不变，共用新的检索和核价。军师检索飞书知识库首页及 01～05 目录，排除 06 客户档案、07 台账报表和 90 缓冲池。客户主动问价时草稿可写官方价。默认产品目录为七款。口径见 [sales-sop-rules.md](sales-sop-rules.md)，接口见 [sales-v2-sidebar-coach.md](sales-v2-sidebar-coach.md)。
- **切换**：18:05:13 停办公网关和 Core，停写后快照四库，18:05:17 健康检查通过，18:05:20 完成。切换前后客户 499、人员 12、证据 3,902、录音 3，数量一致。切换时无在途截图、转写、机器人消息和发布任务。
- **数据库**：新增表 `coach_knowledge_snapshot`、`coach_chat_turns`，另在 `customers`、`people` 上加 4 个触发器，只在客户转走、勿扰、删除或人员离职时清理军师对话。
- **验收**：知识库 13 页全部读取、无报错，未出现 07、90 目录节点，约每分钟刷新。定时任务 22 项（新增 `coach-knowledge`），飞书长连接正常，总表两轮各扫描 499 户、零写入。公网脚本与发布提交一致，未登录访问客户、看板和军师接口均返回 401。
- **上线前测试**：全量 1,996 项，通过 1,978、跳过 4、失败 14。其中 13 项为已知失败；`V4 人工停用保留企微绑定…` 为并行时出现一次，单独重跑 5 次及整组重跑均通过，原因未查实。Linux 相关专项 199/199 通过。真实知识库加真实 AI 各 21 题跑两遍，未出现错误报价，误遮 0 题和 1 题。
- **待办**：未用真实员工登录验收，公网逐字输出待登录后确认。线上已保存过产品目录，不会自动升级，需在「客户规则」人工核对为七款。维护清单和成败案例两张多维表格上次同步均无记录。
- **回退**：执行 `/backup/sales-coach-1222-ae8a9b2/rollback.sh` 切回 `c07d6fe` 并重启两个服务。已预演旧版可在升级后的数据库上启动，无需恢复旧库。同目录另有原程序、配置、媒体和停写点四库快照。

### 2026-12-22 17:06 · 提前补齐新版军师所需配置

- **`/etc/dsh-sales/core.json`**：`feishuTargets.knowledge` 新增 `businessRoot`（07 目录）、`pendingRoot`（90 缓冲池）和 `archiveRoot: null`，其余内容未变。`retiredTables` 原有 3 张表保留，不能清空，否则军师不再按该名单排除退役表。
- **Caddy**：`Caddyfile` 和 `hr.Caddyfile` 的 `@compressible` 排除项加上 `/sales/m-api/coach/chat`，校验后平滑重载。线上 `Caddyfile` 比仓库多一行 `import /etc/caddy/hr.Caddyfile`，发布时不能用仓库版本整份覆盖。
- **影响**：当时线上为 `c07d6fe`，不读取新增字段。18:05 部署新版后生效。
- **核对**：新版范围校验通过，3 张退役表均在排除名单内。Core、办公网关和 Caddy 均 active，手机端返回 200。
- **备份**：`/backup/coach-config-20261222/`（`0700`）含修改前的三个文件和 `SHA256SUMS`。

### 2026-12-22 12:36 · 停用 Work Pulse

- 业务确认近期不使用。12:36:44 停止 `dsh-work-pulse-core.service` 并取消开机自启。未改动程序、配置和数据，主工作台、办公网关、独立 M1 和 Caddy 均未重启。
- **停用前状态**：无设备接入，任务和日报均为 0，最近一次登录为 12 月 4 日。244 个夜间日报任务全部失败并持续重试，其中 172 个为 AI 接口报错（具体原因未查明），72 个属于 4 个未登录的占位账号。
- **销售同步 404 的原因**：员工档案只在启动时从 Work Pulse 配置的 `profiles` 导入，12 月 4 日后未更新。一名新销售没有档案，`timeline-tasks.mjs` 的 `sync` 整页回滚，游标自 12 月 16 日 17:49 停在 313。停用前积压 64 条（36 条属于缺档案员工，28 条被连带阻塞），原始记录仍在销售库。另有 2 名在职员工也没有档案。
- **停用影响**：「工作脉搏」页面不可用，销售日报不再附加工作详报。员工离职时，销售和企微处理照常，通知 Work Pulse 撤权会每分钟重试，恢复服务后补上。停用时没有待撤权记录。
- **备份**：`/backup/work-pulse-stop-20261222/`（`0700`）含停用前后两份数据库、配置、服务单元和 `SHA256SUMS`，两份数据库 `integrity_check` 均为 ok。
- **恢复**：先在 `/etc/dsh-work-pulse/core.json` 的 `profiles` 补齐在职员工、清理占位账号，并修好 AI 接口，再执行 `systemctl enable --now dsh-work-pulse-core`，核对游标越过 313 且不再报 404。长期使用前应修改 `sync`，单个员工缺档案时不阻塞整页。

### 2026-12-22 12:10 · V3.1 修复版正式上线

主工作台由 `244452d` 切换至 `c07d6fef36516a4c82678de5d325f6d4cb94b28d`。以下均为北京时间。连续两轮稳态验收完成后，本地和远端 `main` 快进至该程序提交。状态文档另交 `integration/sales-rebuild`，下方保留两次回退的原始记录。

#### 切换与总表验收

- 12:07:10 已确认第 3 条真实录音有转写版本。3 条录音均为 `ready`，转写任务均为 `done`。12:10:22 停服前复核豆包、截图、档案、飞书机器人和发布队列，无在途写入。12:10:22.649 开始停办公网关和 Core，12:10:22.942 确认停写。
- 12:10:24.981 停写点四库快照校验完成。12:10:25.357 平滑重载 Caddy，12:10:25.651 启动新版 Core 与办公网关。12:10:27.193 确认 `127.0.0.1:3093/healthz` 返回 200、飞书 WS 已连接，12:10:33 完成首次公网和数据核验。新版运行 21 项定时任务，已移除旧版疑似成交任务。
- `ai-table-fill/state` v11 上次扫描为 11:56:17.967，回退后磁盘 JSON 最新扫描为 12:08:34.857。启动事务采用更新的 JSON，v12 与停写点 JSON 逐字段一致，`legacy` 从 v1 升至 v2，哈希与原文件 SHA-256 匹配。两侧待核集合均为空，无残留活动占用。原 JSON 的内容及修改时间未变。后续定时任务只更新 SQLite。
- 下表来自生产调度器，未手动触发同步，未写入测试客户。每轮完成后从四库在线副本读取状态，并比较各行的规范指纹。

| 开始时间 | 扫描户数 | written | pending | 跳过 | lastError | 耗时（毫秒） | 状态版本 |
|---|---:|---:|---:|---:|---|---:|---:|
| 12:12:28.538 | 497 | 49 | 0 | 0 | null | 3,259 | v15 |
| 12:14:26.899 | 497 | 0 | 0 | 0 | null | 1,520 | v16 |
| 12:16:26.900 | 497 | 0 | 0 | 0 | null | 1,943 | v17 |

首轮 49 个行指纹更新。后两轮 49 个行指纹与首轮逐一相同，连续两轮零写入、零待写，无同步错误。12:16:40 完成稳态验收。三轮快照所核业务数据摘要均与启动时一致。

#### 四库与业务数据

`workbench.sqlite`、`wecom-notifications.sqlite`、`customer-analysis-calls.sqlite`、`intake-master.sqlite` 均通过 SQLite 备份 API 留存，各阶段 `quick_check` 通过。停写点与启动后的所核业务行摘要一致，18 个截图文件和 3 个录音文件哈希一致。12 月 22 日 11:56:51 新增的录音包含在本次基线内。

| 核对项 | 停写前 12:08:04 | 停写点 12:10:23 | 启动后 12:10:27 |
|---|---:|---:|---:|
| 客户 / 人员 | 497 / 12 | 497 / 12 | 497 / 12 |
| 企微绑定 / 有效 | 10 / 6 | 10 / 6 | 10 / 6 |
| 证据 / 截图确认批次 | 3,902 / 11 | 3,902 / 11 | 3,902 / 11 |
| 录音 / 转写版本 / MD / 说话人核对 | 3 / 3 / 2 / 2 | 3 / 3 / 2 / 2 | 3 / 3 / 2 / 2 |
| 成交 / 画像 | 1 / 232 | 1 / 232 | 1 / 232 |
| 本地档案 / 06 绑定 / 版本 | 7 / 7 / 16 | 7 / 7 / 16 | 7 / 7 / 16 |
| 创建回执 / 纪要回执 | 6 / 43 | 6 / 43 | 6 / 43 |
| M1 接待底账 / 已发回执 / 发布权 | 656 / 740 / 5 | 656 / 740 / 5 | 656 / 740 / 5 |
| Core / M1 水位 | 813 / 813 | 813 / 813 | 813 / 813 |

#### 预检、运行状态和公网

- Linux Node 24.18.0，以 `dsh-sales` 完成三端构建校验与路由导入。指定三文件 47/47 通过，含这三份测试的扩展专项共 287/287 通过。旧复现脚本同一行连续三轮写入 1、0、0 次，模拟评级变化后为 1、0，人工列未进入请求。恢复副本完成换入、回退和再次换入。独立网络命名空间只监听回环 13093、13443，连续启动两次均健康，对账后状态和标记不再升版。非空待核集合合并另有模拟测试。
- Core、办公网关、M1、Work Pulse 和 Caddy 均 active。独立 M1 仍为 `92f417f`，未加载仓库中的新发布器保护。M1、Work Pulse 和 Caddy 的 PID 均未变。M1 `sending=0`，1 条原有行更新仍待回执，操作键及业务字段完整，外部写入尝试 0。此项独立于 Core 总表待写计数。
- 20 份配置均保留原件。除两域 Caddy 规则外，其余 18 份内容、属主和权限未变，包含 `/etc/dsh-sales/` 和 `archive-1221.conf`、`intake-events.conf`、`doubao-asr.conf`。`core.env` 为 `root:root 0600`，`core.json` 为 `root:dsh-sales 0640`。本次更换的文件及移动端产物由 `root:dsh-sales` 持有，服务账号只读且目录可通行。
- 办公网关管理个人 Harness，独立代理未运行。现场上游侧栏 `0.2.1-rc.2` 的 SHA-256 与锚点一致，隔离补丁生成成功，未见侧栏回退日志。未使用真实员工登录会话验收。
- 销售域 `Caddyfile` 和办公域 `hr.Caddyfile` 对 `/sales/m-api/sidebar/coach` 和 `/sales/m-api/coach/general` 排除压缩。候选与落盘配置均经 `caddy validate`，重载后从运行配置逐域核对。两域未登录 GET `/sales/m-api/customers`、`/sales/m-api/boss/board` 和同源 POST `/sales/m-api/coach/general`、`/sales/m-api/boss/radar` 均返回 401，公网 `/healthz` 为 404。办公域静态资源仍受登录保护。销售域经 Linux 和 Windows 外网复核，旧 `app-0aa64e65.js` 为 404，以下资源为 200 且 SHA-256 与发布提交一致。

| 资源 | SHA-256 |
|---|---|
| `workbench.js` | `e70f7bd51f43cc231792b8ccc90863f421eacd00d0c45295b3975160d03bbb15` |
| `app-5b78e610.js` | `5b78e610743d900955bf8cdc3a836e13f73b3b1f616c6a2cb6d782c16f1edd4f` |
| `app-ecb79bbf.css` | `ecb79bbf262f1b7d252253b9f2ff8f7e2a9a415bf1c47394eb5e3b25429b8259` |

**日志核对（12:10:25 至 12:16:40）** 仅将 `DOMException [AbortError]` 且同一堆栈出现 `ServerResponse.<anonymous>` 指向 `sales-team-gateway.mjs:424` 的响应提前关闭单列，本次 0 条。Core 与办公网关其他错误 0 条。切换期间 12:10:26 Caddy 收到一次已退役的 `/sales/team-api/collector-device` 请求，因网关未就绪返回 502。明文 80 端口有两条跳过 HTTP/2、HTTP/3 的提示。Work Pulse 的既有销售同步 404 在切换前后均有出现，验收窗口记录 6 次，仍需独立核对人员映射，未修改该服务。

#### 本次备份和回滚

本次目录 `/backup/sales-v31-1222-c07d6fe-final/` 权限 `0700`，未覆盖前两次备份。`prior.tar.gz`、`program.bundle`、`config/`、`attachments.tar` 保存原程序、发布包、配置与媒体。`before/`、`cutover/`、`after/`、`cycle-*/` 保留四库副本和清单，`release.log`、`cycles.jsonl`、`final-logs.txt`、`last-log-check.json` 保存验收依据。

1. 先确认当前版本、工作树、备份清单和配置未漂移。检查转写、截图、档案、M1、飞书回执及总表待核状态。不能中断真实转写或重放未知回执。
2. 本次回退入口为上述目录的 `rollback-c07d6fe.sh`。确认满足脚本前提后，停办公网关和 Core，另取最新四库快照并核对业务摘要、行索引及回执。若有新业务或不确定写入，先核对最新 SQLite 与旧版 JSON 的兼容性，保留所有增量，不得用旧库覆盖。
3. 核对通过后恢复 `244452d` 和原权限，配套恢复原两域 Caddy 配置，校验重载，启动 Core 和网关。复核健康、WS、进线、总表、两域鉴权和旧版资源。旧程序只读取 JSON，回退后需持续保留新版 SQLite 状态和外部回执。

### 2026-12-22 11:54–11:56 · V3.1 对账修复版切换与回退

**生产恢复 `244452d`，`c07d6fef36516a4c82678de5d325f6d4cb94b28d` 未完成连续两轮稳态验收，未同步 `main`。** 以下为北京时间。

- Linux Node 24.18.0 使用 `dsh-sales` 完成三端构建校验与路由导入，指定 47 项及包含它们的扩展 287 项全部通过。上次保留的 `reproduce.mjs` 在同一行连续三轮写入 1、0、0 次，模拟评级变更后写入 1、0 次，三个人工列未进入请求。独立网络命名空间仅监听回环 13093 和 13443，两次启动均健康，v7 对账到 v8，第二次重启未升版。模拟测试验证两边非空 `pendingWrites` 合并且清理 `activeWrites`。
- 11:54:12.201 停办公网关和 Core，11:54:12.510 确认停写，11:54:14.434 完成四库快照校验。两域军师 SSE 路径排除压缩，11:54:14.811 校验后平滑重载 Caddy。11:54:15.095 启动 `c07d6fe`，11:54:16.673 健康检查 200、飞书 WS 已连接、21 项定时器运行。
- SQLite `ai-table-fill/state` v7 的最近扫描为 11:35:23.994，磁盘 JSON 为 11:52:21.413。启动采用更新的 JSON，v8 与停写点 JSON 逐字段一致，`legacy` v1 哈希匹配原文件，原文件内容和修改时间未变，两侧均无待写和活动占用。11:56:17.967 总表首轮自然扫描 497 户、写入 49 行、待写 0、跳过 0、无同步错误，耗时 3,642 毫秒，SQLite 状态升至 v11。
- 11:55:34.316 Core 记录一次 `DOMException [AbortError]`。堆栈指向 `sales-inbox/sales-team-gateway.mjs` 的 HTTP 响应未完成即关闭处理，无法据此确定具体请求或断开原因。监测脚本扫描从启动起的全部 Core ERROR/WARN，在 11:56:30 首轮检查时触发回退。该异常发生在首轮增量开始前。仅观测到首轮，无法判定连续稳态结果。
- 11:56:31.157 再次停服，保留最新四库和回执，恢复 `244452d` 及原权限。11:56:33.586 校验并重载原 Caddy 配置，11:56:35.159 健康检查 200、WS 已连接、22 项定时器运行，11:56:39 复核五项服务 active。原 20 份配置与备份内容、权限一致，未覆盖数据库或反向改写飞书。旧版继续写 JSON，库内保留 v11 和 `legacy` v1，下次演练须从最新副本核实已有标记下的对账。
- 11:51:20 停写前、11:54:13 停写点、11:54:17 启动后、11:56:31 回退停写及 11:56:35 回退后，四库均通过 `quick_check`。核对业务摘要一致，497 户、12 名人员、10 条企微绑定（有效 6）、3,902 条证据、录音与 MD 各 2 份、1 笔成交、232 份画像、6 份 06 绑定，水位 813/813。M1 保持 `92f417f`、发送中 0，1 条历史待回执的业务字段未变。Work Pulse 保持运行，切换前后的销售同步 404 仍存在。回退后 11:56:51 新增一份业务录音，原有 20 个媒体文件校验一致。11:58:39 快照中录音 3、06 绑定 7，旧版 11:58:36 开始的一轮扫描写入 1 行、待写 0、无错误。使用最新副本在隔离环境单独验证对账模块，已有 v11 与哈希标记时，更新的 JSON 可迁入 v12、标记升至 v2，第二次打开版本不变。未再次切换生产。
- 候选期间两域未登录 GET 客户及老板看板、同源 POST 通用军师与老板雷达均为 401，公网 `/healthz` 为 404。销售域三份资源的 SHA-256 与下方 11:31 发布记录完全相同，旧 JS 为 404。办公域静态资源仍需登录。Harness 侧栏上游 `0.2.1-rc.2` 锚点匹配，隔离补丁生成通过，未见侧栏回退日志。两次停服窗口共记录 3 次 502，包括两次已退役采集接口和一次办公域 GET。回退后从外网确认原版电脑、手机 JS 和 CSS 恢复，候选移动资源为 404。
- 新目录 `/backup/sales-v31-1222-c07d6fe/`（`0700`）保留 `prior.tar.gz`、`program.bundle`、`config/`、`attachments.tar`、`before/`、`cutover/`、`after/`、`cycle-1/`、`recover-20261222-115630/` 和带 `-back` 后缀的回退后快照。回退记录见 `release.log`、`cycles.jsonl` 及 `rollback-c07d6fe.sh`。另行切换必须重新核对在途转写、截图和发布回执，停写前后备份最新状态，保留增量，禁止重跑历史脚本。

### 2026-12-22 11:31–11:36 · V3.1 合并版上线后回退

**当前主程序为 `244452d`。** `d51b0202d1e13fd933acee9d6161d73fbb8653c4` 在总表增量同步中重复更新未变化的行，未通过生产验收，未同步 `main`。所有时间均为北京时间。

- 11:31:19 平滑重载 Caddy，11:31:20.241 开始停办公网关和 Core，11:31:20.380 确认停写。11:31:22.260 完成停写点四库快照校验，11:31:22.560 切至 `d51b020` 并启动两项服务，11:31:24.466 确认 Core 返回 200、飞书 WS 已连接、21 项调度器运行。11:31:30 首轮公网和数据核验完成。Core、办公网关与 M1 从启动到回退未发现新 ERROR 或异常告警。Caddy 仅提示明文 80 端口跳过需 TLS 的 HTTP/2 和 HTTP/3。
- 11:33:25、11:35:23 两次生产定时增量各扫描 497 户、更新 49 行、待写 0。总表行索引共 49 行，未新增行。两轮均收到完整回执，未主动触发同步、重放任务或写入测试客户。`ai-table-fill/state` 由首次迁入的版本 1 升至版本 7，原 JSON 未双写。未逐格回读飞书远端内容。
- `sales-inbox/ai-table-fill.mjs` 增量比较使用包含客户称呼等字段的指纹，实际写入先过滤已有人工值，回执保存的是过滤后的指纹。相同输入因此持续被判定为变化。隔离模拟保留已有人工称呼、档案链接及计划，同一行连续三轮在 `244452d` 写入 1、0、0 次，在 `d51b020` 写入 1、1、1 次，三次请求内容相同。此用例保留在备份目录的 `reproduce.mjs` 和 `regression.log`。下次发布前需统一比较与保存指纹的字段范围，复测不变行、人工列保护和真实变更。
- 11:35:50 另取最新四库副本，确认无在途写入、无未确认的总表请求、无新建行，业务摘要与停写点一致。11:36:17.876 再停网关和 Core，11:36:18 取得回退停写点快照，11:36:19.842 开始恢复程序与原权限，11:36:20.057 启动 `244452dc06281314ad55e80ec73c4bc71c497773`，11:36:20.468 已校验并平滑重载原 Caddy 配置。11:36:21.645 健康检查 200、飞书 WS 已连接、22 项定时器运行，11:36:25 确认五项服务 active 和原公网资源恢复。回退窗口 11:36:20 有一次已退役的 `/sales/team-api/collector-device` 请求返回 502，未恢复采集功能。
- 旧程序继续读取原 JSON。最新 SQLite、总表回执、业务数据、原件及媒体均保留，未反向改写飞书。11:38:23 旧版首轮定时扫描 497 户，写入 0、待写 0、无错误。 **下次切换时须先对账**，库内的版本 7 已存在，启动不会再自动导入回退后更新的 JSON。禁止直接重跑本次发布或回滚脚本。

#### 备份与数据核对

`/backup/sales-v31-1222-d51b020/` 权限为 `0700`。`prior.tar.gz` 为原程序，`program.bundle` 为候选包，`config/` 含销售配置、单元、drop-ins 和两域 Caddy 原件，`attachments.tar` 为媒体备份。`before/`、`cutover/`、`after/`、`pre-recovery/`、`recovery-stop/`、`recovered/` 均含四库在线副本、原 JSON 和校验清单。回退使用 `recovery-reviewed.sh`，保留 `release.log`、`recovery.log` 和各阶段摘要。再次回退前须重新确认版本、停写、另取最新四库快照并核对外部回执和新增数据，按对应版本恢复程序及配置权限，验证 Caddy 后重载，再核对服务、进线与总表状态。不得以旧库覆盖增量。

| 快照（12 月 22 日） | 客户 / 人员 / 企微绑定 | 证据 / 录音 / MD | 成交 / 画像 | 06 绑定 | Core / M1 | SQLite 总表状态 |
|---|---|---|---|---:|---|---|
| 11:21:24 停写前 | 497 / 12 / 10 | 3,902 / 2 / 2 | 1 / 232 | 6 | 813 / 813 | 无 |
| 11:31:21 停写点 | 497 / 12 / 10 | 3,902 / 2 / 2 | 1 / 232 | 6 | 813 / 813 | 无 |
| 11:31:25 启动后 | 497 / 12 / 10 | 3,902 / 2 / 2 | 1 / 232 | 6 | 813 / 813 | v1，与停写点原 JSON 相等 |
| 11:36:18 回退停写点 | 497 / 12 / 10 | 3,902 / 2 / 2 | 1 / 232 | 6 | 813 / 813 | v7，无在途或待确认写入 |
| 11:36:22 回退后 | 497 / 12 / 10 | 3,902 / 2 / 2 | 1 / 232 | 6 | 813 / 813 | v7 保留 |

- 各阶段四库 `quick_check` 通过，所核业务行摘要一致，20 个媒体文件校验一致。有效企微绑定 6、截图确认批次 11、转写版本 2、说话人核对 2、本地档案 6、档案版本 14、创建回执 5、纪要回执 43。06 绑定数按现场快照核算，较 12 月 21 日多 1 份。
- 独立 M1 保持 `92f417f`，未重启，未加载候选版本的建行与建字段保护。接待底账 656、已发回执 740、发布权 5，`sending=0`。1 条既有 `bitable_update` 仍等待目标行回执，操作键、内容和状态保留，外部写入尝试 0，仅租约和调度时间正常更新。未干预或重发。
- Work Pulse 未重启。切换前后每分钟均有销售同步 404，设备状态仍更新。只读副本显示其销售游标自 12 月 16 日停在 313，后续 63 条中 35 条无法匹配员工档案及部门，首条 314 对应的 Work Pulse 档案缺失。新旧程序隔离读取销售变更接口首条均为 200。此项需独立核对人员映射，未修改人员或推进游标。

#### Linux 预检与公网核验

- 首次隔离预检因漏传模型变量停止，补齐离线占位值后以 `dsh-sales` 在独立网络命名空间重演，仅监听临时回环端口 13093 和 13443。连续两次启动健康，10 个顶层字段及所有嵌套值一致，SQLite 文档保持 v1，原文件内容和修改时间不变，M1 待回执记录逐字段一致。Linux Node 24.18.0 三端构建、路由导入和 285 项专项通过，隔离换入、回退、再换入通过。
- 现场由办公网关管理 Harness，独立代理未启用。上游侧栏 `0.2.1-rc.2` 的 SHA-256 与锚点匹配，隔离补丁生成成功，运行窗口未见侧栏回退日志。未用真实员工会话验收。`/etc/dsh-sales/` 与三个 Core drop-in 均未改动，`core.env` 为 `root:root 0600`、`core.json` 为 `root:dsh-sales 0640`。回退后 20 份配置文件内容与权限全部与备份一致。
- 候选版本在销售域 `Caddyfile`、办公域 `hr.Caddyfile` 将两条军师 SSE 路径排除压缩。应用与恢复均经 `caddy validate`、平滑 reload 和运行配置比对。候选版本下，两域匿名 GET 客户、老板看板和同源 POST 通用军师、老板雷达均返回 401，公网 `/healthz` 为 404。办公域静态资源保持登录前 401。销售域旧 JS 在候选运行期间为 404，回退后恢复 200，候选 JS、CSS 均变为 404。

| 销售域资源 | 候选运行期间 SHA-256 |
|---|---|
| `workbench.js` | `e70f7bd51f43cc231792b8ccc90863f421eacd00d0c45295b3975160d03bbb15` |
| `app-5b78e610.js` | `5b78e610743d900955bf8cdc3a836e13f73b3b1f616c6a2cb6d782c16f1edd4f` |
| `app-ecb79bbf.css` | `ecb79bbf262f1b7d252253b9f2ff8f7e2a9a415bf1c47394eb5e3b25429b8259` |

回退后从外网复核 `workbench.js`、`app-0aa64e65.js`、`app-5fa78bae.css` 均与 `244452d` 一致，匿名客户接口 401，公网健康检查 404。

### 2026-12-21 15:29 · 现行 06 独立建档，停用历史池依赖

- 12:58 飞书删除提醒后，当前应用读取 99、旧 06 和原销售目录均返回 131005。此前 88 个历史节点中，已迁回 06 的 1 个可读，其余 87 个已不可读。旧程序的未绑定查重会被旧根阻断。业务确认有意清理，不恢复 99、不再为新提交迁入旧池内容。已绑定档案仍按原编号续写。现行判重读取 06 下所有销售目录，原件位置异常、证据不全、创建回执不明时禁止重建。
- 15:29:02 发起停写备份，15:29:10 Core 已运行 `244452dc06281314ad55e80ec73c4bc71c497773`。仅切换 Core，办公网关、M1、Work Pulse 和 Caddy 保持运行。Core 单元覆盖配置 `archive-1221.conf` 用 `DSH_SALES_ARCHIVE_ACTIVE_SCOPE` 明确租户、空间、06 根及北京时间 12 月 18 日零点提交起点，不再加载历史索引。现有 5 份绑定、链接、任务版本、人工区及授权记录保留。旧池恢复流程仅供历史追溯。
- 线上实际 06 目录查重不再访问旧目录。5 份原件和 39 行总表中的 5 份链接均匹配。切换前后 487 户、3,853 条证据、5 份本地档案、5 条绑定、4 条创建回执、37 条纪要回执及已查业务数据摘要一致。2 份飞书修订号在本次部署前已高于原同步回执；5 份原件的自动摘要校验值、分区和纪要锚点均匹配，未覆盖现场修改。真实目录加模拟任务演练到创建边界，未写测试客户。首页删去 99 链接，06、07 更新说明。三个页面均已逐段回读。
- Linux 服务账号构建与路由检查及 129 项专项通过。Windows 全量 1,759 项，1,744 通过、13 项与 36e6323 基线逐项同名失败、2 项跳过。发布包从本地已核验提交生成，未推送、合并。
- 备份 `/backup/sales-active06-1221-244452d/` 含 `prior.tar.gz`、`prior.conf`、核心配置、发布包和四库停写点副本。回退前先备份最新状态，停 Core 后将程序及单元配置配套恢复并核对读取权限，重载 systemd 后复核服务。旧程序依赖已删除的历史目录，不能直接恢复其自动创建；必要时暂停外发，保留最新业务库、原件及回执，禁止重放建档或覆盖生产增量。

### 2026-12-21 11:20 · 跨负责人旧档续办与进度反馈

- 11:17:45–11:17:48 切换至 `d4078b0`，已审核的单户授权可由后台按版本续办，管理页显示审批状态、具体原因和刷新进度。第一轮因人员目录将待登录行投影成占位状态，身份判断仍未通过，未发生移动或创建。11:20:39–11:20:40 Core 切至 `36e6323102b460cdcd6cea380e097e6d7999f7b1`，改为在同一快照核实原始登录状态与三类身份映射，保留真实人员权限核验。
- 自动模式复用已登录管理员对当前原件、客户、交接、接手人及目录的有效授权，后台重查授权人的现行资格。仅本次一份原件依审批保留双方所在部门已有的编辑范围，未赋予部门新权限。记录保存在受保护的 `DSH_SALES_ARCHIVE_EXCEPTION_FILE` 和权限审计中，不能将其解释成已回收旧人编辑权，禁止套用于其他原件。原件默认仍需逐户授权。
- 11:23 回查，历史原件从 99 迁至 06，文档与节点编号、五个分区原锚点均未改变。原件版本 26 → 47，8/8 沟通单元完成。新旧目录中本批 5 户各有唯一原件，4 份新建、1 份复用，5 份最新同步回执全部有效。11:22:42 总表新增写入 1 行，39 行编号不变，5 份链接全部匹配，既有非空单元格未改写。首页、06、07、99 说明已按确认内容更新并回读。Linux 终版 78 项通过，Windows 1,752 项、1,737 通过、13 项与基线同名失败、2 项跳过。
- 备份在 `/backup/sales-archive-1221-0e4dd81/kb-1221/`。含飞书修订号和段落校验值、审批前后数据库副本、两次停写点四库快照及 `release/`、`roster/` 的程序配置备份。回退至简化前先核对在途操作并另存最新快照，停止办公网关与 Core，切回 `b67b9c7`，按 `release/prior.conf` 恢复原 Core 单元覆盖配置，重载并验证服务。保留历史索引、最新业务增量、原件、审批和外部写入回执，不重建或反向搬移原件。

### 2026-12-21 10:56 · 07 客户总表映射与档案链接核验

- 10:56:05 停 Core，完成新一轮四库备份与在途发布检查。10:56:07 启动 `b67b9c7f1f04ed50d32dd3634406a54f62dab5e7`，保留办公网关和独立进线运行。当前生产使用本地增量包部署，远端分支未推送或合并。Windows 全量 1,747 项，1,732 通过、13 项与 6435338 基线逐项同名失败、2 跳过。Linux 47 项专项通过。
- 已核对当年总表真实字段，清除 `feishuTargets.aiTable.fieldMap` 中不存在的旧列映射，使用默认「客户」「跟进档案」等实际列。原一户一档独立表回写开关保持关闭，由总表增量任务维护链接。只接受当前负责人且最新版本已同步的链接，保护已有称呼、链接与销售计划，保留原有 M1 身份字段保护。未恢复首响考核。
- 10:58:14 增量扫描 487 户，39 行写入，待写 0、无报错。与修复前副本逐字段比对，39 个客户编号及其行号未变化，已填单元格改写 0。仅补空白跟进状态 39 格、AI 建议 5 格、客户称呼 4 格及已核验的原件链接 4 格。复扫新旧目录，5 户各 1 份原件，4 户新档已完成，1 户跨负责人原件待管理员逐户审批及权限核验，未另建，未把历史链接当作最新链接。
- 同一备份目录下的 `table-before.json` 为总表只读备份，`table/` 保留新程序包、修复前后配置和修复前增量状态，`before-table-fix/` 保留四库副本。仅回退此补丁时，先停 Core 并备份最新数据，切回 `0e4dd81`，按原权限原子恢复 `table/core.before.json`，保留防重索引、最新状态和业务增量，重启核对。不得重放历史建行、删除外部原件或整表覆盖。

### 2026-12-21 10:45–10:48 · 提交即建档与历史原件查重

- 10:45:04 停办公网关及 Core，停写点四库快照完成。切换到 `0e4dd81edfaf797b6e1456890f201d040b25140d` 时，受维护进程私有 umask 影响服务账号无法读新增文件，跨盘移动临时配置也未成功。已校正本次受版本控制的程序文件权限，10:45:16 两服务恢复。M1、Work Pulse 和 Caddy 未停。公网电脑和移动端 `app-0aa64e65.js` 校验一致，旧移动资源 404，未登录客户接口 401。Linux 服务账号构建及路由导入、86 项隔离测试通过。
- 后台自动准备个人目录与销售自选目录分开，销售自选保持关闭。Core 通过 `/etc/systemd/system/dsh-sales-core.service.d/archive-1221.conf` 加载受保护的历史索引 `/etc/dsh-sales/archive-history-1221.json`，按 12 月 18 日零点北京时间起的平台提交时间扫描。10:45 只放行两户，待二者最新版本均收到成功回执，10:48:52 移除首批名单并重启 Core，10:48:54 已恢复。索引继续生效，不得移除或清空。无有效目录、归属存疑、跨目标原件待核和结果未知时不盲建。
- 10:51 核对 5 户正式提交，5 份工作台档案，4 份新飞书原件及 1 份跨负责人历史原件，4 份最新回执同步通过，1 份待逐户迁档审批。88 份历史绑定原件位置和标识在切换前比对一致。当前知识库的 07 说明与总表真实字段名不同，另行校正映射。
- 备份 `/backup/sales-archive-1221-0e4dd81/`，含 `prior.tar.gz`、`config.tar.gz`、`attachments.tar.gz`、`before/` 和 `cutover/` 四库快照及首批确认副本。备份已隔离解压，程序、媒体和库完整性通过。程序回退须先确认在途任务和外部回执，停网关和 Core 并另做快照，撤下本次 drop-in，在同一文件系统改名后重载 systemd，切回 `6108bd3` 和配套配置，确认权限并重启检查。保留增量数据、原件、回执和绑定，不得用旧库覆盖。回退旧程序会重新遇到空映射阻断。

### 2026-12-18 15:33 · 飞书新纪元干净启账切换与军师核价日报修复

- 北京时间 15:31:12 停止办公网关、Core 和 M1（确认在途发布回执 `sending=0`），15:32 完成全量快照校验、代码切换至 `6108bd349bcfa7e7f2c4a4da1031db57b5a28927`、`cutover-clean-epoch.mjs --apply`（切点 `2026-12-18T07:32:20.000Z`）及 `/etc/dsh-sales/core.json` 原子更新，15:33:41 五项服务（Core、办公网关、独立 M1、Work Pulse、Caddy）恢复 active 且健康检查全部通过，远端 `main` 已同步至 `6108bd3`。
- 飞书三套活数据容器正式切换至 `销售中心知识库`（`7714254110987406625`）新纪元容器：一户一档根目录切至 `EgOMwkMfPilOSqkkszDcCjA3nGd`（清空旧个人目录映射并开启 `autoPrepareFolders`、`allowSalesCreateFolder`、`allowMove`），客户总表切至 `XTgub7EhgaV1UNsmOxbcC4qlnFe` / `tblZCYUw01caeJ7P`（Core 与 M1 同步切换并迁移显式表级 `publisher_authority`），人员日报切至 `IBq2b6uQqaa3sas72IPcz1W7n1e` / `tbl94AP4VoNqimVY`；旧客户总表与旧人员日报已登记入 `retiredTables` 禁止回写并移入 `99_历史归档与旧语料仓` 冷封存。
- 前后只读快照核对：452 户客户（其中 6 户满 30 天无互动历史僵尸客转休眠、180 天后唤醒）、12 名人员、10 条企微绑定、3,747 条证据、1 条录音、1 份 MD 材料、1 条发言人核对、1 笔成交、227 份画像及 M1 `intake_ledger` 611 条接待基线完整保留；Core 与 M1 进线水位保持 `767/767`（`pendingPublishes=0`）；历史一户一档 8 个脏命名空间共 62,963 条阻塞记录与旧日报窗口缓存已清零，`ai-table-fill.json` 归档为 `ai-table-fill.pre-cutover-2026-12-18T07-32-20-000Z.json`。
- Windows 合并版专项 173 项全部通过、全量 1,722 项除既有基线失败外 0 回归；Linux 服务账号预检构建路由与 71 项切换及核价测试全部通过。公网电脑脚本 `workbench.js` 与手机脚本 `app-34c973df.js` 哈希一致，旧 `app-4d3c7a2f.js` 返回 404，两域未登录客户接口返回 401，公网 `/healthz` 返回 404，切换后日志无告警或报错。另已完成服务器 `/etc/dsh-sales` 与 `/var/lib/dsh-sales` 历史 `.bak*`/调试散落文件归档及权限收口（`core.env`、`intake.env` 均 `0600`）。
- 备份与回滚目录在 `/backup/sales-kb-epoch-1218-6108bd3/`（`0700`），含 `prior-075fe21.tar.gz`、`etc-before/`、`before-data/`、`before-intake-master.sqlite`、`before-ai-table-fill.json`、`cutover-dry-run.json`、`cutover-apply.json`、`core.json.after` 及 `after/` 双库快照。回滚须先停办公网关、Core 与 M1 并评估切点后的新进线、新档案和日报增量，严禁用切换前快照直接覆盖切换后产生的新业务数据。

### 2026-12-17 20:08 · 核对发言人弹窗发言人卡片与存疑提醒

- 北京时间 20:08:25 至 20:08:33，主工作台从 `49b2529` 切换到 `075fe21b3cf3222fdcc33bd214a6d2562539581e`，远端 main 已同步。只替换电脑端脚本、手机端产物和弹窗源码，未停写。Core 和办公网关各重启一次以载入手机端产物，M1、Work Pulse、Caddy 进程未重启。接口、权限、数据结构和业务口径不变。
- 发言人卡片改为等宽换行，全部展示（电脑每行 3 个、窄屏 2 个），去掉「发言人」标题。「归属存疑」「客户沟通无客户发言」提醒移到沟通时间同一行右侧，窄屏放不下时换到下一行靠右。
- 前后只读副本核对 442 户客户、3,747 条证据、1 条录音、1 份 MD 材料和 1 条核对记录，转写任务已全部结束，进线进度 757/757，均无变化。
- Windows 全量 1,708 项，1,694 通过、12 项与基线同名失败、2 跳过。Linux 恢复副本上演练换入和换回，构建检查和 72 项相关测试全部通过。公网电脑脚本和手机脚本 `app-4d3c7a2f.js` 与发布包一致，旧脚本 `app-7df4ecf7.js` 返回 404。办公域、销售域未登录访问客户接口均返回 401。真实员工会话和真机未复测。
- 备份在 `/backup/sales-speaker-chips-1217-075fe21/`，含 `prior.tar.gz`、发布包、`before/` 四库快照与配置、`after/` 主库快照。仅回退本次程序时先确认仍为该版本且工作树干净，执行 `release.sh rollback`，它会把这 6 个文件按原权限换回 `49b2529` 并重启 Core，保留最新业务数据。

### 2026-12-17 18:40 · 三端核对发言人弹窗改版

- 北京时间 18:40:40 至 18:40:48，主工作台从 `4edd3ee` 切换到 `49b252948a968bc33453414ead40d5da50812948`，远端 main 已同步。只替换电脑端脚本、手机端产物和弹窗源码，未停写。Core 和办公网关各重启一次以载入手机端产物，M1、Work Pulse、Caddy 进程未重启。接口、权限、数据结构和业务口径不变。
- 弹窗改为截图核对同款对话气泡：客户在左、我方在右，待确认发言居中，可一键归属。去掉场景分段条，场景切换处显示分隔条。顶部只保留文档名、沟通时间和两个警告按钮。修改面板固定在底部，翻页、多选和跳转时保留输入。关闭、Esc 和提交冲突时不丢修改，保存受阻时说明原因。
- 前后只读副本核对 441 户客户、3,747 条证据、1 条录音、0 份 MD 材料和 0 条核对记录，转写任务已全部结束，进线进度 756/756，均无变化。
- Windows 全量 1,708 项，1,694 通过、12 项与基线同名失败、2 跳过。Linux 恢复副本上演练换入和换回，构建检查和 72 项相关测试全部通过。公网电脑脚本和手机脚本 `app-7df4ecf7.js` 与发布包一致，旧脚本 `app-6d7d3799.js` 返回 404。办公域、销售域未登录访问客户、日报和看板均返回 401。真实员工会话和真机未复测。
- 备份在 `/backup/sales-speaker-ui-1217-49b2529/`，含 `prior.tar.gz`、发布包、`before/` 四库快照与配置、`after/` 主库快照。仅回退本次程序时先确认仍为该版本且工作树干净，执行 `release.sh rollback`，它会把这 7 个文件按原权限换回 `4edd3ee` 并重启 Core，保留最新业务数据。

### 2026-12-17 17:31 · 电脑销售端独立成交管理

- 北京时间 17:30:56 至 17:30:57，主工作台从 `fd80757` 切换到 `4edd3ee49c436e34826e5f6ae38b0c6b35907380`，远端 main 已同步。运行时仅替换电脑端脚本，未停写，Core、办公网关、M1、Work Pulse、Caddy 进程均未重启。销售旧日报链接进入成交管理，管理员保留团队日报、补传和看板下钻。总表从客户工作台「更多工具」进入。原接口、权限和统计保持不变。
- 四库在线快照及恢复演练通过。前后只读副本核对 441 户客户、3,747 条证据、5 批截图、1 条录音与转写、1 条成交记录、227 份画像、92 份跟进档案、936 个版本、88 份绑定、9 条日报运行记录及 142 条人员日报同步记录，核查项无差异。10 个截图文件、1 个录音文件及配置摘要一致。M1 进度 756/756，628 份回执及 4 条发布权限不变。
- Windows 全量 1,697 项，1,682 通过、13 项与基线同名失败、2 跳过。Linux 隔离专项 129 项全部通过，三端构建和路由导入通过。公网电脑脚本与发布包一致，手机核心脚本未变。办公域、销售域未登录访问成交、日报、看板和客户均返回 401。使用公网脚本在隔离 Edge 用模拟会话和内存数据复测确认、驳回、撤销、旧链接、总表、管理端日报与回执。未用真实员工会话写入业务数据。
- 飞书机器人已连接，日报定时器运行，切换前后均为北京时间 22:00 切日、自动上传开启、暂停关闭。未触发真实飞书外发，当晚定时结果待核对。
- 备份在 `/backup/sales-deals-1217-4edd3ee/`，含 `prior.tar.gz`、发布包、`before/` 和 `after/` 四库快照、配置、附件及摘要。已在恢复副本演练前端切换和回退。仅回退本次程序时先确认仍为该版本且工作树干净，按 `switch.sh` 中的文件清单和原权限原子切回 `fd80757`，保留最新业务数据，核对脚本、服务和进线。不要直接重跑发布命令。

### 2026-12-17 16:21 · MD 与录音多人核对

- 主工作台从 `81ab886` 切至 `fd80757d8781270a5bdb37814b4a856d8815ff3b`，代码树 `0976336d90383b8b95238d5150ae335620283f16`。16:21:39 开始停服，16:21:44 停写，16:21:50 第二份备份校验完成，16:21:52 Core 和办公网关健康。独立 M1、Work Pulse 和 Caddy 进程未重启。飞书机器人已连接，三路转写、M1 消费和原配置保持不变。
- [多人转写契约](sales-v2-mobile-api.md#多人转写与发言人核对)及[军师边界](sales-v2-sidebar-coach.md#多人转写)。新增 transcript_materials 和 speaker_reviews 表。核对后按场景、姓名和所属方读取，复盘和无关内容不进入客户分析。MD 单独入档不增加通话或有效沟通。历史录音未重新转写。
- 切换前后只读副本逐行比对，441 户客户、3,743 条证据、226 份画像、92 份跟进档案、936 个版本、88 份绑定、9 份日报、人员与权限、录音、转写及任务无缺失或修改。9 个截图文件及 1 个录音文件哈希一致。进线进度 756/756，628 份回执和 4 条发布权限不变。新增两表核查时均为零行，验收未向线上写客户数据。
- Windows 全量 1,693 项，1,677 通过、13 项基线失败、3 跳过。Linux 专项 435 项，434 通过，1 项 PNG 降级断言在原版同环境复现。公网电脑脚本、转码组件、H5 和侧栏资源逐字节一致，手机核心脚本为 `app-6d7d3799.js`，两域未登录核对接口均返回 401。
- 三端浏览器在隔离客户库完成 241 段 MD 导入、核对、分页、多人录音修正与原录音操作复测。独立使用虚构对话调用真实 DeepSeek，军师生成回复，档案保存 1 个版本。6 段中只传递 5 段正式沟通给军师和档案，人工修改后旧档案输入版本失效。真实员工真机、真实多人录音云端分离和飞书外部发布未验证。
- 备份与回滚目录为 `/backup/sales-multispeaker-1217-b4ed2e1/`。两次快照均含原配置、附件及四库，旧程序另存 `prior.tar.gz`。已在 initial 的恢复副本演练新增表和历史读取，停写点在 final。回滚前核对在途任务，停办公网关和 Core，程序切回 `81ab886` 并恢复服务账号读取权限，保留最新数据库、媒体和新增表，重新启动并验证进线及调度。旧程序无法读取 MD、身份修订和复盘分界，存在新核对数据时先评估兼容性，禁止用旧库覆盖增量。

### 2026-12-17 16:03 · 电脑客户列表添加时间和排序

- 主工作台由 `172726b` 切换到 `81ab886caec8463701e6e865838fb7e1ba5f7de6`。16:03:41 停写，16:03:47 停写备份通过校验，16:03:49 Core 与办公网关健康。独立 M1、Work Pulse 和 Caddy 进程未重启。配置、进线和转写开关未变。
- 电脑列表显示原始入池时间（北京时间），默认最新未联系优先，其他客户沿用计划顺序。可切换到添加时间升序、降序或跟进计划顺序。未接通不算首联。排序在筛选后、分页前执行，详见[客户列表契约](sales-v2-mobile-api.md)。
- Windows 与 Linux 隔离专项各 183 项通过，三端构建与路由检查通过。Edge 使用模拟客户核验两档栏宽和四种排序。公网电脑脚本摘要与提交一致，办公域和销售域未登录查询均返回 401。未使用真实员工登录会话验收。
- 切换前后只读快照核对，441 户客户、3,743 条证据、4 批截图、1 条录音及转写、756 条进线消费记录均保留。9 个截图文件和 1 个录音文件内容一致。441 户的添加时间均可解析，进线进度 756/756。
- 回退目录 `/backup/sales-customer-sort-1217-81ab886/` 保留原程序、发布包、配置、附件、四库快照及校验清单。停写备份见 `final/`。回退时停办公网关和 Core，将程序切回 `172726b` 并恢复服务组读取权限，保留最新数据，启动后复核健康、进线、转写与电脑脚本。

### 2026-12-17 15:00 · 三端通话补录、军师和一户一档

- 主工作台从 `92f417f` 切换到 `172726be30403e365a30dd6a90a5bfcfd5d0f999`。15:00:26 停写，15:00:32 完成第二次备份校验，15:00:34 Core 和办公网关健康。独立 M1、Work Pulse 和 Caddy 未重启。原配置、M1 事件消费、三路转写、日报和权限口径不变。
- 截图通话可稍后补录，手机电话可插入两条消息之间。手动关联及修正由现负责人操作。军师按位置读取转写，内容缺失时提示。一户一档继续遵循原有整理、复核和发布规则。见[通话接口](sales-v2-mobile-api.md#通话补录与对话位置)及[军师契约](sales-v2-sidebar-coach.md)。
- 前后只读快照逐行核对，441 户客户、3,743 条证据、4 批已确认截图、1 条录音及转写、226 份画像、88 份档案绑定、9 份日报、756 笔进线事件与 628 份发布回执均保留。9 个截图文件和 1 个录音文件的内容一致。进线消费进度 756/756。历史通话识别触发 1 份跟进纪要更新，原 935 个档案版本和人工修正均保留。新旧纪要均因当前负责人未配置飞书跟进目录而待复核，未完成该份飞书回写。
- Windows 合并版全量 1,686 项，1,670 通过、13 项与基线同名失败、3 跳过。Linux 隔离专项 382 项通过。公网电脑脚本、H5 和侧栏资源核验一致，未登录的补录入口拒绝访问。浏览器三端使用隔离库、模拟身份、企微 SDK 和模型验证了截图核对、录音关联、原位转写、军师上下文及旧草稿失效。真实员工真机、真实截图与新录音的外部模型全流程仍待验证。
- 恢复目录 `/backup/sales-call-timeline-1217-1a3be66/` 含原程序、配置、附件、四库快照和校验清单。初始备份已恢复演练，停写备份见 `final/`。回滚先核对在途任务，停办公网关和 Core，程序切回 `92f417f`，按原权限恢复可读性后启动并核验进线与转写。保留最新业务库、媒体和新增关联表，旧程序不能显示补录位置，禁止用旧库覆盖增量。

### 2026-12-17 13:27 · 第三阶段第二步，工作台正式读取 M1 事件

- 两项程序均保持 `92f417f2e755f9d17310269d6acf493a4409cfa2`。13:27:45 停写，13:27:52 备份恢复验证完成，13:27:55 工作台健康。仅在原只读接待核验配置上增加 `intakeMaster.eventsUrl`，使用 `http://127.0.0.1:8091/internal/intake/events`。独立 M1 每 60 秒轮询，Core 的 `intake-consumer` 每 30 秒读取。工作台的 `wecom-api-sync` 和旧同步子进程均未运行。两端未启用企微客户联系回调，保留离职转发、原飞书建行和新客通知分工。
- 内部事件凭据由 `/etc/systemd/system/dsh-sales-core.service.d/intake-events.conf` 引用 `/etc/dsh-sales/intake-event.env`（root 0600），与 M1 内部认证匹配，未写入 JSON 或办公网关。无凭据的回环事件请求 403，公网 404。保留 `DSH_SALES_TABLE_ROWS_BY_INTAKE=1` 和三路录音转写。
- Linux 初次专项中合成数据测试缺少可写临时目录，补齐隔离目录后重跑 147 项全部通过。上线前从真实事件接口向临时副本读取，连续读取、冻结、恢复均停在 753，业务数据无变化，无外发。13:28:27 生产首次读取至 753，逐条核对实例、序号、事件键、摘要、企业、客户和回执。全部 753 条旧事件进入历史核对表，新增正式事实为 0。622 份发布回执与 4 条发布权限不变，无积压。438 户客户卡、工作号、岗位、88 份档案绑定、9 份日报记录、截图、转写和原通知均保留。本轮没有执行客户认领、改派、迁档或历史日报重算。13:30:19 再次核查，进度仍为 753/753，无积压，未观察到切换后的首笔真实新增。
- 恢复目录 `/backup/sales-events-92f417f-1217/` 含两套程序共用归档、原配置、附件、四份数据库快照和兼容包。无新版增量时，停写后核对最新双库和回执，撤下事件地址与本次专用环境文件及 drop-in，重载 systemd 后恢复原只读核验配置。保留最新数据和已读进度。已有新版事实时按[冻结与兼容回退](sales-v4-intake.md#已消费新版事件时的离线回退)执行，禁止直接接入原始旧版或用旧库覆盖增量。兼容包需使用内含的 `start-compat.sh` 预加载校验模块，已在隔离副本验证冻结保护。

### 2026-12-17 13:17 · 第三阶段第一步，接待关系只读核验和存量认领

- 13:10:56 一位在职员工通过真实企微扫码完成绑定，身份、企业、本人操作回执及核验状态相符。13:11:20 该员工主动解绑测试副号，已确认保留原主号。两次解绑涉及不同副号，均无本人负责的客户。与扫码前对比，客户主责和档案绑定不变。现有 6 个有效绑定、4 位使用人，无重复绑定或主号冲突。此前两个异常主号仍待核实。
- 13:17:00 开始停写，13:17:06 备份恢复验证通过，13:17:07 启动新版独立 M1，13:17:10 工作台恢复健康。M1 从 `d7e3427` 升至 `92f417f2e755f9d17310269d6acf493a4409cfa2`，与主工作台同版。Core 仅新增 `intakeMaster.claimDbFile` 指向 `/var/lib/dsh-sales/intake/intake-master.sqlite`，已检查服务账号对该库及 WAL、SHM 的读取权限。未配置事件地址，`wecom-api-sync` 正常、`intake-consumer` 未启动，发布分工及回调不变。没有自动认领、迁档或重算。
- Linux 隔离专项 119 项通过。切换前后逐条核对 753 笔事件、622 份发布回执、4 条发布权及企业配置，未丢失或修改，发布和目录转发均无积压。438 户客户主责、88 份档案绑定、9 份日报、工作号、录音和截图均保留。连续两次有效轮询间隔约 60 秒。公网认领列表、预览、提交未登录均返回 401，内部事件未带凭据 403，公网 404。
- 13:18 核对，425 条活动接待关系，15 名成员列表返回 84061，按部分轮询处理。管理页 23 个未认领工作号，4 个有存量，分别为 85、21、4、1 户。对 98 条候选关系完成真实企微详情补查，111 户中有 96 户匹配唯一接待依据。此数仅作核对，须由本人扫码、管理页预览及提交时复核。尚无待认领号完成有效绑定，未代用户确认指派。
- 恢复点在 `/backup/sales-claim-92f417f-1217/`，包含停写期间四份 SQLite 快照、原程序、配置和附件，两份主库恢复验证通过。故障时优先撤下本次只读路径并重启 Core 与办公网关，保留升级后的 M1 及最新业务数据。若需回退 M1，先停止发布与写入，在副本核实新事件版本、接待台账、待发队列及回执的兼容性。不得覆盖上线后增量，不得将正式消费切换和只读核验回退混用。

### 2026-12-17 12:58 · 第二阶段，办公域企微扫码绑定

- 主工作台切至 `92f417f2e755f9d17310269d6acf493a4409cfa2`，代码树 `3617b2967dd683db67c437609bc15708be3cb27e`。12:58:49 停止 Core 和办公网关，12:58:55 启动，12:58:58 健康。独立进线、Caddy、Work Pulse 未重启。原企微轮询及三路录音转写继续运行。
- 企业微信授权登录的 Web 回调域已修正。Core 的 `wecom.useSidebarForWebLogin` 为 true，`wecom.corpId` 与客户联系企业一致。沿用侧栏应用，未另写业务库登录凭据。扫码回调为 `https://sales.ipcontenthub.com/sales/wecom-return`。已有独立登录配置时不复用。仅绑定企微账号，不强制老板绑定，不启用正式 M1 事件读取。
- Windows 专项 185 项通过，Linux 专项 62 项通过。上线前后使用独立副本、实际应用和对应版本的程序核对企业、回调、浏览器凭据与企微二维码 PNG，原错误 -31020 消失。模拟取消后 303 回办公域。公开回调检查 200，无效回调 400，未登录发起 401。真人飞书会话中扫码绑定成功及手机端真实录音流程待验收。
- 切换前后副本的人员、授权、9 条工作号记录、438 户客户主责、88 份档案绑定、9 份日报和截图录音记录一致。7 个已绑定工作号中有 5 个可经两套企微应用读取，另外两个主号在两套应用查询均返回 60111。对应 19 户和 8 户历史客户原样保留，未解绑、认领、改派或迁档。
- 回退材料位于 `/backup/sales-wecom-92f417f-1217/`。原程序、配置、附件和四份数据库快照已校验，两份主库恢复副本通过完整性检查。只关闭扫码复用时关闭上述开关并重启 Core 及办公网关。完整回退时对照备份恢复本次配置差异，程序切回 `f0dd3ae`，保留新增绑定与业务数据。在途扫码需重新发起。

### 2026-12-17 12:22 · 主部门实时核对及员工权限页修复

- 工作台从 `d6d9423` 切到 `f0dd3ae3e7114c6d167f81a5cd21eebb3d843d47`，代码树 `52b90ed855cc78ee841b9d2a3b383d3d6869c7d2`。12:22:03 开始停服，12:22:15 服务账号通过程序读取、构建与路由检查后启动，12:22:17 健康检查通过。Core 与办公网关重启，Caddy、独立 M1、Work Pulse 持续运行。未切换事件读取或修改登录和进线配置。
- 发布前 Linux 分级权限专项 10 项通过。用候选程序、只读副本和真实飞书通讯录核对，8 名在职员工中 3 人匹配已配置主部门，预计新增、撤销、待核实均为 0。销售岗位 7 人，其中 4 人已有核验工作号，3 人符合管理免绑显示条件。公司根部门显示为「公司直属」。免绑仅影响提示和覆盖率。
- 切换后五个服务正常。公网办公登录页已包含新版提示，未登录的部门预览、员工及客户接口均返回 401。原企微轮询、三路转写运行正常。前后副本对比确认，438 户客户主责、9 条工作号记录、88 份档案绑定、9 份日报记录、录音转写及截图批次未变。部门规则仍为版本 2，未代用户保存规则、改按主部门或任命管理员。真实超管会话中的核对、保存、逐人切换和任免待人工验收。
- 备份在 `/backup/sales-dept-f0dd3ae-1217/`。原程序、发布包、配置、附件和四份 SQLite 快照已校验，恢复到独立目录的工作台与 M1 副本通过完整性检查。两库顺序取快照，M1 持续运行。回退前核对新增授权和会话变更。若已有逐人切换记录，旧版不识别 `office-sales-department-sources`，需先以相同员工键映射为 `sales: "department"` 并在副本复验，防止旧岗位重新生效。无此类变化时可切回 `d6d9423` 并重启 Core 和办公网关，保留最新业务数据。

### 2026-12-17 11:44 · 主部门规则已保存，原岗位保留

11:55 从生产只读副本核对，主部门授权规则版本为 2，仅包含核准的私域销售部。三位目标销售当时尚无部门授权记录，两人沿用独立岗位，一人沿用个人配置。尚无销售管理员任命。当时的预览使用旧缓存，显示零人时不能据此判断实际主部门人数。12:01 向飞书核实，两位老板均在职且无需绑定企微登录。该预览问题于 12:22 修复。

### 2026-12-17 11:29 · 第一阶段，销售分级管理与历史业绩修复

- 工作台由 `dbc3342` 切至 `d6d942392154c2f0faf6c55deeaad91dcf3d382e`，代码树 `ab7938f3e46690810750bdf182cde8d383d9b325`。按同租户、已核准的员工键配置四位销售超管，并逐人授予老板看板。三位普通销售保留原来源，未新增人事岗位。主部门规则待超管在「公司管理 → 员工与权限 → 销售部门授权」保存，待三人取得有效部门凭据后再切换来源、任命销售管理员。核对时飞书实时主部门匹配三人，旧缓存未记录主部门编号，首次预览人数可能为零。
- 11:28:20 开始停服，11:28:31 启动新版。检出时权限掩码过严，服务账号不能读取部分程序文件和手机产物目录，首次启动检查失败。补齐受影响程序的服务组读取和目录通行权限后，以服务账号通过三端构建与路由导入检查。11:29:40 两项服务 active，11:29:42 Core 健康。后续检出程序使用适合只读服务的权限，备份和配置保持私有。独立进线、Work Pulse、Caddy 未重启。
- 五项服务正常，原企微轮询、三路录音转写保留。办公登录和销售 H5 返回 200，未登录员工、客户和看板接口返回 401，公网健康入口 404。手机脚本 `app-75cae715.js` 和样式 `app-5299b534.css` 与发布文件一致。切换前后只读副本对照，438 户主责、9 条工作号记录、88 份档案绑定、9 份日报记录、已确认和待核对截图各 4 批、1 份转写版本均保留。未执行批量认领、迁档、重试或历史重算。真实登录、部门授权、岗位变更及真机操作待人工验收。
- 恢复点在 `/backup/sales-stage1-d6d9423-1217/`。保存原程序与配置、附件及四份 SQLite 副本，清单和恢复副本已校验。M1 持续运行，其副本与工作台按顺序取得。回退前停写并核对新增业务、权限和会话变更。未切事件且无新版增量时可用原程序和对应配置恢复，保留最新业务数据。已变更授权须先核对有效任期，已消费新版事件须走[兼容回退](sales-v4-intake.md)，不得用旧库覆盖新数据。

### 2026-12-16 17:35 · 办公域录音上传修复与三端本地压缩

- 生产版本由 `b95ef3d` 切至 `dbc3342`，代码树 `7e23b721d091555c3ae3368dcd56c60a0c348eb5`。17:35:16 开始切换，17:35:24 销售 Core 和关联办公网关恢复健康。Caddy 平滑重载。独立进线和 Work Pulse 保持运行。17:39:32 五个服务均 active。
- 电脑端的客户录音接口原先落入办公域 11 MiB 通用规则。两域的新旧录音入口现在均为 100 MiB，其他路径的体积限制未变。客户端允许选择 300 MiB 以内的文件，30 MiB 以内原样上传，大文件按需本地转码。无法压缩时原件最多 100 MiB。录音上传超时 600 秒，Caddy 共用服务器请求体读取超时同步调整。每段仍限 4 小时。请等待入档回执再离开当前客户页。
- 已核对 Caddy 实际路由、办公登录页、三路转写调度、公开销售域的电脑脚本、转码组件和手机端 `app-a3cee996.js`。资源与发布文件一致，未登录上传两域均为 401。生产库只读副本显示既有录音、转写版本及任务与发布前一致，未写入验收数据。
- 云端隔离库使用同版办公域 Caddy 录音规则及测试身份，29,482,257 字节 M4A 首次上传 202，重复 200，只入队一次。另用公开 MP3 实测豆包 2.0 及 DeepSeek，转写就绪，读取 200，完成后临时地址 404。隔离取音内容与公开样音逐字节相同，豆包使用该样音的公开地址。正式员工登录、生产临时地址取音和真实手机企微全流程尚未验证。Windows 与 Linux 专项无新增失败。
- 备份在 `/var/backups/dsh-sales-audio-20261216-dbc3342/`。含原程序归档、两份原 Caddy 配置、录音副本、通过 quick_check 的三份 SQLite 快照、发布包和校验清单。回滚时恢复两份原配置并验证、重载 Caddy，程序切回 `b95ef3d` 并重启销售 Core 及关联办公网关。无数据库迁移，保留上线后的业务数据。后续发布需保留本次修复及主配置末尾对办公域配置的引入。

### 2026-12-15 17:26 · 手机办公入口飞书授权回跳

- 从 `6ace4d5` 切至 `b95ef3d`，线上代码树为 `fc7cd91a6eca58796a1f58b065cb49e643e63f8b`。手机在办公域选择岗位后点「用飞书登录」，在当前页面授权并返回。保留扫码入口和电脑原流程。复用已登记的销售域手机回调，办公域凭原浏览器 Cookie 和一次性回执复核身份与岗位，详见[办公登录契约](office-feishu-identity.md#手机浏览器和微信内的办公登录)。未改角色、数据库结构、飞书应用或反代配置。
- 17:26:17 重启销售 Core，办公网关随之重启。17:26:20 预检、健康检查和新版登录页通过。17:27:28 再次确认核心、办公网关、独立进线、Work Pulse 和 Caddy 均正常，调度运行中，豆包转写未暂停。
- Windows 全量 1576 项，1562 通过、12 失败、2 跳过，失败用例名称与 `6ace4d5` 基线逐项相同。Windows 与 Linux 的登录相关专项各 162 项通过。隔离 HTTPS 双网关用模拟飞书身份验证了同页回跳、原岗位书签、取消、跨浏览器和未授权岗位拒绝。公网用安卓微信浏览器标识验证了单页发起、模拟取消后 303 回办公域、恢复岗位选择，电脑二维码正常，销售 H5 首页 200、未登录客户接口 401。真实安卓微信和飞书账号的成功授权仍待真机确认。
- 上线前主库快照 `/var/backups/dsh-sales-office-mobile-20261215-b95ef3d/pre-release.sqlite` 通过快速完整性检查。原版本号、发布包与隔离测试记录同目录。回滚时切回 `6ace4d5` 并重启销售 Core 和关联办公网关，保留上线后的业务数据。正在授权的用户需要重新发起登录。

### 2026-12-15 16:58 · 截图与通话转写统一版

- 从 `04701a4` 切换至已验收的 `6ace4d5`，线上代码树为 `31a4479333c817d6c8fb6cd535e9ce0615ecbdf2`。包含截图原图对照、后台队列、长图分段识别、按段重试与图号恢复，保留无头像录音回放、手机转写读取与重试、豆包和 DeepSeek。无需重传历史录音。
- Caddy 仅调整 `/sales/m-api/customers/*/screenshots` 请求体上限，从 30 MiB 提升到 64 MiB，包含分段及表单开销。每批最多 9 张，单文件 10 MiB，上传整图合计 30 MiB，确认请求仍为 5 MiB。日志脱敏保留。
- 预检通过。16:58:34 发起 Core 重启，16:58:46 健康检查通过，16:58:48 确认网关新上限生效。5 个服务正常，录音调度 3 路。截图任务表、分段表、待核对批次元数据列和索引已就绪。切换后从只读副本确认 5 批待核对截图仍在，录音、转写、已确认批次和已有证据记录均保留。
- 公网电脑脚本、H5 首页、客户详情、企微侧栏页面和 `app-3e578475.js`、`app-4b14c7f3.css` 均与验收版本逐字节一致。未登录的任务列表、客户待核对批次、原图、录音和转写接口返回 401，无效临时取音地址返回 404。上线检查未向生产写入测试记录，真实企微上传与核对仍待真机验收。
- 回滚材料位于 `/var/backups/dsh-sales-unified-20261215-6ace4d5/`。包含三份通过 SQLite 快速完整性检查的快照、截图和录音目录、原始及新 Caddyfile、版本号和发布包。回滚前暂停新增截图并核查在途批次，旧版本不能处理新队列。排空任务或保留数据库和暂存文件待恢复后续跑；恢复原 Caddyfile 并验证重载，程序切回 `04701a4` 后重启 Core。不得用旧快照覆盖上线后新增业务数据。

### 2026-12-15 15:46 · 手机转写入口和无头像对话

- `5ef2453` → `04701a4`，仅发布转写改动，未包含其他分支的截图识别改动。后续从其他分支发布时请核对保留本提交的路由、播放器和构建脚本，并重新生成电脑和手机产物。
- 电脑端与手机 H5 共用无头像播放器。客户左侧、销售右侧，未确认身份的片段居中。每句话保留时间与独立回听入口，支持播放高亮、跨页跟随、切换前后句、本页搜索、倍速和单句复读。
- 手机网关原来未登记 `/sales/m-api/customers/:id/followups/transcript` 的 GET 和 POST，导致在校验会话前直接返回 404。补齐两条契约后继续使用现有权限、留痕与转写版本校验。未登录公网读取现返回 401。已用隔离网关验证授权读取、跨页、负责人重试和只读拒绝。
- 预检通过，5 个服务正常。公网桌面脚本与手机 `app-99c004db.js`、`app-e82b4d72.css` 和发布包一致。Linux 专项 112 项通过，扩展检查 248 项通过、7 项基线失败、1 项跳过。Chrome 用合成音频验证电脑端和两档窄屏，真实企微客户端仍待实测。
- 历史转写与录音元数据不变，本次未触发重试。备份在 `/var/backups/dsh-sales-call-bubbles-04701a4/pre-release.sqlite`。无数据库迁移，回滚时可切回 `5ef2453` 并重启销售 Core，旧版手机转写入口会重新出现 404。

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

`fc5a4f5` → **`0a6bf34`**，停服 09:38:30–09:39:44。

- **12:39 追加 `1ae616f`**：飞书日报汇总卡片改为紫色，和蓝色的客资卡片区分。只重启了 `dsh-sales-core`，没有迁移和配置改动。
- **16:41 追加 `9c5f5dc`**：朋友圈文案去 AI 味（禁用套话和固定结构）、每条草稿换一个切入点并参与知识库检索、相似草稿去重。同样只重启 `dsh-sales-core`。
- **12-15 11:38 追加 `9b82fe4`**：含 `4fc26c1` 和 `9b82fe4` 两个提交。`4fc26c1`：手机端和电脑端的截图核对改成微信式左右气泡，修复手机端换边后列表跳回第一条。`9b82fe4`：清理确定无用的代码、更新过期文档。只重启 `dsh-sales-core`，无迁移、无配置改动；preflight rc=0，5 个服务 active，重启后日志无报错；`/sales/m/` 改发 `app-ec75dfa6.js`。回滚：`git checkout --detach 9c5f5dc` 后重启 core。

- **内容**：
  - 后端：同公司可读、他人只读；代管下线；看板只给指定管理员；勿扰不出草稿；AI 报价核价；有效沟通新口径；速记区分已接通、未接通；截图去重和行号协议；日报按企微号回写；看板 S/A 下钻；重加计入新增；质检复核；列表性能。
  - 前端（A 交付）：三栏可视化工作台、跟进计划和提醒、手机端和企微侧栏对齐、军师、朋友圈制卡、统一看板；截图确认的「挖出痛点」勾选。
  - #46 采集器残留清理。
- **备份**：数据目录和 `/etc/dsh-sales` 全量复制到 `/var/lib/dsh-sales/pre-cand-20261214-0938`，三个库 `integrity_check` 均为 ok；迁移脚本另存 `workbench.sqlite.bak-2026-12-14T01-39-00-365Z`；`core.json.bak-pre-board-roles`。
- **聊天迁移**：224 位客户、3,698 条消息和 172 条认领全部迁入，二次运行新增 0。证据表共 3,703 条（含 5 条截图）。
- **看板授权**：`core.json` 新增 `office.employeeRoles`，当次显式配置了三位 `boss`。`report-board-access.mjs` 复核：新规则下正好这三人可进，普通销售不可进。
- **检查**：preflight rc=0；core、gateway、intake、work-pulse、caddy 均 active；`/sales/m/` 和新打包 `app-17635abf.js` 200，m-api 未登录 401，`/sales/team`、`/boss-board` 跳办公域；09:43 总表同步一轮；日志无 ERROR。
- **回滚**：停 `dsh-sales-core`，代码 `git checkout --detach fc5a4f5`，用 `core.json.bak-pre-board-roles` 恢复配置，重启 core 和 gateway。旧版仍读 `local_chat_messages`，迁移只新增不删除，不影响旧版。上线后新写入的数据要保留，就不要恢复数据目录备份。
- **待做**：通知老板「有效沟通」从 2026-12-14 起按新口径统计；真机验收。

上线后生效的规则变化见 [sales-sop-rules.md](sales-sop-rules.md)，开发约束见 [../AGENTS.md](../AGENTS.md)。

## 三、已上线

- **进线与总表**：
  - M1 独立进线已上线，新客卡片和老客重加卡片突出显示接待企微号；
  - 总表不覆盖手工「负责销售」列；
  - `WECOM-` 新客（10 分钟保护期内）只由 M1 建行；保留在工作台的老 `WECOM-` 客资激活当前一户一档后支持自动幂等补行，工作台保护身份与归属列不被后续增量覆盖；
  - 总表每 2 分钟增量同步。
- **截图与录音**：截图收到入队回执后可切换客户，识别完成后由上传人核对整图并确认入档。待核对批次与原企微绑定关联。录音自动转写，支持点句回放，撤销录音后媒体文件按保留期清理。
- **评级与画像**：SABC v2（按内容定级，按工作日复核）、6 字段画像、客户与通用双模式 AI 军师、飞书一户一档 5 段式。朋友圈 5 个旧接口已退役，返回 410。
- **红线**：支持 1–5 人白名单的卡片投递和处置，处置结果所有人同步。
- **日报**：每晚 22:00 统计，按接待企微号一号一行。V4 事件读取已启用，首个切日结果待验收。
- **老板看板**：V2 漏斗和战报矩阵、手机雷达处置与只读客户抽屉。
- **备份**：备份覆盖截图和录音的媒体目录。录音副本使用备份盘内的硬链接去重，恢复时应复制到独立位置，不能原地改写快照。

## 四、待办与待验收

1. **红线灰度**：还没配 `DSH_SALES_REDLINE_FEISHU_OPEN_IDS`。业务确认后，按内部核准名单配置接收人的 `open_id`。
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

12 月 25 日新增网关和 Core 各自的 `sales-all-14038fd.conf` 服务覆盖文件。员工编号不写入仓库。

| 生效位置 | 设置 | 现状 |
|---|---|---|
| 网关 | `DSH_OFFICE_STANDALONE_SALES=1` 与 `DSH_OFFICE_STANDALONE_ROLLOUT_FILE` | `/etc/dsh-sales/sales-entrance-14038fd.json`，sales 7 人，boss 空 |
| 网关 | `DSH_OFFICE_V10_ROLLOUT_FILE` | `/etc/dsh-sales/v10-ui.json`，sales 7 人，boss 空 |
| Core | `DSH_SALES_COHORT_REVIEW=1` 与 `DSH_SALES_COHORT_REVIEW_EMPLOYEES` | 限已核对的 7 人，仍复验本人电脑会话与当前资格 |
| 网关与 Core | `DSH_OFFICE_STANDALONE_BOSS_BOARD`、`DSH_SALES_COHORT` | 均未开启 |

保留名单约束。单独删除入口或本人查询名单变量却保留相应总开关会扩大开放范围。

| 变量 | 作用 | 当前值 |
|---|---|---|
| `DSH_SALES_DOUBAO_ASR_KEY` | 豆包录音文件识别 2.0 | 已配置，单独保存于 `/etc/dsh-sales/doubao-asr.env`，仅销售 Core 加载 |
| `DSH_SALES_TABLE_ROWS_BY_INTAKE` | `1` 时 `WECOM-` 客户只由 M1 建行 | `1` |
| `DSH_SALES_PAUSE_AI` | `1` 时停用模型调用 | 未设置 |
| `DSH_SALES_PAUSE_DAILY` | `1` 时暂停日报 | 未设置 |
| `DSH_SALES_SABC_V2_SINCE` | SABC v2 复核计时起点，不要改 | `2026-12-10T03:03:20.000Z` |
| `DSH_SALES_REDLINE_FEISHU_OPEN_IDS` | 红线卡片接收人（1–5 个 `open_id`） | 未配置 |
| `DSH_SALES_READONLY_VIEWERS` | 旧的只读查看白名单 | 已设置。2026-12-14 上线后不再使用，可以删除 |

## 六、已下线，禁止恢复

- **首响考核和超时静默**。
- **销售电脑本地企微聊天采集**：聊天只来自销售上传的截图、录音和速记。Work Pulse 自己的 `pulse-only` 运行时保留。
- **代管**：2026-12-14 上线后停用。旧数据保留，不再生效。
