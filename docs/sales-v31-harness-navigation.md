# Harness 路线 1 侧栏多级目录与 `postMessage` V1 导航协议

> 本文件独立存放 Harness 侧边栏与销售工作台 iframe 之间的前端宿主导航协议。为避免 [tests/mobile-client.test.mjs](../tests/mobile-client.test.mjs) 将 `docs/sales-v2-*.md` 中的全大写下划线标识符误判为业务错误码，本协议不写入 `docs/sales-v2-*.md`。

## V10 按人选界面（已对本次 7 个销售账号开放，未入选默认保留 bd2cfa1 版）

办公网关读取独立的 `DSH_OFFICE_V10_ROLLOUT_FILE`（受保护的本机普通文件绝对路径），或 `DSH_OFFICE_V10_ROLLOUT`（内联 JSON）。沿用下节的租户和员工稳定键格式，不继承 3C 名单。建议先预置双空文件。环境变量变更需要网关重启，已配置的文件可通过同目录原子替换热更新。

```json
{"tenantId":"example","sales":[],"boss":[]}
```

- 将示例租户替换为核验值。仅把获准试点的 P- 编号加入对应数组。sales 控制独立销售侧栏及两种入口内的销售档案，boss 控制已启用独立看板的外观。登录前大厅保留旧版，已有有效岗位及入选身份时才显示对应新版。未配置、文件无效、两个来源冲突、租户不符或未入选均保留旧版。原会话、岗位与入口授权失败仍按原契约拦截。
- 页面加载时确定布局，名单变更不强制刷新在途页面。移除单人或双空后先保存草稿、等上传及提交回执，再重新打开整个页面。界面切换不撤权、不切入口、不改变本人卡和 4A 开关，不修改数据。紧急撤权仍走原权限流程。
- 两版共用业务代码与权限请求。静态 classic 样式来自 bd2cfa1，仅复用旧样式与布局。构建脚本仍维护 V10 主题。更改共享客户端后重建 client.js。回归覆盖 office-v10-rollout、phase3c-rollout 和 pc-cohort-browser。

## 3C 按员工选择销售和老板入口（已为本次 7 个账号启用独立销售入口，独立老板入口关闭）

网关分别读取 `DSH_OFFICE_STANDALONE_SALES` 和 `DSH_OFFICE_STANDALONE_BOSS_BOARD`。只有值为 `1` 的入口允许走独立页面。员工仍须通过飞书登录和原有岗位、会话及资源校验。名单不授予岗位、不改变企微绑定、客户主责或业务数据。

| 服务端配置 | 已开启的入口如何分流 |
|---|---|
| 未配置名单文件，也未配置内联名单 | 兼容原有全员开关，所有已获该入口权限的员工走独立页 |
| `DSH_OFFICE_STANDALONE_ROLLOUT_FILE` | 指向本机受保护的普通文件，使用绝对路径。每次检查名单时识别文件替换，支持运行中切换 |
| `DSH_OFFICE_STANDALONE_ROLLOUT` | 内联 JSON，适用于固定名单。更改环境变量需重新启动相应进程 |
| 同时配置两种来源、文件不可读或内容无效 | 受影响的分流请求返回 503，不能依赖旧名单或自动放开。关闭相应总开关仍可回到原入口 |

名单格式示例使用合成编号。两个数组可分别为空，缺少的数组按空处理。文件使用 UTF-8，最大 64 KiB，只允许以下字段。员工编号必须为本企业的内部人员编号，不以姓名、手机号、企微号或客户端参数认人。

```json
{"tenantId":"tenant-fixture","sales":["P-example"],"boss":[]}
```

