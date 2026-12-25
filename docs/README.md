# 文档目录

排查生产问题先核对运行版本，开发和验收按目标版本读取对应契约。V4 已合入集成分支并完成工作台第一阶段发布，逐项启用情况见[线上现状](CURRENT-STATUS.md)。开发约束见 [AGENTS.md](../AGENTS.md)。

| 文档 | 内容 |
|---|---|
| **[CURRENT-STATUS.md](CURRENT-STATUS.md)** | 线上实际版本、服务、开关、待办和已下线功能。**先读这份** |
| **[sales-sop-rules.md](sales-sop-rules.md)** | 销售业务规则：目标客户、评级、跟进、勿扰、有效沟通、日报、权限 |
| **[程序、模型 API、工作流与 Harness 选型及成本控制](sales-ai-routing.md)** | 开发 AI 功能前查阅。含知识库直返、模型分档、智能体调用条件、成本核算、源码与验收用例 |
| [独立销售入口与 Harness 导航](sales-v31-harness-navigation.md) | 员工灰度、入口回退与多级菜单协议 |
| **[sales-v4-accounts.md](sales-v4-accounts.md)** | 分级权限、主部门授权、工作号核验、离职接管、在职交接和档案审批 |
| **[sales-v4-intake.md](sales-v4-intake.md)** | M1 分步接入、公司和个人历史归属、隔离试算、冻结与回退 |
| [sales-v2-mobile-api.md](sales-v2-mobile-api.md) | 客户列表、详情、写入、证据、截图、红线接口（测试会读，不要改路径） |
| [sales-v2-mobile-auth.md](sales-v2-mobile-auth.md) | 手机和飞书会话、撤权（测试会读，不要改路径） |
| [sales-v2-sidebar-coach.md](sales-v2-sidebar-coach.md) | 企微侧栏 AI 军师接口（测试会读，不要改路径） |
| [sales-v2-crmv2-mapping.md](sales-v2-crmv2-mapping.md) | 旧客户状态到 crmV2 的字段映射 |
| [office-feishu-identity.md](office-feishu-identity.md) | 员工身份、岗位、离职交接和平台配置 |
| [linux-cloud-deploy.md](linux-cloud-deploy.md) | Linux 生产部署、服务和数据迁移 |
| [department-plugin-contract.md](department-plugin-contract.md) | 其他部门接入老板看板的只读契约 |
| [frontend-handoff/](frontend-handoff/README.md) | 前端入口、合成样例、回归检查脚本及标明日期的历史界面参考 |

## V4 需求与验收入口

| 业务场景 | 预期结果 | 回归用例 |
|---|---|---|
| 主部门变化与管理任免 | 只认可核实的主部门。调出后旧销售会话失效，调回不自动恢复管理任命。看板另行授权 | [分级管理](../tests/sales-governance.test.mjs) · [办公接口](../tests/office-api.test.mjs) |
| 多人接待和在职转交 | 绑定不自动认领存量。多人、身份冲突和证据不足继续待核。交接确认后再改变主责 | [存量认领](../tests/p0-claims.test.mjs) · [员工工作号](../tests/employee-wecom-accounts.test.mjs) |
| 正式离职与原号接管 | 撤销原使用人资格，接管人本人核验，重复确认不重复转移。个人目录和历史迁档分开审批 | [离职接管](../tests/office-offboarding.test.mjs) · [档案目录](../tests/followup-folders.test.mjs) |
| 公司统计与个人业绩 | 调岗和接管后保留原业务日及当时归属。不能用公司汇总扩大个人可见范围 | [业绩连续性](../tests/sales-history-continuity.test.mjs) · [老板看板](../tests/b2-boss-board.test.mjs) |
| M1 事件切换和回退 | 验证单一消费、历史隔离、续读不重复。切换前复核最新备份与发布回执 | [历史回放](../tests/sales-m1-replay.test.mjs) · [云端运行](../tests/linux-cloud-runtime.test.mjs) |
| 录音与截图 | 复核压缩、原件回退、断网重试、重复上传、原图和录音访问控制 | [录音压缩](../tests/recording-compress.test.mjs) · [媒体权限](../tests/b1-mobile-media.test.mjs) |
