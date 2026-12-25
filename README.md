# DSH 销售工作台

基于 DeepSeek Harness 的公司多部门工作台，包括：

- **销售工作台**：电脑端、手机 H5 和企微侧栏。
- **独立企微进线服务**：负责加微同步和飞书总表。
- **老板看板**。
- **Work Pulse**：员工工作脉搏与日报。
- **人事等部门插件**。

> 先读 **[docs/CURRENT-STATUS.md](docs/CURRENT-STATUS.md)**，里面写了线上实际版本、开关和待办。开发约束见 **[AGENTS.md](AGENTS.md)**，文档目录见 **[docs/README.md](docs/README.md)**。

## 当前版本与需求

新增知识查询、聊单、经营问答或智能体功能时，先查[程序、模型 API、工作流与 Harness 选型及成本控制](docs/sales-ai-routing.md)。

V4 已通过 [PR #47](https://github.com/lazyyz1/dsh-sales-workbench/pull/47) 合入 `integration/sales-rebuild`。工作台已完成第一阶段发布，独立 M1 和销售主部门授权仍分步启用。检查线上版本和开关请以 [CURRENT-STATUS.md](docs/CURRENT-STATUS.md) 及目标环境核验结果为准。

- [销售业务规则](docs/sales-sop-rules.md) 记录业务口径、数据范围和未确认事项。
- [分级授权与交接](docs/sales-v4-accounts.md) 说明飞书主部门、企微工作号、销售管理员任免及档案审批。
- [进线、统计与回退](docs/sales-v4-intake.md) 说明 M1 接入、跨日获客和调岗前的业绩归属。

## 组成

| 目录 | 内容 |
|---|---|
| `sales-inbox/` | 销售工作台服务端和电脑端前端（`client-src/` 构建到 `client.js`） |
| `sales-inbox/modules/intake-master/` | 独立企微进线服务，单独部署为 `dsh-sales-intake.service` |
| `mobile-client/` | 手机 H5、企微侧栏和手机看板，构建到 `dist/`，访问路径 `/sales/m/` |
| `boss-board/` | 老板看板，插件与网页入口共用一套组件 |
| `plugins/` | Work Pulse、人事等插件，由 `scripts/dev.ps1` 自动挂载，见 [plugins/README.md](plugins/README.md) |
| `deploy/linux/` | 生产 systemd 单元、办公入口页面和部署脚本 |
| `scripts/` | 本地启动、前端构建、迁移和运维脚本 |
| `runtime/` | 锁定版本的 Harness 运行时依赖 |
| `tests/` | 自动化测试 |

## 销售日常怎么用

| 角色 | 入口和动作 |
|---|---|
| 销售 | 电脑工作台或手机、企微侧栏：看客户和待办，上传聊天截图和通话录音，写速记，排跟进计划，用 AI 军师，提交日报 |
| 老板（指定管理员） | 老板看板：业务量、阶段、团队执行、S/A 重点客户和逾期名单，可以只读查看客户 |
| 销售管理员（V4 分级模式） | 管理普通销售资格、工作号、客资交接和档案审批，查看团队日报 |
| 销售超级管理员（V4 分级模式） | 管理销售部门授权、管理员任免和系统设置。老板看板与人事权限单独授权 |

## 本地启动

需要 Node.js 24.x 和 Windows PowerShell。

```powershell
git clone https://github.com/lazyyz1/dsh-sales-workbench.git
cd dsh-sales-workbench
git checkout integration/sales-rebuild
npm ci --prefix runtime
powershell -NoProfile -File scripts/dev.ps1 -Port 3083
```

启动后，打开终端里输出的 `http://127.0.0.1:3083/?token=...`。

本地独立看板 `/boss-board` 默认免登录（只对本机 `127.0.0.1` 生效）。要测试无权限页面时，启动命令加 `-StrictAuth`。

## 改完代码

```powershell
node scripts/build-client.mjs
node scripts/build-mobile-client.mjs
node scripts/build-boss-board-client.mjs
node docs/frontend-handoff/verify.mjs --checks
node --test --test-reporter=tap tests/*.test.mjs
git diff --check
```

前端产物要和源码一起提交。全量测试的结果要和基线逐条比对失败用例，见 [AGENTS.md](AGENTS.md)。

## 分支

- `main` 由发布负责人在部署后同步。实际运行版本见[线上现状](docs/CURRENT-STATUS.md)。
- `integration/sales-rebuild`：开发主线。新功能从这里开 `feat/*` 分支，合入后删除。