1. 试点前先准备有效的双空名单，再启用所需的总开关。确认原路径、身份检查和回退资源可用。真实名单和凭据留在部署目录外，不进入仓库、员工实例或浏览器。
2. 每次变更先验证完整名单、权限和目标员工，保留上一份有效配置。将新文件写入同一文件系统的临时位置，设置同等权限后原子替换目标文件。不要原地截断重写。热更新仅指替换已指定的文件，不包括首次部署或修改总开关。
3. 对照一名试点员工和一名非试点员工，分别打开原有地址。已开启的独立看板只展示获准汇总，不包含原版明细和处置。销售与看板可独立选人。已有个人通用工作区、人事与其他部门仍沿用原宿主。
4. 单人回退删除对应数组中的编号。全部回退使用同企业双空名单。**不要通过删除名单变量回退**，总开关开启时省略名单会恢复为全员模式。文件丢失时应恢复有效文件。回退不改库，不重放业务。
5. 名单变更在后续请求及重新进入时应用。切换前提示员工保存草稿，等在途录音和业务提交结束。独立旧页带身份标记的请求在回退后被拒，返回 403 `PLUGIN_DENIED` 及 `standaloneDisabled: true`。旧汇总接口返回 404。页面清屏，员工重新打开对应入口。已送达的写入可能已成功，先核对原记录，禁止自动重发。

原入口回退须为个人实例预留容量。启动中的实例计入上限，正在处理写入的实例不作为容量淘汰对象。没有可用位置时返回 503，先保留在途操作，不连续重试。身份无法核实时暂停敏感访问。新旧版本切换不代表其他插件或所有长连接已被停用。

本地复测可在仓库根目录单独运行 `node tests/phase3c-browser.mjs`，前提与下方 3B 浏览器脚本相同。并发测试使用 `node tests/phase3c-load.mjs --rollout-file`，加 `--paced` 可在轮次间加入等待。两个脚本只使用合成员工及隔离环境。

## 2C-2 独立销售入口（本地验收，默认关闭）

办公网关启用 `DSH_OFFICE_STANDALONE_SALES=1` 时，`/?sales-entry=workbench` 直接显示销售目录，复用现有团队页和 V1 消息协议，无需启动个人 Harness。关闭开关后，原工作台继续承接入口。此开关与独立老板看板分开，均不改变岗位授权。下文的 Harness 侧栏补丁仅适用于原宿主。

- 从 `/sales`、`/sales/team` 或旧销售面板进入时保留客户、红线和设置目标。单独的 URL 片段不会发到服务端，独立页书签应包含 `?sales-entry=workbench` 或 `?sales-entry=setup`。原宿主的同源内嵌页仍可打开 `/sales/team?desktop=1`。
- 独立目录只挂载一个同源业务页 `/sales/team?desktop=1&standalone=1`。目录与内页分别使用服务端返回的权限，只有两者都允许才显示团队日报、红线处置。普通销售可打开 AI 军师、客户档案和账号与设置。成交沿用客户卡入口。
- 消息只接受指定窗口、同源、当前页面代次和允许字段。初次握手、重新可见和前台每 30 秒重新核对身份和岗位。退出、换人、撤权或身份无法核实时卸载业务页。重新打开时通过公司登录恢复合法目标。
- 同名业务接口仍由 Core 处理。入口与派生票据的校验见[公司员工身份](office-feishu-identity.md)。默认查看本人的客户，全部客户、查看记录和写入资格继续按[销售规则](sales-sop-rules.md)执行。

### 独立入口与原入口并存

- 同一页面内切换书签时，以新目标为准。已完成导航的目录和刷新地址保持一致，跟进总表与团队日报分别保留目标。内页重载时按当前有效权限恢复，后台页面回到前台先核实身份。
- 登录页确认公司会话已失效后，通过同源 `dsh-office-session-v1` 频道发送 `{type: "OFFICE_LOGOUT", at}`，其中 `at` 为毫秒时间戳。通知不包含身份或凭据。独立销售页与只读看板先隐藏内容，再向服务端复验。通知本身不授权、不触发第二次注销。浏览器不支持时仍按可见性与定时检查。
- 浏览器对 `/favicon.ico` 与 `/favicon.svg` 的 GET、HEAD 请求由办公网关直接返回公用的「鑫世界 AI」品牌图标（200）。图标请求不经过个人实例。原入口的读请求随浏览器断开而取消，已提交的业务写入继续按原规则处理。
- `tests/phase3b-browser.mjs` 可单独复核新旧入口。先准备本仓锁定的 runtime、可由 Node 解析的 Playwright 及本机 Chrome。按需设置 `CHROME_PATH`，从仓库根目录执行 `node tests/phase3b-browser.mjs`。脚本在临时目录创建隔离身份和测试库，使用模拟飞书和模型。旧入口启动真实个人 Harness，独立入口断言没有启动个人实例。脚本还核对三个统计周期的授权销售汇总和看板退出，截图默认保存在临时目录。

