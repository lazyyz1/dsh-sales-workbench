# C1 工作台存储和飞书应用直连验收

分支 `codex/workbench-phases-3-5`，基线 `028ee5c`。Node 24.18.0。开工基线为 119 项通过。验证使用临时合成文件与数据库、测试路由和注入的假 `fetch`。

## 存储和恢复

- 同一个工作台库包含 `customers`、`documents` 和原聊天及身份业务表。客户版本用来侦测过期更新，按负责人查询走索引。统一分析、日报批量确认与认领写入各自作为一个事务提交。上传回执在发请求前保留冻结版本，跨实例抢占写入时核对持久状态。
- 自动启动与 CLI 共用迁移实现。逐文件保存原字节和 SHA-256，并逐行核对目标库的数量及内容哈希后写标记。旧文件改名发生在提交前。持久恢复记录覆盖改名过程中失败以及进程退出的窗口。
- 原聊天库以同一个读取快照复制已知聊天与身份表，已认领客户进入 `customers`。上一轮留下的未落盘投影在同一次迁移事务中重放。通知、模型调用和采集状态各自的 SQLite 台账继续使用原库，它们的事件通过现有调度和防重机制续跑。

## JSON 去向

| 文件 | 去向 |
| --- | --- |
| `leads.json` | `customers`，按客户 ID 一行。 |
| `lead.json` | `legacy-lead/value` 留存单客原件。缺少 `leads.json` 时，另把有效单客写入 `customers`。 |
| `sales-grade-suggestions.json` | `sales-grade-suggestions`，按客户键。 |
| `communication-reviews.json` | `communication-reviews`，按业务日与客户键。 |
| `appointment-reviews.json` | `appointment-reviews`，按业务日与客户键。 |
| `diagnosis-reviews.json` | `diagnosis-reviews`，按业务日与客户键。 |
| `customer-dossiers.json` | `customer-dossiers`，按客户键。 |
| `customer-long-term-facts.json` | `customer-long-term-facts`，按客户键。 |
| `chat-workspace.json` | `chat-workspace`，保留绑定、分析、案例的有序数组，各顶层键一行。 |
| `chat-product-notes.json` | `chat-product-notes/value`，完整有序资料数组。 |
| `customer-master-sync.json` | `customer-master-sync`，按原行及版本化业务键。 |
| `customer-dossier-sync.json` | `customer-dossier-sync`，按原行及版本化业务键。 |
| `personnel-feishu-sync.json` | `personnel-feishu-sync`，保留日报及版本化业务键。 |
| `sales-accounts.json` | `sales-accounts`，按员工键保留绑定和会话。 |
| `sales-team-owner.json` | `sales-team-owner/value`，工作台设置的老板身份。 |
| `sales-wecom-login.json` | `sales-wecom-login/value`，工作台页面保存的登录配置。 |
| `customer-dossier-target.json` | `customer-dossier-target`，档案表设置与可随认领更新的原行保护及来源映射。 |
| `wecom-test-notices.json` | `wecom-test-notices`，历史演练通知。 |
| `daily-feishu-simulation.json` | `daily-feishu-simulation/value`，历史演练快照。 |
| `feishu-manual-test.json` | `feishu-manual-test/value`，历史演练快照。 |
| `sales-team-access.json` | 文件。部署人员维护监听地址、来源和证书。 |
| `sales-feishu-company.json` | 文件。部署人员维护公司租户及兼容登录身份。 |
| `sales-local-chat-sources.json` | 文件。部署人员维护许可的本机聊天来源。 |
| `wecom-sync.config.json` | 文件。独立企微同步器和工作台共享的部署配置。 |
| `wecom-sync.state.json` | 文件。独立企微同步器带锁维护的扫描检查点。 |

既有的 `*.before-business-events`、`feishu-manual-test.json.projection`、历史备份的 `manifest.json` 与 `cleanup.json` 是旧快照，留在原位置。SQLite 版首次编辑旧人工确认时额外保存 `before-business-events/<源文件名>`。新迁移备份下的 `manifest.json` 核对原字节和行数。`collection.config.json`、`collection-state.json`、`onboarding-state.json`、`wecom-client.json` 位于独立同事版设备，分别维护自动采集设置、游标、来源确认和客户端位置。`wecom-sync.config.example.json` 是源码模板，`wecom-callback.config.json` 是旧部署预留文件。`package.json` 和 `package-lock.json` 是项目与依赖清单。

## 飞书调用点

下表路径均位于 `/open-apis`。Base 路径前缀为 `/bitable/v1/apps/{base}/tables/{table}`。首次使用表结构时补读 `GET /fields`，以兼容字段名或 ID、单选值、日期与矩阵结构。应用模式的所有操作使用 `POST /auth/v3/tenant_access_token/internal` 获取凭证。

