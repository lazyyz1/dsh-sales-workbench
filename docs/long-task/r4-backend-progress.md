# R4 后端提交与验收

## 1. 提交列表

| 提交 | 功能 |
| --- | --- |
| 3387df7 | Windows 采集包测试使用系统 tar |
| f389907 | 加密配置和测试实例拦截 |
| 9b78ea1 | AI 影子判定、人工复核、调用预算与熔断 |
| f61247f | 设置向导、员工引导、接口接入和日报首响 |
| bc1e658 | 3083 升级、恢复和测试实例启动器 |

技术说明、接口约定和上手指南随文档提交一起交付。分支为 codex/redesign-v2，基线 1242542。

## 2. 改动文件

| 目录 | 文件 |
| --- | --- |
| sales-inbox | ai-review.mjs、ai-shadow.mjs、appointment-review.mjs、business-facts.mjs、communication-review.mjs、customer-analysis.mjs、customer-master.mjs、daily-upload.mjs、diagnosis-review.mjs、feishu-api.mjs、feishu-notify.mjs、feishu-reply-knowledge.mjs、index.js、personnel-preview.mjs、profile.mjs、sales-accounts.mjs、sales-daily.mjs、sales-feishu-login.mjs、sales-grading.mjs、sales-team-gateway.mjs、sales-wecom-login.mjs、sandbox.mjs、status.mjs、versioned-upload.mjs、wecom-contact-api.mjs、wecom-notify.mjs、wecom-sync.mjs、workbench-config.mjs |
| sales-inbox/core | accounts.mjs、analysis.mjs、collector-routes.mjs、connections.mjs、feishu-oauth.mjs、feishu.mjs、index.mjs、leads.mjs、notifications.mjs、r4-routes.mjs、reports.mjs、routes.mjs、setup-tables.mjs、setup.mjs、staff-qr.mjs、team.mjs、wecom-daemon.mjs、wecom-environment.mjs |
| 存储和脚本 | sales-inbox/store/index.mjs、scripts/dev.ps1、scripts/start-sandbox.ps1、scripts/upgrade-3083.mjs、.gitignore |
| tests | collector-r3.test.mjs、customer-analysis.test.mjs、r2-notifications.test.mjs、r4-model.test.mjs、r4-setup.test.mjs、r4-upgrade-sandbox.test.mjs |
| 文档 | README.md、docs/long-task/codex-brief-R4-setup-staging.md、r4-api-contract.md、r4-owner-quickstart.md、r4-backend-progress.md、workbench-phases-3-5-summary.md |

## 3. 验收对照

| 项目 | 验收 |
| --- | --- |
| 会话与权限 | r4-setup 验证团队 customers 和 Harness session-info、管理员 403、未登录 401、R1 未绑定门禁、no-store 与 JSON 结构。 |
| 六步设置 | r4-setup 验证保存、密钥空值保留、重启取加密配置、配置只导一次、环境变量覆盖、每步检测成败、20 秒响应上限、84061 和出口 IP、自动建表和补字段、错误类型提示、群列表与选择。员工链接的两个二维码矩阵与独立编码器逐格一致。 |
| 沙箱和员工 | r4-setup 和 r4-upgrade-sandbox 验证按管理员权限读取记录、翻页、读及模型开关、写拦截和凭据遮盖。独立服务启动真实同步子进程，子进程把企微读拦截写到同一日志。员工状态从有效设备取最近 10 分钟的成功记录。 |
| 升级和恢复 | r4-upgrade-sandbox 验证部署覆盖文件、备份、注入发布故障后恢复、手动回滚和重复 apply 字节一致。实际副本结果见第 6 节。 |
| AI 和日报 | customer-analysis、r4-model 和 r4-setup 验证建议与事实、置信度和来源、采纳与改判、分类型一致率、启用日边界、500 次默认额度、30 分钟熔断。日报首响与人员汇总沿用 R1–R2 回归。补齐飞书日报字段后，后端启用五项首响字段写入。 |
| 启动及 Windows | 复制启动脚本的测试覆盖源文件、目录层级和重复启动保护。实机从固定依赖启动 Harness 测试实例，团队页 HTTP 200，Cache-Control 为 no-store。Git Bash 运行 collector-r3 的 13 项全通过。 |

