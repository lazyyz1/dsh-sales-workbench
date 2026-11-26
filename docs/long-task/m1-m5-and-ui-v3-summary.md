# M1–M5 架构升级、UI v3、权限解锁与飞书智能纪要整合总结

本文汇总 `codex/collector-download-onboarding` 分支自 `b3ab677`（F2 重构合并）以来在多个开发窗口完成的全部演进，覆盖安全与采集加固（M1）、业务事实与首响台账（M2）、多角色平台与跨平台运行底座（M3）、飞书一户一档与电话录音转写（M4）、业务配置中心与老板看板（M5）、实机热修、**UI 重设计 v3**、**权限与过度防御代码解锁**，以及 **飞书智能纪要图文档案与销售自主选目录（Smart Minutes）**。

---

## 一、后端、平台与采集里程碑（M1–M5 & 实机热修）

| 阶段 | 提交 | 核心能力与改动摘要 |
| --- | --- | --- |
| 基础补齐 | `03fdd64` | 完善销售工作台采集链路、客户画像与跟进档案基础结构。 |
| **M1a** | `724f8ab` | **网关安全加固与权威撤权**：收紧公开 URL/Host/Origin/代理头校验，统一双端 CSP；透传最小真实操作者上下文；离职/停用/解绑/重绑共用事务撤权并保护最后一名活跃管理员；修复 XSS、外链协议及 DPAPI 参数安全边界。 |
| **M1b** | `c0bb574` | **采集全分支正文准入与恢复状态机**：正文同步前需取得服务端准入，忽略会话清除活动库历史正文；同步超时恢复 180s、原批次防丢重放、单条/整批确定性截断、坏消息隔离；拆分心跳/最近成功/证据覆盖水位。 |
| **M2** | `c800b21` | **统一业务事实台账与首响双时钟**：进线与接管独立起算自然/工作分钟，飞书/企微 5·15·30 分钟三档提醒与卡片回调；个人/团队/飞书日报共用归属人聚合查询（见 [m2-fact-contract.md](./m2-fact-contract.md)）；多商品回复/内部记录/主动触达三道闸；设置页与工作区增量刷新稳定化。 |
| **M3** | `7d570f5` | **云端 platform 底座与无管理员采集助手**：静态插件注册与持久化 Outbox；`SELF`/`TEAM`/`ALL` 多角色 RBAC 与飞书三层身份键；Linux 跨进程单调度者锁与主密钥导出/重封工具（`scripts/workbench-key.mjs`）；Windows 采集助手支持 Ed25519 签验、SPKI/CA 轮换及普通账号 Startup 降级自启。 |
| **M4a** | `6f1dfeb` | **飞书一户一档三区账本**：按块 ID 与 revision 更新概览，单字段切分上限 1200 字符，超长续篇归档；展示飞书人工版 vs AI 拟写版冲突差异（含 409 并发校验）；客户转接自动收回旧负责人权限并落账核查；Bitable 生产/测试共用字段预检、URL 编码与独立回执重试。 |
| **M4b** | `b52840e` | **电话录音流式上传与异步转写**：团队网关支持 50 MiB 流式上传、六种音频格式魔数校验与 SHA-256 去重；SQLite 异步转写队列与短效句柄回环桥接；统一版本化证据适配层，纠错或撤销级联标记画像/日报/飞书纪要待修订；时间线与客户详情接入播放、原文、纠错与撤销。 |
| **M5** | `0eb626a` | **业务配置中心、质检灰度与老板看板**：加密保存公司/商品/SABC 口径/飞书映射与自动化开关，支持五种报价状态读时重算；跨日模型缓存降本与共享熔断；四类行为质检默认主管影子复核达标灰度；日报写前门控与停机补报；`BossBoard` 老板看板展示今天/本周/本月六级业绩漏斗、S/A 重点客资与人员工作态。 |
| 实机热修 | `cc79335` | 适配 `dsh-audio-tools` 的 `input` 参数约定，兼容旧对象形态的评级容错。 |
| 实机热修 | `50d2530` | 同租户同员工换设备/重配对自动继承已核实唯一 `participant_id → 客户` 绑定，避免已绑定客户回退待认领；采集过滤企微邮箱与智能助理等系统会话。 |

---

## 二、销售工作台 UI 重设计 v3（本次整合）

### 设计方向
保留 **DeepSeek Harness 原生克制骨架**（白/深炭双模式宿主 `--dsw-alias-*` 自适应、深炭黑主按钮、柔和圆角卡片与清晰留白），融入 **Apple macOS / iOS HIG** 的语义色系统、零依赖 SF 风格内联线性 SVG 图标、分段控件（Segmented Control）与设置级分组列表，解决此前 F2 极简灰白与 M2–M5 业务信息暴涨叠加产生的“纯文本墙”问题。

