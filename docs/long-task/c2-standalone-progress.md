# C2 独立工作台与大文件拆分验收

分支 `codex/workbench-phases-3-5`，基线 `af971cb`。Windows 上使用 Node v24.18.0。开工运行 `node --test tests/*.test.mjs`，134 项通过。服务端按飞书、企微主机环境、团队账号、客户、AI 分析、日报与通知、归档和接入检查逐段迁移，每段迁移后完整回归。客户端按 14 段逐次抽取，每次校验产物并完整回归。纯客户端拆分提交 `ca99c64` 的 `client.js` 与基线无差异。后续添加独立模式置灰、移除一个原有无动作的注销回调，最终产物 3133 行，原产物 3134 行。最长源码片段 371 行以内。插件入口由 1238 行降至 96 行。

独立模式拥有业务 HTTP、团队网关、调度器和受管同步进程。Harness 进程内模式保留原扫码，代理模式以 Harness 已认证的请求授权 `manager`，员工会话还是飞书账号会话。代理令牌用于限制独立服务本机管理员入口，需与 Harness 启动环境一致。独立模式默认由配置文件或环境提供模型凭据，默认跳过主机环境补齐。任务自检、独立服务和假同步器均在测试范围内停用真实采集。

## 变更文件

| 文件 | 内容 |
| --- | --- |
| `sales-inbox/index.js` | 注册 Harness 连接和旧 Web 路由，选择进程内或代理模式。 |
| `sales-inbox/core/index.mjs` | 装配存储、业务、路由、调度器和健康状态。 |
| `sales-inbox/core/routes.mjs` | 定义共用的路径、方法、传输和身份边界。 |
| `sales-inbox/core/http.mjs` | 使用 Web API 读限长请求体和创建标准响应。 |
| `sales-inbox/core/request-error.mjs` | 统一路由状态及已知业务错误。 |
| `sales-inbox/core/leads.mjs` | 提供客户读取、进线、生命周期、企微回写和跟进。 |
| `sales-inbox/core/archive.mjs` | 提供归档查询、主机采集、合并、摘要和导出。 |
| `sales-inbox/core/analysis.mjs` | 装配档案、核对与统一 AI 分析、队列。 |
| `sales-inbox/core/reports.mjs` | 装配日报、客户主表、飞书目标和接入权限检查。 |
| `sales-inbox/core/notifications.mjs` | 装配首响、消息提醒和员工采集状态。 |
| `sales-inbox/core/accounts.mjs` | 管理团队账号入口、企微登录设置和来源许可。 |
| `sales-inbox/core/team.mjs` | 提供团队静态页、员工 API、主机采集接入和企微登录回调。 |
| `sales-inbox/core/feishu.mjs` | 装配飞书 CLI、应用接入和知识库。 |
| `sales-inbox/core/feishu-oauth.mjs` | 实现带短时 state、PKCE 和原浏览器会话的飞书网页授权。 |
| `sales-inbox/core/connections.mjs` | 提供接入状态、同步器配置校验与保存。 |
| `sales-inbox/core/scheduler.mjs` | 集中管理四项运行任务，停机清理并等在途任务结束。 |
| `sales-inbox/core/wecom-daemon.mjs` | 复用 PID 防重，监控、重启并停止归属本核心的进程。 |
| `sales-inbox/core/wecom-environment.mjs` | 集中管理主机配置与既有 Windows 企微环境检查。 |
| `sales-inbox/node-http.mjs` | 转换 Node 请求、响应及多条 Cookie，限定本机来源。 |
| `sales-inbox/plugin-proxy.mjs` | 转发可信管理通道、员工 Cookie 和企微签名，返回可用性错误。 |
| `sales-inbox/harness-transcription.mjs` | 把经 Harness 鉴权的转写 API 请求交给已注册的录音工具。 |
| `sales-inbox/server.mjs` | 提供 CLI、业务 HTTP、团队网关及退出处理。 |
| `sales-inbox/service-log.mjs` | 按日与容量滚动日志，截断超长单条并保留 14 天。 |
| `sales-inbox/sales-team-gateway.mjs` | 沿用既有安全策略，独立模式启用飞书 GET 回调。 |
| `sales-inbox/sales-team.js` | 网页授权时显示飞书链接并复用轮询。 |
| `sales-inbox/sales-accounts.mjs` | 在独立团队页返回录音可用性，继续从原账户存储分配身份。 |
| `sales-inbox/chat-sync.mjs` | 允许核心注入主机归档的网络传输。 |
| `sales-inbox/feishu-reply-knowledge.mjs` | 从当前核心配置读取飞书知识节点。 |
| `sales-inbox/profile.mjs` | 支持将模型配置与 fetch 明确传入现有生成器。 |
| `sales-inbox/status.mjs` | 从当前工作目录与传输获取同步器和接入状态。 |
| `sales-inbox/wecom-sync.mjs` | 支持父服务传入回调端口及连接断开时退出。 |
| `sales-inbox/client-src/entry.js` | 客户端入口和 React 运行环境。 |
| `sales-inbox/client-src/styles.js` | 原销售工作台样式。 |
| `sales-inbox/client-src/shared.js` | 共享格式、图标、状态和请求函数。 |
| `sales-inbox/client-src/report-reviews.js` | 日报人工核对与客户档案组件。 |
| `sales-inbox/client-src/reports.js` | 客户主表和日报页面。 |
| `sales-inbox/client-src/customer-detail.js` | 客户详情、分级、证据和聊天嵌入。 |
| `sales-inbox/client-src/customer-list.js` | 客户列表、筛选、待认领和页面状态。 |
| `sales-inbox/client-src/desktop-onboarding.js` | 员工自动采集状态和桌面接入交互。 |
| `sales-inbox/client-src/connection-panel.js` | 接入检查、通知台账和连接引导。 |
| `sales-inbox/client-src/knowledge-and-accounts.js` | 飞书知识库及销售账号设置。 |
| `sales-inbox/client-src/archive.js` | 企微归档页面。 |
| `sales-inbox/client-src/settings.js` | 连接状态和企微设置。 |
| `sales-inbox/client-src/overlay.js` | 原悬浮卡实现。 |
| `sales-inbox/client-src/registration.js` | Harness 侧栏与团队渲染工厂注册。 |
| `sales-inbox/client-src/files.json` | 记录原浏览器作用域的拼接顺序。 |
| `sales-inbox/client.js` | 提交可供 Harness、团队页与同事版直接加载的生成产物。 |
| `scripts/build-client.mjs` | 零依赖生成或核对客户端产物。 |
| `scripts/install-service.ps1` | 以指定账号注册开机任务，配置失败自动重启及 `-WhatIf`。 |
| `scripts/uninstall-service.ps1` | 停止并撤销对应任务，兼容 `-WhatIf`。 |
| `tests/standalone-workbench.test.mjs` | C2 的独立监听、路由、认证、界面、日志与部署验收。 |
| `tests/fixtures/standalone-loopback-tls.json` | 仅用于回环 TLS 验收的自签名证书和测试私钥。 |
| `README.md` | 独立部署、切换、回退和客户端构建命令。 |
| `docs/long-task/codex-brief-C2-standalone.md` | 保留用户提供的 C2 任务说明。 |
| `docs/long-task/c2-standalone-progress.md` | 本次实施、变更与验证记录。 |
| `docs/long-task/workbench-phases-3-5-summary.md` | 四项任务的架构、数据流、配置和上线回退总结。 |

