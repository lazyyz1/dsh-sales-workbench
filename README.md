# Harness 销售工作台

面向通过企业微信跟进客户、用飞书汇总业务的销售团队。销售在浏览器里的销售工作台查看自己的客户、整理聊天、安排下一步跟进和提交日报。老板在同一个工作台查看全员的客户进度、重点客户待办和日报上传结果。

## 谁来用

| 角色 | 日常怎么用 |
| --- | --- |
| 销售 | 登录后查看自己负责的客户和日报，查看采集状态、处理待认领会话并补充跟进记录。 |
| 老板 | 使用已配置老板角色的公司飞书账号，查看全员客户进度、分级和到期跟进，按日期查看人员日报及飞书上传回执。 |

## 能做什么

- **管理客户和待办**。客户卡保留最新进展、跟进历史、下一步和跟进日期。可以按初次跟进、跟进中、待二次激活、已结束筛选，也可以补录电话等跟进并撤销录错的补录。
- **跟踪人工首响**。客户卡显示已首响、待人工首响、未知或未纳入统计。负责人可从飞书卡片打开客户或确认已回复。客户区的今日首响看板和按日期查看的日报显示每人的平均用时、中位用时、超时和未知数量。
- **同步企微客户和单聊**。员工采集助手在自己的 Windows 电脑上增量读取单聊。已有绑定、可靠的手机号、添加时间及名称佐证用于自动匹配。首条人工外发时间单独满足窗口时只提供候选。待认领会话展示按分数排列的理由，老板可批量确认和查看每位人员的覆盖率。
- **分析聊天并辅助回复**。同一客户的画像、分级信号、档案字段和日报判断共用一次模型调用。回复、主管复盘和案例草稿按需生成，并引用最新画像和下一步。销售可以核对依据、修改稿件，再复制到企微发送。
- **初评和确认客户等级**。AI 可以给出 S/A/B/C 初评和聊天依据。销售确认或修改后保存为正式等级，并保留分级记录。
- **核对日报并上传飞书**。按销售和统计日汇总加微、有效沟通、预约、实际完成诊断和跟进客户。跟进客户数合并外发聊天与人工跟进后去重，电话客户数来自人工电话记录。日报显示系统判定、人工确认和待确认的事项。
- **电话录音与飞书智能纪要一户一档**。支持流式上传电话录音并异步转写，转写片段与企微聊天同屏进入时间线及版本化证据层；AI 整理后的跟进档案支持飞书原生富文本（目录锚点、表格、分栏、待办、引用）与客户全景/跟进脉络 PNG 信息图，严格保留底部人工备注与冲突对比；销售可在公司指定知识库范围内自主选择或新建「我的飞书目录」并自动向飞书主表回填纪要链接。
- **业务配置中心、行为质检与老板看板**。后台可配置产品目录、SABC 分级口径、飞书字段映射和自动化开关；管理员与主管具备完整跨视角管理与写入能力；高危沟通质检默认走主管影子复核灰度；老板看板按今天、本周、本月汇总六级业绩漏斗、S/A 重点客资与人员工作态。
- **可视化会话工作台（UI v3）**。三栏会话工作区（画像、跟进、回复、资料、复盘）与客户详情弹窗融合 DeepSeek Harness 原生亮暗主题与 Apple OS 语义色、SF 风格线性图标、分段控件和分组资料列表，支持多商品购买事项评级可视化、跟进目录快捷绑定与一键定位原话依据。详见 [M1–M5、UI v3、权限解锁与智能纪要整合总结](docs/long-task/m1-m5-and-ui-v3-summary.md) · [M2 业务口径与接口](docs/long-task/m2-fact-contract.md)。

## 员工使用流程

1. **在浏览器登录**。打开公司的销售工作台，用自己的飞书登录，并按页面提示绑定企业微信。
2. **安装采集助手**。在「我的采集」下载并解压 ZIP，双击「安装采集助手.cmd」，在浏览器确认电脑。配对码在 15 分钟内有效。详见[采集助手使用说明](docs/采集助手使用说明.md)。
3. **使用电脑上的企业微信**。保持工作账号登录，助手会自行采集。托盘可查看状态和立即采集。「我的设备」可查看或吊销已配对电脑。
4. **分析与继续跟进**。在「聊单分析」生成客户画像或回复建议，结合原始聊天核对结论，把合适的草稿修改后复制到企微。回到客户卡补齐实际进展、下一步和跟进时间。需要分级时，查看 AI 初评的依据后确认正式等级。
5. **核对并提交日报**。打开「今日日报」，选择统计日，在「待你确认」核实尚未确定的事项。按页面预览选定结果后点「确认并上传」，可一次确认并上传。系统判定可在相应事项下改判或撤销。老板可以按来源抽查系统判定，查看待确认数量和飞书回执。