## 1. 架构定位与唯一真实面板

- 销售工作台在 DeepSeek Harness 中保持**唯一真实面板 ID `sales-mine`**，不拆分为多个独立面板 ID，不创建多个并存 iframe。
- 宿主侧通过 `deploy/linux/office-sidebar.mjs` 为包含销售权限的员工 profile 派生私有 `office-sidebar` 模块（写入该员工 profile 目录，绝不修改共享 `runtime/node_modules`），仅在 `id === 'sales-mine'` 时在宽侧栏模式下渲染可折叠二级目录；折叠至 56px 窄栏或非销售面板（`boss-board`、`hr-workbench`、`work-journal` 等）与原生行为完全一致。
- 必须覆盖全部 3 条启动链路：`deploy/linux/office-gateway.mjs`、`scripts/dev.ps1`、`deploy/linux/launch-harness.sh`。

### 补丁 10 项护栏
1. **严格版本锁定**：仅允许对 `@deepseek-ai/dsh-client-ui-sidebar@0.2.1-rc.2` 生效。
2. **源码 SHA-256 校验**：上游 `lib/client.js` 摘要必须严格等于 `4d4535b9ac9160e13067b1f8a8510d158da2aaf6a15191b418a5956261ff9b3e`。
3. **唯一结构锚点**：仅允许替换出现次数严格为 1 的锚点 `function PanelRow(` 与 `panels.map(({ id, label })`，禁止匹配出现多次的 `selectPanel(id);`。
4. **产物校验与元信息**：生成补丁产物后校验非空、语法合法并记录源/产物摘要至 profile 侧元信息。
5. **幂等写入**：内容未变时不重写文件（保护 Harness 基于 mtime 的静态资源缓存）。
6. **零共享依赖污染**：仅写入各员工 profile 内 `./office-sidebar/`，禁止改写 `runtime/node_modules`。
7. **缓存失效联动**：将补丁源码/配置摘要纳入 `office-gateway.mjs` `.profile-stamp` 计算。
8. **重装重验**：上游包升级或摘要变化时自动抛错并回退，不注入半残补丁。
9. **开关与异常自动回退**：设置 `DSH_OFFICE_SIDEBAR_SUBMENU=0` 或补丁校验失败时自动回退原生 `ui-sidebar`，前端通过兜底栏无损工作。
10. **非销售零影响**：`plugins` 不含 `'sales'` 的员工不禁用原生 `ui-sidebar`，不挂载 `office-sidebar`。

## 2. 旧入口归一化规则

所有旧面板参数、书签 Hash 与 `sessionStorage` 记忆统一归一化到唯一面板 `sales-mine` 与合法模块枚举：

| 旧入口 / 书签 / 参数 | 归一化目标面板 | 默认落点模块 |
|---|---|---|
| `?panel=sales-archive`、`#sales-archive`、`#sales`、`#sales-workspace`、`#sales-mine`、`?sales-entry=workbench` | `sales-mine` | `customers` |
| `#sales-deals` | `sales-mine` | `customers`（客户卡内单点成交入口） |
| `#sales-daily`、`#sales-team`、`#sales-reports` | `sales-mine` | 有 `capabilities.viewTeamDaily` 落 `reports`，否则落 `customers` |
| `#sales-redline`、`?quality=<id>` | `sales-mine` | 有 `capabilities.qualityReview` 落 `redline`，否则落 `customers` |
| `#sales-settings`、`#sales-wecom`、`#sales-conn`、`#sales-team-accounts`、`?sales-entry=setup` | `sales-mine` | `settings` |
| `#sales-coach` | `sales-mine` | `coach` |
| `sessionStorage[storageKey] === 'sales-archive'` | `sales-mine` | `customers` |

## 3. 合法模块枚举与能力位裁剪

合法模块枚举固定为 5 项：

```js
['coach', 'customers', 'reports', 'redline', 'settings']
```

服务端在 `GET /sales/team-api/session-info`、`GET /sales/team-api/customers?view=bootstrap` 与完整客户数据响应中由同一服务端函数计算并返回 `capabilities`：

```json
{
  "capabilities": {
    "viewTeamDaily": true,
    "viewTeamDealDetails": true,
    "backfillAllDaily": false,
    "qualityReview": true
  }
}
```