## 自动化验收

下列用例均位于 `tests/standalone-workbench.test.mjs`。原有 134 项测试文件未改动。

| 验收项 | 测试名 | 结果 |
| --- | --- | --- |
| 核心及传递依赖不导入 Harness、入口 ≤300 行 | `core dependency graph uses only built-ins and local workbench files and the plugin stays under 300 lines` | 通过 |
| CLI 参数、随机端口、启动日志及释放 | `standalone command line starts from the requested JSON and logs the allocated loopback port` | 通过 |
| 健康状态五项齐全、无凭据、四项定时器清零、端口释放 | `standalone health reports each subsystem, tracks all timers and releases the listener on stop` | 通过 |
| 证书验证、静态路径、员工 API、非白名单 404、来源限制、子网外 403、CSP、HTTPS 端口释放 | `standalone gateway preserves TLS, allowed employee routes, origin policy, subnet enforcement and CSP` | 通过 |
| 企微回调仅允许本机且核验签名、转写 503 | `standalone allows only authenticated loopback sync callbacks and explicitly disables transcription` | 通过 |
| PID 防重、并发重启、退出清理 | `the daemon reuses its PID, restarts once and stops its owned worker` | 通过 |
| 默认进程内插件及宿主转写工具调用 | `plugin defaults to an in-process core and only calls the Harness audio tool through its runtime` | 通过 |
| 代理老板身份、拒绝伪造身份、Cookie/同步签名、后端不可达 503 | `Harness proxy maps only admitted manager requests, preserves worker and session headers and handles unreachable core` 与 OAuth 集成用例 | 通过 |
| 状态防伪、过期、单次授权、PKCE、原浏览器防串用、会话结构、新账号与租户隔离 | `Feishu OAuth rejects wrong and expired state and issues the same account session as QR login` | 通过 |
| 客户卡录音按钮置灰 | `the standalone customer detail renders a disabled recording button with the 503 explanation` | 通过 |
| 日期、容量、单条截断和 14 天留存 | `service logger rolls by day and size, retains 14 days and truncates oversized records` | 通过 |
| 产物一致、Harness 和团队页注册分支 | `client build reproduces the committed script and works as both a Harness bundle and a team script` | 通过 |
| 计划任务脚本语法及参数 | `Windows deployment scripts parse and accept their parameters with WhatIf` | 通过 |