## 数据和资料来源

团队服务按飞书登录身份、设备绑定、客户负责人和经核对的本机来源限制数据范围。采集覆盖本机留存的聊天，来源标识用于区分本机数据。历史聊天保留原日期，来源没有给出实际加微时间时保留为空。

《产品卖点与产品介绍》和《销售原则》由部署方在飞书知识库配置，引用时按相关性选取内容。仓库记录接入方式，资料正文由飞书知识库维护。

## 项目目录

- `sales-inbox/` 是 3083 工作台和业务接口。
- `boss-board/` 是独立「老板看板」侧边栏插件。
- `plugins/` 是自定义 Harness 插件目录，放入带 `package.json` 的插件子目录后由 `scripts/dev.ps1` 自动挂载。
- `sales-inbox/collector/` 是独立 Windows 采集助手和共享采集核心。
- `sales-inbox/setup/employee-harness/` 保留旧同事版兼容入口。
- `runtime/` 锁定 Harness 的 npm 依赖。
- `scripts/dev.ps1` 启动本机工作台（同事快速上手见 [docs/colleague-quickstart.md](docs/colleague-quickstart.md)）。

## 本机开发

在 Windows 上安装 Node.js 24，然后在仓库根目录运行以下命令。

```powershell
npm ci --prefix runtime
powershell -NoProfile -File scripts/dev.ps1 -Port 3097
```

打开终端输出的本机地址，从 Harness 主界面进入销售工作台。默认数据目录为 `.local/sales-data`；首次启动时客户列表为空，配置公司登录后同步真实客户和聊天。未配置模型时会提示无法生成分析。

## 团队部署

正式配置在主机本地管理。用 `scripts/dev.ps1 -Port 3083` 启动服务，并在本机配置公司飞书应用、公司身份和内网团队地址。已有命令中的 `-Live` 参数仍可使用，与默认启动行为相同。飞书扫码需要在 Harness 的本机插件环境中安装 `dsh-feishu` 及其二维码依赖。启用企微客户联系同步时，在部署环境维护 `sales-inbox/wecom-sync.config.json`。本机采集组件使用部署方提供的 WeComArchive，内网桥接使用部署方的证书。

### 发布采集助手

准备官方 Windows Node.js 24 的 `node.exe` 及对应的 `LICENSE`，再准备仓库固定校验值的 WeComArchive 0.0.18。每次发布使用新的三段式版本号。

```powershell
node scripts/build-collector.mjs --version 1.0.0 --node $WindowsNodeExe --node-license $NodeLicense --archive $WeComArchiveExe --out $ReleaseDir
```

将输出的 ZIP 和 `release.json` 放在服务端 `DSH_SALES_LAB_DATA/collector-release/`。员工下载时工作台根据团队 HTTPS 网关地址生成个人安装包。Windows 应信任网关证书，且能运行 Windows PowerShell、WinForms 和 WebView2。上云时修改网关的团队 HTTPS 地址。已配对设备迁移到新域名时，重新下载、安装并配对即可。

助手每小时检查更新，从同一工作台获取版本和 SHA-256。下载校验、解包和新版启动完成后再切换版本，异常时保留旧版。旧同事版的构建脚本 `scripts/build-employee.ps1` 仍可用于已有环境过渡。

### 企微进线和存量导入

参照 [同步器配置示例](sales-inbox/wecom-sync.config.example.json)。轮询默认每 60 秒检查成员外部联系人列表，差集中的新客户优先取详情。已有客户仅在需要修正归属或补齐历史匹配线索时另取详情。保留 `callGapMs`、`maxPerTick` 和成员错误去重，现有配置中的显式轮询间隔继续生效。客户卡写入后立即尝试上传飞书客户主表，失败时进入持久化队列，可在「接入检查」查看原因和下次尝试时间。

同步器首次常驻扫描会建立存量基线。管理员可以在「待认领会话」点「导入企微存量客户」。也可使用一次性命令预览和导入存量，预览会读取企微客户详情并列出按负责人分布。正式导入时保持工作台服务可用，暂停另一个使用相同状态文件的同步器。