- `coach`（AI 军师）：`salesAccess !== false && !boardOnly` 时可见。
- `customers`（客户档案）：`salesAccess !== false && !boardOnly` 时可见。
- `reports`（团队日报）：仅 `capabilities.viewTeamDaily === true` 时可见。
- `redline`（红线处置）：仅 `capabilities.qualityReview === true` 时可见。
- `settings`（账号与设置）：始终可见（按角色展示「我的」与「公司/团队」分区）。
- 切换销售视角后立即按服务端重新计算的 `capabilities` 同步刷新二级目录，禁止沿用管理视角能力位。

## 4. `postMessage` V1 协议信封

### 安全校验
- 宿主端与 iframe 端均**严格校验 `event.origin === window.location.origin`**。
- 宿主端严格校验 `event.source === iframeRef.current?.contentWindow`；iframe 端严格校验 `event.source === window.parent` 且 `window.parent !== window`。
- 所有消息必须包含 `version: 1` 与合法 `type`；未知字段、超范围模块名或非白名单 `params` 一律忽略或返回 `{ ok: false, reason: 'invalid' }`。
- `params` 仅允许白名单标量键（按模块校验，禁止传入令牌、任意 URL、HTML 或完整客户对象）：
  - `coach`：`customerId?`（长度 ≤ 128 的客户 ID）
  - `customers`：`customerId?`、`planBucket?`（`all|late|today|wait`）、`scope?`（`mine|all`）
  - `reports`：`date?`（`YYYY-MM-DD`）
  - `redline`：`qualityId?`（长度 ≤ 128）
  - `settings`：`section?`（合法设置分区标识）

### 信封定义

| 方向 | `type` | 载荷字段 | 语义 |
|---|---|---|---|
| iframe → 宿主 | `SALES_READY` | `{ version: 1, type: 'SALES_READY', generation?, module, capabilities, salesAccess, badges? }` | iframe 完成初始化或权限/视角变化时上报当前模块与能力位 |
| 宿主 → iframe | `SALES_HOST_ACK` | `{ version: 1, type: 'SALES_HOST_ACK', generation, submenuAvailable: true, activeModule? }` | 宿主确认路线 1 侧栏已接管导航；iframe 收到后隐藏页内 5 模块兜底栏 |
| 宿主 → iframe | `SALES_NAVIGATE` | `{ version: 1, type: 'SALES_NAVIGATE', requestId, generation, module, params? }` | 宿主请求切换模块（父端维护单调递增 `generation`） |
| iframe → 宿主 | `SALES_NAVIGATED` | `{ version: 1, type: 'SALES_NAVIGATED', requestId, generation, ok, module, reason? }` | 原样回传 `requestId` 与 `generation`；无权访问返回 `{ ok: false, reason: 'forbidden', module: currentModule }` |
| iframe → 宿主 | `SALES_STATE_SYNC` | `{ version: 1, type: 'SALES_STATE_SYNC', generation, module, capabilities, salesAccess, badges? }` | 页内跳转（如客户卡点击「问军师」或切换视角）同步更新侧栏高亮与权限项 |
| 双向 | `SALES_LOGOUT` | `{ version: 1, type: 'SALES_LOGOUT', requestId, generation }` | 登出广播；按 `requestId` 双向去重防循环，iframe 同步递增本地会话代次并作废 `v2Token` 与在途 `v2TokenRead` |

### 兜底栏与会话代次防护
- **握手超时 / 补丁回退**：当页面运行在独立浏览器标签页、原生未补丁 Harness 或握手超过 600ms 未收到 `SALES_HOST_ACK(submenuAvailable: true)` 时，工作台自动展示按 `capabilities` 裁剪的轻量 5 模块兜底栏，确保所有功能可达。
- **`v2TokenRead` 登出竞态防护**：`sales-inbox/client-src/v2-ai.js` 维护单调递增的 `v2SessionGeneration`；登出或切换视角时立即递增代次、清空 `v2Token` 与 `v2TokenRead`，任何早于当前代次返回的 `pc-mobile-session` 响应禁止回填 `v2Token`。
- **卸载清理**：宿主 `TeamSalesPanel` 与 iframe `SalesWorkbench` 卸载时必须移除 `message` / `hashchange` 监听、清除握手定时器并中止在途请求。
