# R3 员工采集助手与匹配验收

工作分支 `codex/redesign-v2`，基线 `4f236bb`。Node.js 24.18.0 基线 170 项测试通过。需求见 [R3 任务说明](codex-brief-R3-collector-matching.md)。

## 改动文件

| 范围 | 文件与用途 |
| --- | --- |
| 采集核心 | `sales-inbox/collector/` 下的 `archive-runtime.mjs` 启动归档和读取 DPAPI，`archive-onboarding.mjs` 查本机来源和时间线索，`archive-messages.mjs` 兼容消息类型，`automatic-collection.mjs` 复用游标与批次回执，`batches.mjs` 和 `collection-hours.mjs` 提供共享批次和时段。 |
| Windows 助手 | 同目录 `account-check.mjs`、`windows-wecom.mjs`、`main.mjs`、`assistant.mjs`、`device-storage.mjs`、`protocol.mjs`、`schedule.mjs`、`update.mjs` 分别处理账号核对、Windows 发现、进程入口、配对采集、令牌保存、状态与周期、调度和更新。 |
| 打包与安装 | `collector/zip.mjs` 和 `scripts/build-collector.mjs` 构建通用包与清单，`collector/windows/{install,uninstall,package,start,tray}.ps1` 实现当前用户安装、移除、校验解包、启动与回退、托盘。 |
| 旧员工版兼容 | `setup/employee-harness/` 下的 `archive-messages.mjs`、`archive-onboarding.mjs`、`archive-runtime.mjs`、`automatic-collection.mjs`、`batches.mjs`、`collection-hours.mjs`、`windows-wecom.mjs` 转发共享逻辑。`local-onboarding.mjs`、`chat-sync.mjs`、`bridge.mjs` 调用共享入口，`launch-employee.ps1` 和 `scripts/build-employee.ps1` 将共享模块装入旧包。 |
| 服务端和网关 | `collector-devices.mjs` 管理配对、令牌、状态及发布文件，`core/collector-routes.mjs` 提供设备策略与存量导入。`sales-accounts.mjs`、`sales-team-gateway.mjs`、`core/team.mjs`、`core/index.mjs` 接入身份及安全边界，`core/notifications.mjs` 与 `first-response.mjs` 使用设备成功记录和共享新鲜度阈值。 |
| 匹配、覆盖率和迁移 | `conversation-matcher.mjs` 计算新信号，`customer-identity-db.mjs` 升级绑定方式及待认领标记，`local-wecom-chats.mjs` 并入多设备证据、批量认领和汇总覆盖率。`wecom-sync.mjs` 保存存量完成标记，`scripts/migrate-customer-identity.mjs` 纳入旧会话首条外发。 |
| 页面、测试与文档 | `client-src/customer-list.js`、生成的 `client.js` 和 `sales-team.js` 加入员工与老板入口。`tests/collector-r3.test.mjs` 和 `scripts/rehearse-collector-matching.mjs` 复现验收。仓库 README、汇总、员工说明和 R3 任务说明随提交交付。 |

## 验收对照

