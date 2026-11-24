# F2 工作台设计还原验收

## 1. 提交

| 提交 | 页面 |
| --- | --- |
| `f21b925` | 客户、首响、待认领 |
| `d7325bf` | 会话、画像、回复、资料和复盘 |
| `00427e0` | 日报、团队 |
| `615cb35` | 设置及员工、管理员首次开通 |
| `759c99d` | 截图对照后调整、前端回归用例 |
| 本报告所在提交 | 任务说明、原始设计、截图、预览及验收脚本 |

## 2. 改动文件

| 文件 | 改动 |
| --- | --- |
| `sales-inbox/client-src/customer-list.js` | 客户、首响、待认领及页面状态 |
| `sales-inbox/client-src/customer-detail.js` | 分栏资料、跟进和会话挂载 |
| `sales-inbox/client-src/report-reviews.js`、`reports.js` | 日报、核对卡和团队 |
| `sales-inbox/client-src/workbench-shell.js` | 设置、员工开通、员工视角 |
| `sales-inbox/client-src/shared.js`、`styles.js` | 共用控件、原生颜色、窄屏 |
| `sales-inbox/workspace.js`、`workspace.css` | 聊天和右栏 |
| `sales-inbox/client.js` | 构建生成 |
| `scripts/preview-workbench.mjs`、`preview-workbench-data.mjs`、`preview-workbench-browser.mjs` | 本机预览、示例 API、浏览器自动化 |
| `tests/frontend-shell.test.mjs`、`tests/standalone-workbench.test.mjs` | 新增前端回归用例。旧录音测试补齐假 React hooks，保留原断言 |
| `docs/design/sales-workbench/`、`docs/design/screenshots/`、`docs/long-task/codex-brief-F2-design-fidelity.md`、本文 | 源稿、截图、任务说明及验收 |

## 3. 旧功能点 → 新位置

以下按改造前入口登记。核对结合浏览器、渲染测试及原组件调用。

| 旧入口 | 功能点 → 新位置 |
| --- | --- |
| 客户列表 | 刷新 → 页头<br>搜索客户、负责人、备注 → 搜索框<br>当前、初次跟进、跟进中、二次激活、已结束 → 筛选药丸<br>打开客户 → 行点击 |
| 首响 | 查看统计 → 顶部统计和人员明细<br>打开客户 → 等你回复和已首响行<br>我已回复、二次确认 → 等你回复和资料首响行<br>核对待匹配、认领确认、查看并确认历史关联 → 待认领或资料首响行 |
| 待认领 | 自动候选、并入候选、选择其他客户、建立客户并说明原因、忽略、取消 → 会话卡<br>全选、逐项勾选、批量并入 → 批量操作和会话卡<br>覆盖率 → 汇总下<br>导入存量、查看进度 → 导入提示 |
| 会话 | 返回、搜索、切换客户 → 会话列表<br>刷新、关联、预览候选、保存和调整关联 → 聊天头尾<br>选中、清除和证据跳转 → 时间线及底栏<br>窄屏聊天/分析切换 → 单栏导航 |
| 画像 | 生成和更新、切换历史、查看依据、跳消息、查看回复、看沟通分布并跳时段 → 画像、依据时间和折叠统计 |
| 回复 | 指定原话、生成/重生成、编辑与记住草稿、复制、历史、对话依据、飞书引用、打开参考案例 → 回复面板 |
| 复盘和案例 | 生成/重生成、历史、依据、提名、填写并校验业务结果、AI 生成案例、保存草稿、审核发布、撤回 → 复盘及案例库<br>销售只读已发布案例 → 回复里的案例库 |
| 客户资料 | 关闭、补录、撤销及取消撤销、记录跟进及渠道、分派、调整客资状态、编辑或清除/恢复评级和计划、联系限制和备注、初评/采用、分级历史、手动上传和回执、联调表重试 → 概览和跟进记录<br>查看聊天 → 聊天记录<br>查看/修正档案、清空/恢复自动整理 → 概览<br>跟进过程证据 → 跟进记录 |
| 日报 | 选日期、跳已有日期、退回今天、刷新 → 日期行<br>上传与回执、提交前逐项核实 → 页头和待确认<br>人工登记、修订、改判、撤销确认、查看历史和依据 → 待确认和已计入<br>有效沟通、预约、诊断分别核对、不同结论确认 → 核对卡<br>全部/待确认/系统筛选、人员汇总、统计口径 → 更多日报明细<br>到期和逾期、打开客户 → 到期与逾期待办 |
| 团队 | 团队日报及历史日期、统计口径、统计表、事项筛选、AI 核对、回执、到期待办 → 团队日报明细<br>飞书主表的选客户、上传（负责人）、重读、差异预览、业务字段候选、回执原行、历史、打开客户卡 → 飞书客户主表 |
| 设置 | 步骤切换、字段编辑、保存并检测、重检、复制、二维码、创建表格、创建/选择群 → 向导步骤<br>改角色、停用、解绑、重新绑定、转交 → 人员<br>目录和知识文档原文、重新读取 → 飞书知识库<br>切换 AI 判定方式、看一致率和限额 → AI 判定<br>查拦截详情、翻页 → 测试实例记录<br>下载、刷新、吊销及取消 → 我的采集<br>退出 → 左栏底部 |
| 接入检查和旧账号页 | 刷新客户、检测连接和归档、打开企微/选择安装位置/官网下载、采集、选择同步对象、同步或打开聊单、刷新通知和配置通道 → 接入检查<br>本机账号识别/补全/确认、采集进度、停止、重试、批量核对 → 同步企微<br>登录链接、应用配置和首位管理员 → 原销售账号入口 |
| Harness 其他入口 | 归档采集、选会话、JSON/CSV/HTML/MD 导出 → 原企微归档<br>连接状态/重新检查、企微配置保存/测试/一键连接/刷新 → Harness 既有入口 |