### 核心改造点
1. **统一视觉语义与图标体系**：
   - 全站 `S`（琥珀金）/ `A`（珊瑚红）/ `B`（科技蓝）/ `C`（板岩灰）彩色分级徽章与 5 组确定性柔和多色首字头像（亮/暗模式通过 `light-dark()` 与 `color-mix()` 自适应）。
   - 全量内联 SVG 线性图标（`aria-hidden="true"` 且不含文本节点，完整保留无障碍与自动化测试文本契约）。
   - 空值降噪（`待补充` / `未提及` / `待核对` 等自动低对比显示，突出真实已核实字段）。
2. **右栏分段导航与五大面板（`sales-inbox/workspace.js`、`workspace.css`）**：
   - **顶部 Tab 栏**：Apple 分段控件样式 + 14px 图标 + 动态状态微点（画像过期橙点、跟进整理中蓝脉冲、冲突/失败红点、有回复草稿蓝点）。
   - **画像（Portrait）**：2×2 Bento 卡片配图标与彩色 3 格强度条；淡蓝最近客户原话引用卡；需求/顾虑彩色图标区分与时间跳转胶囊；**购买事项评级卡**升级为 S/A/B/C 大徽章、绿对勾（已确认）与橙虚线（关键缺项）条件胶囊、报价/付款/限制状态芯片、高亮下一步行动条与主次分层按钮。
   - **跟进（Followup）**：顶部主次命令条（`整理此会话` 升级为主按钮）；整理与同步状态卡改为状态圆点 + 飞书/文档正文/Bitable/转接权限紧凑芯片网格；飞书概览冲突双栏着色 Diff；优先级卡配天数/联系次数胶囊与结构化卡点/建议/节点；类型色标行动卡；时间轴式最近纪要与彩色渠道胶囊、内置三色复盘条。
   - **回复（Reply）& 复盘（Review）**：引用目标原话卡增加一键定位按钮；草稿框配自动保存徽标、实时字数统计、聚焦蓝环与 2 秒绿色「已复制」瞬态反馈；飞书参考资料文档胶囊与缺失警示；复盘三色卡片（做得好/可以更好/建议）与标签化案例库。
   - **资料（Detail）**：拆分为「跟进与评级」「企业与背景」「需求与偏好」三组 Apple 设置风 Inset 卡片，每行配 22px 淡色图标底块，首响/等级胶囊化、到期标红。
3. **中栏时间线、列表与客户详情弹窗（`client-src/*`）**：
   - 会话中栏头部按钮配图标，区分**电话录音**（淡紫底 + 麦克风图标 + 转写状态胶囊）与**手工跟进记录**（暖米底 + 笔记图标 + 下次跟进胶囊），消息依据升级为星标淡蓝胶囊。
   - `CustomerDetail` 详情弹窗补齐 macOS 风格左侧图标导航、柔和蓝 AI 建议卡与图标化资料行。
   - 客户列表与会话左栏统一多色头像、彩色分级与选中态左侧品牌指示条。

### 涉及前端文件
- `sales-inbox/workspace.js`
- `sales-inbox/workspace.css`
- `sales-inbox/client-src/styles.js`
- `sales-inbox/client-src/shared.js`
- `sales-inbox/client-src/customer-detail.js`
- `sales-inbox/client-src/customer-list.js`
- `sales-inbox/client.js`（`node scripts/build-client.mjs` 重建）

---

## 三、权限与过度防御代码解锁（`584678f`）

保留真正的多租户隔离、跨负责人普通销售越权拦截、XSS/CSP 与飞书原行保护等安全底线，解除此前过度保守的业务与管理卡点：

1. **管理员与主管写入与视角切换**：`platform/authorization.mjs` 为 `boss`/`sales_manager`/`admin`/`owner`/`manager` 开放 `customers:write` 并取消 `actor !== 'manager'` 硬编码拦截；`core/index.mjs` 始终开启 `enableSalesView: true`；`core/r4-routes.mjs` 与 `sales-accounts.mjs` 放行未绑定企微的管理员进入 R4 设置和业务操作（仍阻断 `mismatch` 冲突账号）；`sales-daily.mjs` 解除 `queue-status` 重复归属锁并支持主管代补录/跟进。
2. **一线聊单交互解绑**：`workspace.js` 允许直接编辑购买事项评级并复制已过期回复草稿；`client-src/customer-detail.js` 在联系受限时仍保留计划跟进日期与下一步输入框并给警示提示。
3. **跟进整理与飞书同步容错**：`customer-followup.mjs` 为引用原话增加去标点空白容错匹配、放宽购买事项 ID 校验、取消编辑/重试时过严的 409 版本阻断并允许非关闭客户安排计划；`daily-upload.mjs` 飞书日报表仅强制核心三列（`同步键`/`统计日期`/`销售`）并按实际存在列动态写入；`business-profile.mjs` 下调质检自动放量阈值（`minSamples: 5`，`maxFalsePositiveRate: 0.2`，`pauseFalsePositives: 5`）。