## 客户端入口依据

`runtime/package-lock.json` 锁定 `@deepseek-ai/dsh@0.2.1-rc.2`。从公共 npm registry 取出的相关 tarball 经 SHA-512 与锁文件核对一致。该版本的 `@deepseek-ai/dsh-web-frontend` 产物 `dist/assets/index-CN7NIWNw.js` 用普通 `script` 加载启动脚本。 `@deepseek-ai/dsh-cordis-client-runner/lib/client.js` 的 `evaluateClientHalf` 又把动态客户端代码交给 `new Function` 作为函数体执行。两条路径均无法直接解析静态相对 ES import。保留单文件注册形式和原有浏览器路由绝对路径动态加载。团队静态文件名及白名单继续沿用，新增的飞书回调仅在独立 OAuth 启用时进入白名单。

## 边界与上线前核对

- 本次没有访问真实业务数据和 3083，没有调用真实飞书、企微或 DeepSeek API，没有注册、卸载或启动 Windows 计划任务，也没有推送。应用和页面测试使用模拟 Harness 宿主、真实本机 HTTP/TLS、React 元素检查、假外部响应及临时合成数据。测试关闭监听并核对端口重绑。
- 当前仓库基线的「导入电话录音」按钮只选择 `phone` 标签，本地源码和锁定依赖均未找到现成的 `audio_transcribe` 实现。保留原插件界面路径，并按锁定工具运行时的 `get/execute` 契约验证了转写 API 的分发。真实 Harness 中该工具的注册范围、参数和录音转写需要在对应安装环境核对。
- 核对 HTTPS 证书、PFX 可读权限、办公网段与员工信任链，确认计划任务账号的登录权限、开机运行、实际重启行为和主机归档器所需的交互会话。核对飞书 HTTPS 回调、同一自建应用与企业租户映射，联调一台员工设备和老板的 Harness 侧栏。正式启用前另行验证飞书表原行、企微通知收件人与模型输出。
