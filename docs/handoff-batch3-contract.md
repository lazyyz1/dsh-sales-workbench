# Batch 3 后端接口契约（B 方 → A 方）

> 2026-12-11 起。前端对接军师快捷胶囊、朋友圈 v2 等按本文件。

## 交付顺序
1. 飞书客户总表 2 分钟增量同步 —— **✅ 已上线 `05551af`（2026-12-10）**（纯后端，无前端字段；`/api/sales/...` 的总表状态多了 `incremental`）
2. AI 军师 v2 —— **✅ 已上线（2026-12-11）**，见 [long-task/b3-coach-v2-report.md](long-task/b3-coach-v2-report.md)
3. 朋友圈 v2（4 栏目 + 养号模式） —— 待开发
4. 飞书一户一档 5 段式（权限探针降级）+ 知识库多槽位预留 —— 待开发

## ✅ 第 2 项：AI 军师 v2
- 接口不变：`POST /sales/m-api/sidebar/coach`（SSE：`meta` → `section`/`delta` → `drafts` → `done`，出错 `error`）。
- 请求新增可选 `preset`：`icebreak` 破冰五问、`pain_call` 挖痛点约电话、`objection` 嫌贵/太远应对、`group_lock` 团报锁位、`after_call` 通话后巩固留言。可与 `question` 同时传（question 优先）。非法值 400。`meta.preset` 回显。
- 草稿每条 ≤180 字（原 500）。草稿出站前过红线：P0 草稿直接丢弃；P1/P2 草稿带 `redline: [{ level, category }]`，前端可提示「发送前请检查措辞」；全部被拦时 SSE `error`，`code: 'DRAFTS_BLOCKED'`。
- `meta.knowledgeStatus` 新增 `partial`（部分知识库文档没读到，已用读到的）。原有 `matched` / `no-match` / `failed` / `unconfigured` 不变。
- 勿扰客户（含任何 preset）仍 409 `CONTACT_RESTRICTED`。
- 后端已自动带上 6 字段画像、最近一通录音摘要、阶段/等级/系统标签、在售产品名，前端无需传。
