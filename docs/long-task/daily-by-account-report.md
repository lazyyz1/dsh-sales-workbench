# 销售日报按接待企微号统计

分支为 `integration/sales-rebuild`。本次交付为本地工作区修改。对 12 月 10 日的验证使用合成客户、临时数据库和模拟飞书。线上当天的实际人数尚未核验。任务消息未附 `-o` 路径，报告保存在允许改动的 `tests/` 目录。

## 名单和指标

- 一个客户由客户卡上的 `wecom.corpId` 和 `wecom.memberId` 共同归号。号行 ID 为 `WA-<corpId>-<memberId>`。各段分别做 URL 编码，段内连字符编码为 `%2D`，避免两个不同组合生成同一键。普通 ID 如 `WA-wwFixture-yuki`。
- 按统计日的业务时区和截点向前取 30 个完整日报窗口。12 月 10 日以默认截点计算，名单从 11 月 10 日 22:00 起，到 12 月 10 日 22:00 前。名单还包括在当期有截图、录音或成交等数据的号。默认当期从前一日 22:00 起，22:00 整进入下一期。
- 别名优先取 `wecom_account_profiles.display_name`，其次取绑定或待认领目录的账号名称，再取客户的 `owner.name`。以上均为空时显示成员 ID。适用本企业租户，旧卡结合人员、账号和企业归属判断。无法区分租户的历史卡不进入汇总。
- 新加好友按客户去重。有本租户新增或重新添加的有效事实时，以事实时间为准；尚无此类事实的客户使用 `wecom.addedAt || enteredAt`。确认截图沿用确认时间、客户发言、撤销和旧截图校验，并要求批次企业与客户企业一致。同一客户多批截图计一次。每条有效录音计一次电话。已确认成交沿用登记时间和收款口径，金额按分汇总。
- 待认领号独立成行。已忽略号、缺企业 ID 或成员 ID 的客户，在当期有数据时合并为 `WA-other`（其他来源）。只有历史活动时不生成该行。团队合计包含该行，卡片副标题的号数仅计可识别且未忽略的号。

## 可见结果

工作台日报和 `view=personnel-preview` 继续提供 `rows[].id`、`name`、原有指标及活动、合计字段。员工只能读其当前 active 绑定与当期名单的交集，可一次返回多行。没有绑定时返回空数组。主管和管理员在日报读取其企业的全名单。个人上传可以传 `accountId`，省略时依次处理本人当期各号；保留顶层 `receipt`，并在 `rows` 返回逐号回执。

飞书沿用原表及十列。`销售` 写号显示名，`同步键` 为 `YYYY-MM-DD|WA-…`。新键首次新增，重跑核对并复用同一记录。按人历史行和已有视图保留。新视图以号的显示名命名，按销售字段 ID 筛选该显示名，沿用隐藏旧列及日期倒序设置。已存在同名视图时跳过。别名改变时，原视图保留原名和筛选，后续维护可新增新别名视图。群卡沿用单卡、截止时间和发送重试机制，零业务号列入“今日无数据”。

## 文件和入口

| 后端文件 | 修改的函数与用途 |
| --- | --- |
| `sales-inbox/daily-accounts.mjs` | 新增 `dailyAccountId`、`dailyAccountDirectory`、`dailyAccountPreview`，处理号身份、租户判定、历史名单和客户指标。 |
| `sales-inbox/daily-metrics.mjs` | `dailyInputs` 增加日报专用的当期及 30 天添加事实。老板看板沿用原有 `dailyPreview`、`boardScreenshotStats`、`screenshotOwner` 和截图来源逻辑。 |
| `sales-inbox/core/index.mjs` | `dailyPeople` 接入账号与别名目录。日报调度取消按员工角色筛选。 |
| `sales-inbox/core/reports.mjs` | `createDailyService` 传递统计及名单窗口，`createReportServices` 接入新增视图策略，`dailyGroupCard` 展示号数。 |
| `sales-inbox/sales-daily.mjs` | `accountReport`、`reportWithStatus` 接通预览与回执；`tick`、`uploadDaily`、`backfillScope`、`backfillPreview`、`runDailyBackfill` 和个人读写入口改用号行。看板的 `aggregate` 继续服务人员统计。 |
| `sales-inbox/daily-upload.mjs`、`daily-views.mjs` | `createDailyUpload` 对号行只查精确同步键；`createDailyViews` 只新增所需账号视图，可重试本任务创建但尚未配置完的视图。 |

## 指定日期只补表

在实际执行环境中，使用仓库已有命令，并将占位路径换为该实例的数据目录和配置文件。以下为操作说明，本次未执行线上补写。

