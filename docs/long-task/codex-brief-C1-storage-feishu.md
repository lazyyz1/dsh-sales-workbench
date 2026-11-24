# 任务 C1：业务数据从 JSON 迁到 SQLite + 飞书改用应用身份直连开放平台

你在 Windows 上工作，仓库是 DeepSeek Harness 销售工作台插件。工作目录是独立 worktree，分支 `codex/workbench-phases-3-5`。这个分支上已经完成首响通知、统一客户身份、自动采集与会话匹配、统一 AI 分析与日报自动化（见 `docs/long-task/` 下各任务的进度记录，请先全部读完）。Node 24，测试命令 `node --test tests/*.test.mjs`。开工前先跑一遍测试，记下基线数字。

## 背景：现在的问题

1. **存储**：客户在 `leads.json`，分级、三类核对、档案、长期事实、聊天工作区、上传回执、账号等各存一个 JSON 文件，代码里大量 `readFileSync` / `writeFileSync` 直接读写，每次保存都整文件重写（`index.js` 的 `load()` / `save()` / `storeLead()` 是读全量、改一条、写全量）。团队版多人同时操作时会互相覆盖。部分数据已经在 SQLite（`employee-wecom-chats.sqlite`、通知台账等）。
2. **飞书**：所有飞书操作（多维表格读写、字段列表、知识库读取）都通过 `callFeishuCli` 起一个子进程跑飞书命令行，`--as user` 用**老板个人的登录身份**，15 秒超时。老板飞书登录一过期，全员上传失败；每次调用都起进程，慢。

## 第一部分：统一 SQLite 存储

### 1.1 存储层（新建 `sales-inbox/store/` 目录）
- 一个业务库文件 `workbench.sqlite`，放在数据目录（`DSH_SALES_LAB_DATA`）。开启 WAL、`busy_timeout`、外键。
- 表设计以「改动最小、并发安全」为原则：
  - `customers(id PRIMARY KEY, owner_id, body TEXT(JSON), version INTEGER, updated_at)`，`owner_id` 建索引。
  - 通用文档表 `documents(namespace, key, body TEXT(JSON), version, updated_at, PRIMARY KEY(namespace, key))`，用来承载现有各个以对象键存储的 JSON 文件（每个文件一个 namespace，原来对象里的每个键一行）。
  - 如果某个 JSON 本身是数组或单个配置对象，按它的实际结构选择合适存法，在报告里说明。
- 提供仓储接口：`getCustomer(id)`、`listCustomers({ ownerId })`、`updateCustomer(id, mutate, { expectedVersion })`（事务内读-改-写，版本冲突抛 409）、`insertCustomer`、通用的 `doc(namespace).get/set/update/delete/entries`。所有写入在 `BEGIN IMMEDIATE` 事务里。
- 把现有 `createReviewData(file)` 这类「读整个 JSON 文件 / 存某个键」的工具改为基于 `documents` 表实现，**接口签名保持不变**，这样 grading、三类核对、档案、上传回执等模块不用改调用方式。
- `index.js` 的 `load()` / `save()` / `storeLead()` 改为基于仓储：`storeLead` 只更新一行；仍需要全量列表的地方用 `listCustomers()`。逐个检查调用 `save(全量数组)` 的地方，改成按客户更新，避免并发覆盖。
- 本机导入客户（`employee_chat_leads`）和上一轮的 identity 表：评估是否并入 `workbench.sqlite`。如果合并风险大，可以保留在原库，但要在报告里说明理由，并保证跨库操作的顺序和失败恢复是对的。

### 1.2 迁移
- 启动时检测：数据目录里有旧 JSON、没有 `workbench.sqlite`（或迁移标记未完成）→ 自动迁移：先把所有要迁移的 JSON 复制到带时间戳的备份目录，再在一个事务里导入，导入后逐条核对数量和内容哈希，全部一致才写迁移完成标记，并把旧 JSON 改名为 `.migrated`（不删除）。任何一步失败：回滚、保留旧 JSON 原样、插件继续用旧文件只读模式启动并打印明确错误，**不能半迁移**。
- 同时提供 `scripts/migrate-json-to-sqlite.mjs --data-dir <目录> [--dry-run|--apply]`，与自动迁移共用同一份代码，dry-run 输出每个文件的条数和将写入的 namespace。
- 迁移幂等：迁移完成后再次运行不产生任何变化。
- 必须覆盖数据目录中所有业务 JSON。请 grep 全部 `join(folder, '...json')`、`createReviewData(`、`readFileSync(` 等，列出完整清单和每个文件的去向。账号、会话、配置类 JSON（如 `sales-accounts.json`、`sales-team-access.json`、`wecom-sync.config.json`、`customer-dossier-target.json`）逐个判断：属于业务数据的迁入；属于部署配置、由人工编辑的保留为文件，并在报告里说明。

## 第二部分：飞书应用身份直连

