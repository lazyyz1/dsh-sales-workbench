# Batch 1 第一项后端交接 · 企微工作号与自定义标签

2026-12-10，`integration/sales-rebuild` 工作区，基于 `fe4db9c`。接口示例使用虚构数据。本次在临时 SQLite 库上验收，尚未部署。

## 企微工作号

`GET /sales/m-api/wecom-accounts` 返回当前租户的工作号数组。管理员、老板和主管可看全部，主管跨团队。普通销售只看自己当前绑定的号，包括其他企业的副号。无分页或数量上限。使用手机或 PC 换票产生的 Bearer 会话。

```json
{
  "accounts": [{
    "corpId": "wwExample", "userId": "sales01", "name": "销售一号", "displayName": "华东接待",
    "ownerId": "P-example", "ownerName": "示例销售", "isPrimary": true,
    "bindingStatus": "verified", "status": "active",
    "deputy": { "personId": "P-deputy", "name": "示例同事", "until": "2026-12-20T10:00:00.000Z" },
    "customerCount": 3, "healthStatus": null
  }]
}
```

| 字段 | A 方展示与识别规则 |
| --- | --- |
| `corpId`、`userId` | 两者一起标识工作号。解绑、重新认领后，同一工作号只显示一行。 |
| `name`、`displayName` | 原始名称与展示名称。别名清除后，展示名称回退到原名。 |
| `status` | `active` 当前有绑定，`unclaimed` 等待认领，`unbound` 只有解绑历史。忽略的号隐藏。 |
| `ownerId`、`ownerName`、`isPrimary` | 当前负责人和主号标志。无当前绑定时依次为 `null`、`""`、`false`。 |
| `bindingStatus` | `verified`、`pending-verify`、`mismatch`。待认领号展示为 `pending-verify`。 |
| `deputy` | 有效托管返回员工 ID、姓名、UTC 截止时间。未设置、到期或员工已停用时返回 `null`。托管资料本次只供展示。 |
| `customerCount`、`healthStatus` | 按正式客户记录内的 `wecom.corpId + wecom.memberId` 计数。客户交接后仍按该记录的接待号统计。无客户为 `0`，健康状态固定为 `null`。 |

`POST /sales/m-api/wecom-accounts/:corpId/:userId` 接受下例中的任一字段或两者。成功返回 `200 { "account": { ... } }`，字段与列表一致。

```json
{
  "displayName": "华东接待",
  "deputy": { "personId": "P-deputy", "until": "2026-12-20T18:00:00+08:00" }
}
```

- 管理写入使用 `settings:manage`。仅有 `roles:manage` 的老板没有此写权限，老板会话为只读。
- 别名 NFKC 归一并去首尾空白后计数，最多 20 个 Unicode 码点。空白或 `null` 清除别名。`deputy: null` 解除托管。省略某字段保留原值。
- 托管人须是本租户在职员工。截止时间须满足 `now < until <= now + 60 天`。前端建议提交带时区的 ISO 时间。无时区的业务时间按东八区，纯日期按当天零时解释。
- 请求出现 `ownerId` 返回 `400 INVALID_ARGUMENT`。负责人变更沿用认领和交接流程。

### 存储与审计

启动时在人员 schema 的迁移事务中幂等创建以下表。资料写入和 `people_events` 的 `wecom-account-profile` 事件共用一次事务，事件记录操作者、时间、工作号、保存后的别名及托管字段。

```sql
CREATE TABLE wecom_account_profiles (
  corp_id TEXT NOT NULL, user_id TEXT NOT NULL, display_name TEXT,
  deputy_id TEXT REFERENCES people(id), deputy_until TEXT,
  updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES people(id),
  PRIMARY KEY (corp_id, user_id),
  CHECK ((deputy_id IS NULL) = (deputy_until IS NULL))
);
```

已绑定号按员工所属租户隔离。原待认领表没有租户字段，此次幂等补充可空的 `unclaimed_wecom_accounts.tenant_key`，工作台发现账号时记录当前公司。旧记录优先由企业配置、员工绑定或客户租户确认归属。单租户库可显示尚无人绑定的旧企业队列，多租户库里无法确认归属的旧记录暂不展示。

## 客户标签

`POST /sales/m-api/customers/:id/crm` 继续使用客户行的整数 `version`。A 方提交本次编辑的标签组即可。

```json
{
  "version": 7,
  "customTags": [" ＶＩＰ ", "vip", "展会"],
  "productTags": ["招生坊", "AI 招生获客坊"]
}
```

成功响应包含顶层的新版本和客户卡，以下节选标签字段。

```json
{
  "version": 8,
  "customer": {
    "id": "customer-example",
    "customTags": ["VIP", "展会"],
    "productTags": ["AI 招生获客坊"],
    "tags": [
      {"kind": "channel", "value": "线下"},
      {"kind": "custom", "value": "VIP"},
      {"kind": "custom", "value": "展会"},
      {"kind": "product", "value": "AI 招生获客坊"}
    ]
  }
}
```