```powershell
node scripts/backfill-daily-feishu.mjs --data-dir "<数据目录>" --config "<core.json>" --from 2026-12-10 --to 2026-12-10 --dry-run
node scripts/backfill-daily-feishu.mjs --data-dir "<数据目录>" --config "<core.json>" --from 2026-12-10 --to 2026-12-10
```

指定同一天会重算该日完整名单，包括零业务的号。执行阶段走 `daily-backfill`，只操作日报表及其视图，群卡发送器不参与。已同步、人工定版或已撤回的号行沿用现有跳过规则。核对命令输出中的 `uploaded`、`skippedSynced`、`skippedLocked`、`failed`，再用当日号行核对团队合计。

## 测试修改原因

| 测试文件 | 修改原因 |
| --- | --- |
| `daily-rebuild.test.mjs` | 为截点、重启、迟到成交、群卡及视图测试补充真实形状的企微身份和成交客户 ID。断言改成号行、号数、原四个视图与旧名保留。新增 30 天边界、事实优先、旧客当期活动及跨企业截图排除。 |
| `batch1-projections.test.mjs` | 轻量回执与预览改为查同一账号键。新增经过认证路由的 SQLite 集成测试，覆盖未认领、错绑、别名、多号、解绑、主管权限、忽略及跨租户数据。 |
| `daily-backfill.test.mjs` | 以企业和成员 ID 替代人员同步键，检验离职和移出岗位后仍归原号。新增指定日补写、零业务号、同名旧人员行保护、重复执行及零发卡断言。 |
| `daily-automation.test.mjs` | 自动上传名单由近期进客决定，人工上传、快照失效、锁定和撤回使用 active 绑定号。 |
| `daily-deals.test.mjs` | 成交客户与账号关联，核验纯成交日的归属、金额、号回执及同一行的版本更新。 |
| `m2-funnel.test.mjs` | 交接前后的人员事实保留原归属，日报与飞书断言使用客户接待号。 |
| `m5-business.test.mjs` | 历史日补写和人工锁定使用号键，保留与老板看板的合计对照。 |
| `people-identity.test.mjs` | 迁移后的旧客户按固定业务日期核对，并检验原成员 ID 带连字符时的号行。 |
| `real-data-cleanup.test.mjs` | 个人上传测试提供有效绑定及历史客户，验证无绑定时返回空结果、上传次数不增加。 |
| `standalone-workbench.test.mjs` | Harness 代理测试补全企业租户及两张客户卡的接待号，验证已授权管理员能读到两个号。 |

## 测试结果

Node v24.20.0，Windows。逐个比较修改前后失败用例名称，**新增失败 0 项**。

| 执行方式 | 修改前 | 最终工作区 |
| --- | --- | --- |
| 原始命令 `node --test tests/*.test.mjs` | 143 个测试文件启动时均报 `spawn EPERM` | 同样 143 个文件启动失败，测试体未运行 |
| 完整用例，同进程 `--test-isolation=none` | 1,259 项，1,210 通过，46 失败，3 跳过 | 1,262 项，1,213 通过，46 失败，3 跳过 |
| 日报、老板看板 V2、历史补传和相关接口的 9 个重点测试文件 | — | 64 项通过，0 失败 |

最终全量测试的失败名单与基线一致。原有失败中既有 Windows 拒绝启动 PowerShell、FFmpeg 等子进程，也有既有业务断言失败。人员身份迁移测试在标准环境中被 DPAPI 的子进程限制阻断；单独使用临时合成配置密钥复核时，新的历史日报断言通过，随后遇到客户计划接口的 200/409 断言。该临时密钥未写入交付文件。

`git diff --check` 通过，禁止改动的路径无差异。未运行面向业务实例的补写命令，未连接真实飞书或模型，未 commit 或 push。

## 风险与回滚

- 同名账号有不同同步键，但飞书按显示名筛选，可能在同一视图出现。按日期直接汇总整张表也会同时包含新旧两种口径。核对新日报时应限定当日的 `|WA-` 号键。
- 历史回算使用当前客户卡的接待号与当前管理员别名。历史号字段缺失或后来被更正，会影响归属。人工锁定的已发布号行仍需单独复核。
- 本次没有数据库结构迁移、提交或推送。代码回滚可恢复本次列出的文件并移除新增的日报模块。部署后的代码回滚不会自动删掉飞书上已经新增的号行和视图；保留旧人员行、原四个视图及群卡发送台账即可沿用旧口径，避免历史卡片重复发送。
