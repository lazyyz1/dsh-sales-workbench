# 销售工作台第 4 批 · 下线本机企微聊天采集

基准为 `integration/sales-rebuild` 的 `3a039ba`，Windows，Node v24.20.0。既有线上数据和安装设备未接触。本次验证使用临时库、合成消息及测试平台。改动留在工作区，未提交、部署。

## 验收结果

全量 1165 项，通过 1122，失败 40，跳过 3。相对改动前的同环境失败名新增 **0** 项。相对桌面清单仍有 **23** 项清单外失败，逐名结果见下文。两种比较使用各自的口径。

| 检查 | 结果 |
| --- | --- |
| Work Pulse | 单跑 `tests/wp-*.test.mjs`，53/53 通过，零跳过。包含 Windows 打包、解压、包验证和不绑定销售设备的实际启动，及 agent、Core、设备桥接和 UI 用例。 |
| 前端 | 桌面及移动客户端均已重新构建，两个 `--check` 均通过。归档历史页面保留会话和正文；客户页保留上传截图。 |
| standalone | HTTP 服务通过 `/healthz` 核对完整 timer 清单、逐项间隔、停止及端口释放。分别触发行为抽查和录音清理，两项断言均通过。Linux 配置另测 `wecom-api-sync`，实际触发轮询。 |
| 通知、总表、日报 | `notifications` 承载跟进到期通知；`ai-table-fill`、`ai-table-basics`、`daily-upload`、`screenshot-cleanup` 继续调度。到期、逾期、分配、转交、可信 IP 保留。日报夹具在截点前无写入、截点后同一员工写入一次，重跑无重复。 |
| preflight | 当前提交的 `deploy/linux/preflight.sh` 没有销售采集 ZIP、签名清单或设备配对要求，沿用现有脚本。三个 bundle 构建检查及两个插件的 package/patch 文件检查已通过。使用无安装包的临时目录直接执行脚本内嵌 Node 校验，Core 和 proxy 均成功。Windows 不能执行完整 Linux 主机检查；Git Bash 的 `-n` 单独尝试遇到 `CreateFileMapping / Win32 error 5`。没有启动 systemd 或验证生产配置。 |

## Work Pulse 依赖清单

先按 `scripts/build-collector.mjs` 的 pulse-only 打包清单、包内 import 和 Windows 启动脚本梳理依赖，再抽取档案服务并移除销售部分。

- 保留 `collector/main.mjs` 的包验证、发布签名验证、读取 Pulse 设置和调用 `runStandalone`，`device-storage.mjs` 的 DPAPI 适配及包内相对路径转发，`windows/pulse-standalone.ps1` 与 `pulse-menu.ps1`，以及插件的 agent 脚本和 contracts/protocol。旧 `sales+pulse` 参数仍可用，保留其 Pulse 状态子目录，两个模式都保留包验证，Windows 夹具删除必须的 Pulse 采样脚本后验包失败。新包只含 Pulse；默认模式是 `pulse-only`。
- 保留 `collector/zip.mjs` 的 ZIP 生成、通用追加条目和 Windows 启动器，`release-signature.mjs` 的签名/验签，`protocol.mjs` 的版本、哈希、大小限制和版本比较，`pinned-https.mjs` 和 `update.mjs`。移除了向销售安装包注入设备配置和验证 WeComArchive 的代码。
- 保守保留 `collector/windows/package.ps1`。其中含 Windows 包升级、版本切换、进程处理与回滚，以及旧销售安装树的识别。当前打包清单只打入 pulse 开头的 PowerShell 文件，不将该工具放进新包。
- `employee-collection-status.mjs` 只保留 Work Pulse 已有调用方使用的 `createEmployeeCollectionStatus(...).list(...)`，按租户和员工归集 Pulse 设备。已删除采集状态写入、心跳、工作时间新鲜度和销售设备查询。独立 Pulse 路由、数据库和发布配置保持原有路径。另外用临时 Ed25519 密钥从 CLI 打包签名、校验 ZIP 哈希并暂存更新；篡改版本被拒绝。用两张临时证书实际验证新旧 CA/SPKI 同时放行、错误 pin/CA/主机名拒绝。M3 的两个共用工具用例在改前和改后全量中仍失败，分别在启动 Git/openssl 和启动 CLI 子进程时中断。上述独立实测均走相同实现，未覆盖或抹去全量中的失败记录。

## 截图、档案、历史读取与认领

- 独立模块 `sales-inbox/modules/dossier-queue.mjs` 负责 queueDossier、待处理任务、代次保护、完成/重试、投影修复及画像多文件事务提交。截图确认与证据服务传入原事务的 DB 句柄，报错可以一并回滚。档案工人和报表服务使用独立队列。抽出后先单跑截图服务 25/25 通过，再删除旧写入实现。
- `local-wecom-chats.mjs` 保留历史汇总、正文、修订指纹、旧库导入客户、认领事件及每人最近消息时间。只读旧 JSON 模式仍去旧 employee-wecom-chats.sqlite 读取。删除启动时清理 ignored 会话历史的动作。旧归档链接、确认过的客户归属和旧画像继续参与读取。
- `first_backfill_messages` 存 batch/owner/lead/conversation/id，不含正文。正文来自 `local_chat_messages`。旧库整合迁移清单补入索引表；本次没有运行任何业务库迁移。回归用例预置历史正文及其首次补齐索引，真正确认截图，通过聊天工作区读取“之前的消息、新截图”的顺序，并检查档案到期时间。
- 删除未绑定客户的会话建议、认领和调绑，聊天工作区过滤 unclaimed- 人员关联会话。工作账号与客户进线继续使用 `employee-wecom-accounts.mjs`、`unclaimed_wecom_accounts`；多账号归属、管理员绑定/解绑、待认领客户忽略与恢复仍有独立测试。
- 日报 `dailyAllowed` 先检查 pauseDaily，再检查人员资格；未认领、移出销售、停用、离职、占位不出日报。移除对设备证据覆盖和首次整理状态的等待。日期截点、运维暂停、上传重试和人工锁定继续使用原有规则。

## 下线路径与停用协议

| 原入口 | 现在的行为 |
| --- | --- |
| POST collector-device，action=policy | HTTP 200，enabled=false、backfill=false、circuitOpen=true、circuitScope=company、circuitReason=公司已停用桌面采集；客户端报告已熔断时回 circuitAcknowledged=true。无需查设备凭据。 |
| 配对、claim、verify、上报、onboard、批次、手动同步、解除熔断、信任账号、放行版本等旧请求 | HTTP 409，code=COLLECTOR_DISABLED，提示公司已停用桌面采集。旧 local-wecom、local-wecom-onboarding、collection-status 和桌面引导也返回停用结果。 |
| GET collector-device（更新查询/下载），collector?download / ?installer，download、prepare-install、release | HTTP 410。旧内网安装监听器只在原有效 LAN 配置下应答，/install 与 /install/download 返回 410。Work Pulse 有独立的打包、启动与路由。 |
| first-backfill、first-backfill-team、customer-claims、聊天工作区 bind 与候选预览 | 移除业务处理、网关白名单或候选读取。已绑定的历史会话通过原授权路径读取。 |