- 两组字段都是字符串数组。传 `[]` 清空该组，省略则保留。每项 NFKC、trim 后须有 1–20 个码点，按大小写不敏感去重，自定义组最多 15 项。产品名或别名须能唯一匹配 `business_profile.products` 的在售产品，保存正式名。
- 存储沿用客户 JSON 中的 `crmV2.tags`。新接口仅替换所提交的 kind。旧客户端的 `patch.tags` 保留原整表替换语义。也支持分组字段放在 `patch` 里，同一组只能提交一次，分组字段与旧 `patch.tags` 混用返回 400。
- `GET /sales/m-api/customers` 的 `items[]` 和 `GET /sales/m-api/customers/:id` 的 `customer` 都带 `customTags`、`productTags`、`version`、`readOnly`。详情保留顶层 `version`。前端可用列表项或详情版本开始编辑，保存成功后使用响应顶层的新版本。
- `readOnly: true` 的客户应隐藏编辑动作。普通销售仍按原范围读取客户。在本租户、同企微主体内向他人的客户提交 CRM 更新，或通过老板会话提交，均返回 `403 READ_ONLY`。跨租户、跨企微主体或缺失的销售会话客户继续返回 404。
- 版本校验在鉴权之后、事务内执行。遇到 `409 VERSION_CONFLICT`，保留本地草稿并重新 GET 客户详情，让销售核对最新标签后再提交。直接把 409 返回的版本填回旧草稿可能覆盖同事刚保存的修改。

`GET /sales/m-api/tags/suggestions` 返回本租户近 90 天当前仍在使用的自定义标签和在售产品目录。

```json
{
  "customHot": [{"tag": "VIP", "count": 8}, {"tag": "展会", "count": 3}],
  "productTags": ["AI 招生获客坊", "AI 校区经营坊", "AI 少儿项目坊", "AI 校区增长营"]
}
```

热词按使用客户数降序取前 30，同一客户对同一归一化词只计一次。统计跨本租户销售及企业，返回聚合数。新写入在客户 JSON 的 `crmV2.customTagsSetAt` 记录整组设置时间，产品修改、普通跟进不会续期。旧数据使用已有 CRM 审计中的自定义组变更时间，尚为初始版本的卡可使用该行创建时的时间。缺少可核实时间的旧卡仍返回其标签，热词统计跳过该卡。

## A 方错误处理

| HTTP | code | 操作 |
| --- | --- | --- |
| 400 | `INVALID_ARGUMENT` | 检查版本是否为整数、数组类型、标签数及长度、在售产品名、托管人及截止时间。 |
| 401 | `MOBILE_SESSION_INVALID` / `MOBILE_SESSION_EXPIRED` | 重新取得移动会话。 |
| 403 | `READ_ONLY` | 停止提交，并将编辑区切到只读。 |
| 403 | `MOBILE_SCOPE_FORBIDDEN` | 当前角色或工作台租户没有相应入口权限。 |
| 404 | `WECOM_ACCOUNT_NOT_FOUND` / `CUSTOMER_NOT_FOUND` | 刷新对应列表。 |
| 409 | `VERSION_CONFLICT` | 响应含当前 `version`，重新获取详情并核对差异。 |
| 409 | `CRM_NOT_MIGRATED` | 客户尚未迁移到 CRM v2。 |
| 413 | `BODY_TOO_LARGE` | 工作号资料和 CRM 写请求各限 16 KiB。 |

## 离线验证

两个新增测试文件通过真实 core 路由分发和手机 Bearer 会话访问临时 SQLite。四文件定向回归共 23 项全部通过，包含本次新增的 6 项，以及原有客户 API 和企微绑定回归。原后端客户 API 测试的两处预期按本次只读契约更新，分别覆盖老板会话错误码和同租户非本人写入。前端测试文件无改动。

| 定向验证 | 覆盖 |
| --- | --- |
| `tests/b1-wecom-accounts.test.mjs` | 普通销售、主管、管理员、老板的范围，跨企业同名号、重新绑定去重、待认领/忽略、按接待号计数、越租户隐藏、别名清除、托管员工及期限校验、过期、负责人字段拒绝和审计。 |
| `tests/b1-custom-tags.test.mjs` | Unicode 归一、大小写去重、码点与数量上限、产品别名/下架/未知产品、组间保留与清空、版本回传及冲突、只读拒写、90 天边界与前 30、产品配置实时生效。 |

Node v24.20.0，Windows 沙箱。指定的 `node --test tests/*.test.mjs` 已执行。原 HEAD 的 133 个测试文件均在创建测试子进程时得到 `spawn EPERM`。当前工作区的 135 个文件也均在同一步被拦截。默认模式没有执行文件内的业务断言。

为获得可比较的结果，将同一 HEAD 导出到临时目录，另取一份叠加本次工作区的源码与测试。两份均执行 `node --test --test-isolation=none tests/*.test.mjs`。这让测试在同一个 Node 进程内执行，测试自身调用子进程仍受沙箱限制。

| 同进程全量对照 | 用例 | 通过 | 失败 | 跳过 | 取消 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原始 HEAD `fe4db9c` | 1186 | 1143 | 39 | 4 | 0 |
| 最终工作区快照 | 1192 | 1149 | 39 | 4 | 0 |

按“测试文件 + 失败用例名”逐项比对，39 项完全一致，新增失败 0，新增通过 6 项。任务书给出的约 16 项是参考值，本次采用同环境实测基线。前端已有失败是 `tests/mobile-client.test.mjs` 的产物 `--check` 用例，启动 Node 子进程返回 `spawnSync EPERM`。没有发现因本批接口字段变化而新增的前端测试失败。

另行运行共享 CRM 卡片投影与两个新增测试文件，共 12 项全部通过。最终快照涉及的 15 个源码及测试文件已与工作区逐文件比对 SHA-256，全部一致。`git diff --check` 通过。本次验证覆盖本地路由、权限、数据持久化和回归测试。服务器部署及线上联调尚未执行。
