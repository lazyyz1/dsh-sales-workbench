# Batch 2 第一项交付：六字段客户画像与截图识别自检

2026-12-10，分支 `integration/sales-rebuild`。画像复用客户档案的事实、人工修正和队列。前端可用一次 GET 取得展示内容和编辑所需版本。

## 画像接口

`GET /sales/m-api/customers/:id/portrait` 使用现有 mobile Bearer 和客户访问范围。成功返回 `{ version, fields, summary }`。`version` 是档案版本字符串，保存时应原样传回。客户详情的数字版本用于 CRM 数据。

| fields 下的 key | 标签 | 对应档案字段 |
| --- | --- | --- |
| city | 所在城市 | region |
| subject | 经营科目 | business |
| scale | 校区与学员规模 | scale |
| needDirection | 核心需求方向 | 优先 focus，未知时取 needs；编辑和恢复均操作 focus |
| blocker | 未转化卡点/顾虑 | concerns |
| decision | 决策人关系 | decision |

每个字段都有 `label, value, state, manual, quote, at, candidates`。`state` 的三个取值为 `value`（有值）、`unknown`（暂无事实）、`cleared`（人工清空）。人工清空的 focus 保留清空状态。`quote` 和 `at` 来自所选字段最新的生效依据；人工值或缺少依据时两者均为 `null`。`candidates` 原样返回所选档案字段的待核候选，空时为 `[]`。

`needDirection.category` 为辅助分类。多类同时命中时依次优先“招生获客”“校区经营”“少儿AI项目”，无匹配返回 `null`。展示和保存均以原始 `value` 为准。

`summary` 用 ` · ` 拼接城市、经营科目和规模，例如“广州 · 少儿英语 · 120人单店”。缺项跳过，全空返回 `''`。客户详情响应**顶层**提供 `portraitSummary`，档案不可用时仍可打开详情。按企微标识定位和速记成功响应沿用同一详情结构。列表保持原有读取路径。

### 保存与权限

`POST /sales/m-api/customers/:id/portrait` 接受 `application/json`，上限 16 KiB。例如一次修改城市并恢复需求方向：

```json
{
  "version": "上次读取到的档案版本",
  "changes": {
    "city": { "value": "广州" },
    "needDirection": { "restore": true }
  }
}
```

`changes` 至少含一个表中字段。每项只接受一个动作。服务端先去掉首尾空白，再按 Unicode 码点校验 1–60 字。`restore` 删除对应人工修正，重新投影当时的档案。保存成功返回完整新画像；客户端可直接替换旧对象及版本。

沿用 `customerAccess` 对 `sales_wecom`、`sales_pc` 和 `boss_feishu` 的会话、白名单、企业与租户范围。可编辑的负责人、有效托管人和具备全范围写权的非只读管理员可以提交。老板会话及以只读权限查看他人客户的管理员、主管只能读取。跨人查看沿用详情的审计条件，资源类型为 `detail`，打开详情后再打开画像共用五分钟去重窗口。

每位实际操作者在滚动 60 秒内最多发起 30 次已授权的画像写请求，跨客户和会话累计。参数错误及版本冲突也占一次。读取请求体后在写事务内复核授权；档案记录实际操作者，编辑与排队一同提交。

| HTTP | code | 前端处理 |
| --- | --- | --- |
| 400 | INVALID_ARGUMENT | 检查 JSON、字段名、动作、文本长度和版本类型 |
| 401 / 403 | 现有会话错误码 | 按当前会话登录或撤权流程处理 |
| 403 | READ_ONLY | 结束编辑，保留查看模式 |
| 403 | MOBILE_SCOPE_FORBIDDEN | 当前登录方式没有此入口权限 |
| 404 | CUSTOMER_NOT_FOUND | 客户不存在、未迁移或超出当前范围 |
| 404 | DOSSIER_DISABLED | 当前客户可访问，档案功能未启用 |
| 405 | METHOD_NOT_ALLOWED | 使用 GET 或 POST |
| 409 | VERSION_CONFLICT | 重新 GET 并核对最新值，再决定是否保存 |
| 413 | BODY_TOO_LARGE | 缩小请求体 |
| 429 | RATE_LIMITED | 等待频控窗口释放后重试 |

