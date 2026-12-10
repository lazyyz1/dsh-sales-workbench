# `docs/` 文档总目录与阅读分级

为了防止把**早期方案草稿 / 已下线功能文档**误读为当前需求，全仓只保留现行文档；早期方案稿与过程稿已于 2026-12-10 删除（需要时查 git 历史）。

> **唯一入口提示**：开始看任何细节前，请先读 **[CURRENT-STATUS.md](CURRENT-STATUS.md)**。

---

## 1. 必读入口（最优先）

| 文档 | 说明 |
| :--- | :--- |
| **[CURRENT-STATUS.md](CURRENT-STATUS.md)** | **唯一线上真相总览**：M1 独立进线、主工作台、Work Pulse、已上线项、待充值/开关/验收项、已下线清单 |
| **[../README.md](../README.md)** | 仓库总览、架构说明与本地启动/验收命令 |
| **[long-task/README.md](long-task/README.md)** | `docs/long-task/` 分批交付报告索引 |

---

## 2. 现行有效契约与运维指南

| 文档 | 说明 |
| :--- | :--- |
| [colleague-quickstart.md](colleague-quickstart.md) | 同事本地启动、开发流程与提交流程指南 |
| [linux-cloud-deploy.md](linux-cloud-deploy.md) | Linux 生产上云部署、systemd 服务、Nginx/Caddy 与数据迁移手册 |
| [department-plugin-contract.md](department-plugin-contract.md) | 老板看板跨部门只读接入 HTTP v1.1 契约 |
| [office-feishu-identity.md](office-feishu-identity.md) | 办公统一飞书身份登录与多工作台绑定说明 |
| [sales-v2-mobile-auth.md](sales-v2-mobile-auth.md) | 移动端与飞书鉴权错误码/路由契约（**测试脚本直连校验，请勿改路径**） |
| [sales-v2-mobile-api.md](sales-v2-mobile-api.md) | 移动端 API 契约（**测试脚本直连校验，请勿改路径**） |
| [sales-v2-sidebar-coach.md](sales-v2-sidebar-coach.md) | 侧边栏话术教练契约（**测试脚本直连校验，请勿改路径**） |
| **[handoff-batch1-contract.md](handoff-batch1-contract.md)** | **前后端交接基线（`e85a894`）、文件独占边界与 Batch 1 接口契约** |
| [master-plan-alignment.md](master-plan-alignment.md) | 对同事 A《销售系统全面重构总方案》的审计与对齐意见（冲突与待定项） |
| **[sales-sop-rules.md](sales-sop-rules.md)** | **销售 SOP 业务规则（现行）**：目标客户、SABC、跟进节奏、休眠/结束/勿扰，标明已上线 / 第 6 批 / 后续优化 |
| [sales-v2-crmv2-mapping.md](sales-v2-crmv2-mapping.md) | 销售 CRM v2 数据字段映射说明 |

---

## 3. 本轮重建分批交付报告（第 1–5 批 + 红线宿主接入）

均位于 [long-task/](long-task/README.md) 下，记录本次 `integration/sales-rebuild` 重建的真实代码落地与测试证据：

| 文档 | 覆盖范围 |
| :--- | :--- |
| [long-task/sales-p0-backend-batch-1.md](long-task/sales-p0-backend-batch-1.md) | 第 1 批：P0 后端止血与核心修复 |
| [long-task/sales-batch-2-screenshot.md](long-task/sales-batch-2-screenshot.md) | 第 2 批：手机端聊天截图入档与红线证据链路 |
| [long-task/sales-redline-host-wiring.md](long-task/sales-redline-host-wiring.md) | 红线飞书 1–5 人白名单投递与卡片处置宿主接入 |
| [long-task/sales-batch-3-remove-first-response.md](long-task/sales-batch-3-remove-first-response.md) | 第 3 批：彻底下线首响考核与超时静默 |
| [long-task/sales-batch-4-remove-collector.md](long-task/sales-batch-4-remove-collector.md) | 第 4 批：彻底下线本地企微聊天采集并保留 Work Pulse 运行时 |
| [long-task/sales-batch-5-sabc-v2.md](long-task/sales-batch-5-sabc-v2.md) | 第 5 批：SABC 评级 v2（按内容定级、按工作日复核） |
