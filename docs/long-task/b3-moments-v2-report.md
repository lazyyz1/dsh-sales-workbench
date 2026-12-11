# Batch 3 朋友圈管家 v2 后端交付

工作分支为 `integration/sales-rebuild`。验证使用临时 SQLite、测试时钟、假模型和知识检索替身。交付范围为工作区后端和测试。

## 手机接口

以下路径均以 `/sales/m-api/moments` 开头，使用本租户的销售会话。新接口沿用网关与核心的 16 KiB JSON 请求体上限。

| 方法和路径 | 请求 | 成功结果 |
| --- | --- | --- |
| POST `/draft` | `column` 或旧 `scene`，可选 `styles, productId, extra` | 200。保留 `drafts, knowledge, knowledgeStatus`，增加 `column, nurture`。旧场景的 `column` 为 null。周末干货带 `format: "weekend_4part"`。 |
| GET `/today` | 无 | 200。返回 `slots, warnings, ratio, nurture, checkins`。 |
| POST `/checkin` | `{column, postedAt?}` | 200。返回打卡后的完整今日状态。`postedAt` 建议传带时区的 ISO 时间戳，也支持毫秒时间戳。缺省使用服务端当前时间。 |
| POST `/checkin/:id/undo` | 空 JSON 对象 `{}` | 200。返回撤销后的完整今日状态。有效 ID 来自 `checkins[].id`。已撤销、他人及非当天记录均返回 404 `CHECKIN_NOT_FOUND`。 |
| POST `/nurture` | `{active: true}` 或 `{active: false}` | 200。返回 `{nurture: {active,since,until}}`。未启用过的起止时间为 null，其余时间为 UTC ISO 字符串。 |

**草稿。** 显式传入的栏目优先，旧场景可省略。栏目非法、场景和栏目都缺失，均返回 400。产品名从当前业务档案匹配，未知 ID 不作为产品名送给模型。服务端按公司当地日期选择周末格式，模型须按开场、干货、互动问题、下周预告的顺序分四段。每条最多 800 个 Unicode 码点。

逐条检查风格和正文。P0、广告极限词命中及不合规的栏目格式会淘汰该候选，全部淘汰返回 422 `DRAFTS_BLOCKED`。其他红线仅附 `redline: [{level,category}]`。联系方式、外链或无效引用沿用旧协议，整次返回 502 `AI_OUTPUT_INVALID`。过滤后成功响应可能只有一条草稿。

**今日节拍。** `slots[]` 包含 `key, at, label, required, done`，已完成的档位另带 `postedAt`。依次为 09:40 视频号转发①（必发）、12:10 日常或案例①、17:40 干货或转发②、20:40 脱敏案例②（必发）。当天记录按实际发布时间升序分配到最近的空档，距离相同优先较早档位。`checkins[]` 提供全部有效打卡的 `id, column, postedAt`，包括四档填满后的记录。

**黄牌与配比。** 今天的 `video_forward, case, insight` 合计超过两条时提示 `TOO_MANY_PROMOS`。现在距最近一次发圈不足两小时时提示 `TOO_CLOSE`，跨午夜延续，到两小时解除。`ratio` 使用近十条有效记录，`promo` 计转发和干货，`daily` 计日常，`case` 单计案例，`target` 为 `{promo:4,daily:4,case:2}`。不足十条按现有条数折算，如某类距目标少至少半条则在 `hint` 提示补充，否则返回空串。黄牌和配比提示均允许继续打卡。

**打卡与养号。** 发圈时间须属于公司当地今天，且不晚于服务端现在。同一租户、同一人员，实际发布时间相差小于 60 秒视为重复，返回 409 `DUPLICATE_CHECKIN`，刚好 60 秒可记录。补录、并发重试和撤销均在 SQLite 写事务中处理。养号采用左闭右开的 14 天有效期，重复开启保留原到期时间，提前关闭将结束时间设为当前时刻，到期在读取时判定。养号期间跳过产品及知识检索（`knowledgeStatus: "skipped"`），转发导语返回 409 `NURTURE_MODE`。检索或生成期间才开启养号，也会终止原草稿返回。

