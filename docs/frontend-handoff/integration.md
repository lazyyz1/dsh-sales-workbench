# 01　先跑通同一份代码

B 负责从候选组装到发布后复验。这里的试验都在本地、临时目录、测试身份和模拟数据下进行。没有改写 B 的分支、主线或生产数据。

## 取代码

先读取 [线上状态说明](../CURRENT-STATUS.md) 和本次[交接首页](README.md)。下列分支可能继续更新。集成前记录真实 SHA。如果 B 有本地未推的工作，先保留它，再与下表比较。

| 版本 | 本次记录 | 作用 |
|---|---|---|
| `main` 与 `integration/sales-rebuild` | `259a81044539077ba60adb4b6b6668bf9c85e427` | 两边的共同基线 |
| [PR #46](https://github.com/lazyyz1/dsh-sales-workbench/pull/46) | `0d9863555d6964eeecf5a668b58492d9e30734bb` | 草稿，基于集成分支，已在 B 候选中 |
| [B 候选](https://github.com/lazyyz1/dsh-sales-workbench/tree/783c67756f49eb8f26264aa9c3041da98bc96446) | `783c67756f49eb8f26264aa9c3041da98bc96446` | 基线之后 10 笔，含 #46 两笔和合并提交 |
| [A 分支](https://github.com/lazyyz1/dsh-sales-workbench/tree/codex/sales-a-followup) | `8385cb3527b0a78a87fbcb90cb8599ed43f413fd` | 本次前端源码和构建基准。文档提交另在分支顶部 |

```sh
git status --short --branch
git fetch origin
git rev-parse origin/main origin/integration/sales-rebuild origin/feat/b-candidate origin/codex/sales-a-followup
git merge-base origin/feat/b-candidate origin/codex/sales-a-followup
git merge-base --is-ancestor 0d98635 origin/feat/b-candidate
git log --oneline --left-right origin/feat/b-candidate...origin/codex/sales-a-followup
git merge-tree --write-tree --name-only --no-messages origin/codex/sales-a-followup origin/feat/b-candidate
```

最后一条有冲突时返回 1，不改变检出分支。请在干净的集成副本，从最新共同基线新建候选，先纳入 B 已审查的变更，再合入 A 整条分支。不要再次拣入 #46、旧 A 看板分支或旧重构分支。保留独立 PR 的安全、证据和迁移复测记录。不要在 `main` 上直接解决冲突。

## 两边已有的投入

| 来源 | 实际包含 | 如何保留 |
|---|---|---|
| A `ffb863c` 至 `31021ad` | 旧前端清理、可视化工作台、手机与企微，跟单队列和明细、按客分组、七日互动、建议识别、空档、画像修正、转写、测试 | 早期 A 也改了服务端和测试夹具。保留 `sales-inbox/modules/mobile-api/followup-*.mjs`、`plan-*.mjs` 及路由、存储、模型注入和录音接线。只取浏览器包会丢业务能力 |
| A `d5966cf` 至 `49b45ae` | 登录和管理、军师、朋友圈制卡、归档回执、看板状态、旧查询兼容、历史来源、人名 | 同步 `deploy/linux/office-*.html`、`mobile-client`、`sales-inbox`、`boss-board`、前端构建与测试 |
| A 本次收尾 | 客户范围、截图逐行复核、通话速记、动作开关、移除代管编辑、双端看板统一、精确下钻和回归用例 | 核对 `boss-board/web-src/mount.js`、`scripts/build-boss-board-client.mjs` 及本仓库 Work Pulse 的 React 依赖和许可证。网页先加载 `web-entry.js`，再加载 `boss-board.js` |
| B `1dd4e15`、`0d98635`、`7f10a03` | 历史聊天读证据表，移除旧采集器，合并 #46 | 后续去重、原图和迁移检查依赖这一批 |
| B `edd0e53`、`39034a2` | 公司内读取、他人只读、查看留痕、指定看板权限、停用代管、勿扰、未知发言人、核价脱敏、非目标过滤 | 保留逐请求服务端检查，特别是老板、媒体、军师、旧会话和旧代管数据 |
| B `64512ec`、`6541fd7` | 有效沟通条件变更、通话动作、旧计划清理、订单摘要、截图原始行、重放及痛点 | 重点核验能力声明、计数回执和双端展示有无差异 |
| B `24975ef`、`e3e52a4`、`783c677` | 按号日报、撤销回写、按号详报、业绩归属、重加、重点名单及健康度、质检复核、摘要性能 | 这些是候选中的实现。真实飞书、跨日、权限、迁移和压力测试仍需签收 |

## 三个冲突文件与未标红的阻断项

| 文件 | 位置 | B 处理方式 |
|---|---:|---|
| [customers-routes.mjs](../../sales-inbox/modules/mobile-api/customers-routes.mjs) | 7 处 | 合并参数白名单、参数返回、构造依赖、查询签名、候选行、卡片字段、分页响应。两版不能整文件二选一 |
| [recordings.mjs](../../sales-inbox/recordings.mjs) | 1 处 | 采用 B 的本人写入限制，保留 A 的 `asrConfigured`、`retryForCustomer`、版本和转写读取。复核上传、列表可操作位和重试授权一致 |
| [b1-mobile.mjs](../../tests/fixtures/b1-mobile.mjs) | 1 处 | 同时保留 A 的 `transcribe` 注入与 B 的 `legacyDeputy` 测试数据、`createFeishuLogin` 测试替身。旧代管记录用于验证失效，不恢复授权 |
| [followup-plan.mjs](../../sales-inbox/modules/mobile-api/followup-plan.mjs) | 模块载入失败 | B 的 `shared.mjs` 已移除 `readOnlyFlags`。从 `./customer-access.mjs` 引入 `customerFlags`，三处 403 使用本次鉴权的 `customerFlags(access)`，不要引回全局写权限 |
| [followup-transcript.mjs](../../sales-inbox/modules/mobile-api/followup-transcript.mjs) | 转写读取 500 | B 的 `viewSnapshot` 改为两个参数。改用 `viewSnapshot(storage, () => …)`，把身份留在闭包，继续审计读他人录音 |
| [followup-plan-board.mjs](../../sales-inbox/modules/mobile-api/followup-plan-board.mjs) | 权限语义 | `mayReadPlans` 仍检查旧 TEAM 范围。按 B 统一鉴权结果重审同公司只读，删旧门槛前验证跨租户、旧票、历史号、原图和转写。个人日程只取本人 |
| 客户目录 | 历史客户消失 | 先按原记录判权，普通列表保留 B 的 `forDisplay` 和 `restricted`。未升级的客户只读，不给计划写权，不参与重点名单。历史数据不允许靠前端补齐后回写 |

### 客户列表实现核对

1. 默认 `scope=mine`，全公司只读查询显式 `scope=all`。保留 `planBucket` 和 `focus=saPipeline`。建议拒绝混用两个分组口径。看板查询必须先验指定管理员会话，保留 `activeSalesMembers` 对应范围。销售工作台不能借 `focus` 扩权。
2. `planModel` 与 `activeSalesMembers` 都要传入。游标签名绑定租户、操作人、会话、范围、工作号、负责人、重点条件、计划分组、筛选、排序和快照。条件变化从第一页重读，禁止拼接。
3. 普通客户有 `counts`，计划分组要有 `planCounts` 与 `planSummary`，卡片保留 `...extra`、`...customerFlags(access)`、版本、真实负责人及工作号显示名。先做权限过滤，再算每客摘要和总数。切号和搜索不应隐藏本人其他工作号的时间冲突，不展示他人冲突详情。
4. `scope=all` 的计划读取必须落查看记录。检查旧 `readSnapshot` 是否回滚了写入，反复读取同一资源按业务规则去重。录音多段读取只记一次播放。
5. 先执行下列无网络导入检查，再执行[验收脚本](verification.md)。语法检查不能识别缺失的具名导出。

```sh
node --input-type=module -e "await import('./sales-inbox/modules/mobile-api/customers-routes.mjs'); await import('./sales-inbox/core/routes.mjs')"
node scripts/build-client.mjs
node scripts/build-mobile-client.mjs
node scripts/build-boss-board-client.mjs
git diff --check
```

上述适配仅在临时副本试验过。交接分支没有替 B 改业务后端。请在正式集成分支上复做、评审并跑全量。