## 4. 截图与设计稿差异

`node scripts/preview-workbench.mjs` 启动预览。加上 `--screenshots --verify` 重现截图和浏览器验收。服务绑定 127.0.0.1 的独立端口，iframe 加载真实 React 渲染器、生成包、会话脚本和样式。外侧 Harness 框架来自 Sidebar 原稿。设计交付目录缺 `support.js`，预览实现了这组原稿使用的导入、条件、循环和插值，直接读取原稿的内联样式和示例。示例日期固定为 2026-11-24。桌面 1440 × 900，Sidebar 280 × 900，FeishuCards 960 × 640，窄屏 390 × 844。

| 页面 | 截图 | 对照差异 |
| --- | --- | --- |
| 客户 | [实现](../design/screenshots/Main.png) · [设计](../design/screenshots/reference-Main.png) | 页首采集药丸、搜索和客户行对齐。销售视角隐藏团队。保留「初次跟进」筛选。默认筛选按原规则排除二次激活和已结束。计划与预约状态按实际字段显示。 |
| 首响 | [实现](../design/screenshots/FirstResponse.png) · [设计](../design/screenshots/reference-FirstResponse.png) | 四个统计块、待回复及已首响区对齐。销售接口没有逐客户通知回执和下一档时间，显示可核对的状态。「核对对话」进入待认领或历史关联。底部仍可查人员统计和刷新。 |
| 待认领 | [实现](../design/screenshots/Claims.png) · [设计](../design/screenshots/reference-Claims.png) | 页首批量主按钮、汇总和候选卡对齐。增加覆盖率、逐项勾选和其他认领方式的折叠入口。接口返回最后活动时间，缺开始时间和首条问候字段。 |
| 客户详情 | [实现](../design/screenshots/Detail.png) · [设计](../design/screenshots/reference-Detail.png) | 左侧四区、AI 建议、六行资料及跟进表单对齐。当前页面留在弹窗背景中。原「渠道」及编辑、补录、上传等入口仍可用。消息数和建议按接口展示。 |
| 日报 | [实现](../design/screenshots/Daily.png) · [设计](../design/screenshots/reference-Daily.png) | 五项指标、日期药丸及页首上传按钮对齐。补充说明、查看全部证据、人工登记和日报明细使页面略高。已计入数量和昨日报送回执由接口提供。 |
| 团队 | [实现](../design/screenshots/Team.png) · [设计](../design/screenshots/reference-Team.png) | 四指标、待处理和七列表格对齐。增加采集断线、日报未交、首响汇总补充行，以及团队日报和客户主表入口。企微昵称缺失时显示绑定状态。平均首响按已回复数加权，样本为 5.9 分钟。 |
| 设置 | [实现](../design/screenshots/Setup.png) · [设计](../design/screenshots/reference-Setup.png) | 单层导航和字段、复制、检测、保存区对齐。左栏增加规定的其他管理员入口，并兼容旧接入检查和采集设备操作。截图 IP 使用保留的文档地址。 |
| 员工首次登录 | [实现](../design/screenshots/Onboarding.png) · [设计](../design/screenshots/reference-Onboarding.png) | 居中、黑色勾选、当前步骤黑框及安装说明对齐。底部提供重查状态、接入检查及退出。未完数和绑定信息随接口变化。 |
| 会话画像 | [实现](../design/screenshots/Workspace.png) · [设计](../design/screenshots/reference-Workspace.png) | 三栏、二乘二字段和画像卡对齐。中栏保留跟进时间线，内容可能需要滚动。同步时间缺失时明确标为最近消息时间。可归属的证据在条目内跳转，其余从「对话依据」查看。图表收在默认折叠的「聊天统计」。 |
| 会话回复 | [实现](../design/screenshots/WorkspaceReply.png) · [设计](../design/screenshots/reference-WorkspaceReply.png) | 原话、草稿、两个动作、理由和参考标签对齐。额外保留分析历史、原文摘录、全部依据和案例。选中原话自动滚动到气泡。 |
| 会话复盘 | [实现](../design/screenshots/WorkspaceReview.png) · [设计](../design/screenshots/reference-WorkspaceReview.png) | 三类点评、存案例、案例库对齐。复盘历史、依据、示范回复和重新生成仍可访问。展开案例可发布或撤回，销售从回复页查看已发布案例。 |
| 会话资料 | [实现](../design/screenshots/WorkspaceDetail.png) · [资料设计](../design/screenshots/reference-Detail.png) | 右栏显示同样六项字段，「查看全部资料」打开设计稿所示弹窗。现有设计稿仅有标签和弹窗，右栏所需六项由任务表指定。 |
| 管理员首用及销售设置 | [管理员](../design/screenshots/AdminFirst.png) · [销售](../design/screenshots/SalesSettings.png) | 沿用设置样式。管理员顶端提示并读取服务端完成状态。销售有我的采集、接入检查和退出。 |
| 深色及窄屏 | [深色](../design/screenshots/Dark.png) · [窄屏](../design/screenshots/Mobile.png) | 通过宿主变量注入验证深色。390 像素下会话用单栏切换，团队表可横滚。 |
| 老板看板、Harness 侧栏、飞书卡片 | [老板看板](../design/screenshots/reference-BossBoard.png) · [侧栏](../design/screenshots/reference-Sidebar.png) · [飞书卡片](../design/screenshots/reference-FeishuCards.png) | 看板预留，销售指标已落在团队。侧栏由 Harness 管理，飞书卡片属于独立交付范围。这三页仅截设计稿。 |