建 Base 和补字段使用飞书自建应用接口。应用需获得相应权限，已存在的 Base 需向应用授权。通知的发送检测会提交一条明确标示为检测的群消息。 [飞书应用建 Base](https://open.feishu.cn/document/uAjLw4CM/uMzNwEjLzcDMx4yM3ATM/call-a-server-api-base-example/development-steps) · [飞书建表和建字段](https://open.feishu.cn/document/agile-project-cycle-management-based-on-bitable/introduction) · [飞书发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)

## 4. 旧配置收拢

| 来源 | workbench_config 分区 |
| --- | --- |
| wecom-sync.config.json | worker，包含客户联系凭据、同步间隔、回调、通知、日报和可信 IP |
| sales-wecom-login.json | login，包含 AgentId、自建应用 Secret 和绑定回调 |
| sales-feishu-company.json | company，包含公司租户标识 |
| sales-team-access.json | gateway，包含团队地址、端口和既有证书配置 |
| customer-dossier-target.json | dossier，包含原客户表、字段版本、会话映射及字段设置 |
| deployment-overrides.local.mjs | feishu，包含 Base、客户与日报表、知识库及产品和原则节点。升级从指定旧插件目录读入部署对象 |
| DSH_SALES_FEISHU_* 和 DSH_SALES_LARK_CLI_JS | feishu。对应环境变量继续覆盖存储值 |
| 已有独立飞书 OAuth 配置 | oauth。Harness 既有凭据读取路径兼容，旧配置页新保存的登录凭据写入 loginFeishu |
| DEEPSEEK_API_KEY、SALES_PROFILE_MODEL | model。Harness 首启可导入本地已有的模型密钥 |
| DSH_SALES_SANDBOX、DSH_SALES_SANDBOX_ALLOW_READS、DSH_SALES_SANDBOX_ALLOW_MODEL | sandbox，三项都可由部署覆盖 |

配置分区用 AES-256-GCM 加密。当前 Windows 服务账号使用 DPAPI 保护主密钥，Linux 使用权限 600 的本机文件，也支持由部署注入主密钥。备份中的既有原文件保留原始字节，便于恢复。同步检查点与业务配置有独立用途，检查点继续记录同步断点。

## 5. 测试实例拦截出口

| 出口 | 覆盖 |
| --- | --- |
| 飞书表格 | 客资和日报上传、进线写表、SDK 新建 Base、建表、补字段、增改记录、CLI 写表 |
| 飞书消息 | 梯度和其他业务提醒、更新卡片、检测消息、建播报群、模型熔断提醒 |
| 飞书读取 | 应用令牌、扫码与 OAuth 请求、企业信息、群和通讯录、多维表格、知识库、文档、CLI 读取。默认拦截 |
| 企微写出 | 应用消息和出口上的企微写操作 |
| 企微读取 | 管理同步进程、存量检查或导入、事件详情、令牌、客户列表、成员查询及扫码绑定。默认拦截 |
| DeepSeek | 统一分析、回复与复盘、案例草稿、设置检测，受 allowModel 和每日额度约束 |
| Harness 录音转写 | 测试实例禁用其独立工具入口 |

表格上传和消息发送在申请远端令牌或查回前记录写入意图。日志保留业务字段和消息体，隐藏凭据和授权码。测试实例后台调度继续运行。默认读开关会阻止发现新远端数据，独立设备和本地任务仍可使用既有采集处理。

## 6. 真实数据临时副本演练

| 项目 | 数量 |
| --- | ---: |
| dry-run / 首次 apply / rollback / 恢复后 apply / 重复 apply | 1 / 1 / 1 / 1 / 1 |
| 无关联 dry-run 的人员 / 未登录 | 4 / 2 |
| 无关联 dry-run 的已验收映射 / 规则匹配 / 待认领 | 2 / 0 / 136 |
| 应用前旧人员键 / 应用后人员 / 未登录 / 缺少可验证企微标识 | 4 / 3 / 1 / 3 |
| 客户卡 | 249 → 111 |
| 企微客户 | 111 → 111 |
| 本机会话 / 已验收映射 / 规则匹配 / 待认领 | 138 / 2 / 69 / 67 |
| 匹配率 | 71 / 138，51.45% |
| 聊天消息 | 1,443 → 1,443 |
| 活动 JSON 条目 / SQLite 行合计 | 203 → 6 / 1,864 → 2,011 |
| 可读取的存量同步检查点 / 旧插件部署覆盖文件 | 0 / 0 |
| 本地核心请求 / 客户列表 / 客户卡 | 9 / 111 / 1 |
| 日报行 / 首响行 / 向导步骤 / 检测项 | 3 / 3 / 6 / 3 |
| 本次检测拦截 / 调度任务 / 验收错误 / 外部业务请求 | 1 / 4 / 0 / 0 |
| 回滚文件 / 回滚哈希差异 / 再次重复 apply 哈希差异 | 19 / 0 / 0 |
| 原始副本核对文件 / 哈希差异 | 27 / 0 |

## 7. 已有测试调整

- r2-notifications 的启用时刻断言改为读取 SQLite 配置。回调场景的配置夹具改用同一加密存储，回调和发送相关断言沿用原判定。
- collector-r3 的解包命令使用系统 tar.exe，已有断言保留。
- customer-analysis 的夹具增加 R4 场景，已有自动写入单元测试沿用原设置。

## 8. 测试及扫描

Node.js 24.18.0，基线 183 项通过。node --test tests/*.test.mjs 的最终输出如下。

~~~text
ℹ tests 196
ℹ suites 0
ℹ pass 196
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 17189.1495
~~~

变更的 56 个代码和测试文件扫描 TODO、FIXME、not implemented 与空 catch，rg 退出码 1，命中 0。git diff --check 和生成客户端一致性检查通过。

## 9. 用户测试步骤

使用指南中的 PowerShell 命令启动测试实例。老板登录后依次打开客户列表、客户卡、日报、首响及向导检测。检查沙箱记录中的目标、动作、分页和请求内容。预演 3083 时，保留 apply 给出的备份路径，停测试实例后回滚，再应用一次。 [老板上手指南](r4-owner-quickstart.md)

## 10. 接口差异和现场验收

- 自动建群增加显式的 create-group 动作。list-groups 保持只读，成功时返回约定的 groups 字段。
- 飞书 HTTPS 回调显示 warn，提示登记回调并用一次真实登录核验。Harness 默认沿用无需公网回调的飞书扫码。平台登记、域名连通、可信 IP 与实际租户权限需在部署验收中核对。 [飞书重定向配置](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)
- 拦截记录遮盖密钥、令牌和授权码。员工引导在待绑企微时仍可读取，customers 保留 R1 的 409 并附会话字段。采集助手下载使用既有 HTTPS 约束，默认回环启动器适用于老板本机测试，员工配对使用配置了团队 HTTPS 的测试实例。
- 现有确认动作的 decision 口径保留，预约和诊断的既有正向值分别对应建议中的 ready 与 completed。统计按同一影子期间的判定版本去重，四个类别都存在人工复核且达到阈值后才自动转入自动写入。
- R1 在隔离工作目录内先对 JSON 建立 SQLite，再重写人员引用和客户身份。最终切换发生在整体核验后。真实副本只有本地业务数据，旧部署覆盖对象用合成夹具核验，缺失的外部存量保留待核状态。
- 本次交付后端和文档，页面由并行分支负责。client-src 和生成的 client.js 变更为 0。提交保留在本地。