## 文件与函数

| 文件 | 改动 |
| --- | --- |
| `sales-inbox/modules/mobile-api/moments-routes.mjs` | `parseInput`、`parseDrafts`、`generateMoments`、`createMomentsRoute` 扩展栏目、周末格式、养号与出站过滤。`createMomentsScheduleRoutes` 接入四个节拍与养号操作。 |
| `sales-inbox/modules/mobile-api/moments-schedule.mjs` | 新增栏目常量与 `createMomentsSchedule`，实现 `today, checkin, undo, nurture, setNurture`。 |
| `sales-inbox/store/schema.mjs` | `ensureSchema` 自举两张表和有效打卡的查询索引。 |
| `sales-inbox/core/index.mjs`、`sales-inbox/core/routes.mjs` | 在 `createWorkbenchCore` 中注入存储、时钟和公司时区，注册具体路径及动态撤销路径。 |
| `sales-inbox/modules/shared/contracts.mjs`、`sales-inbox/sales-team-gateway.mjs` | 更新 `handoffsAndMoments` 契约、移动端错误码及网关白名单限额，复用已有时间戳解析。 |
| `tests/mobile-drafts.test.mjs`、`tests/sales-v2-contracts.test.mjs` | 更新旧响应和契约的精确断言，保留原字段校验，增加栏目、红线、公司时区、养号、打卡、隔离及并发用例。 |

## 持久化与回滚

| 表 | 结构与用途 |
| --- | --- |
| `moments_checkins` | `id TEXT PRIMARY KEY, tenant_key TEXT, person_id TEXT, column_key TEXT, posted_at INTEGER, undone_at INTEGER`。除撤销时间外各字段必填。栏目有枚举约束。有效记录按 `(tenant_key, person_id, posted_at)` 建部分索引。撤销保留原行。 |
| `moments_nurture` | `tenant_key TEXT, person_id TEXT, since INTEGER, until INTEGER`，均必填。主键为 `(tenant_key, person_id)`。时间均存 Unix 毫秒。 |

当前发圈请求能可靠确认登录人员，未提供本次实际发圈所用的企微工作号，因此按租户及人员保存。同一人在同租户下使用多个工作号会共享节拍、配比与养号状态。

发布后若需回滚，恢复上表所列后端文件的旧版本并重启旧后端即可，两张新增表可保留。旧版不会继续执行养号限制或更新这些记录。重新启用 v2 后仍可读取保留的数据。实际身份脱敏依赖栏目提示与规则，出站检查可识别常见机构后缀、带称谓的人名和具体金额，无法验证自由文本中的所有姓名、简称或隐含身份。接口只生成草稿，由销售在发布前核对。

## 验证结果

Node v24.20.0，Windows。按测试文件和用例名称逐项对比，**新增失败 0 项**。新增 7 个测试用例全部通过。

| 验证方式 | 改动前 | 交付版本 |
| --- | --- | --- |
| `node --test tests/*.test.mjs` | 144 个文件均在启动 Node 子进程时遇到 `spawn EPERM` | 同样的 144 个文件，同一启动错误 |
| `node --test --test-isolation=none tests/*.test.mjs` | 1,270 项，1,222 通过、45 失败、3 跳过 | 1,277 项，1,229 通过、45 失败、3 跳过。失败集合相同 |
| 单进程运行 `tests/mobile-drafts.test.mjs` 与 `tests/sales-v2-contracts.test.mjs` | — | 36 项通过，0 失败 |

另以有效销售会话从核心 `/sales/m-api` 前缀依次调用今日状态、打卡、动态撤销和养号，再验证草稿返回 409。内存 SQLite 上连续两次执行建表自举，已有客户行及首次建表后插入的打卡均保留。未进行生产部署、真实模型生成或真实飞书验收。
