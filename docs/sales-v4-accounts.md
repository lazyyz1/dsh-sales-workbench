# 飞书授权、企微绑定和获客统计接口

以下为本地开发版本的行为。未在生产环境启用任何部门名单或变更现有绑定。办公接口沿用公司登录 Cookie、同源检查和岗位复验。

## 公司管理

| 接口 | 操作与核验 |
|---|---|
| GET `/office-api/admin/employees` | 返回员工有效岗位、`salesSource`、主部门编号、已知部门名、工作号和 `salesPolicy`。员工来源可为配置、独立岗位、部门、人工开通、人工停用、已停用或未开通。 |
| POST `/office-api/admin/sales-policy` | 仅公司管理员可提交 `departments` 编号数组和当前 `version`。空数组关闭部门自动授权，重复或过期的规则版本返回 409。 |
| POST `/office-api/admin/sales-access` | 公司管理员指定本租户在职员工 `employeeId`，`action` 为 grant、deny 或 inherit。禁止修改自己的资格、主管、超级管理员和已移出销售名单的员工。 |
| GET `/office-api/admin/unclaimed` | 可见队列中保留已核验使用人但有待处理存量的工作号。绑定使用人和客户主责可以不同。 |
| POST `/office-api/admin/unclaimed/preview` | 传入 `userId` 与 `employeeId`，接待企业取自工作台配置。返回工作号、候选员工、拟认领、排除、保留已分配人数、任务数、档案任务数及五分钟有效的 `preview`。 |
| POST `/office-api/admin/unclaimed/assign` | 提交相同参数及 `preview`。复核在职资格、公司、队列、成员、绑定、客户版本和任务范围。过期或变更需重新预览。提交和回执在本地同一事务中完成，重复提交相同确认返回原回执。 |
| POST `/office-api/wecom/restriction` 与 `/office-api/admin/wecom-restriction` | 传入 `corpId`、`userId` 与 `restriction`。本人和管理员分别走各自入口，复用[手机端限加登记契约](sales-v2-mobile-api.md)。 |

部门配置使用独立的飞书企业范围。登录及原有通讯录对账读取 [飞书用户详情](https://open.feishu.cn/document/server-docs/contact-v3/user/get)，使用 [UserOrder 的主部门标识](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/contact/v3/model.go#L6041-L6048) 匹配部门，只有一个明确所属部门时可采用该编号。多部门无唯一主部门、通讯录不可用或任职状态不完整时，暂停新增授权。部门名称仅供选择和展示，显式冻结暂停自动资格。已生效的独立岗位与老板看板配置不随部门改动而重写。角色变动不触发离职交接。

## 日报与看板

按号日报、按人统计、飞书日报和老板看板复用 `daily-acquisitions.mjs`。统计先判断公司与来源，再按企业、客户、实际接待号和添加时间对齐事件与轮询。首次有效添加发生在北京时间 22:00 整时，归入下一业务日。没有足够依据区分先后的同刻多号关系保留实际次数，日报归属待核。新数据无可靠方式时不以客户卡创建时间补计；旧记录通过原始兼容路径保留日报，不据此推断首次新客。

`acquisitions` 包含实际加微 `actual`、日报新增 `daily`、已确认首获 `first`、当前持有 `held`、待认领存量 `unclaimedHeld`、待认领新增 `unclaimed`、待核 `pending`、首获历史待核 `unknownFirst`。所选期间内的日报新增按业务日累计，持有指标取当前快照。按人仅归属有效时段内已核验的使用人，未绑定的接待号仍保留工作号进线。注意只在相同授权范围下核对总数。

`acquisitionRefs` 是获客事实的摘要，用于核对按号、按人和看板同一笔计数。飞书仍使用原有按日期与企微号生成的同步键和列，客户及来源编号不写入日报。成功回执在本地 `daily-acquisition-receipts` 保留摘要。同号当天多个使用人以 `mixedOperators` 标示，保留按号一行。迟到的新关系标记原窗口需重算。沿用人工锁定、撤回保护及群卡去重。跨日另加新号按有效外部关系计当日新增，首获不重复，正式启用前需业务验收。
