# `docs/` 文档总目录与阅读分级

为了防止把**早期方案草稿 / 已下线功能文档**误读为当前需求，全仓文档按状态分成以下 4 类。

> **唯一入口提示**：开始看任何细节前，请先读 **[CURRENT-STATUS.md](CURRENT-STATUS.md)**。

---

## 1. 必读入口（最优先）

| 文档 | 说明 |
| :--- | :--- |
| **[CURRENT-STATUS.md](CURRENT-STATUS.md)** | **唯一线上真相总览**：M1 独立进线、主工作台、Work Pulse、已上线项、待充值/开关/验收项、已下线清单 |
| **[../README.md](../README.md)** | 仓库总览、架构说明与本地启动/验收命令 |
| **[long-task/README.md](long-task/README.md)** | `docs/long-task/` 目录索引（区分“本轮重建最终交付报告”和“历史早期文档”） |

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
| [sales-v2-crmv2-mapping.md](sales-v2-crmv2-mapping.md) | 销售 CRM v2 数据字段映射说明 |

---

## 3. 本轮重建分批交付报告（第 1–4 批 + 红线宿主接入）

均位于 [long-task/](long-task/README.md) 下，记录本次 `integration/sales-rebuild` 重建的真实代码落地与测试证据：

| 文档 | 覆盖范围 |
| :--- | :--- |
| [long-task/sales-p0-backend-batch-1.md](long-task/sales-p0-backend-batch-1.md) | 第 1 批：P0 后端止血与核心修复 |
| [long-task/sales-batch-2-screenshot.md](long-task/sales-batch-2-screenshot.md) | 第 2 批：手机端聊天截图入档与红线证据链路 |
| [long-task/sales-redline-host-wiring.md](long-task/sales-redline-host-wiring.md) | 红线飞书 1–5 人白名单投递与卡片处置宿主接入 |
| [long-task/sales-batch-3-remove-first-response.md](long-task/sales-batch-3-remove-first-response.md) | 第 3 批：彻底下线首响考核与超时静默 |
| [long-task/sales-batch-4-remove-collector.md](long-task/sales-batch-4-remove-collector.md) | 第 4 批：彻底下线本地企微聊天采集并保留 Work Pulse 运行时 |

---

## 4. 历史归档文档（仅供参考，切勿当成现行设计）

> 下面文档属于早期方案、审计清单、阶段对齐稿或已下线能力说明，里面出现的**首响考核**、**本地企微聊天采集（`WeComArchive.exe`）**、旧登录页面计划等内容已过时或被后续重构推翻。

| 文档 | 归档原因 |
| :--- | :--- |
| [采集助手使用说明.md](采集助手使用说明.md) | 原销售本机企微聊天采集助手说明，第 4 批已下线（仅保留 Work Pulse） |
| [first-backfill.md](first-backfill.md) | 早期本地采集首次补齐批次交接稿 |
| [login-cleanup-plan.md](login-cleanup-plan.md) | 早期登录入口修复方案稿 |
| [pre-cloud-audit-remediation.md](pre-cloud-audit-remediation.md) | 早期上云前审计整改台账 |
| [sales-v2-dev-a-alignment.md](sales-v2-dev-a-alignment.md) | 重建初期 B 线对 A 线的对齐清单 |
| [sales-v2-dev-b-kickoff.md](sales-v2-dev-b-kickoff.md) | 重建初期方案 B 开工确认清单 |
| [sales-v2-frontend-split.md](sales-v2-frontend-split.md) | 重建初期前端分工说明 |
| [work-journal-plan.md](work-journal-plan.md) | Work Pulse / 全员工作记录早期的方案设计稿 |
| [long-task/README.md（归档区）](long-task/README.md#二历史归档过程稿切勿作为当前设计依据) | `codex-brief-*`、`phase-3-6-*`、`r1~r4-*`、`m1-m5-*`、`c1~c2-*`、`f1~f2-*` 等 30 份历史过程文档 |