| 项目 | 自动化证据 |
| --- | --- |
| Windows 包、双击入口、安装与卸载 | `collector-r3.test.mjs` 的 `Windows package extracts…` 用实机 PowerShell 解析脚本，分别执行安装和卸载的 `-WhatIf`，验证两个 CMD、解包后的入口、版本指针替换及当前用户 DPAPI。 |
| 飞书已登录且已绑定企微才可配对 | `workbench pairing binds…` 覆盖设备领取、15 分钟过期、同一码阻止第二设备、跨人拒绝、同人两台及吊销。 |
| 网关与设备权限 | `team gateway carries…` 在随机本机端口验证 Origin、设备 Bearer 范围和 ZIP 下载头。`an actual assistant pairs…` 验证配对页面链接和吊销后停止采集、上传。 |
| 自动发现、账号核对、状态指引 | `account discovery orders…` 用两个数据目录验证按消息库活跃时间排序、名字与客户覆盖联合校验及明确 userid 的分支。`an actual assistant pairs…` 验证关闭、未登录、版本异常、账号不符、离线恢复上报、正常及吊销。 |
| 自适应与首响新鲜度 | `urgent polling switches…` 验证 5 分钟和 1 分钟切换、手动与自动互斥、首响 3 分钟边界，以及确认首响后恢复平时频率。 |
| 自动更新 | `broken updates keep…` 覆盖版本比较、SHA-256 失败保留旧版本、成功后只写更新包及交接文件。`Windows verifies and expands…` 用实际 PowerShell 和打包的 Node 完成损坏包拒绝、成功解包和启动前置检查，确认未到切换阶段时版本指针保留。 |
| 匹配证据与规则 | `system contact-add signals…` 验证添加系统消息只提供时间、忽略备注变更、首条外发排除原始系统类型。`matching uses inclusive…` 覆盖 5 分钟和 30 分钟边界、候选冲突及单独问候只建议。 |
| 多设备、存量导入、覆盖率和批量确认 | `a second verified device corroborates…`、`backfill readiness gates…`、`coverage and bulk recognition…` 覆盖跨设备强佐证、按归属拒绝、同步器完成标记、管理员权限、分组统计、批量操作回滚及幂等。 |
| 历史回归 | 原采集测试继续验证增量游标、旧消息修订、回放去重、丢回执重试、单聊范围、手动锁和采集过期。原客户身份迁移测试继续验证预览、备份和幂等。 |

## 账号与采集