| 调用点 | 应用模式接口 |
| --- | --- |
| `index.js` · `callFeishu` 调用 `callFeishuCli` | Base 共用分发入口，按动作调用下列字段、查询或记录写入接口。 |
| `index.js` · `loadSalesKnowledge` 目录 | `GET /wiki/v2/spaces/{space}/nodes`。 |
| `index.js` · `loadSalesKnowledge` 关键词摘录 | `GET /wiki/v2/spaces/get_node`、`GET /docx/v1/documents/{id}` 和 `GET /docx/v1/documents/{id}/raw_content`。 |
| `index.js` · `createFeishuReplyKnowledge(callFeishuCli)`；`feishu-reply-knowledge.mjs` · `readFeishu` | `GET /wiki/v2/spaces/get_node`、`GET /docx/v1/documents/{id}`、`GET /docx/v1/documents/{id}/blocks`，保留正文段落锚点。 |
| `index.js` · `syncWeComLead` 查询同步键 | `POST /records/search`。 |
| `index.js` · `syncWeComLead` 回写联调表 | `POST /records` 或 `PUT /records/{record}`。 |
| `customer-master.mjs` · `lookup` | `POST /records/search`，按客户 ID 或同步键。 |
| `customer-master.mjs` · 上传的 `send` | `POST /records` 或 `PUT /records/{record}`。 |
| `daily-upload.mjs` · `fieldTypes` | `GET /fields`。 |
| `daily-upload.mjs` · `lookup` | `POST /records/search`，按统计日和销售同步键。 |
| `daily-upload.mjs` · 上传的 `send` | `POST /records` 或 `PUT /records/{record}`。 |
| `index.js` · `checkFeishu`，应用通道新增的接入检查 | `GET /fields`、知识库目录和文档只读接口。 |

接口结构参考飞书官方 SDK、开放平台文档和 CLI 源码。 [Base SDK](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/bitable/v1/resource.go) · [Wiki SDK](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/wiki/v2/resource.go) · [Docx SDK](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/docx/v1/resource.go) · [CLI Base 输出](https://github.com/larksuite/cli/blob/main/shortcuts/base/record_ops.go) · [通用错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code)

## 自动化验收

| 验收项 | 文件 | 测试名 | 结果 |
| --- | --- | --- | --- |
| 不同字段并发保留，同版本同字段后到 409 | `workbench-store.test.mjs` | `concurrent customer edits keep both fields and reject a stale expected version with 409` | 通过 |
| `storeLead` 只更新一行，WAL、外键、锁等待、索引，文档及客户一起回滚 | 同上 | `storeLead writes only its target row; documents and customer changes roll back together` | 通过 |
| 全部业务文件、备份、逐项哈希、模式校验、dry-run 和重跑不变 | 同上 | `dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency` | 通过 |
| 导入中途失败回滚，旧 JSON 字节原样，实际插件只读响应 | 同上 | `mid-import failure rolls back SQLite and starts the plugin with the original JSON readable and writes blocked` | 通过 |
| 文件改名失败补偿，进程终止后重试 | 同上 | `a failed rename restores every original byte and a killed migration can safely resume from its journal` | 通过 |
| 旧单客和上一轮未落盘的投影 | 同上 | `lone legacy customer and interrupted legacy identity projections migrate before the plugin serves traffic` | 通过 |
| 认领并入及故障回滚保持聊天、身份、客户和档案一致 | 同上 | `claims update customer, binding, chat and keyed documents in one workbench transaction` | 通过 |
| 缓存、共享取 token、提前五分钟续期、失效只刷新一次 | `feishu-api.test.mjs` | `caches the tenant token, shares acquisition, renews five minutes before expiry and refreshes once on rejection` | 通过 |
| 429 与业务频控、DNS 未发出、结果不确定时停重试 | 同上 | `backs off on HTTP 429 and Feishu frequency codes without retrying an uncertain send` | 通过 |
| token 最近失败状态及恢复 | 同上 | `marks a token failure as unsent, reports the attempt, and can obtain a token on retry` | 通过 |
| 字段分页、过滤、空结果、重复行标记、创建与更新形状 | 同上 | `adapts paginated fields, projected filtered records and create/update cells to the CLI contract` | 通过 |
| 节点、纯文本、关键词节选、块锚点与实际知识匹配 | 同上 | `adapts wiki nodes, raw keyword excerpts and paginated document block anchors for reply knowledge` | 通过 |
| 无凭据、完整凭据、显式 CLI 三条分支 | 同上 | `selects CLI without credentials or with explicit cli, and routes app credentials to the application adapter` | 通过 |
| 接入检查、两类权限提示、授权恢复 | 同上 | `connection checks expose token acquisition and resource permission hints and recover when access is granted` | 通过 |
| 应用通道建行成功后回执丢失，按同步键恢复原行 | 同上 | `app-mode versioned daily upload recovers a committed create by reading the original row, without sending twice` | 通过 |

已有人工事实测试改为从归档命名空间核对历史确认的负责人。已有统一分析测试从 SQLite 读自动评级历史和整批投影，保留原有比较。三个客户更新测试夹具由整数组保存换成单客回调，业务断言保留。

## 上线前核对

- 停止旧工作台与同步器，在获授权数据副本预览完整清单。核对企微身份迁移、客户数、所有者、历史回执、档案目标映射和源文件备份。身份迁移应在 C1 前完成。
- 在飞书发布并批准应用，配置表格协作者及高级权限、知识库成员和两个文档节点。从专用验收表确认应用能查回 CLI 先前可见的同步键，再验证创建、更新及回执。员工扫码登录继续走现有 Harness 流程。
- 本任务的验收范围是离线合成数据和假接口。真实租户授权、办公环境联调及生产部署待现场确认。