设备协议停用由服务端合成响应，不需要部署新的助手才能收到公司级熔断。在隔离回环端口分别用 GET 和 HEAD 请求 /install、/install/download，四次均返回 410。未操作销售电脑。

- 删除本机读取、归档启动、批处理、设备验证、历史补齐验收和管理动作；删除 claims-auto、collector-after-cutoff、first-backfill。Windows 自检不再启动企微、改目录联接、删除归档令牌或清理原归档。
- 移除 collection-stale、collector-circuit-open、first-import-ready 的计划、发送及对应卡片，旧 outbox 历史行留存。设置不再提供电脑与同步、员工安装检查、collectorMode、dailyCollectAt、catchupMissedDay。通知 workHours 用于新客分配。
- 移除销售端 CollectionPill、FirstCollectionBanner、BackfillCard、团队补齐、设备管理、连接本机引导、待认领会话页，以及工作区同步电脑选择、关联与调整关联。公司设置和悬浮连接状态也去掉归档器，避免把已退役的服务判成企微连接故障。`retiredCollection` 已删除。部署示例不再提供销售采集签名变量，办公室管理员页移除采集电脑栏。
- 账号改绑、岗位移除与离职仍执行人员和登录凭据撤权。历史 collector-devices 文档和 employee_chat_device_sources 留存，不参与配对、写入、日报或状态判断。

### 删除的工作区文件

- `mobile-client/dist/assets/app-1e085d2b.js`
- `sales-inbox/client-src/desktop-onboarding.js`
- `sales-inbox/collector-devices.mjs`
- `sales-inbox/collector/account-check.mjs`
- `sales-inbox/collector/archive-onboarding.mjs`
- `sales-inbox/collector/archive-runtime.mjs`
- `sales-inbox/collector/assistant.mjs`
- `sales-inbox/collector/automatic-collection.mjs`
- `sales-inbox/collector/batches.mjs`
- `sales-inbox/collector/collection-hours.mjs`
- `sales-inbox/collector/schedule.mjs`
- `sales-inbox/collector/windows-wecom.mjs`
- `sales-inbox/collector/windows/install.ps1`
- `sales-inbox/collector/windows/release-orphan.ps1`
- `sales-inbox/collector/windows/start.ps1`
- `sales-inbox/collector/windows/tray.ps1`
- `sales-inbox/collector/windows/uninstall.ps1`
- `sales-inbox/first-backfill.mjs`
- `sales-inbox/hide-archive.ps1`
- `sales-inbox/setup/employee-harness/archive-messages.mjs`
- `sales-inbox/setup/employee-harness/archive-onboarding.mjs`
- `sales-inbox/setup/employee-harness/archive-runtime.mjs`
- `sales-inbox/setup/employee-harness/automatic-collection.mjs`
- `sales-inbox/setup/employee-harness/batches.mjs`
- `sales-inbox/setup/employee-harness/bridge.mjs`
- `sales-inbox/setup/employee-harness/chat-sync.mjs`
- `sales-inbox/setup/employee-harness/check-office.mjs`
- `sales-inbox/setup/employee-harness/client.js`
- `sales-inbox/setup/employee-harness/collection-hours.mjs`
- `sales-inbox/setup/employee-harness/cordis.patch.yml`
- `sales-inbox/setup/employee-harness/hide-archive.ps1`
- `sales-inbox/setup/employee-harness/launch-employee.ps1`
- `sales-inbox/setup/employee-harness/local-onboarding.mjs`
- `sales-inbox/setup/employee-harness/package.json`
- `sales-inbox/setup/employee-harness/protocol.mjs`
- `sales-inbox/setup/employee-harness/team-origin.mjs`
- `sales-inbox/setup/employee-harness/windows-wecom.mjs`
- `sales-inbox/setup/employee-harness/使用说明.txt`
- `sales-inbox/setup/employee-harness/打开同事版.cmd`
- `sales-inbox/setup/install-bootstrap.ps1`
- `scripts/build-employee.ps1`
- `scripts/first-import-orchestrator.mjs`
- `scripts/rehearse-collector-matching.mjs`
- `tests/automatic-collection.test.mjs`
- `tests/collector-daily-circuit-breaker.test.mjs`
- `tests/collector-r3.test.mjs`
- `tests/customer-claims.test.mjs`
- `tests/first-backfill.test.mjs`
- `tests/local-wecom-onboarding.test.mjs`

### 从原模块移除或移出的具名函数

以下逐文件对照基准提交的具名函数声明。档案排队、完成状态和画像提交已移入 dossier-queue；打包和历史读取仍在上述保留路径。