```powershell
node sales-inbox/wecom-sync.mjs --import-existing --dry-run
node sales-inbox/wecom-sync.mjs --import-existing
```

存量成功导入后记录 `backfillDone`。员工个人安装、配对桌面采集助手并开始同步与会话匹配不再要求等待全公司存量回填完成，完成飞书登录并核对企微账号后即可按个人范围生效。导入按 `maxPerTick` 分批，并遵守 `callGapMs` 和轮询间隔。中断后使用原状态文件重跑相同命令即可继续。存量客户标记为「企微存量导入」，免发新客分配和首响超时通知。常驻同步器在新加坡时间换日后重试当天因 84061 跳过的成员。

### 电话录音转写与 Boss Board 插件

- **电话录音转写**：客户详情支持上传 MP3/WAV/M4A/OGG/AAC/AMR（上限 50 MiB / 4 小时），保留原文件供 Range 播放与下载；转写前自动以 FFmpeg 压缩为 16 kHz / 12 kbps 单声道 MP3，对接 `dsh-audio-tools`（本机 `whisper.cpp` 或云端 OpenAI 兼容接口如硅基流动 `FunAudioLLM/SenseVoiceSmall`），并在缺少说话人标签时使用 DeepSeek 自动切分标注「销售 / 客户」。已撤销的录音保留审计元数据，其未被其他有效录音引用的物理音频文件将在撤销 **30 天后**自动清理。
- **Boss Board 老板看板**：独立插件位于 `boss-board/`（统一提供 v1.1 与 v1 兼容契约）；`sales-inbox/platform/department-http-provider.mjs` 仅保留作为既有 Core 进程内 v1 兼容桥。Windows 开发脚本 `scripts/dev.ps1` 默认同时挂载 `dsh-sales-inbox` 与 `dsh-boss-board`。

### 首响与工作台通知

通知默认使用飞书应用机器人，默认处于 `notify.enabled=false` 的演练模式。设置中首次开启正式发送会记录 `notify.enabledAt`。存量导入和启用前的客户均未纳入首响。演练只写台账，已演练的同一条通知保留演练结果。接入检查显示最近 20 条通知及失败原因。确认未发送的失败最多重试三次，间隔 1、5、30 分钟。

默认工作时段为新加坡时间 09:00–21:00。进入工作时段后，0 分钟通知负责人，已匹配且采集成功时间未超过 3 分钟的等待中客户才进入 5、15、30 分钟的梯度。负责人已回复时更新已发送的飞书卡片。首响统计显示从加微到人工外发或人工确认的实际用时。提醒按照工作分钟累计。通过 `notify.workHours` 和 `notify.escalationMinutes` 可以调整时段和后续三档。今日到期汇总默认从 `notify.dueDigestAt` 的 09:30 开始。