---

## 四、飞书智能纪要图文档案与销售自主选目录（Smart Minutes）

在 M4a 飞书一户一档三区账本与 UI v3 基础上，升级飞书知识库跟进文档的视觉表达与员工自主归档体验：

1. **飞书原生富文本与图文档案渲染（`followup-minutes-renderer.mjs`、`followup-docx-ledger.mjs`、`followup-feishu.mjs`、`feishu-api.mjs`）**：
   - 支持写入飞书原生 Heading 1/2 目录锚点、Callout、两栏 Grid、原生表格、引用块、Todo 勾选框与外链，同时严格保护底部「人工备注」区与人工改写冲突校验。
   - 新增 Windows GDI+ 信息图生成链路（`followup-graphics.mjs`、`followup-graphics-win.ps1`），自动渲染 **1+3+2 客户全景总结卡（1360px PNG）** 与 **跟进脉络阶段图（560px PNG）**，通过飞书云盘 `upload_all` + `replace_image` 嵌入文档；非 Windows 环境安全降级为结构化 Callout。
   - 扩展 `followup-harness.mjs` 整理提示词与返回 Schema（`title`/`summary`/`factsUpdated`/`minutes`），并支持跟进整理独立模型路由配置（`DSH_SALES_FOLLOWUP_MODEL` / `core.followup.model()`）。
2. **销售自主选目录与飞书主表链接自动回填（`core/followup.mjs`、`core/index.mjs`、`followup-bitable.mjs`、`sales-accounts.mjs`、`sales-team-gateway.mjs`、`client-src/workbench-shell.js`、`client-src/customer-list.js`、`workspace.js`、`workspace.css`）**：
   - 新增 `/sales/team-api/followup-location` 接口、设置页「我的飞书目录」以及会话跟进面板内嵌目录选择器，支持在公司配置的飞书知识库根目录范围内浏览树、粘贴链接绑定、新建个人目录及迁移既有客户档案，同时校验祖先链防越界与 409 防重复认领。
   - Bitable 支持自动创建尾列 URL 字段（`ensureLinkField`），并在客户主表上传完成后自动触发飞书纪要链接回填（`syncLinkBackfill`）。
   - 新增端到端测试 `tests/followup-smart-minutes.test.mjs`。

---

## 五、飞书销售团队自建应用迁移（去个人 CLI + 跨应用身份无缝衔接）

将工作台所有飞书能力统一收敛到单一公司级「销售团队自建应用」，彻底摆脱个人 `@larksuite/cli` 登录依赖并保障老员工零重复建号切换：

1. **企微新客进群播报去个人 CLI（`sales-inbox/core/feishu.mjs`）**：`sendFeishuGroupText` 在自建应用就绪时直接调用 `POST /im/v1/messages?receive_id_type=chat_id`，保留 `@all` 提醒与确定性 `uuid`（≤50 字符）幂等键及 `message_id`/`chat_id` 回执校验；仅在显式 `DSH_SALES_FEISHU_MODE=cli` 或未配置应用凭证时回退 CLI。
2. **统一团队应用登录与测试发布去 CLI（`sales-inbox/sales-feishu-login.mjs`、`sales-inbox/index.js`、`sales-inbox/followup-test-publication.mjs`、`sales-inbox/core/followup.mjs`）**：放开 Harness `dsh-feishu` 插件与团队登录共用同一企业自建应用的硬拦截；`followup-test-publication` 支持优先走团队自建应用直连飞书 Base/文档/Bitable 接口。
3. **跨应用员工身份幂等迁移脚本（`scripts/migrate-feishu-app-identities.mjs`、`sales-inbox/people.mjs`）**：支持 `--dry-run` 只读预检、`--map` 显式映射、租户强校验、冲突与重名拦截、写前 `VACUUM INTO` 自动备份以及单事务补齐 `people_feishu` / `people_feishu_union` / `people_feishu_user`（保留旧应用记录便于回退）；已迁移的 `pending-login` 员工首次用新应用登录可按审计记录自动激活，不破坏原 `person_id` 与企微绑定。
4. **专项测试**：新增 `tests/feishu-team-app-migration.test.mjs`（8 项用例全部通过）。

---

## 六、整合验收结果

- `node scripts/build-client.mjs --check`：通过（退出码 0）
- `git diff --check`：通过（退出码 0）
- 全量自动化测试（`node --test tests/*.test.mjs`，含 `feishu-team-app-migration.test.mjs`）：**403 passed / 0 failed / 1 skipped**（总计 404 项，唯一跳过项为既有 H01 需实装 Harness 运行时）
- 3083 现网同步核验：仓库与 `3083` 两处运行目录（`sales-inbox` 与 `profile/profiles/web/node_modules/dsh-sales-inbox`）SHA-256 100% 一致，已清理 `followup.progressField` 固有字段冲突，服务与企微同步器在线运行。