| 原模块 | 函数 |
| --- | --- |
| sales-inbox/chat-grading.mjs | `backfill` |
| sales-inbox/chat-sync.mjs | `archiveSummary`, `assertEnabled`, `callApi`, `collectNow`, `computeFollowStat`, `ensureServer`, `escapeForSingleQuoted`, `exportArchive`, `hideArchiveWindow`, `isServerUp`, `launchArchive`, `mergeIntoLeads`, `normalizeName`, `readAccessToken`, `runCollection`, `syncChats` |
| sales-inbox/client-src/connection-panel.js | `CollectorManualSync`, `SalesSetupPanel`, `checkConnection`, `collectorChoices`, `readSetupStatus`, `refresh`, `syncCollectorDevice`, `synchronize` |
| sales-inbox/client-src/customer-list.js | `BackfillCard`, `CollectionPill`, `CollectorPanel`, `CustomerClaims`, `EmployeeWorkbenchStatus`, `FirstCollectionBanner`, `FirstImportReport`, `TeamBackfill`, `act`, `batchCustomer`, `bulkAttach`, `bulkIgnore`, `collectorRequest`, `request`, `resolve`, `retry`, `run`, `runAction` |
| sales-inbox/client-src/desktop-onboarding.js | `DesktopWeComOnboarding`, `refresh`, `request`, `run`, `useAutomaticCollection` |
| sales-inbox/client-src/workbench-shell.js | `CollectorDownloadLink`, `actionUrl`, `collectorDownloadUrl`, `currentCollectorDevice`, `onboardingAction`, `prepareInstall`, `renderAction` |
| sales-inbox/collector-devices.mjs | `acceptAdminTrustedAccount`, `approveAccount`, `approveWeComVersion`, `approveWeComVersionInternal`, `authenticate`, `authorizeSource`, `begin`, `bindingFor`, `canUseAccount`, `circuitAlerts`, `circuitStatus`, `claim`, `confirmSource`, `conflictOwnerName`, `createCollectorDevices`, `current`, `devicesNeedingRetry`, `download`, `downloadInstaller`, `downloadStatus`, `evidence`, `heartbeat`, `identityFor`, `inspectRelease`, `installProgress`, `installed`, `issue`, `list`, `manualCollectionView`, `observeAccount`, `pairing`, `pending`, `prepareInstaller`, `readRelease`, `readReleaseStatus`, `recordManualCollection`, `rejectSource`, `report`, `requestSync`, `resetCircuitBreaker`, `revoke`, `revokeApprovedWeComVersion`, `trippedDevices`, `trustDeviceAccount`, `update` |
| sales-inbox/collector/account-check.mjs | `archiveNameConflicts`, `archiveScopeConflicts`, `checkArchiveAccount`, `confirmableArchiveAccount` |
| sales-inbox/collector/archive-onboarding.mjs | `archiveSource`, `changedSources`, `classify`, `collectedBatches`, `discoverArchiveAccounts`, `isContactAddition`, `latestArchiveSources`, `localRoot`, `matchedArchiveSource`, `metadata`, `read`, `scan`, `sourceIdentity` |
| sales-inbox/collector/archive-runtime.mjs | `archiveFailureCode`, `callApi`, `collectNow`, `collectorAvailability`, `createArchiveRuntime`, `ensureServer`, `escapeForSingleQuoted`, `hideArchiveWindow`, `isServerUp`, `launchArchive`, `portInUse`, `probeServer`, `readAccessToken`, `readCollectionProgress`, `releaseOrphan`, `runCollection`, `sanitizeOutput`, `startupFailure`, `stop`, `stopOwned`, `verifyListener` |
| sales-inbox/collector/assistant.mjs | `api`, `applyCircuitPolicy`, `checkArchiveVersion`, `createCollectorAssistant`, `fetchPolicy`, `guardedCollect`, `loadDevice`, `pair`, `policy`, `publish`, `recordArchiveFailure`, `report`, `reportCircuit`, `stopReading`, `tripCircuit`, `unavailable`, `update` |
| sales-inbox/collector/automatic-collection.mjs | `archiveIdentity`, `collectRound`, `confirmSource`, `createAutomaticCollection`, `createCollectionLock`, `logOnce`, `readCollectionConfig`, `readDelta`, `readState`, `replay`, `replayFinal`, `save`, `selectChanges`, `submit`, `tick` |
| sales-inbox/collector/batches.mjs | `conversationFields`, `messageBatches`, `readOnboardingState` |
| sales-inbox/collector/collection-hours.mjs | `collectionWindow`, `validCollectionHours` |
| sales-inbox/collector/main.mjs | `openBrowser`, `standalone` |
| sales-inbox/collector/protocol.mjs | `collectAfterCutoff`, `collectorGuide`, `normalizeCollectorSettings`, `normalizeWeComVersion` |
| sales-inbox/collector/schedule.mjs | `businessDayKey`, `check`, `createCollectionSchedule`, `run`, `scheduledTimestamp`, `shiftDayKey` |
| sales-inbox/collector/windows-wecom.mjs | `automaticClientStatus`, `checkAutomaticClient`, `discoverWindowsAccounts`, `hasWeComWorkspace`, `inspectWeCom`, `readWeComVersion`, `runWindows`, `standardWeComPaths`, `validWeComPath` |
| sales-inbox/collector/zip.mjs | `addCollectorConfig`, `collectorPackageVersion` |
| sales-inbox/core/archive.mjs | `collectLeadChanges`, `handleAction` |
| sales-inbox/core/collector-routes.mjs | `browserPayload`, `browserState`, `collectorPolicyConfig`, `isCircuitAcknowledgement`, `legacyReadRejection` |
| sales-inbox/core/index.mjs | `dailyCollection`, `organiseCustomer` |
| sales-inbox/core/notifications.mjs | `collectionEmployees`, `firstBackfillReady`, `readCollectionEmployees` |
| sales-inbox/core/r4-routes.mjs | `collectorProgress`, `installerAction` |
| sales-inbox/core/revocation.mjs | `revokeDevice` |
| sales-inbox/core/wecom-environment.mjs | `ensureEnvironment` |
| sales-inbox/employee-collection-status.mjs | `collectionFreshness`, `list`, `receive` |
| sales-inbox/first-backfill.mjs | `buildFirstImportReport`, `claimChanged`, `createFirstBackfill`, `dailyAllowed`, `get`, `hasExceptions`, `launch`, `manage`, `mayReplaceDevice`, `migrate`, `newBatch`, `policy`, `processNext`, `ready`, `rebind`, `replay`, `report`, `reportSnapshot`, `rescan`, `save`, `scheduleClaim`, `start`, `tick`, `view` |
| sales-inbox/local-wecom-chats.mjs | `applyClaim`, `autoResolveClaims`, `backfillEvidence`, `changeBinding`, `claims`, `commitCustomerAnalysis`, `coverage`, `currentSource`, `dossierJob`, `dossierJobs`, `finishDossier`, `finishProjection`, `legacyLink`, `markDossier`, `onboard`, `parseRows`, `pendingClaimCount`, `projectionPending`, `purgeIgnored`, `queueDossier`, `readLegacyLead`, `receive`, `saveImportedLeads`, `upsertMessages` |
| sales-inbox/sales-accounts.mjs | `collectionMembers` |
| sales-inbox/sales-daily.mjs | `writeCoverage` |
| sales-inbox/sales-team.js | `rememberComputer` |
| sales-inbox/setup/employee-harness/bridge.mjs | `apply`, `callTeam`, `checkAutomaticCollector`, `checkWeComSignature`, `chooseWeCom`, `createWindowsOnboarding`, `localOrigin`, `openWeCom`, `ownSalesAccount`, `readBody`, `readPreferredWeCom`, `relay`, `rememberSession`, `requestError`, `send`, `syncCustomerChat`, `windowsOnboardingDependencies` |
| sales-inbox/setup/employee-harness/chat-sync.mjs | `archiveSummary`, `cleanText`, `computeFollowStat`, `exportArchive`, `listArchive`, `mergeIntoLeads`, `normalizeName`, `readArchive`, `readConversation`, `readLocalCustomerChat`, `syncChats` |
| sales-inbox/setup/employee-harness/check-office.mjs | `checkOffice` |
| sales-inbox/setup/employee-harness/client.js | `SalesPanel`, `selectFromAddress` |
| sales-inbox/setup/employee-harness/local-onboarding.mjs | `accountList`, `createDesktopOnboarding`, `project`, `read`, `save` |
| sales-inbox/setup/staff-installer.mjs | `createStaffInstaller`, `current`, `inspectTls`, `packageFor`, `status`, `tlsFor`, `windowsInstaller` |
| sales-inbox/wecom-notify.mjs | `collectionRecipient` |
| sales-inbox/workspace.js | `paintSyncButton`, `readCandidate`, `showBinding`, `syncWeCom` |
| scripts/first-import-orchestrator.mjs | `options`, `renderReport`, `request`, `run` |
| scripts/rehearse-collector-matching.mjs | `evaluate`, `fingerprint`, `oldMatcher`, `rehearse`, `visit` |

## 协作文件交接

所列路径对基准提交的差异为空。