1. 在工作台服务端配置通知应用的 `notify.feishu.appId` 和 `appSecret`，或复用 `DSH_SALES_FEISHU_APP_ID` 和 `DSH_SALES_FEISHU_APP_SECRET`。启用机器人能力并授予应用发消息、更新消息和读取机器人所在群的权限。
2. 创建公司内部「销售首响播报」群并加入通知应用。在「接入检查 → 通知设置」点「选择群」，或配置 `notify.feishu.chatId`。设置员工能打开的 `notify.workbenchUrl`，已配置团队网关时可使用其地址。
3. 同一应用使用该应用的 `open_id`。同提供方的跨应用默认使用已核验的 `union_id`，群内 @ 需要通知应用能将其查回为自己的 `open_id`。不同提供方可把 `notify.feishu.idType` 设为 `user_id`，并为登录应用开通获取租户用户 ID 的权限。旧账号可再次登录补齐 ID。 [飞书用户身份说明](https://open.feishu.cn/document/platform-overveiw/basic-concepts/user-identity-introduction/introduction)
4. 本机使用卡片跳转链接。上云后只向公网代理开放企微 `/sales/callback/wecom` 和飞书 `/sales/callback/feishu-card`。企微配置 `intake.callback.enabled`、`token`、`encodingAESKey`，并订阅客户联系与通讯录成员事件。飞书配置 `notify.cardCallback.enabled`、`encryptKey`、`verificationToken`，订阅 `card.action.trigger`。代理转发原始请求体和签名头，向网关传递其已配置的 Host。两个回调开关默认关闭。 [企微回调配置](https://developer.work.weixin.qq.com/document/path/90930) · [飞书接收回调](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/receive-and-handle-callbacks)

`notify.channel=wecom` 可显式改用旧企微应用消息。此时配置 `notify.agentId`、可选 `notify.secret`、`notify.managerUserIds` 和对应的应用权限。飞书群 @、卡片更新及卡内确认由飞书通道提供。离线演练、验收和细节见 [R2 进线与首响记录](docs/long-task/r2-intake-first-response-progress.md)。

### 员工端自动采集

采集助手在 `%LOCALAPPDATA%\SalesCollector` 使用当前 Windows 用户的 DPAPI 保存设备令牌。配对后可以关闭浏览器。电脑登录后，助手自动查找最近活跃的企微数据目录，核对企业微信登录账号，再增量同步。可在工作台「我的采集」吊销设备。

平时每 5 分钟采集。名下有待首响客户时改为每 1 分钟调度，首响服务用 3 分钟判定采集新鲜度。电脑休眠、企微关闭、已经有采集在运行或网络异常时，助手显示对应状态并等待恢复。办公网络额外探测默认关闭，部署方可以在安装目录的 `preferences.json` 设置 `{"officeCheck":true}` 开启。

增量游标记录已确认的批次和消息修订。初次运行、归档重建或游标无效时回放最近七天；批次和稳定消息 ID 防重。仅同步已核对的外部单聊。添加联系人系统消息只提供时间，身份尚无把握的数字参与者只提交匹配线索，认领后再同步正文。

同一负责人范围内，唯一手机号、添加时间 5 分钟内唯一命中，或唯一名称带有时间或公司佐证，可自动绑定。首条外发须在添加后 30 分钟内，单独命中时只建议。候选展示匹配理由，老板可以全选最可能候选、核对后批量并入，并查看匹配覆盖率。R1 保留的旧本机客户可在存量导入后，按 [R1 身份迁移命令](docs/long-task/r1-people-progress.md#迁移与恢复) 预览，并在停写和备份后执行已核准的合并。

### 飞书表格和知识库

在工作台主机设置以下环境变量。

- `DSH_SALES_FEISHU_BASE_TOKEN`、`DSH_SALES_FEISHU_BASE_URL`、`DSH_SALES_FEISHU_LEADS_TABLE`
- `DSH_SALES_FEISHU_DAILY_TABLE`、`DSH_SALES_FEISHU_FOCUS_TABLE`、`DSH_SALES_FEISHU_MASTER_TABLE`
- `DSH_SALES_FEISHU_WECOM_REPORT_TABLE`
- `DSH_SALES_FEISHU_WIKI_URL`、`DSH_SALES_FEISHU_WIKI_SPACE`、`DSH_SALES_FEISHU_PRODUCT_NODE`、`DSH_SALES_FEISHU_PRINCIPLES_NODE`
- `DSH_SALES_TEAM_ORIGIN` 是同事版的内网 HTTPS 团队地址。

同时设置 `DSH_SALES_FEISHU_APP_ID` 和 `DSH_SALES_FEISHU_APP_SECRET` 可启用自建应用直连，凭据只放在服务端。缺少任一凭据时使用原命令行通道。设置 `DSH_SALES_FEISHU_MODE=cli` 可明确使用原通道，适用于需要用原登录身份继续上传的环境。应用模式的多维表格和知识库请求使用租户令牌，与员工扫码登录所用的 Harness 插件分别配置。

| 开放平台权限 | 用途 |
| --- | --- |
| `bitable:app`（查看、评论、编辑和管理多维表格） | 列出字段、查询记录、新建与更新记录。也可在开放平台按这四种操作分别授予可用的细分权限。 |
| `wiki:wiki:readonly`（查看知识库） | 列出配置空间的节点、从知识库链接解析新版文档。 |
| `docx:document:readonly`（查看新版文档） | 获取文档版本、纯文本和带引用锚点的正文。 |

发布应用并完成企业审批。将应用加为目标多维表格的协作者，并授予当前数据表和字段的读写权限。启用高级权限时，核对应用实际可见的行及字段，验证已知同步键能查回原行。将应用加入知识库并授予产品与销售原则节点的阅读权限，节点应指向 `docx`。老板可在「接入检查」查看运行模式、最近一次应用令牌获取结果和资源权限提示。接入检查只读，写入权限需在获授权的验收表验证。 [多维表格权限与可见性](https://open.feishu.cn/document/docs/bitable-v1/faq?lang=zh-CN) · [知识库权限](https://open.feishu.cn/document/server-docs/docs/wiki-v2/wiki-overview)

### 客户分析和日报自动化

同一客户的新消息入库后，现有 10 秒任务轮询等最近一次变化满 2 分钟再分析。页面按钮可以立即请求分析。聊天、人工记录、长期事实、规则版本和模型一致时复用结果。自动分析覆盖最近有证据的 7 个业务日，单日核对使用最近 40 条证据及已关联的预约上下文。日报中的核对按钮可以请求更早的日期。未配置模型时，客户档案使用正则兜底，日报仍可人工登记。老板在「接入检查」查看当天的统一分析次数、失败次数和平均耗时。

在工作台主机的 `sales-inbox/wecom-sync.config.json` 里设置 `daily`，时间使用新加坡时区。可参照仓库的配置示例。

```json
{
  "daily": {
    "autoAdopt": true,
    "reviewAt": "20:30",
    "autoUpload": false,
    "autoUploadAt": "10:00"
  }
}
```

- `autoAdopt` 默认开启。有效沟通结论明确、客户同意具体预约时间、当天确实完成诊断的结果，还须通过高置信度和原始证据校验，才会记为「系统判定」。证据更新会产生系统修订，已人工确认的记录由负责人复核。关闭后新结果由人工确认，历史事实和修订可继续查看、改判或撤销。
- `reviewAt` 起给当天有业务的销售发日报提醒，每人每个业务日一条。使用同一套 `notify` 配置和已核验的人员身份。演练模式可在「接入检查」查看通知台账。
- `autoUpload` 开启且已配置飞书日报表后，从 `autoUploadAt` 起尝试上传前一日有业务、待确认为 0 且无上传回执的日报。仍有待确认的人员会出现在老板的逾期汇总。失败或回执待核时沿用版本化上传的原行校验。

### 工作台存储与旧版本升级

服务端客户、账号和会话、聊天与认领、档案、核对、AI 业务结果及飞书上传回执存入 `DSH_SALES_LAB_DATA/workbench.sqlite`。库启用 WAL、外键和 5 秒锁等待。每个客户独立更新，旧版本冲突返回 409。员工本机采集状态、主机网关和连接配置、企微同步器检查点、通知台账与模型调用台账沿用各自的存储位置。

升级时先暂停旧工作台和同步器，备份后运行人员迁移。预览时可加入已核准的 `--link`，应用时使用相同的映射。步骤见 [R1 迁移与恢复](docs/long-task/r1-people-progress.md#迁移与恢复)。

仍有 `local-wecom-*` 客户时，可以继续在工作台查看、跟进、查阅聊天和日报。计划合并时，先执行客户身份迁移预览，核对候选和佐证。这一步支持旧数据和 SQLite。

```powershell
node scripts/migrate-customer-identity.mjs --data-dir .local/sales-data
node scripts/migrate-customer-identity.mjs --data-dir .local/sales-data --apply
```

默认预览只输出计划。应用时在数据目录的 `.customer-identity-backups` 下生成带时间戳的原件和 SQLite 一致性快照，再合并数据。合并保留聊天、事件、档案及业务事实修订，远端飞书原行由管理员核对统一 ID 后继续同步。未确定归属的客户显示在「待认领会话」。重复应用可核对是否仍有待迁条目。

人员迁移自动完成 SQLite 切换。以下命令也可单独预览、执行或核对 C1 状态。将示例目录换成部署环境的 `DSH_SALES_LAB_DATA`。

```powershell
node scripts/migrate-json-to-sqlite.mjs --data-dir .local/sales-data --dry-run
node scripts/migrate-json-to-sqlite.mjs --data-dir .local/sales-data --apply
```

默认预览列出文件、目标表或命名空间、行数和原始文件 SHA-256。首次启动检测到旧人员键时，管理页面进入只读并提示先完成人员迁移。迁移保存原始 JSON、SQLite 一致性快照及恢复记录。重复执行已完成的 C1 迁移会报告 `completed`。

若迁移失败，服务回滚导入与文件改名，用原数据只读启动，写请求返回 503。根据服务日志核对源文件或冲突，修正后用同一目录重试并重启工作台。意外退出时，迁移代码根据 `workbench.sqlite.migration` 和数据库完成标记恢复，请保留该恢复记录、备份和原件。迁移有备份的旧演练 JSON 时保留其历史内容，旧版工作台 JSON 清理工具仅用于旧数据。主机归档库仍沿用原来的精确指纹演练清理。

旧版开发预览目录 `.local/preview-data` 单独维护。由旧部署维护的客户档案目标配置随原行保护映射一并迁入 `customer-dossier-target` 命名空间，部署时应先确认表、字段版本和映射。完整文件与去向见 [C1 验收记录](docs/long-task/c1-storage-feishu-progress.md)。

仓库包含源码和依赖锁文件。业务数据、访问凭据、证书、安装包和运行目录留在部署环境。离线测试使用临时合成数据验证业务行为，不会向员工工作台写入客户或聊天。

## R4 设置和测试实例

老板从已认证的 Harness 管理入口进入设置向导，依次检测公司飞书、企业微信、飞书表格、通知、模型和员工开通。配置写入 `workbench.sqlite`，已有环境变量优先。Windows 默认使用当前服务账号的 DPAPI 保护主密钥，Linux 主密钥文件的权限为 600。运行账号和备份还原方式见上手指南。

```powershell
npm.cmd ci --prefix runtime
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-sandbox.ps1 -DataDir $DataDir -BlockModel
```

默认测试地址为 `http://127.0.0.1:3097/sales/team`。启动器复制数据到 `.local/sandbox-data`，原目录可继续保留。飞书和企微写入均进入测试实例的拦截记录，读取默认关闭。模型默认允许，`-BlockModel` 适用于不发任何模型请求的演练。使用 `-Reuse` 可继续使用上一份副本。

3083 升级建议先在副本运行预览、应用和回滚。备份目录在命令输出中单独列出。[老板上手指南](docs/long-task/r4-owner-quickstart.md) · [R4 接口约定](docs/long-task/r4-api-contract.md) · [后端验收](docs/long-task/r4-backend-progress.md)

## 独立部署

### 首次部署

1. 安装 Node 24，在服务账号可读的部署目录保留 `sales-inbox/` 和 `scripts/`。独立服务只使用 Node 内置模块。准备服务数据目录，按上面的顺序核对客户身份和 SQLite 迁移。
2. 在数据目录放置 `sales-team-access.json`、`sales-feishu-company.json`、`wecom-sync.config.json` 以及适用的 `sales-local-chat-sources.json`。继续使用现有的办公网段、网关域名或 IP 和证书格式。启用 `lan` 时，`lan.certificate` 指向服务账号可读的 PFX JSON 文件，内含 `pfx`（Base64）与 `passphrase`。员工版使用的团队 HTTPS 地址和 CA 必须与网关一致。启用企微登录时，继续用原有 HTTPS 回调反代把 `/sales/wecom-return` 转给本机业务端口，代理向上游发送该本机端口的 Host。办公网关维持原来的企微回调配置。
3. 创建独立服务 JSON。以下为格式示例。为实际配置与数据目录设置 Windows 文件访问权限。 `port` 为仅在本机监听的业务端口，默认 3093，生产使用固定值。团队访问使用 `sales-team-access.json` 的 HTTPS 端口。

```json
{
  "port": 3093,
  "proxyToken": "REPLACE_WITH_A_RANDOM_32_CHAR_OR_LONGER_TOKEN",
  "syncDaemon": true,
  "prepareHost": false,
  "archiveHome": "D:/sales/WeComArchive",
  "feishuOAuth": {
    "appId": "cli_REPLACEAPPID",
    "appSecret": "REPLACE_APP_SECRET",
    "redirectUrl": "https://sales.example.invalid/sales/feishu-return"
  },
  "env": {
    "DSH_SALES_FEISHU_MODE": "app",
    "DSH_SALES_FEISHU_APP_ID": "cli_REPLACEAPPID",
    "DSH_SALES_FEISHU_APP_SECRET": "REPLACE_APP_SECRET",
    "DEEPSEEK_API_KEY": "REPLACE_MODEL_KEY"
  }
}
```

- `proxyToken` 用于 Harness 代理，须为 32 至 256 位字母、数字、下划线或连字符。只运行团队版时可省略。启用代理时，Harness 环境中的 `DSH_SALES_CORE_PROXY_TOKEN` 使用同一值。老板身份在 Harness 完成验证后由服务映射为 `manager`。
- `feishuOAuth` 用于员工网页登录。在应用安全设置登记完全相同的 HTTPS 回调地址，发布应用、核可员工可用范围及身份权限，并在 `sales-feishu-company.json` 核对 `tenantKey`。复用扫码应用的 App ID 可继续识别该应用已有的用户绑定和老板映射。发起登录的窗口显示授权链接，员工在新窗口完成授权后返回工作台，原窗口通过同一会话创建账号或登录。 [飞书授权码文档](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/authorize/get) · [飞书网页登录指南](https://open.feishu.cn/document/sso/web-application-end-user-consent/guide)
- `env` 沿用上文的飞书 Base、表 ID、知识库、模型与通道配置，覆盖进程的同名环境变量。飞书业务通道凭据与网页登录凭据分别填写。CLI 模式还需要服务账号下有效的飞书 CLI 登录。
- `workerHome` 默认等于数据目录。同步器使用该目录的 config、state 和 PID，独立模式自动向子进程传入当前本机业务端口。可在 `archiveHome` 指定主机归档器目录，默认取插件目录下的 `archive`。 `prepareHost` 默认为 `false`。仅在确有主机交互采集需求，并确认运行账号、Windows 登录会话、归档器 DPAPI 和客户端进程后，才启用启动时的主机环境补齐。

前台启动并检查本机状态。以下命令中的路径替换为部署值。

```powershell
node sales-inbox/server.mjs --data-dir 'D:/sales/data' --config 'D:/sales/service.json'
Invoke-RestMethod 'http://127.0.0.1:3093/healthz'
```

网关启用后，打开办公 HTTPS 的 `/sales/team`。健康检查返回存储、调度器、同步器、飞书通道及模型配置状态。独立模式的录音转写接口返回 503，客户卡入口置灰。日志位于数据目录下的 `logs/workbench-YYYY-MM-DD[.序号].log`，按 UTC 日期保留最近 14 天，单文件上限 20 MiB。

停止前台进程后，在有计划任务注册权限的 PowerShell 下安装。 `-WhatIf` 可先验证参数。正式安装时输入指定 Windows 账号密码。任务在开机启动，失败后按一分钟间隔最多重试五次。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-service.ps1 -DataDir 'D:/sales/data' -Config 'D:/sales/service.json' -User 'DOMAIN\sales-workbench' -WhatIf
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-service.ps1 -DataDir 'D:/sales/data' -Config 'D:/sales/service.json' -User 'DOMAIN\sales-workbench'
Start-ScheduledTask -TaskName 'DSH Sales Workbench'
```

### 从 Harness 切换

1. 记录当前版本、账号、数据目录、网关证书和同步器工作目录。停止 Harness 内核心及其旧同步进程，确认团队 HTTPS 端口已释放，再保存数据与同步器状态的一致备份。
2. 用原业务数据目录启动独立服务。若仍沿用旧同步器文件位置，将 `workerHome` 指向它所在目录。若更换目录，在停写时迁入 `wecom-sync.config.json` 和 `wecom-sync.state.json`。核对健康检查、HTTPS、员工身份、采集回执和老板视图，再打开写入功能。
3. 在 Harness 启动环境设置 `DSH_SALES_CORE_URL=http://127.0.0.1:3093` 和 `DSH_SALES_CORE_PROXY_TOKEN`，再启动 Harness。Harness 使用原来的老板登录和侧栏。独立服务持有团队网关、工作台数据和后台调度。

### 回退

1. 停止 Harness 代理实例，停止独立服务和其计划任务。需要撤掉开机项时，运行 `scripts/uninstall-service.ps1`，也可先加 `-WhatIf`。确认独立监听和该服务启动的同步器已退出。
2. 核对原插件可读取切换后的 SQLite。回退到同一工作台版本的进程内模式时复用最新数据库。若移动过同步器文件，在停写时把最新检查点和配置带回原工作目录。
3. 从下一次 Harness 启动环境移除 `DSH_SALES_CORE_URL` 和 `DSH_SALES_CORE_PROXY_TOKEN`，用相同业务目录重启，核对旧扫码登录、办公网关和调度。若回退还涉及 C1 之前的代码，先留存新库，再按 C1 的备份与回执规则人工核对回填范围。

### 构建客户端

编辑 `sales-inbox/client-src/`，运行 `node scripts/build-client.mjs` 并提交生成的 `sales-inbox/client.js`。 `node scripts/build-client.mjs --check` 校验产物。Harness、团队静态页及员工包继续使用同一个 `client.js` 入口。