## 5. 新增测试

- 客户行计划优先、聊天说话人、旧消息字段、来源及系统备注。
- 会话标签和复盘角色限制、画像依据的归属和歧义。
- 资料各分区以及首响、等级、计划、补录、撤销、上传和电话记录。
- 日报建议、原话以及采纳和改判提交时的 `decision`、`aiVerdict`。
- 团队五种问题及实际跳转动作。
- 管理员及销售单层设置导航。
- 员工 action、完成切换工作台及只读预览。
- 管理员 `setupComplete=false` 先进入向导。

Edge 同时验证了首响确认、认领候选、原话定位、草稿恢复、案例保存/发布/撤回、日报核对和模拟回执、团队主表、只读员工预览及两类首次开通流程。另验证了深色和 390 像素布局。浏览器操作通过本机示例接口完成。

## 6. 命令结果

`node --test tests/*.test.mjs`

```text
ℹ tests 210
ℹ suites 0
ℹ pass 210
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 17464.5531
```

`node scripts/build-client.mjs --check` 退出码 0，无输出。实现、测试与预览脚本里的待办标记检索无匹配，`rg exit=1`。接口的 `todo` 是有效状态值。`git diff --check` 通过。

## 7. 待完成和范围边界

- 录音导入依赖 Harness 的 `audio_transcribe`。当前仓库只有工具转发接口，缺少文件上传及工具参数约定。独立模式按能力位禁用按钮，电话沟通仍可从跟进记录录入。录音上传、转写和结果写回未完成。
- 开通验收到工作台挂载之后。绑定前仍由 F1 负责的登录页接管。旧桌面桥接缺新开通接口时沿用接入页。F1 action 用同形示例验证过，实际登录和 F1 联调未覆盖。
- 旧草稿缺目标消息 ID 时沿用其草稿内容，引用卡需要可核对的原话。当前画像接口提供分析级依据，无法归属到单条结论的依据可在折叠区查阅。
- 老板看板为原稿预留范围。Harness 侧栏、飞书卡片、登录绑定、采集助手和后端业务逻辑沿用原实现。全部提交在本地分支，验收未连接真实企微、飞书或模型。