0.0.18 的归档由 `collection_batches.source_instance_id` 标记采集来源。`participants` 提供 `participant_id`、显示名和 JSON 元数据，`messages` 提供发送者、方向、时间、消息类型和原始类型。现场已有记录中的内部数字参与者编号无法证明企微 userid。助手沿用注册表和本机账号目录发现，再从该来源唯一的外发发送者取显示名。明确提供 `wecom_userid` 时比较 userid，0.0.18 的现有数据走显示名与客户匹配率核对。员工在工作台使用的飞书显示名可以与企微成员名不同。 [WeComArchive 0.0.18 归档表](https://github.com/TorbenXiong/wecom-archive/blob/0.0.18/crates/archive-store/src/schema.rs)

服务端使用企微绑定时经 `user/get` 核验的成员显示名，已有绑定缺少该字段时首次核对再补读。对无明确 userid 的账号，从最近活跃的单聊最多取 24 个不同名称。显示名须一致，且至少有 2 个不同客户在当前人员名下唯一命中，命中比例至少 30%。线索不足或不一致时提示「请登录你自己的企业微信」，停止上传正文。后台每轮核对采集批次的来源；未知数字参与者可先提交匹配线索，绑定或人工认领后再传聊天。群聊、文档会话和系统会话排除，添加联系人系统消息只提交时间。

助手每 15 秒询问是否有待首响客户。正常采集周期为 5 分钟，存在待首响客户时按 1 分钟调度。首响新鲜度使用同一周期定义的 3 分钟阈值，采用服务端核验归档完成的时间。每轮完成后报告状态，吊销后即使重放旧批次也会拒绝。上一轮未结束时，手动和自动采集共用互斥锁。设备有多个时，首响和接入检查使用有效设备的最近成功时间。

## 匹配与演练

添加时间相差 5 分钟内唯一且没有强证据冲突可绑定。30 分钟内的首条人工外发与名称唯一同时命中时可绑定；单独问候只建议。保留原有手机号、名称与公司/时间佐证规则。新设备要并入已有绑定时，须在本人员候选范围内以唯一强信号印证，数字参与者 ID 不能跨设备单独用来绑定。

在临时拷贝上先跑 R1 人员迁移，再将副本内可用接口客资模拟为存量导入，按同一顺序运行三个固定规则版本。每次绑定占用一个候选，已有人工核验结果不作为本次规则的输入。脚本只输出数量，原目录逐文件哈希未变。任务 A 的原始实现只读 `wecom.createtime`，R1 已加入 `enteredAt` 回退，所以同时列出 R3 开工规则，便于归因。

| 规则 | bind | suggest | none |
| --- | ---: | ---: | ---: |
| 任务 A 原版 `ea1707d` | 0 | 74 | 64 |
| R3 开工前 `4f236bb` | 71 | 2 | 65 |
| R3 | 71 | 2 | 65 |
| R3 相对任务 A | +71 | −72 | +1 |
| R3 相对开工前 | 0 | 0 | 0 |

| 信号 | 命中会话 | 其中唯一 | 会话与候选命中次数 |
| --- | ---: | ---: | ---: |
| 精确名称 | 71 | 71 | 71 |
| 部分名称 | 2 | 2 | 2 |
| 旧规则 48 小时佐证 | 71 | 56 | 86 |
| 首条外发 0–30 分钟 | 28 | 26 | 30 |
| 唯一手机号 | 0 | 0 | 0 |
| 备注名 | 0 | 0 | 0 |
| 公司 | 0 | 0 | 0 |
| 添加系统消息 5 分钟 | 0 | 0 | 0 |

| 补充计数 | 数量 |
| --- | ---: |
| 副本已有接口客户 / 员工名下参与匹配 | 111 / 77 |
| 本机会话 / 聊天记录 | 138 / 1443 |
| 可用首条外发会话 / 添加系统时间会话 | 137 / 0 |
| 名称加原有时间绑定 / 名称加首条问候绑定 | 58 / 13 |
| 无候选中有外发但无同人 30 分钟候选 / 无外发 | 64 / 1 |
| 缺失的存量客户（任务说明）/ 本次离线补回 | 76 / 0 |
| 源副本变更 / 外部业务接口请求 | 0 / 0 |

```powershell
node scripts/rehearse-collector-matching.mjs --source $ReadOnlySnapshot --link $ApprovedLink
```

## 发布与现场验收

本次使用 Windows Node.js 24 的 `node.exe` 加脚本方案。当前环境没有 SEA 注入工具和可用的单文件打包工具链，发布包没有新增 npm 依赖。使用仓库固定 SHA-256 的 WeComArchive 0.0.18，并随包附上两个组件的许可证。版本清单与通用 ZIP 由 `scripts/build-collector.mjs` 生成。员工从工作台下载时才加入服务地址及一次性配对码。 [WeComArchive 0.0.18 发布页](https://github.com/TorbenXiong/wecom-archive/releases/tag/0.0.18) · [Node.js 24.18.0 发布页](https://nodejs.org/en/download/archive/v24.18.0)

已验收 `collector-1.0.0.zip`（41,112,307 字节，SHA-256 `cf47e587bc7b70af9e644c069f1f2895fc2852362d35452a344f33da9387dbe4`）。通用包通过校验、解包、自带 Node 启动前置检查、安装与卸载 `-WhatIf`、PowerShell 更新解包和临时目录版本指针切换。

1. 按 README 生成并放置发布文件，核对团队 HTTPS 地址和员工电脑对证书的信任。上云时更新团队地址，新下载会使用该地址。已绑定设备在地址迁移时重新下载、配对。
2. 老板从「待认领会话」导入企微存量客户。R1 保留在原客户卡的历史会话可在停写备份后用身份迁移 CLI 预览和应用，再核对覆盖率。候选并入只对当前选中的行进行。
3. 使用一台代表性的普通员工 Windows 电脑验收登录自启动、安装/卸载、托盘、企微最小化后的登录判断、账号切换以及 WebView2。实际长耗时采集轮次要核对完成频率及首响新鲜度。发行证书由部署方决定是否配置，多台电脑先选一台做安装和更新验证。

本轮对 R2 规定的三分钟阈值使用共享常量，已有测试断言没有修改。按任务的运行约束，现场企微采集、业务 API、真实计划任务及生产部署仍待验收。

## 最终测试

`node --test tests/*.test.mjs` 原样统计如下。

```text
ℹ tests 183
ℹ suites 0
ℹ pass 183
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 10709.7233
```

变更代码的 `TODO`、`FIXME`、`not implemented` 及空异常处理扫描返回 `rg exit code 1`，无命中。`git diff --check` 与生成的客户端一致性检查通过。