手机网关从共享接口契约生成方法与路径白名单。画像使用已有客户前缀、Bearer 转发、客户 JSON 限额及同源 CSP。

## 截图识别自检

Linux 预检在 core 模式使用与运行时相同的配置解析。自检只检查本地配置。

- 独立配置的 `apiBaseUrl` 或 `apiKey` 任一有值时，须配齐 `apiBaseUrl`、`apiKey`、`model`；只填 `model` 表示沿用 DeepSeek 地址与密钥、只换模型（审计后恢复的旧行为）。接口地址须为 HTTPS，沿用原规则拒绝用户信息、查询串和片段。不合法时抛出“截图识别配置不完整：…”。
- 未配置或三项全空时，采用 DeepSeek。服务配置中的 `env` 覆盖进程环境，之后按独立 Core 的有效环境读取工作台已保存的模型配置，并调用 `readApiKey(..., false)`。缺少有效密钥时抛出“截图识别未配置：既没有 screenshotVlm，也没有 DeepSeek 密钥”。
- Core 成功解析配置时，以 INFO 写入“截图识别服务：提供方 / 模型”。日志只使用提供方标识和可安全显示的模型名。截图请求仍执行现有手机 AI 开关、额度和沙箱检查。

## 改动文件

| 文件 | 用途 |
| --- | --- |
| `sales-inbox/modules/crm-v2/portrait.mjs` | 六字段、依据、分类、摘要和档案键映射 |
| `sales-inbox/modules/mobile-api/portrait.mjs` | 画像读取、审计、校验、限流和保存 |
| `sales-inbox/modules/mobile-api/customer-access.mjs` | 画像写授权 |
| `sales-inbox/modules/mobile-api/customers-routes.mjs` | 客户前缀分发与详情摘要 |
| `sales-inbox/modules/shared/contracts.mjs` | 手机网关 GET / POST 契约 |
| `sales-inbox/customer-dossier.mjs` | 支持调用方在档案编辑时复核授权并保留真实操作人 |
| `sales-inbox/core/index.mjs` | 装配档案服务并输出截图识别启动日志 |
| `sales-inbox/modules/merge/screenshot-vlm.mjs` | 统一截图配置解析和安全日志格式 |
| `deploy/linux/preflight.sh` | core 模式的本地配置自检 |
| `tests/b2-portrait.test.mjs` | 画像、权限、编辑与预检验收 |
| `tests/merge-glue.test.mjs` | 截图配置新口径、启动 INFO 回归 |
| `tests/sales-v2-contracts.test.mjs` | 前端接口契约断言 |
| `tests/sales-v2-step4-gateway-jssdk.test.mjs` | 旧预检端口测试提供离线模型密钥夹具 |
| `docs/sales-v2-mobile-api.md` | 更新仅设置截图模型名的旧说明 |
| `docs/long-task/b2-portrait-report.md` | 接口与验收交付 |

## 验证及风险

共 135 项，133 项通过，0 项失败，2 项跳过。新增的 8 项全部通过。两个跳过项属于 Linux Harness 配置挂载与 Bash 补丁检查。

测试使用 Node.js 24.20.0、临时 SQLite 和合成资料。当前环境限制 Node 测试运行器创建子进程，采用 `--test-isolation=none`。预检测试在隔离环境变量的 Node Worker 中直接执行 shell 内嵌的 Node 块。

- 新增画像用例覆盖 6 字段、回退、人工清空与候选、三类会话、越权、托管到期、真实档案修改与恢复、冲突、审计去重、队列和滚动限流。
- 回归范围包含 customer-dossier、五个 daily 测试文件、mobile-customers-api、b1-readonly-view、b1-quick-note、merge-glue、sales-v2-contracts、linux-cloud-readiness，以及 step4 中的路由、预检、Caddy 用例。
- 三个前端构建脚本的 `--check` 均通过。整套 Linux shell 预检和真实 AI 识别未在本次 Windows 工作区执行，模型可用性及线上延迟仍待部署环境验证。
- 旧部署若关闭手机 AI 且没有任何识图配置，新的 core 预检会阻止启动。长会话客户的详情现在需要投影档案；本次未对生产规模历史数据进行耗时测量。