| 受保护路径 | 依赖处理 |
| --- | --- |
| core/feishu-bot.mjs、core/feishu-bot-actions.mjs | 调用注入的 collection() 读取人员采集状态；现返回 []。actions 不再投影这块数据。机器人固定提示词由原负责人维护。其余 core/feishu-bot*.mjs 无被删除模块的命名导入。 |
| sales-inbox/platform/boss-board*.mjs | boss-board.mjs 接收 collection()、circuitAlerts() 和 needsCollector(id)，分别返回 []、[] 和 false，避免把在职员工显示成“没装同步助手”的待办。受保护组件内历史字段和文字仍在；对外把企微「客户联系」权限告警的旧设备深链改指向团队页，保留处理入口。 |
| boss-board/、mobile-client/src/pages/boss.js | 保留原有看板消费者、钻取定义及页面。无对已删除模块的直接导入。 |
| feishu-bot-intent.mjs、feishu-card-callback.mjs | 无已删除销售采集模块的直接导入，继续保留机器人意图、回调等依赖。 |
| sales-inbox/modules/intake-master/、modules/evidence-guard/redline-feishu-delivery.mjs | 无已删除模块的直接导入；截图入库与告警继续通过外部注入获取档案排队能力。 |

## 全量按名对照

普通 `node --test tests/*.test.mjs` 在改前对 137 个测试文件全报 spawn EPERM。随后两次快照均在同一目录、Node 版本与 `NODE_OPTIONS=--test-isolation=none` 下执行 `node --test --test-reporter=tap tests/*.test.mjs`。TAP 用于保留用例名。桌面清单来自 6622e4f，列有 32 个名字；用户提供的上线环境基线是 1299 项、18 个失败。此处没有把清单外同环境失败追加到桌面白名单。

| 运行 | 总数 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 改前 3a039ba | 1299 | 1244 | 52 | 3 |
| 改后工作区 | 1165 | 1122 | 40 | 3 |

改前失败与桌面清单匹配 18 个，清单外 34 个。改后匹配 17 个，清单外 23 个。以下包含两次所有失败与桌面清单全部名称。清单外失败的错误包括启动 PowerShell、Node、Git 或 ffmpeg 时的 EPERM，也有文件 URL、图形降级、音频解码等断言；不能将它们一律归因为同一种权限错误。

| 用例名 | 桌面清单 | 改前 | 改后 |
| --- | --- | --- | --- |
| --check 对缺失、残留或损坏的产物只报告，退出 1 并给出构建命令 | 清单外 | 失败 | 失败 |
| DPAPI passes an apostrophe path as data and distinguishes the timeout and execution failures | 清单外 | 失败 | 失败 |
| F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness | 清单外 | 失败 | 无此名 |
| Feishu checks after group lookup and again after token refresh, and WeCom checks after token refresh | 在 | 无此名 | 无此名 |
| G02 人工 B 与 AI S 各有来源 | 在 | 失败 | 失败 |
| G03 课程 B 与工作台 A 分开，允许内部工作并拒绝未选事项的主动排期 | 在 | 失败 | 失败 |
| G23 拒绝电话保留评级和文字渠道 | 在 | 失败 | 失败 |
| G25 after a stop, only a specific new incoming question permits drafting a contextual answer | 在 | 失败 | 失败 |
| G38 证据完整性与数量独立，重复弱证据不会抬高评级或重复入库 | 在 | 失败 | 失败 |
| H11: standalone TCP route separates the bridge credential from the web proxy | 清单外 | 失败 | 失败 |
| HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation | 清单外 | 失败 | 失败 |
| Linux graphics produce structured specs and an explicit fallback without launching a renderer | 在 | 失败 | 失败 |
| M5 daily writes after verified cutoff, catches up, recovers lost readback and protects manual revisions | 在 | 失败 | 失败 |
| PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere | 清单外 | 失败 | 失败 |
| R4 registers authenticated session, setup, sandbox-log, shadow and onboarding contracts on both surfaces | 在 | 失败 | 失败 |
| WAL backup restores encrypted config with exported key, re-seal and environment recovery | 清单外 | 失败 | 失败 |
| Windows deployment scripts parse and accept their parameters with WhatIf | 清单外 | 失败 | 失败 |
| Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone | 清单外 | 失败 | 无此名 |
| Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI | 清单外 | 失败 | 无此名 |
| Windows startup retries collector crashes with increasing backoff and honors exit | 清单外 | 失败 | 无此名 |
| Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback | 清单外 | 失败 | 无此名 |
| Windows uninstaller exits its own installation tree and removes only its recorded shortcuts | 清单外 | 失败 | 无此名 |
| Windows verifies and expands the next release without selecting it before the startup check | 清单外 | 失败 | 无此名 |
| a failed rename restores every original byte and a killed migration can safely resume from its journal | 清单外 | 失败 | 失败 |
| a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed | 清单外 | 失败 | 无此名 |
| a live archive that misses the readiness deadline reports a timeout without relaunching | 清单外 | 失败 | 无此名 |
| an administrator can publish only the current customer version to the pinned test table and reuse the original document | 在 | 失败 | 失败 |
| assigned and daily cards still send and a sent timeout card still patches green during mute | 在 | 无此名 | 无此名 |
| chat and settings can wait for the same identified device receipt | 在 | 通过或跳过 | 无此名 |
| collector independently verifies signed releases and rejects stale or tampered update metadata | 清单外 | 失败 | 失败 |
| collector requests turn an empty endpoint error into readable feedback | 在 | 通过或跳过 | 无此名 |
| concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence | 在 | 失败 | 失败 |
| conversation tabs expose review to supervisors and link only attributable portrait evidence | 在 | 通过或跳过 | 通过或跳过 |
| dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency | 清单外 | 失败 | 失败 |
| early archive exit retries only once and reports the final exit code and only three event names | 清单外 | 失败 | 无此名 |
| expired and revoked job handles cannot read or commit; the queued job is recoverable after lease expiry | 清单外 | 失败 | 失败 |
| feishu marks future retry rows while muted, preserves timeout facts and resumes with zero backlog | 在 | 无此名 | 无此名 |
| first collection suppresses historical first-response and follow-up cards, then admits a new round | 在 | 无此名 | 无此名 |
| identity login exists only on a local sandbox instance and issues a working session | 在 | 失败 | 失败 |
| in-process Harness queue persists, rejects arbitrary inputs, retries failures and reauthorizes after transfer | 清单外 | 失败 | 失败 |
| managed sync child uses the same sandbox log and local schedulers stay available | 在 | 失败 | 失败 |
| manual resume before final POST records TIMEOUT_PRE_RESUME; follow-up rows share the same floor | 在 | 无此名 | 无此名 |
| media replies and newer phone records prevent a false silence classification | 在 | 失败 | 失败 |
| multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS | 在 | 失败 | 失败 |
| onboarding and the customer banner queue the selected retry without blocking entry | 在 | 通过或跳过 | 无此名 |
| people migration covers customer, chat, facts, grades, receipts, sources, notifications and sync state with no business reference to old IDs | 在 | 失败 | 失败 |
| persisted master key encrypts configuration and can be reopened under the service account | 清单外 | 失败 | 失败 |
| profile preparation is asynchronous and its stamp skips only a current, valid profile | 清单外 | 失败 | 失败 |
| sales settings group connections and notifications under company, team accounts under team and personal accounts under mine | 在 | 通过或跳过 | 通过或跳过 |
| scheduler holds its writer lease across separate processes and waits for in-flight work | 清单外 | 失败 | 失败 |
| scoped supervisor can upload recordings, cover art attached_pic is allowed, and minor clock skew is tolerated | 清单外 | 失败 | 失败 |
| shares the manual lock in both directions and reports automatic collection to the disabled manual button | 在 | 失败 | 无此名 |
| standalone team gateway streams long audio and its separate authenticated loopback Bridge claims after restart | 在 | 失败 | 失败 |
| start-sandbox copies source including nested and hidden files without modifying originals | 清单外 | 失败 | 失败 |
| team issues cover permission, late first response, claims, stale collection and missing report with working destinations | 在 | 通过或跳过 | 通过或跳过 |
| team passes real actors and blocks cross-owner reads and management for sales | 在 | 失败 | 失败 |
| temporary sales view scopes an admin session to their own customers and preserves the admin account | 在 | 通过或跳过 | 通过或跳过 |
| the daemon reuses its PID, restarts once and stops its owned worker | 清单外 | 失败 | 失败 |
| the retry can recover when its own process becomes healthy | 清单外 | 失败 | 无此名 |
| the sandbox banner only appears on a sandbox instance | 在 | 无此名 | 无此名 |
| validates audio magic, decodes supported formats and bounds chunked uploads before publication | 清单外 | 失败 | 失败 |
| verified binding uses the migrated alias when the historical record had no WeCom userid | 清单外 | 失败 | 失败 |
| versioned audio evidence drives portrait, grade, personnel review and Feishu memo revisions while counting one call | 清单外 | 失败 | 失败 |
| wecom marks future retry rows while muted, preserves timeout facts and resumes with zero backlog | 在 | 无此名 | 无此名 |
| 人事工具只出现在已绑定的「人事 AI」会话，撤销登录后移除 | 清单外 | 失败 | 失败 |
| 加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版 | 清单外 | 失败 | 失败 |