### 2.1 飞书客户端（新建 `sales-inbox/feishu-api.mjs`）
- 用自建应用的 `app_id` / `app_secret` 换 `tenant_access_token`（缓存到过期前 5 分钟），直接调用开放平台 HTTP 接口，覆盖现在通过 CLI 用到的全部能力：多维表格的字段列表、记录查询（含过滤条件）、记录新建和更新（upsert 语义）、知识库节点与文档纯文本读取（`feishu-reply-knowledge.mjs` 和 `loadSalesKnowledge` 用到的）。具体用到了哪些，请从 `callFeishuCli` / `callFeishu` 的全部调用点逐一梳理，一个都不能漏。
- 错误处理：429 和频控错误码按退避重试；token 失效刷新一次；网络未连通、DNS 失败等能确定没发出的错误标记 `definitelyNotSent: true`，和现有 `versioned-upload` 的语义保持一致；接口返回业务错误码时带上中文提示。
- 输出结构适配：现有代码依赖 CLI 返回的结构（如 `record_id_list`、`data`、`fields`、`has_more`），新客户端返回**完全相同的结构**，让上层调用点不用改；适配写在 `feishu-api.mjs` 里并有测试。

### 2.2 切换
- 配置：环境变量 `DSH_SALES_FEISHU_APP_ID`、`DSH_SALES_FEISHU_APP_SECRET`，以及 `DSH_SALES_FEISHU_MODE=app|cli`。有应用凭据且未显式设为 `cli` 时用 `app`；否则保持现在的 CLI 方式，行为完全不变。
- `index.js` 里 `callFeishuCli` / `callFeishu` 改为按模式分发，调用点不改。
- 「接入检查」里显示当前飞书模式、应用 token 最近一次获取是否成功；`app` 模式下检测到多维表格或知识库无权限时，提示需要把应用加为多维表格协作者 / 知识库成员。
- 飞书扫码登录（`sales-feishu-login.mjs`，依赖 Harness 的 dsh-feishu 插件）本任务不动。

## 硬性约束

- 不要碰真实数据和服务：不读写 `D:\Documents\ChatGPT\拆解\`，不请求 127.0.0.1:3083，不调用飞书、企微、DeepSeek 真实接口。飞书客户端用注入的假 `fetch` 测试，假响应按开放平台文档的结构构造。
- 不改业务口径和页面功能，只换存储和飞书通道。
- 不 `git push`，不改其他分支。按功能分几次提交（存储层 / 各模块接入 / 迁移 / 飞书客户端 / 模式切换 / 文档），英文祈使句提交信息。把本说明复制到 `docs/long-task/` 一起提交。
- 不新增 npm 依赖（`node:sqlite`、`fetch` 足够），不大规模重排代码格式。

## 防偷懒要求（逐条做到）

1. 不留 `TODO`、`FIXME`、占位函数、`not implemented`、空 catch。完成后 grep 并贴结果。
2. 已有测试全部继续通过。存储换了以后，原来通过读 JSON 文件断言的测试，允许改成通过仓储断言，但**断言的业务含义不能变**，报告里逐条列出。
3. 每个验收项都有自动化测试，至少覆盖：
   - 并发：两个请求同时更新同一客户不同字段，两次修改都保留；同一字段并发、带 `expectedVersion` 时后到的得 409。
   - `storeLead` 只写一行（可以用计数或 `changes` 断言）。
   - 自动迁移：成功路径数量和哈希一致、旧文件改名 `.migrated`、备份存在；中途失败回滚且旧 JSON 原样不变、插件只读启动；二次运行无变化；dry-run 不写任何东西。
   - 数据目录里每一个业务 JSON 都被迁移（用一个包含全部文件的合成数据目录测试）。
   - 飞书客户端：token 缓存与刷新；429 退避；确定未发出时 `definitelyNotSent`；记录查询、upsert、字段列表、知识库读取的返回结构与 CLI 结构一致；`versioned-upload` 在 app 模式下照常完成「查回原行防重」流程。
   - 模式切换：无凭据时走 CLI，有凭据走 app，显式 `cli` 时走 CLI。
4. 最后完整运行 `node --test tests/*.test.mjs`，统计行原样贴出；沙箱跑不了就如实说明。
5. 更新 `README.md`（存储说明、迁移说明、飞书应用凭据配置和所需权限清单），在 `docs/long-task/` 新增本任务进度与验收记录。

## 报告格式（中文）

1. 提交列表 `hash 标题`。
2. 改动文件清单，每个一句话。
3. 验收对照表：每条 → 测试文件与测试名 → 结果。
4. 数据目录全部 JSON 文件清单 → 去向（迁入哪个 namespace / 保留为文件及理由）。
5. `callFeishuCli` 全部调用点清单 → 对应的开放平台接口。
6. 修改过的已有断言清单。
7. 完整测试统计行、TODO/FIXME grep 结果。
8. 没做完或有意不做的部分及原因、上线前需要人工确认的事项（应用权限、协作者设置等）。
