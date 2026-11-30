# 人事工作台 Harness 插件

人事插件随 Harness Web 加载。首页、待办、花名册与离职同步、考勤、晨报、看板、资料库、模板、证明、备用金、飞书云文档和审核中心使用同一个 Node 进程。人事使用自己的飞书应用扫码登录，并按现有 SQLite v36 账号授权。看板由销售老板看板授权后直接调用人事提供方。

## 部署

本目录已包含 Node 后端、12 个人事浏览器模块、老板看板人事视图、文档依赖和员工名册空白模板。部署端使用 Node.js 24.9 或更新的 24.x 版本，并按销售仓库锁文件执行 `npm ci --prefix runtime`。人事构建使用 Harness `0.2.2-rc.3` 的工作区。Linux 隔离联验使用销售仓库锁定的 `0.2.1-rc.2`，覆盖入口、扫码、数据访问和文档授权回调。

- Linux 配置服务环境和 VPN HTTPS 访问后，重启 Harness 即可自动挂载。Boss Board 需要读取当前人事数据时使用进程内模式，并移除配置中的同名 HTTP 人事快照提供方。 [Linux 管理员部署步骤](../../docs/linux-cloud-deploy.md#人事工作台)
- Windows 初次验收使用独立 Harness profile、销售数据目录及人事 SQLite 一致性副本。配置下列路径后运行 `scripts/dev.ps1 -StrictAuth -ProfileDir <profile> -DataDir <sales-data>`。从启动链接进入 Harness 后打开 `/hr-workbench`。

统一 profile 加载本插件提供的人事入口。原 `archive.patch.yml`、Python 归档服务和签名快照服务属于原部署路径。正式切换时应先停止对同一个人事库写入的原服务和晨报调度，保存数据库及原密钥的一致性副本。销售与人事的 SQLite 各自独立。

## 配置

| 环境变量 | 用途 |
| --- | --- |
| `HR_WORKBENCH_NODE_DB` | 人事 SQLite v36 的绝对路径。 |
| `HR_WORKBENCH_KEY_FILE` | 原库的 Fernet 主密钥文件绝对路径。用于兼容现有考勤备注、花名册预览及晨报历史。 |
| `HR_LOGIN_FEISHU_APP_SECRET` | 原人事登录应用的 App Secret。由部署凭据存储注入服务进程。App ID 和租户读取原库的 `auth_binding`。 |
| `HR_WORKBENCH_IDENTITY_MAP` | 可选的人事角色 JSON 路径。使用显式飞书所有者授权的原库须保留该文件。 |
| `HR_FEISHU_ACCESS_DEPARTMENTS` | 可选 JSON 对象，键为飞书部门 Open ID，值为显示名称。允许权限管理员从获批部门选择账号。 |
| `HR_EHR_NODE_CONFIG` | 飞书人事读取配置 JSON 的绝对路径。配置 `tenantId`、`appId`、`appSecret`，使用同一公司的、获准读取飞书人事与部门信息的应用。生产文件应由服务账号独占读取。 |
| `HR_EHR_USE_HR_LOGIN_APP` | 设为 `1` 时可复用已获 EHR 权限的人事飞书应用。独立 EHR 配置优先。 |
| `HR_EHR_REMOTE_ATTACHMENTS` | 设为 `1` 后，有敏感资料权限的人事可查看已关联员工的飞书原件。读取仍受花名册设置中的人员范围约束。 |
| `HR_MORNING_REPORT_CONFIG` | 原晨报机器人 JSON 的绝对路径。默认读取 SQLite 同目录的 `morning-report.json`。配置缺失时仍可在站内预览。 |
| `HR_ATTENDANCE_WORKDAYS` | 保存排班之前的工作日，默认 `1-5`。 |
| `HR_WORKBENCH_PUBLIC_ORIGIN` | HTTPS 反代下的浏览器来源，例如 `https://office.example`。 |
| `HR_AI_WORKSPACE` | 专用人事会话目录的绝对路径。审核中心授权该目录中的会话后，可在同一 Harness 中使用人事审核工具。 |
| `HR_CLOUD_NODE_CONFIG` | 专用云文档应用 JSON 路径。包含 `tenantId`、`appId` 和 `appSecret`。 |
| `HR_CLOUD_USE_HR_LOGIN_APP` | 设为 `1` 时复用已获得云文档权限的人事登录应用及内存中的凭据。专用云文档配置优先。两项均未设置时，使用 `HR_EHR_NODE_CONFIG`。 |
| `HR_CLOUD_SYNC_CONFIG` | 原 `cloud-sync.json` 的绝对路径。默认读取人事库同目录。保存已批准的会话写回范围、后台读取范围及机器人。 |
| `HR_AI_KNOWLEDGE_SCOPES` | 复用原授权的明确文档权限。用户授权续期使用现有加密记录。 |
| `HR_CLOUD_GRANT_REDIRECT_URI` | 可选的飞书文档权限回跳地址，使用同一个工作台站点下的 `/hr-archive/api/hr-documents/authorize/callback`。需在飞书应用登记。 |
| `HR_AI_CONTRACT_TEMPLATE_ID`、`HR_AI_CONTRACT_TEMPLATE_VERSION`、`HR_AI_CONTRACT_COMPANY` | 专用入职合同的获批 DOCX、版本及签约主体。 |
| `HR_AI_CONTRACT_REQUIRED_FILES` | 可选的入职配套附件名称，以竖线分隔，最多三份。 |
| `HR_OCR_COMMAND` | 可选的 Tesseract 可执行文件绝对路径，需安装简体中文和英文语言包，用于票据照片。 |
| `HR_PDF_TEXT_COMMAND` | 可选的 Poppler `pdftotext` 绝对路径。默认使用插件内的 PDF 文本读取。扫描件和照片仍需 OCR。 |
| `HR_PDF_RASTER_COMMAND` | 可选的 Poppler `pdftoppm` 绝对路径，与 Tesseract 配合识别扫描 PDF。 |

人事角色文件可包含 `tenantId`、`accessOwners` 和 `hrBusinessActors`。原库使用飞书所有者管理角色时，`accessOwners` 列出管理者对应的 `access_accounts.actor_id`。原来通过部门获得业务权限的账号可核对后列入 `hrBusinessActors`。人事账号的禁用及角色版本在业务请求时校验。

人事和销售各自扫码并建立会话。人事扫码确认后，服务核对公司租户及原库中启用的飞书账号。用户升级后需从人事页面重新扫码。从未获分配的人事账号需先由管理员开通。花名册服务使用应用权限读取飞书人事数据，保留原 SQLite 中以租户和应用标识的关联。若更换飞书应用，先审查已有人员关联。读取范围遗漏的人员保留现有档案，请在具体员工记录确认离职状态和最后工作日。定时同步只在已人工验证的范围上运行。

经办账号在操作记录中只看到自己提交的事项和基础信息；授权人事可查阅详细审计。员工历史页遵循相同的范围。

权限管理员可用人事登录应用下的 Open ID 开通账号、调整角色或停用账号。保存权限变更时，受影响账号的会话立即失效。通讯录搜索仅供选人，新增账号须由管理员确认。权限管理保留至少一个启用的管理员。人事库、原密钥、配置和备份由运行服务的账户独占访问。

晨报沿用已保存的暂停、发送日和时间设置，发送历史继续负责去重。首次验收可将机器人配置的 `enabled` 设为 `false` 并预览。要验证真实投递，请使用专用验收群机器人，核对群内收到的内容及工作台回执。

老板看板按已有 `boss_board_person_links` 匹配销售人员与人事档案。人事快照只在公司范围且具有看板授权的请求下生成。该调用走进程内注册，配置独立快照签名密钥仅适用于原 HTTP 方案。

## 文档和审核

员工档案支持手工登记、补充资料编辑、Word 登记表预览后归档、作废影响核对及恢复。由飞书维护的字段保持由飞书同步。普通 Excel 导出隐藏受限字段，敏感导出需额外授权并登记审计。原 64 列模板可导入，错误行保留在待审批次中；修正后再审，或者明确跳过错误行。审核通过在一个事务内写入，档案版本变化时须重新生成批次。

飞书员工台账通过 `cloud-sync.json` 的 `ledger_intake` 配置目标关联 `link_id` 和 `fields`，其中 `fields` 将已关联的飞书字段 ID 映射到 `number` 及允许导入的普通补充字段。打开已关联台账的来源预览后可以生成审核单。每条记录必须使用唯一工号匹配现有档案，审核通过后才更新。

设置 `HR_AI_WORKSPACE` 后，Harness 注册对应的人事 AI 工作区。已授权的会话可查员工、合同摘要、考勤、待办、备用金和关联文档。查飞书知识库时使用当前人事账号授权的搜索权限。

资料库支持员工材料和办公资料的上传、查阅、分类、作废、恢复，以及以工号为目录的历史 ZIP 归档。模板保留版本、原件和批量下载。DOCX 与 XLSX 的打印预览通过 Harness Office Kit，PNG 和 JPEG 支持转换为打印用 PDF。在职和离职证明预览绑定当前人员与模板版本，确认后归档原件。

备用金使用分为单位记账，保存支出、补充、报销回款和调整。Excel 导入需要先核对差异，提交时校验台账和文件有没有变化。月结后的历史流水按关闭月份保护。

模板维护人可从 DOCX 模板菜单核对可填写字段，预览 Word 后发布新版本。人事审核人打开「人事 AI」工作区会话时，插件自动核对当前的人事登录和角色。当前会话可发起待办、考勤、Word 文档、专用入职合同、获批飞书表格写回及档案维护审核。业务变更在审核卡由人确认后执行，审核卡各自有确认时限。

飞书云文档支持普通文档、电子表格及多维表格。人事确认修改后，工作台先核对飞书原值，写入后回读，再推进本地快照。整条删除要求再次核对隐藏字段，回执不确定会暂停该目标的后续写入，直到人事在飞书原件核对。会话写回要求在 `conversation_sync.targets` 固定来源、表、视图、动作和字段。默认采用当前人事的飞书文档授权。显式设定 `conversation_sync.use_application_identity: true` 时，白名单内的会话操作使用工作台应用权限。两种方式均校验当前人事角色。

打开未过期的旧 Word 草稿，从预览页准备补录归档后进入审核中心。可填写允许编辑的空白字段或上传补填后的 DOCX。每次补录生成新预览，确认后归档该版本，旧预览随之失效。

入职合同由获批模板和签约主体控制。确认前预览 Word，并核对员工档案及配套附件。确认在同一事务写入档案、合同、附件和待签署记录。提交飞书花名册时，由人事下载并上传飞书的批量添加空白模板，再在工作台核对工号及档案字段后确认关联。

## 联验

销售仓库可运行 `node --test tests/linux-cloud-readiness.test.mjs` 核对插件扫描和网关配置。隔离联验使用临时 v36 库及模拟飞书响应。正式启用前，使用公司账号验证授权角色，查看花名册差异与离职日期，登记考勤并比对看板，核对证明归档与台账回款，再用验收群验证晨报投递。启用人事 AI 时，使用部署选定的 Harness 运行时和模型配置单独验收会话及人工审核。