### 删除或替换的用例名

由改前和改后 TAP 结果按名称作差。部分混合用例更换了名称或夹具，仍覆盖账号、权限、迁移、更新签名、截图、日报等保留行为。下表含原名，三个桌面清单中的前端采集用例也列在这里。

- 23:30 runs inside its cross-midnight window and a persisted cooldown survives a restart
- F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness
- Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone
- Windows orphan helper requires the exact image, current SID, dead parent and a silent listener before termination
- Windows package extracts, installs and uninstalls with WhatIf, and stores device credentials using real DPAPI
- Windows startup retries collector crashes with increasing backoff and honors exit
- Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback
- Windows uninstaller exits its own installation tree and removes only its recorded shortcuts
- Windows verifies and expands the next release without selecting it before the startup check
- a frozen roster of 199 is reconciled per customer and a waiting customer yields the next tick
- a historical receipt after 19:05 still leaves the current daily run due
- a listening archive blocked on loopback reports ARCHIVE_LOOPBACK_BLOCKED and routes to archive-start-failed
- a live archive that misses the readiness deadline reports a timeout without relaunching
- a new employee with no outgoing archive stays online, sends no conversation clues, and collects again once evidence exists
- a port conflict invokes scoped orphan cleanup once and launches only after the port is released
- a responding unowned HTTP error never triggers orphan cleanup
- a restart resumes the next customer step, and publication confirmation gates daily mode
- a revised stable chat replaces its legacy mirror in the card, plan response and Feishu projection
- a second verified device corroborates a bound customer; stale batches cannot upload after revocation
- account discovery orders active data by message database mtime and never treats a local numeric identifier as userid
- admin can explicitly approve a WeCom version to clear tripped devices and queue retries
- admin can one-click reset-and-retry a tripped device and remotely retry a colleague startup-failed device
- admin can trust a device account to clear mismatch/nickname conflicts and diagnostics separate verify vs local failures
- an actual assistant pairs against the workbench route, checks the archive account and stops on revocation
- an already paired backup can take over a revoked PC, while the frozen corporate identity still gates reports
- an employee can verify the work account and sync from an empty workbench without company backfill
- an existing clean first sync is grandfathered once, unresolved device reports still require a batch
- an onboard batch rechecks company policy before writing
- anonymous pairing has a per-peer limit and separate capacity from signed-in installer tickets
- archive spawn denial reports the system code without retrying or exposing the raw message
- attach checks owner, supports audited manager override, and moves messages, thread, receipt and one dossier job
- auto-renews verification during backfill and keeps heartbeat, completion and evidence times independent
- background updates are offered only to versions with a compatible startup supervisor
- binds numeric participants, reuses the binding across conversations, and follows current owner after handoff
- broken updates keep the running version, and only verified newer bytes stage atomically
- busy retries are idempotent while fresh, replaceable after two minutes or by owner force, and fenced from old reports
- chat and settings can wait for the same identified device receipt
- checkpoints ordered stable IDs, sends only new messages and earlier revisions, and resumes across restarts
- claims update customer, binding, chat and keyed documents in one workbench transaction
- cloud launch freezes the roster, verified re-pair fences the old PC, review/rescan/approval survive restart
- collector links only navigate to the owned download endpoint and let response headers control attachments
- collector requests turn an empty endpoint error into readable feedback
- confirmed re-pair revokes only failed credentials of the same person, tenant and computer
- consumes a late completed batch after timeout without starting a second native collection
- coverage and bulk recognition use each claim’s top eligible candidate and roll back atomically
- create requires a reason and generates a canonical independent customer; ignore stays ignored
- cutoff is the last millisecond of the previous profile business day and overrides are frozen and validated
- cuts off old and unadmitted direct uploads and isolates invalid messages within an admitted batch
- daily collection moves to just after the daily report cutoff
- daily_once schedule collects once at 18:30, skips daytime, retries failed upload, and catches up missed day
- default and explicitly enabled policies preserve the v4 response and deliver pending manual work
- default collector policy is daily_once at 18:30 with first-response broadcasts disabled
- default sales+pulse validates its archive and can start Pulse with no linked Sales device
- denied external and confirmed-external conversations send no body before or after ignore
- desktop refuses an unowned archive listener even if it answers health checks
- desktop resumes archived uploads while WeCom is closed and retries rejected rows without a version change
- disabled legacy cookie reads, imports, collection reports and archive actions refuse collection
- disabled local breaker lets an updated WeCom read proceed, while a server circuit stops an in-flight read
- disabled routes reject device uploads, legacy reads and manual retries before dispatch
- disabled v4 devices can pair, check for updates and heartbeat while their scheduler stays idle
- does not disturb a timed-out manual collection awaiting verification
- early archive exit retries only once and reports the final exit code and only three event names
- employee import replays a lost batch and counts each pending conversation once
- employee onboarding opens WeCom and reads a single account without a folder or a second collection
- external ID binds to the owner’s canonical customer and a verified thread keeps that binding
- first backfill keeps name-only claims pending, replays a lost final and defers connection-day chats to 19:05
- first install records its business day and a restarted assistant can catch up the missed evening
- first read, explicit source consent, stable customer and message import, and shared evidence
- formats defensive link payload, body fallback and empty fallback in both employee readers
- historic activity stays available for confirmation without automatic write, recovery or group delivery
- historical analysis context and table facts exclude live messages already present in the workspace
- historical timeout rows remain unchanged and invisible even when a retry is due
- idle startup recovers a crashed running request and an unexpected checkpoint error closes the new busy report
- initial failures back off across restarts, including exceptions, and manual or cloud retries restart the sequence
- keeps unclassified chats without a customer match local until employee review and blocks mismatched collection sources
- keeps verified staff on the freshness roster after logout and excludes other tenants and the boss
- legacy policy keeps update access but denies collection, while exact user ID can verify without outgoing history
- local circuit breaker stops archive immediately, trips on WeCom version update or HTTP reject, and recovers after admin reset
- manual archive collection and chat sync stop during service readiness before any collection POST
- manual collection targets an owned device and waits for a new verified receipt
- matching uses inclusive five-minute addition and thirty-minute greeting windows with ambiguity and conflicts guarded
- missing, empty, corrupted or mis-versioned releases never become download actions
- notifications and denied member status in team setup are read-only and manager-only
- offboarding revokes a sales login and device while preserving the customer file
- old conversation mapping is kept and batch ownership comes from the signed-in employee
- onboarding and the customer banner queue the selected retry without blocking entry
- onboarding exposes the exact issue, eligible retry and workbench access while preserving local and company circuit gates
- only explicit false disables desktop collection
- operator CLI and team API use the paired PC, enforce admin scope, and require review before daily mode
- ordinary failures and duplicate reports cannot escalate a circuit or clear it with a successful receipt
- persists termination only for ownership changes and continues with other conversations
- pre-migration thread still accepts messages without exposing the old customer ID
- preflights both external branches and stages unmatched clues without including bot, group, document or system data
- prepareInstall clicks a download link with an isolated target only inside the harness frame
- pure WeCom version updates do not trigger global breaker; verified version auto-approves and auto-heals legacy 1.3.6 collectors
- purges historical ignored bodies and private claim data when opening the active database
- real tripped assistant heartbeats acknowledge a disabled v4 policy without sending reports
- reopening tracks the running task and distinguishes a timed-out wait from collector completion
- replays original stored batch bytes after a receipt is lost and the archive message changes
- replays seven days on missing cursor or rebuilt archive and keeps stable messages unique
- report counts use every frozen row, with capped, ranked and redacted detail
- resolves an existing pending conversation when refreshed clues establish a reliable match
- retries a lost receipt with the same batch and leaves source checkpoint behind until upload is confirmed
- reuses the TLS office probe and admits only the expected workbench response
- revalidates historical timestamp-only bindings before granting V2 body upload
- review blocks even manual and realtime collector runs until approval
- routes collection status through the gateway with existing origin and method restrictions
- sends collection-stale once per person per business day and only after two working hours
- shares the manual lock in both directions and reports automatic collection to the disabled manual button
- startup detail is optional, bounded on intake and cleared by a verified ok report
- startup failures reach disk, server and admin without counting toward the circuit; incompatible still trips immediately
- stores authenticated per-employee status and exposes scoped freshness only to the manager
- stores suggestions for sales and manager, attaches the participant, and excludes that customer from future matching
- system addition provides time without uploading system messages and unsupported keeps the original raw type
- system contact-add signals and first genuine outgoing timestamps stay separate from the chat body
- team gateway admits GET and POST for customer claims with its existing origin checks
- team gateway carries verified device auth and ZIP download headers through an isolated port
- the Harness sidebar falls back to the web collector flow when the host cannot read WeCom
- the administrator computer link resumes live onboarding with the signed-in account
- the collection deadline starts before POST and aborts a waiting request
- the core resumes persisted stage receipts and puts the exact missing Feishu location in the review report
- the local account picker reads only the selected account and rejects mixed collection results
- the opening guide offers one Windows installer and a same-page confirmation
- the real Feishu adapter sends security notices to admins and groups with normal delivery disabled
- the retry can recover when its own process becomes healthy
- the single-file installer joins the original sales session and stays in the workbench through verified sync
- three consecutive blocked probes on the owned Windows listener fail before the long startup deadline
- truncates by wire character and byte budgets and isolates malformed rows until repaired
- two tripped devices trigger global company circuit breaker, Feishu alert, and Boss Board danger alert
- unbind and rebind revoke prior admission, clear stale evidence, and let the original message replay to the corrected customer
- unclassified 0.0.18 conversations require one employee review before importing
- unmatched preflights stage only clues under a claim without creating local-wecom IDs
- unupgraded v4 persists the circuit receipt once and disabled business reports stay rejected
- urgent polling switches within sixty seconds, prevents overlap and shares its exact freshness boundary with first response
- uses default and configurable work hours, skips unmet prerequisites and logs each reason once per hour across restarts
- workbench pairing binds the intended Feishu person, consumes one code and expires after 15 minutes
- 两个企微号的客户归到同一个员工，配对码和设备凭据随账号授权
- 企微删除成员仅撤该号与其设备，员工的公司会话保留且事件幂等
- 同一员工的两台企微设备分别保留首次整理批次和客户范围
- 已配对人员等到次日配置的上传时间，以已有数据补传且跳过日志按业务日去重
- 采集设备仅在用电脑提供操作，撤销设备折叠为只读历史
- 首次验证成功的账号成为主号，旧账号核验失败或重新选择只影响原账号和设备

## 剩余 grep 逐行清单

在 sales-inbox 与 mobile-client/src 内按 `collector|采集|first-backfill|firstBackfill|backfill` 不区分大小写扫描实际文本。排除 sales-inbox/client.js、Work Pulse 共用目录和第 8 条受保护路径。每行列原位置与命中内容。原业务协议中的 backfill 也会匹配手工跟进补录、日报补传、服务端企微存量进线和飞书文档链接回填；改动这些协议会影响本批要求保留的业务，因此逐项列出。

### `sales-inbox/chat-workspace.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 14 | <code>import { archiveMessageTypes, archivePayloadColumns, serializeArchiveMessage } from './collector/archive-messages.mjs';</code> | 用于历史聊天的正文格式或人工外发判断。 |

### `sales-inbox/client-src/customer-detail.js`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 123 | <code>h('form', { className: 'sales-form', onSubmit: event =&gt; submit(event, 'backfill') },</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 284 | <code>function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady,</code> | 日报历史补传、回执模式或撤回保护。 |
| 290 | <code>const [confirmBackfill, setConfirmBackfill] = useState('');</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 363 | <code>: canFollow ? h('form', { className: 'sales-form', onSubmit: e =&gt; { setFollowIssue(''); onSubmit(e, phone && teamMode ? 'backfill' : 'follow'); },</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 394 | <code>const backfill = event.type === 'follow' && event.recordedBy && event.id;</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 395 | <code>const mayRevoke = dailyAgents && backfill && !event.revokedAt && canFollow && event.recordedBy === role;</code> | 日报历史补传、回执模式或撤回保护。 |
| 400 | <code>(event.channel \|\| eventLabel[event.type] \|\| '更新客资') + (backfill ? ' · 补录' : '')),</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 408 | <code>confirmBackfill === event.id</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 412 | <code>setConfirmBackfill('');</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 413 | <code>onRevokeBackfill(event.id);</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 415 | <code>button('取消', { disabled: busy, onClick: () =&gt; setConfirmBackfill('') }))</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 416 | <code>: button('撤销补录', { disabled: busy, onClick: () =&gt; setConfirmBackfill(event.id) })));</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |

### `sales-inbox/client-src/customer-list.js`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 343 | <code>if (['plan', 'backfill', 'revoke-backfill', 'queue-status'].includes(action) \|\| (teamMode && action === 'follow')) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 359 | <code>plan: '分级和计划已保存。', backfill: '补录已保存，日报按实际发生时间更新。', follow: '跟进已保存。',</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 360 | <code>'queue-status': '客户状态已保存为「' + queueLabel(result.lead) + '」。', 'revoke-backfill': '补录已撤销，日报已更新。',</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 426 | <code>onRevokeBackfill: eventId =&gt; void commit('revoke-backfill', { eventId }),</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |

### `sales-inbox/client-src/reports.js`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 262 | <code>function DailyBackfillCard({ onDone }) {</code> | 日报历史补传、回执模式或撤回保护。 |
| 277 | <code>const query = new URLSearchParams({ view: 'backfill-preview' });</code> | 日报历史补传、回执模式或撤回保护。 |
| 297 | <code>async function startBackfill() {</code> | 日报历史补传、回执模式或撤回保护。 |
| 313 | <code>action: 'daily-backfill',</code> | 日报历史补传、回执模式或撤回保护。 |
| 372 | <code>onClick: () =&gt; void startBackfill(),</code> | 日报历史补传、回执模式或撤回保护。 |
| 490 | <code>role === 'manager' && h(DailyBackfillCard, { onDone: () =&gt; setRevision(value =&gt; value + 1) }),</code> | 日报历史补传、回执模式或撤回保护。 |
| 638 | <code>const [showBackfill, setShowBackfill] = useState(false);</code> | 日报历史补传、回执模式或撤回保护。 |
| 725 | <code>showBackfill && h(DailyBackfillCard, { onDone: () =&gt; setRevision(value =&gt; value + 1) }),</code> | 日报历史补传、回执模式或撤回保护。 |
| 727 | <code>quietButton(showBackfill ? '收起历史日报补传' : '补传历史日报到飞书', { onClick: () =&gt; setShowBackfill(v =&gt; !v) }),</code> | 日报历史补传、回执模式或撤回保护。 |

### `sales-inbox/core/archive.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 2 | <code>import { disabledCollector } from '../collector/protocol.mjs';</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 22 | <code>return { routes, handleAction: () =&gt; reply(409, disabledCollector) };</code> | 旧协议的停用响应、路由分派或请求大小限制。 |

### `sales-inbox/core/collector-routes.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 1 | <code>import { disabledCollector, normalInterval } from '../collector/protocol.mjs';</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 4 | <code>export function createCollectorRoutes() {</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 5 | <code>const disabled = () =&gt; reply(409, disabledCollector);</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 6 | <code>const gone = () =&gt; reply(410, disabledCollector);</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 11 | <code>return reply(200, { ...disabledCollector, interval: normalInterval, enabled: false, backfill: false,</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 12 | <code>circuitOpen: true, circuitScope: 'company', circuitReason: disabledCollector.error,</code> | 旧协议的停用响应、路由分派或请求大小限制。 |

### `sales-inbox/core/followup.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 344 | <code>syncLinkBackfill: customerId =&gt; publisher.syncLinkBackfill(customerId),</code> | 飞书跟进档案的链接回填。 |

### `sales-inbox/core/index.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 368 | <code>void followup?.syncLinkBackfill?.(id).catch(() =&gt; {});</code> | 飞书跟进档案的链接回填。 |
| 701 | <code>needsCollector: () =&gt; false,</code> | 受保护的老板看板注入接口，固定 false。 |

### `sales-inbox/core/leads.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 381 | <code>if (!body.backfill) await onIntake(id);</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |

### `sales-inbox/core/team.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 8 | <code>import { disabledCollector } from '../collector/protocol.mjs';</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 64 | <code>if (!/^\/sales\/team-api\/(feishu-start\|feishu-poll\|wecom-status\|wecom-connection\|wecom-start\|wecom-confirm\|wecom-members\|wecom-select\|logout\|view-mode\|customers\|knowledge\|daily\|chat\|followup\|followup-settings\|followup-location\|local-wecom\|local-wecom-onboarding\|notification-status\|notify-settings\|collection-status\|people\|collector\|collector-device\|boss-board\|boss-board-sales)$/.test(url.pathname)) {</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 72 | <code>/\/(chat\|collector-device\|local-wecom(?:-onboarding)?)$/.test(url.pathname) ? 64000 : 8192)) } : {}),</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 82 | <code>return reply(409, disabledCollector);</code> | 旧协议的停用响应、路由分派或请求大小限制。 |

### `sales-inbox/daily-upload.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 118 | <code>if (['automatic', 'backfill'].includes(mode) && [receipt?.mode, operation?.mode].some(mode =&gt; ['withdrawn', 'manual'].includes(mode))) {</code> | 日报历史补传、回执模式或撤回保护。 |

### `sales-inbox/employee-wecom-accounts.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 20 | <code>(SELECT json_extract(d.body, '$') FROM documents d WHERE d.namespace='collector-member-names'</code> | 历史工作账号显示名读取或旧账号迁移。 |

### `sales-inbox/followup-feishu.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 612 | <code>async function syncLinkBackfill(customerId) {</code> | 飞书跟进档案的链接回填。 |
| 677 | <code>return { run, bind, aclStatus, needsMigration, tickAcl, migrateOwnerDocuments, syncLinkBackfill, async tick() {</code> | 飞书跟进档案的链接回填。 |

### `sales-inbox/local-wecom-chats.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 63 | <code>CREATE TABLE IF NOT EXISTS first_backfill_messages (</code> | 历史数据库结构、整合迁移或历史消息解析。 |

### `sales-inbox/sales-accounts.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 1 | <code>import { createCollectorRoutes } from './core/collector-routes.mjs';</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 32 | <code>const memberNames = storage.doc('collector-member-names');</code> | 历史工作账号显示名读取或旧账号迁移。 |
| 308 | <code>readOnlyResponse, transferCustomer, notifySettings, businessLines, collectorRoutes = createCollectorRoutes(), r4,</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 321 | <code>if (endpoint === 'collector-device') return collectorRoutes.deviceRoute(request);</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 322 | <code>if (endpoint === 'collector') return collectorRoutes.browserRoute(request);</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 323 | <code>if (['local-wecom', 'local-wecom-onboarding', 'collection-status'].includes(endpoint)) return collectorRoutes.disabled();</code> | 旧协议的停用响应、路由分派或请求大小限制。 |

### `sales-inbox/sales-daily.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 23 | <code>import { outgoingMessageKind } from './collector/archive-messages.mjs';</code> | 用于历史聊天的正文格式或人工外发判断。 |
| 40 | <code>const isBackfill = event =&gt; event.type === 'follow' && event.recordedBy && event.recordedAt && event.occurredAt;</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 43 | <code>function backfillId(event) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 45 | <code>// Identify older backfills without writing to the lead when its card is opened.</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 47 | <code>return 'backfill-' + createHash('sha256').update(JSON.stringify(fields)).digest('hex');</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 50 | <code>export function withBackfillIds(lead) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 51 | <code>if (!lead?.events?.some(event =&gt; isBackfill(event) && !event.id)) return lead;</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 54 | <code>events: lead.events.map(event =&gt; isBackfill(event) && !event.id ? { ...event, id: backfillId(event) } : event),</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 64 | <code>const { firstResponse, followupResponse, ...customer } = withBackfillIds(lead);</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 384 | <code>if (body.action === 'backfill' \|\| body.action === 'follow') {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 406 | <code>if (body.action === 'revoke-backfill') {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 408 | <code>const index = id ? next.events.findIndex(event =&gt; isBackfill(event) && backfillId(event) === id) : -1;</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 581 | <code>function lastBackfillDate(at) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 593 | <code>if (mode === 'backfill' && date &gt; lastBackfillDate(now())) throw new DailyError(409, '未到当前日报截点，请稍后补传');</code> | 日报历史补传、回执模式或撤回保护。 |
| 594 | <code>const roster = peopleFor(loadLeads().filter(includeLead), mode === 'backfill' && date &lt; today);</code> | 日报历史补传、回执模式或撤回保护。 |
| 609 | <code>function backfillScope(today, { from, to, personIds } = {}) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 613 | <code>const lastDate = lastBackfillDate(now());</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 640 | <code>function backfillRows(rows, date, today) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 644 | <code>function backfillPreview(today, options = {}) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 646 | <code>const { people, earliestDate, from, to, dates } = backfillScope(today, options);</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 658 | <code>for (const row of backfillRows(reports[index].activity, date, today)) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 693 | <code>async function runDailyBackfill(today, actor, { from, to, cursorDate, personIds, notify = false, maxUploads = 15, pacingMs = 120 } = {}) {</code> | 日报历史补传、回执模式或撤回保护。 |
| 698 | <code>const scope = withReadProjectionSync(() =&gt; backfillScope(today, { from, to, personIds }));</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 715 | <code>const rows = backfillRows(report.activity, date, today);</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 739 | <code>await uploadDaily(row, date, today, actor, { mode: 'backfill', notify });</code> | 日报历史补传、回执模式或撤回保护。 |
| 837 | <code>if (recovered.mode !== 'backfill') await notifyDaily?.(person, date, recovered);</code> | 日报历史补传、回执模式或撤回保护。 |
| 886 | <code>'purchase-repair-preview', 'funnel-facts', 'deals', 'receipt', 'backfill-preview'].includes(url.searchParams.get('view') \|\| '')) {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 889 | <code>if (url.searchParams.get('view') === 'backfill-preview') {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 894 | <code>return Response.json(backfillPreview(today, { from, to }), { headers: noCache });</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 1098 | <code>if (body.action === 'daily-backfill') {</code> | 日报历史补传、回执模式或撤回保护。 |
| 1101 | <code>return Response.json(await runDailyBackfill(today, actor, {</code> | 日报历史补传、回执模式或撤回保护。 |

### `sales-inbox/sales-team-gateway.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 132 | <code>['/sales/team-api/collector', ['GET', 'POST']],</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 133 | <code>['/sales/team-api/collector-device', ['GET', 'POST']],</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 378 | <code>: /\/(chat\|collector-device\|local-wecom(?:-onboarding)?\|business-profile)$/.test(url.pathname) ? 65536 : 10000;</code> | 旧协议的停用响应、路由分派或请求大小限制。 |

### `sales-inbox/setup/staff-installer.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 2 | <code>import { disabledCollector } from '../collector/protocol.mjs';</code> | 旧协议的停用响应、路由分派或请求大小限制。 |
| 15 | <code>res.end(local && gone ? JSON.stringify(disabledCollector) : undefined);</code> | 旧协议的停用响应、路由分派或请求大小限制。 |

### `sales-inbox/store/migrate.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 12 | <code>const chatTables = ['local_chats', 'local_chat_messages', 'local_chat_revisions', 'first_backfill_messages', 'employee_chat_sources',</code> | 历史数据库结构、整合迁移或历史消息解析。 |

### `sales-inbox/wecom-contact-api.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 29 | <code>export function contactImport(corpId, externalId, contact, first, ownerName, backfill = false) {</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 34 | <code>addWay: Number(first.add_way) \|\| 0, backfill, matchingClues: clues, ...(state && { state }) };</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |

### `sales-inbox/wecom-leads.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 24 | <code>const { corpId, externalId, name, memberId, ownerName, enteredAt, addWay, backfill } = body;</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 37 | <code>source: backfill === true ? '企微存量导入' : addWay === 1 ? '企微扫码' : addWay === 10 ? '视频号添加' : addWay === 16 ? '获客链接' : '企微客户联系',</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 38 | <code>note: backfill === true ? '从企微同步的存量客户。' : '企微新增客户，等待接待人记录首联。', enteredAt, nextAt: '',</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 40 | <code>text: (backfill === true ? '存量客户直接归属 ' : '新增客户直接归属 ') + owner.name,</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 41 | <code>...(backfill === true ? {} : { wecomNotice: { type: 'assigned', ...(resolveOwner ? { recipient: owner.id } : { memberId }) } }) }],</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 50 | <code>...(!existing && backfill === true ? { backfill: true } : {}) };</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |

### `sales-inbox/wecom-new-friend-notices.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 68 | <code>!lead.wecom.backfill && !lead.wecom.removed && Boolean(lead.owner?.name) &&</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |

### `sales-inbox/wecom-notify.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 205 | <code>if (!lead?.wecom?.externalId \|\| !lead.owner?.id \|\| lead.wecom.local \|\| lead.wecom.backfill \|\|</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |

### `sales-inbox/wecom-sync.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 208 | <code>async function importContact(state, id, backfill, dryRun, knownContact) {</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 214 | <code>const result = await importLead(contactImport(corpId, id, contact, first, ownerName, backfill));</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 263 | <code>delete state.backfillDone;</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |
| 456 | <code>state.backfillDone = new Date(now()).toISOString();</code> | 服务端企微客户联系 API 的存量客资标记，区分历史导入与新客通知。 |

### `sales-inbox/work-pulse-bridge/facts.mjs`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 41 | <code>// Assign cursors on observation. A backfilled fact can precede the last business date.</code> | Work Pulse 观察到晚到的历史事实。 |

### `sales-inbox/workspace.js`

| 行 | 命中 | 原因 |
| ---: | --- | --- |
| 1333 | <code>if (body.action === 'backfill') {</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 1384 | <code>'follow-add': ['补充跟进', 'backfill', '&lt;label&gt;实际发生时间&lt;input type="datetime-local" name="occurredAt" required&gt;&lt;/label&gt;' +</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |
| 1400 | <code>if (action === 'backfill') dialog.querySelector('input[name="occurredAt"]').value =</code> | 人工跟进补录及已有记录的标识、读取、撤销或命令。 |

以上共 108 行。排除的 collector/ 文件已在 Work Pulse 依赖清单中说明；其中 archive-messages.mjs 专用于历史对话的解析、人工外发判断和迁移。
